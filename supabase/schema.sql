-- ========================================
-- WFLS TT 2027 报名库（Supabase / PostgreSQL）
-- 在 Supabase 控制台的 SQL Editor 里整段执行一次即可。
-- anon key 是公开的，所有权限都由下面的 RLS 与 security definer 函数把关。
-- ========================================

-- ---------- 基础表 ----------

-- 注意：邀请码用 gen_random_uuid()（PostgreSQL 13+ 内置），不用 pgcrypto 的
-- gen_random_bytes()——后者在 set search_path = public 的函数里解析不到外网函数，
-- 会导致 create_team 直接报 "function gen_random_bytes(integer) does not exist"。

create table if not exists public.config (
    key   text primary key,
    value jsonb not null default '{}'::jsonb
);

insert into public.config(key, value)
values ('account_mode', '"public"'::jsonb)
on conflict (key) do nothing;

create table if not exists public.profiles (
    id           uuid primary key references auth.users(id) on delete cascade,
    username     text unique not null check (char_length(username) between 2 and 24),
    display_name text not null,
    is_admin     boolean not null default false,
    created_at   timestamptz not null default now()
);

create table if not exists public.entries (
    id            uuid primary key default gen_random_uuid(),
    user_id       uuid references public.profiles(id) on delete set null,
    source        text not null default 'self' check (source in ('self', 'committee')),
    event         text not null check (event in ('singles', 'team')),
    real_name     text not null check (char_length(real_name) between 2 and 20),
    grade         text not null,
    class_name    text not null,
    club_uid      integer,
    team_id       uuid,
    status        text not null default 'confirmed' check (status in ('confirmed', 'withdrawn')),
    created_at    timestamptz not null default now(),
    withdrawn_at  timestamptz
);

create table if not exists public.teams (
    id          uuid primary key default gen_random_uuid(),
    name        text not null check (char_length(name) between 2 and 20),
    captain_id  uuid not null references public.profiles(id) on delete cascade,
    invite_code text unique not null,
    status      text not null default 'forming' check (status in ('forming', 'locked', 'dissolved')),
    created_at  timestamptz not null default now()
);

do $$ begin
    alter table public.entries
        add constraint entries_team_fk foreign key (team_id) references public.teams(id) on delete cascade;
exception when duplicate_object then null; end $$;

create index if not exists entries_event_idx on public.entries(event, status);
create index if not exists entries_team_idx on public.entries(team_id);
create index if not exists entries_user_idx on public.entries(user_id);
create index if not exists entries_name_idx on public.entries(real_name, grade, class_name);

-- ---------- 辅助函数 ----------

create or replace function public.account_mode() returns text
language sql stable security definer set search_path = public as $$
    select coalesce((select value #>> '{}' from public.config where key = 'account_mode'), 'public');
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
    select coalesce((select is_admin from public.profiles where id = auth.uid()), false);
$$;

-- 注册后自动建档：username 由前端传入 raw_user_meta_data
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
    uname text := coalesce(nullif(trim(new.raw_user_meta_data->>'username'), ''), split_part(new.email, '@', 1));
    dname text := coalesce(nullif(trim(new.raw_user_meta_data->>'display_name'), ''), uname);
begin
    insert into public.profiles (id, username, display_name)
    values (new.id, uname, dname)
    on conflict (id) do update set display_name = excluded.display_name;
    return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
    after insert on auth.users
    for each row execute function public.handle_new_user();

-- 兜底：通过 API（带 JWT 的 end user）不能给自己或别人改 is_admin。
-- 判据用「请求里有没有 JWT subject」：
--   * 有 JWT   → 走的是 PostgREST（anon / authenticated），必须是现任管理员才行；
--   * 无 JWT   → SQL Editor（postgres）/ service_role / 触发器内部，属于运维操作，放行。
-- 早先写成只认 service_role，会把 SQL Editor 里提升管理员的操作也挡掉，导致永远建不出管理员。
create or replace function public.guard_profile_columns() returns trigger
language plpgsql security definer set search_path = public as $$
declare
    v_jwt_sub text := nullif(current_setting('request.jwt.claim.sub', true), '');
begin
    if new.id is distinct from old.id or new.username is distinct from old.username then
        raise exception 'profiles.id / username 不可修改'
            using errcode = '42501';
    end if;
    if new.is_admin is distinct from old.is_admin and v_jwt_sub is not null then
        if not public.is_admin() then
            raise exception 'profiles.is_admin 只能由管理员修改'
                using errcode = '42501';
        end if;
    end if;
    return new;
end $$;

drop trigger if exists guard_profile_columns on public.profiles;
create trigger guard_profile_columns
    before update on public.profiles
    for each row execute function public.guard_profile_columns();

-- ---------- 报名 / 组队 RPC ----------

-- 单打报名 / 组委会代报（user_id 为空即代报）
create or replace function public.enroll_singles(
    p_real_name text, p_grade text, p_class_name text, p_club_uid integer default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_uid uuid := auth.uid();
    v_mode text := public.account_mode();
    v_id uuid;
begin
    if v_uid is null then
        return jsonb_build_object('ok', false, 'code', 'not_signed_in');
    end if;
    if coalesce(trim(p_real_name), '') = '' or coalesce(trim(p_grade), '') = '' or coalesce(trim(p_class_name), '') = '' then
        return jsonb_build_object('ok', false, 'code', 'incomplete');
    end if;
    if exists (select 1 from public.entries where event = 'singles' and status = 'confirmed' and user_id = v_uid) then
        return jsonb_build_object('ok', false, 'code', 'already_enrolled');
    end if;
    -- 对外版：同一真名 + 年级 + 班级 只允许一条有效单打报名
    if v_mode = 'public' and exists (
        select 1 from public.entries
         where event = 'singles' and status = 'confirmed'
           and real_name = trim(p_real_name)
           and grade = trim(p_grade)
           and class_name = trim(p_class_name)
    ) then
        return jsonb_build_object('ok', false, 'code', 'duplicate_name');
    end if;

    insert into public.entries (user_id, source, event, real_name, grade, class_name, club_uid)
    values (v_uid, 'self', 'singles', trim(p_real_name), trim(p_grade), trim(p_class_name), p_club_uid)
    returning id into v_id;

    return jsonb_build_object('ok', true, 'id', v_id);
end $$;

create or replace function public.create_team(p_name text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_uid uuid := auth.uid();
    v_code text;
    v_id uuid;
begin
    if v_uid is null then return jsonb_build_object('ok', false, 'code', 'not_signed_in'); end if;
    if coalesce(trim(p_name), '') = '' then return jsonb_build_object('ok', false, 'code', 'incomplete'); end if;
    if exists (select 1 from public.entries where event = 'team' and status = 'confirmed' and user_id = v_uid) then
        return jsonb_build_object('ok', false, 'code', 'already_in_team');
    end if;
    if exists (select 1 from public.teams where lower(name) = lower(trim(p_name)) and status <> 'dissolved') then
        return jsonb_build_object('ok', false, 'code', 'name_taken');
    end if;

    loop
        -- 6 位十六进制邀请码；gen_random_uuid() 是 PostgreSQL 13+ 内置函数，不依赖扩展
        v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
        exit when not exists (select 1 from public.teams where invite_code = v_code);
    end loop;

    insert into public.teams (name, captain_id, invite_code)
    values (trim(p_name), v_uid, v_code)
    returning id into v_id;

    return jsonb_build_object('ok', true, 'team_id', v_id, 'invite_code', v_code);
end $$;

create or replace function public.join_team(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_uid uuid := auth.uid();
    v_team public.teams;
    v_count int;
begin
    if v_uid is null then return jsonb_build_object('ok', false, 'code', 'not_signed_in'); end if;
    select * into v_team from public.teams where invite_code = upper(trim(p_code)) and status = 'forming';
    if not found then return jsonb_build_object('ok', false, 'code', 'team_not_found'); end if;

    select count(*) into v_count from public.entries
     where team_id = v_team.id and event = 'team' and status = 'confirmed';
    if v_count >= 4 then return jsonb_build_object('ok', false, 'code', 'team_full'); end if;

    if exists (select 1 from public.entries where event = 'team' and status = 'confirmed' and user_id = v_uid) then
        return jsonb_build_object('ok', false, 'code', 'already_in_team');
    end if;
    if public.account_mode() = 'public' and exists (
        select 1 from public.entries
         where event = 'team' and status = 'confirmed'
           and team_id = v_team.id
           and real_name = coalesce((select display_name from public.profiles where id = v_uid), '')
    ) then
        return jsonb_build_object('ok', false, 'code', 'duplicate_name');
    end if;

    return jsonb_build_object('ok', true, 'team_id', v_team.id, 'team_name', v_team.name);
end $$;

-- 入队时随成员信息一起写入（join_team 只校验，实际插入由这里完成）
create or replace function public.complete_team_entry(
    p_team_id uuid, p_real_name text, p_grade text, p_class_name text, p_club_uid integer default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_uid uuid := auth.uid();
    v_team public.teams;
    v_count int;
begin
    if v_uid is null then return jsonb_build_object('ok', false, 'code', 'not_signed_in'); end if;
    select * into v_team from public.teams where id = p_team_id and status = 'forming';
    if not found then return jsonb_build_object('ok', false, 'code', 'team_not_found'); end if;

    select count(*) into v_count from public.entries
     where team_id = v_team.id and event = 'team' and status = 'confirmed';
    if v_count >= 4 then return jsonb_build_object('ok', false, 'code', 'team_full'); end if;

    if exists (select 1 from public.entries where event = 'team' and status = 'confirmed' and user_id = v_uid) then
        return jsonb_build_object('ok', false, 'code', 'already_in_team');
    end if;

    insert into public.entries (user_id, source, event, real_name, grade, class_name, club_uid, team_id)
    values (v_uid, 'self', 'team', trim(p_real_name), trim(p_grade), trim(p_class_name), p_club_uid, v_team.id);

    return jsonb_build_object('ok', true);
end $$;

create or replace function public.leave_team() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_uid uuid := auth.uid();
    v_team public.teams;
    v_count int;
begin
    if v_uid is null then return jsonb_build_object('ok', false, 'code', 'not_signed_in'); end if;
    select t.* into v_team
      from public.teams t join public.entries e on e.team_id = t.id
     where e.user_id = v_uid and e.event = 'team' and e.status = 'confirmed'
     limit 1;
    if not found then return jsonb_build_object('ok', false, 'code', 'not_in_team'); end if;
    if v_team.captain_id = v_uid then
        select count(*) into v_count from public.entries where team_id = v_team.id and status = 'confirmed';
        if v_count > 1 then return jsonb_build_object('ok', false, 'code', 'captain_must_transfer'); end if;
        update public.teams set status = 'dissolved' where id = v_team.id;
    end if;
    update public.entries set status = 'withdrawn', withdrawn_at = now(), team_id = null
     where user_id = v_uid and event = 'team' and status = 'confirmed';
    return jsonb_build_object('ok', true);
end $$;

create or replace function public.remove_member(p_member_entry uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_uid uuid := auth.uid();
    v_entry public.entries;
begin
    select * into v_entry from public.entries where id = p_member_entry;
    if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
    if not exists (select 1 from public.teams where id = v_entry.team_id and captain_id = v_uid) then
        return jsonb_build_object('ok', false, 'code', 'not_captain');
    end if;
    update public.entries set status = 'withdrawn', withdrawn_at = now(), team_id = null
     where id = p_member_entry;
    return jsonb_build_object('ok', true);
end $$;

create or replace function public.withdraw_singles() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_uid uuid := auth.uid();
begin
    if v_uid is null then return jsonb_build_object('ok', false, 'code', 'not_signed_in'); end if;
    update public.entries
       set status = 'withdrawn', withdrawn_at = now(), team_id = null
     where user_id = v_uid and event = 'singles' and status = 'confirmed';
    return jsonb_build_object('ok', true);
end $$;

create or replace function public.am_i_admin() returns jsonb
language sql stable security definer set search_path = public as $$
    select jsonb_build_object('ok', true, 'is_admin', public.is_admin());
$$;

-- 组委会代报（无账号也要能录）：必须 is_admin
create or replace function public.committee_add_entry(
    p_event text, p_real_name text, p_grade text, p_class_name text,
    p_team_id uuid default null, p_club_uid integer default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_id uuid;
begin
    if not public.is_admin() then return jsonb_build_object('ok', false, 'code', 'not_admin'); end if;
    if p_event not in ('singles', 'team') then return jsonb_build_object('ok', false, 'code', 'bad_event'); end if;
    if public.account_mode() = 'public' and exists (
        select 1 from public.entries
         where event = p_event and status = 'confirmed'
           and real_name = trim(p_real_name) and grade = trim(p_grade) and class_name = trim(p_class_name)
    ) then
        return jsonb_build_object('ok', false, 'code', 'duplicate_name');
    end if;
    insert into public.entries (user_id, source, event, real_name, grade, class_name, club_uid, team_id)
    values (null, 'committee', p_event, trim(p_real_name), trim(p_grade), trim(p_class_name), p_club_uid, p_team_id)
    returning id into v_id;
    return jsonb_build_object('ok', true, 'id', v_id);
end $$;

create or replace function public.committee_withdraw(p_entry uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
    if not public.is_admin() then return jsonb_build_object('ok', false, 'code', 'not_admin'); end if;
    update public.entries set status = 'withdrawn', withdrawn_at = now(), team_id = null where id = p_entry;
    return jsonb_build_object('ok', true);
end $$;

-- ---------- 表级授权 ----------
-- ⚠ 不能依赖建项目时的「Expose new tables in the public schema to the Data API」开关：
--   那个开关关着时，新表不会自动授权给 anon/authenticated，报名表/队伍列表会读不出来。
--   这里显式授权，让脚本在任何项目设置下行为一致。
--   只授予 SELECT；所有写操作都走下面的 security definer 函数（以属主身份运行，不受此限制）。

grant select on public.config, public.profiles, public.entries, public.teams to anon, authenticated;
-- 写权限一律收回：即便项目设置把整表权限都给了 anon，也只能读。
revoke insert, update, delete on public.config, public.entries, public.teams from anon, authenticated;
revoke insert, delete on public.profiles from anon, authenticated;
revoke update on public.profiles from anon, authenticated;
grant update (display_name) on public.profiles to authenticated;

-- ---------- RLS ----------

alter table public.config   enable row level security;
alter table public.profiles enable row level security;
alter table public.entries  enable row level security;
alter table public.teams    enable row level security;

-- config：只读（account_mode 对前台可见）
drop policy if exists config_read on public.config;
create policy config_read on public.config for select using (true);

-- profiles：公开只读（报名表要显示真名），本人只可改 display_name
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select using (true);
drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles for update using (auth.uid() = id);

-- ⚠ 只靠上面那条 RLS 策略是不够的：UPDATE 策略的 USING 表达式默认也充当 WITH CHECK，
--   而 id 不会变，于是「只能改自己那行」变成了「能改自己那行的任意列」——包括 is_admin。
--   上面的列级授权（只给 display_name）是主闸，触发器 guard_profile_columns 是第二道闸。

-- entries：公开只读（报名表 / 队伍名单），写入只能走上面的 security definer 函数
drop policy if exists entries_read on public.entries;
create policy entries_read on public.entries for select using (true);
-- 撤回是「软撤回」（status = withdrawn），不走 DELETE；这里不留 delete 策略，避免误以为可直接删
drop policy if exists entries_delete_self on public.entries;

-- teams：公开只读
drop policy if exists teams_read on public.teams;
create policy teams_read on public.teams for select using (true);

-- 函数执行权
grant execute on function public.enroll_singles(text, text, text, integer) to authenticated;
grant execute on function public.create_team(text) to authenticated;
grant execute on function public.join_team(text) to authenticated;
grant execute on function public.complete_team_entry(uuid, text, text, text, integer) to authenticated;
grant execute on function public.leave_team() to authenticated;
grant execute on function public.remove_member(uuid) to authenticated;
grant execute on function public.withdraw_singles() to authenticated;
grant execute on function public.am_i_admin() to authenticated;
grant execute on function public.committee_add_entry(text, text, text, text, uuid, integer) to authenticated;
grant execute on function public.committee_withdraw(uuid) to authenticated;
