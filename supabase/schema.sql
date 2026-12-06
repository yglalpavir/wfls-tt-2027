-- ========================================
-- WFLS TT 报名库（Supabase / PostgreSQL）
-- 在 Supabase 控制台的 SQL Editor 里整段执行一次即可；重复执行是安全的。
-- anon key 是公开的，所有权限都由下面的 RLS 与 security definer 函数把关。
--
-- 赛季（届次）：
--   报名与队伍都带 season 列，默认取 public.config 里的 active_season。
--   前端按 ?season= 选择赛季，调用 RPC 时把赛季作为参数传进来。
--   往届赛季的名单是归档快照，管理层可以「封存」它，封存后只读。
-- ========================================

-- ---------- 基础表 ----------

-- 找回密码要用 bcrypt。Supabase 默认把 pgcrypto 装在 extensions schema；
-- 本地测试库（PGlite）可能装在 public，所以函数里用不带 schema 的 crypt()，
-- 并把 search_path 设为 public, extensions 两处都能解析。
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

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

insert into public.config(key, value)
values ('active_season', '"2027"'::jsonb)
on conflict (key) do nothing;

-- 每个赛季一行：报名开关、归档与否都由组委会在控制台里维护
create table if not exists public.seasons (
    id          text primary key check (char_length(id) between 4 and 16),
    name        text not null,
    open_date   date,
    close_date  date,
    is_open     boolean not null default false,
    is_test     boolean not null default false,
    is_archived boolean not null default false,
    note        text,
    created_at  timestamptz not null default now()
);

-- 播种：必须和 data/seasons.json 对齐，否则控制台里会少届次
-- （2026 归档、test 联调）。全部 on conflict do nothing：
-- 重跑脚本只会补缺的行，绝不覆盖组委会已经改过的开关。
insert into public.seasons(id, name, open_date, close_date, is_open, is_test, is_archived, note)
values
    ('2027', '2027 届校锦标赛', '2027-02-22', '2027-03-05', false, false, false, '筹备中，报名尚未开始'),
    ('2026', '2026 届校锦标赛', '2026-03-02', '2026-03-13', false, false, true,  '已归档，名单与赛果只作留存'),
    ('test', '测试赛季',        null,         null,         true,  true,  false, '联调用，数据可以随时清空')
on conflict (id) do nothing;

create table if not exists public.profiles (
    id           uuid primary key references auth.users(id) on delete cascade,
    username     text unique not null check (char_length(username) between 2 and 24),
    display_name text not null,
    is_admin     boolean not null default false,
    created_at   timestamptz not null default now()
);

create table if not exists public.entries (
    id            uuid primary key default gen_random_uuid(),
    season        text not null default '2027',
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
    withdrawn_at  timestamptz,
    updated_at    timestamptz
);

create table if not exists public.teams (
    id          uuid primary key default gen_random_uuid(),
    season      text not null default '2027',
    name        text not null check (char_length(name) between 2 and 24),
    captain_id  uuid not null references public.profiles(id) on delete cascade,
    invite_code text unique not null,
    status      text not null default 'forming' check (status in ('forming', 'locked', 'dissolved')),
    created_at  timestamptz not null default now()
);

-- 老库升级：补上赛季列（表可能是上一个版本建的）
do $$ begin
    alter table public.entries add column if not exists season text not null default '2027';
    alter table public.entries add column if not exists updated_at timestamptz;
    alter table public.teams   add column if not exists season text not null default '2027';
exception when duplicate_column then null; end $$;

do $$ begin
    alter table public.entries
        add constraint entries_team_fk foreign key (team_id) references public.teams(id) on delete cascade;
exception when duplicate_object then null; end $$;

-- 同一账号在同一赛季同一项目里只能有一条有效报名（函数里也会判断，这里是最后一道闸）
create unique index if not exists entries_unique_self
    on public.entries (season, event, user_id)
 where (status = 'confirmed' and user_id is not null and source = 'self');

create index if not exists entries_event_idx on public.entries(season, event, status);
create index if not exists entries_team_idx on public.entries(team_id);
create index if not exists entries_user_idx on public.entries(user_id);
create index if not exists entries_name_idx on public.entries(season, real_name, grade, class_name);

-- 找回密码申请：访客提交，只有管理员能看与处理。
-- 不授予 anon/authenticated 任何表权限；读写都走 security definer 函数。
create table if not exists public.password_reset_requests (
    id          uuid primary key default gen_random_uuid(),
    username    text not null check (char_length(username) between 2 and 24),
    contact     text not null check (char_length(contact) between 1 and 100),
    note        text check (note is null or char_length(note) <= 300),
    status      text not null default 'pending' check (status in ('pending', 'handled', 'rejected')),
    user_id     uuid references public.profiles(id) on delete set null,
    created_at  timestamptz not null default now(),
    handled_at  timestamptz,
    handled_by  uuid
);

create index if not exists password_reset_requests_status_idx
    on public.password_reset_requests(status, created_at desc);

-- ---------- 辅助函数 ----------

create or replace function public.account_mode() returns text
language sql stable security definer set search_path = public as $$
    select coalesce((select value #>> '{}' from public.config where key = 'account_mode'), 'public');
$$;

create or replace function public.active_season() returns text
language sql stable security definer set search_path = public as $$
    select coalesce((select value #>> '{}' from public.config where key = 'active_season'), '2027');
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
    select coalesce((select is_admin from public.profiles where id = auth.uid()), false);
$$;

-- 赛季参数归一化：传空就用当前赛季
create or replace function public.norm_season(p_season text) returns text
language sql stable security definer set search_path = public as $$
    select coalesce(nullif(trim(p_season), ''), public.active_season());
$$;

-- 赛季报名是否开放（赛季表里没登记时，旧站按「开放」处理，不挡住既有流程）
create or replace function public.season_is_open(p_season text) returns boolean
language sql stable security definer set search_path = public as $$
    select coalesce((select is_open from public.seasons where id = public.norm_season(p_season)), true);
$$;

-- 归档 / 封存的赛季只读：任何人都不能再报名、组队、改名单
create or replace function public.season_is_locked(p_season text) returns boolean
language sql stable security definer set search_path = public as $$
    select coalesce((select is_archived from public.seasons where id = public.norm_season(p_season)), false);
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
    p_real_name text, p_grade text, p_class_name text,
    p_club_uid integer default null, p_season text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_uid uuid := auth.uid();
    v_mode text := public.account_mode();
    v_season text := public.norm_season(p_season);
    v_id uuid;
begin
    if v_uid is null then
        return jsonb_build_object('ok', false, 'code', 'not_signed_in');
    end if;
    if public.season_is_locked(v_season) then
        return jsonb_build_object('ok', false, 'code', 'season_closed');
    end if;
    if not public.season_is_open(v_season) then
        return jsonb_build_object('ok', false, 'code', 'enroll_closed');
    end if;
    if coalesce(trim(p_real_name), '') = '' or coalesce(trim(p_grade), '') = '' or coalesce(trim(p_class_name), '') = '' then
        return jsonb_build_object('ok', false, 'code', 'incomplete');
    end if;
    if exists (select 1 from public.entries
                where season = v_season and event = 'singles' and status = 'confirmed' and user_id = v_uid) then
        return jsonb_build_object('ok', false, 'code', 'already_enrolled');
    end if;
    -- 对外版：同一真名 + 年级 + 班级 只允许一条有效单打报名
    if v_mode = 'public' and exists (
        select 1 from public.entries
         where season = v_season and event = 'singles' and status = 'confirmed'
           and real_name = trim(p_real_name)
           and grade = trim(p_grade)
           and class_name = trim(p_class_name)
    ) then
        return jsonb_build_object('ok', false, 'code', 'duplicate_name');
    end if;

    insert into public.entries (season, user_id, source, event, real_name, grade, class_name, club_uid)
    values (v_season, v_uid, 'self', 'singles', trim(p_real_name), trim(p_grade), trim(p_class_name), p_club_uid)
    returning id into v_id;

    return jsonb_build_object('ok', true, 'id', v_id, 'season', v_season);
end $$;

-- 旧的两参数版本（只建队伍、不写队长）必须清掉，否则重跑脚本会留下两个同名重载。
drop function if exists public.create_team(text, text);

-- 建队 = 建队伍 + 队长本人入队，两件事必须一起成功。
-- 早先只建了 teams 行，队长在 entries 里没有记录，页面于是认为「你还没报名团体」，
-- 队伍也显示成 0 人。这里把队长信息一并收下并写 entries，才是完整的一次报名。
create or replace function public.create_team(
    p_name text, p_season text default null,
    p_real_name text default null, p_grade text default null, p_class_name text default null,
    p_club_uid integer default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_uid uuid := auth.uid();
    v_season text := public.norm_season(p_season);
    v_name text := trim(coalesce(p_name, ''));
    v_real text := trim(coalesce(p_real_name, ''));
    v_grade text := trim(coalesce(p_grade, ''));
    v_class text := trim(coalesce(p_class_name, ''));
    v_code text;
    v_id uuid;
    v_entry uuid;
begin
    if v_uid is null then return jsonb_build_object('ok', false, 'code', 'not_signed_in'); end if;
    if public.season_is_locked(v_season) then return jsonb_build_object('ok', false, 'code', 'season_closed'); end if;
    if not public.season_is_open(v_season) then return jsonb_build_object('ok', false, 'code', 'enroll_closed'); end if;
    if v_name = '' or v_real = '' or v_grade = '' or v_class = '' then
        return jsonb_build_object('ok', false, 'code', 'incomplete');
    end if;
    if exists (select 1 from public.entries
                where season = v_season and event = 'team' and status = 'confirmed' and user_id = v_uid) then
        return jsonb_build_object('ok', false, 'code', 'already_in_team');
    end if;
    if public.account_mode() = 'public' and exists (
        select 1 from public.entries
         where season = v_season and event = 'team' and status = 'confirmed'
           and real_name = v_real and grade = v_grade and class_name = v_class
    ) then
        return jsonb_build_object('ok', false, 'code', 'duplicate_name');
    end if;
    if exists (select 1 from public.teams
                where season = v_season and lower(name) = lower(v_name) and status <> 'dissolved') then
        return jsonb_build_object('ok', false, 'code', 'name_taken');
    end if;

    loop
        -- 6 位十六进制邀请码；gen_random_uuid() 是 PostgreSQL 13+ 内置函数，不依赖扩展
        v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
        exit when not exists (select 1 from public.teams where invite_code = v_code);
    end loop;

    insert into public.teams (season, name, captain_id, invite_code)
    values (v_season, v_name, v_uid, v_code)
    returning id into v_id;

    insert into public.entries (season, user_id, source, event, real_name, grade, class_name, club_uid, team_id)
    values (v_season, v_uid, 'self', 'team', v_real, v_grade, v_class, p_club_uid, v_id)
    returning id into v_entry;

    return jsonb_build_object('ok', true, 'team_id', v_id, 'invite_code', v_code,
                              'entry_id', v_entry, 'season', v_season);
end $$;

create or replace function public.join_team(p_code text, p_season text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_uid uuid := auth.uid();
    v_season text := public.norm_season(p_season);
    v_team public.teams;
    v_count int;
begin
    if v_uid is null then return jsonb_build_object('ok', false, 'code', 'not_signed_in'); end if;
    if public.season_is_locked(v_season) then return jsonb_build_object('ok', false, 'code', 'season_closed'); end if;
    if not public.season_is_open(v_season) then return jsonb_build_object('ok', false, 'code', 'enroll_closed'); end if;
    select * into v_team from public.teams
     where invite_code = upper(trim(p_code)) and status = 'forming' and season = v_season;
    if not found then return jsonb_build_object('ok', false, 'code', 'team_not_found'); end if;

    select count(*) into v_count from public.entries
     where team_id = v_team.id and event = 'team' and status = 'confirmed';
    if v_count >= 4 then return jsonb_build_object('ok', false, 'code', 'team_full'); end if;

    if exists (select 1 from public.entries
                where season = v_season and event = 'team' and status = 'confirmed' and user_id = v_uid) then
        return jsonb_build_object('ok', false, 'code', 'already_in_team');
    end if;

    return jsonb_build_object('ok', true, 'team_id', v_team.id, 'team_name', v_team.name);
end $$;

-- 入队时随成员信息一起写入（join_team 只校验，实际插入由这里完成）
create or replace function public.complete_team_entry(
    p_team_id uuid, p_real_name text, p_grade text, p_class_name text,
    p_club_uid integer default null, p_season text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_uid uuid := auth.uid();
    v_season text := public.norm_season(p_season);
    v_team public.teams;
    v_count int;
begin
    if v_uid is null then return jsonb_build_object('ok', false, 'code', 'not_signed_in'); end if;
    if public.season_is_locked(v_season) then return jsonb_build_object('ok', false, 'code', 'season_closed'); end if;
    if not public.season_is_open(v_season) then return jsonb_build_object('ok', false, 'code', 'enroll_closed'); end if;
    select * into v_team from public.teams
     where id = p_team_id and status = 'forming' and season = v_season;
    if not found then return jsonb_build_object('ok', false, 'code', 'team_not_found'); end if;

    select count(*) into v_count from public.entries
     where team_id = v_team.id and event = 'team' and status = 'confirmed';
    if v_count >= 4 then return jsonb_build_object('ok', false, 'code', 'team_full'); end if;

    if exists (select 1 from public.entries
                where season = v_season and event = 'team' and status = 'confirmed' and user_id = v_uid) then
        return jsonb_build_object('ok', false, 'code', 'already_in_team');
    end if;
    if trim(coalesce(p_real_name, '')) = '' or trim(coalesce(p_grade, '')) = ''
       or trim(coalesce(p_class_name, '')) = '' then
        return jsonb_build_object('ok', false, 'code', 'incomplete');
    end if;
    if public.account_mode() = 'public' and exists (
        select 1 from public.entries
         where season = v_season and event = 'team' and status = 'confirmed'
           and real_name = trim(coalesce(p_real_name, ''))
           and grade = trim(coalesce(p_grade, ''))
           and class_name = trim(coalesce(p_class_name, ''))
    ) then
        return jsonb_build_object('ok', false, 'code', 'duplicate_name');
    end if;

    insert into public.entries (season, user_id, source, event, real_name, grade, class_name, club_uid, team_id)
    values (v_season, v_uid, 'self', 'team', trim(p_real_name), trim(p_grade), trim(p_class_name), p_club_uid, v_team.id);

    return jsonb_build_object('ok', true);
end $$;

create or replace function public.leave_team(p_season text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_uid uuid := auth.uid();
    v_season text := public.norm_season(p_season);
    v_team public.teams;
    v_count int;
begin
    if v_uid is null then return jsonb_build_object('ok', false, 'code', 'not_signed_in'); end if;
    if public.season_is_locked(v_season) then return jsonb_build_object('ok', false, 'code', 'season_closed'); end if;
    select t.* into v_team
      from public.teams t join public.entries e on e.team_id = t.id
     where e.user_id = v_uid and e.event = 'team' and e.status = 'confirmed' and e.season = v_season
     limit 1;
    if not found then return jsonb_build_object('ok', false, 'code', 'not_in_team'); end if;
    if v_team.captain_id = v_uid then
        select count(*) into v_count from public.entries where team_id = v_team.id and status = 'confirmed';
        if v_count > 1 then return jsonb_build_object('ok', false, 'code', 'captain_must_transfer'); end if;
        update public.teams set status = 'dissolved' where id = v_team.id;
    end if;
    update public.entries set status = 'withdrawn', withdrawn_at = now(), team_id = null
     where user_id = v_uid and event = 'team' and status = 'confirmed' and season = v_season;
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
    if public.season_is_locked(v_entry.season) then return jsonb_build_object('ok', false, 'code', 'season_closed'); end if;
    if not exists (select 1 from public.teams where id = v_entry.team_id and captain_id = v_uid) then
        return jsonb_build_object('ok', false, 'code', 'not_captain');
    end if;
    update public.entries set status = 'withdrawn', withdrawn_at = now(), team_id = null
     where id = p_member_entry;
    return jsonb_build_object('ok', true);
end $$;

create or replace function public.withdraw_singles(p_season text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_uid uuid := auth.uid();
    v_season text := public.norm_season(p_season);
begin
    if v_uid is null then return jsonb_build_object('ok', false, 'code', 'not_signed_in'); end if;
    if public.season_is_locked(v_season) then return jsonb_build_object('ok', false, 'code', 'season_closed'); end if;
    update public.entries
       set status = 'withdrawn', withdrawn_at = now(), team_id = null
     where user_id = v_uid and event = 'singles' and status = 'confirmed' and season = v_season;
    return jsonb_build_object('ok', true);
end $$;

create or replace function public.am_i_admin() returns jsonb
language sql stable security definer set search_path = public as $$
    select jsonb_build_object('ok', true, 'is_admin', public.is_admin());
$$;

-- ---------- 组委会（管理员）专用 RPC ----------
-- 以下函数一律先判 is_admin()，返回 jsonb，前端只认 {ok, code}，不把数据库错误抛给访客。

-- 组委会代报（无账号也要能录）
create or replace function public.committee_add_entry(
    p_event text, p_real_name text, p_grade text, p_class_name text,
    p_team_id uuid default null, p_club_uid integer default null, p_season text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_season text := public.norm_season(p_season);
    v_id uuid;
begin
    if not public.is_admin() then return jsonb_build_object('ok', false, 'code', 'not_admin'); end if;
    if public.season_is_locked(v_season) then return jsonb_build_object('ok', false, 'code', 'season_closed'); end if;
    if p_event not in ('singles', 'team') then return jsonb_build_object('ok', false, 'code', 'bad_event'); end if;
    if coalesce(trim(p_real_name), '') = '' or coalesce(trim(p_grade), '') = '' or coalesce(trim(p_class_name), '') = '' then
        return jsonb_build_object('ok', false, 'code', 'incomplete');
    end if;
    if public.account_mode() = 'public' and exists (
        select 1 from public.entries
         where season = v_season and event = p_event and status = 'confirmed'
           and real_name = trim(p_real_name) and grade = trim(p_grade) and class_name = trim(p_class_name)
    ) then
        return jsonb_build_object('ok', false, 'code', 'duplicate_name');
    end if;
    insert into public.entries (season, user_id, source, event, real_name, grade, class_name, club_uid, team_id)
    values (v_season, null, 'committee', p_event, trim(p_real_name), trim(p_grade), trim(p_class_name), p_club_uid, p_team_id)
    returning id into v_id;
    return jsonb_build_object('ok', true, 'id', v_id, 'season', v_season);
end $$;

create or replace function public.committee_withdraw(p_entry uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_entry public.entries;
begin
    if not public.is_admin() then return jsonb_build_object('ok', false, 'code', 'not_admin'); end if;
    select * into v_entry from public.entries where id = p_entry;
    if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
    if public.season_is_locked(v_entry.season) then return jsonb_build_object('ok', false, 'code', 'season_closed'); end if;
    update public.entries set status = 'withdrawn', withdrawn_at = now(), team_id = null where id = p_entry;
    return jsonb_build_object('ok', true);
end $$;

-- 更正一条报名（姓名 / 年级 / 班级 / 队伍）；只改这几列，避免误伤 user_id 与 source
create or replace function public.committee_update_entry(
    p_entry uuid, p_real_name text, p_grade text, p_class_name text, p_team_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_entry public.entries;
begin
    if not public.is_admin() then return jsonb_build_object('ok', false, 'code', 'not_admin'); end if;
    select * into v_entry from public.entries where id = p_entry;
    if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
    if public.season_is_locked(v_entry.season) then return jsonb_build_object('ok', false, 'code', 'season_closed'); end if;
    if coalesce(trim(p_real_name), '') = '' or coalesce(trim(p_grade), '') = '' or coalesce(trim(p_class_name), '') = '' then
        return jsonb_build_object('ok', false, 'code', 'incomplete');
    end if;
    update public.entries
       set real_name = trim(p_real_name),
           grade = trim(p_grade),
           class_name = trim(p_class_name),
           team_id = p_team_id,
           updated_at = now()
     where id = p_entry;
    return jsonb_build_object('ok', true);
end $$;

-- 恢复一条被移除的报名（撤回是软删除，能撤回就能恢复）
create or replace function public.committee_restore_entry(p_entry uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_entry public.entries;
begin
    if not public.is_admin() then return jsonb_build_object('ok', false, 'code', 'not_admin'); end if;
    select * into v_entry from public.entries where id = p_entry;
    if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
    if public.season_is_locked(v_entry.season) then return jsonb_build_object('ok', false, 'code', 'season_closed'); end if;
    update public.entries
       set status = 'confirmed', withdrawn_at = null,
           team_id = case when event = 'team' then team_id else null end
     where id = p_entry;
    return jsonb_build_object('ok', true);
end $$;

-- 队伍改名 / 锁定 / 解散
create or replace function public.committee_update_team(
    p_team uuid, p_name text default null, p_status text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_team public.teams;
begin
    if not public.is_admin() then return jsonb_build_object('ok', false, 'code', 'not_admin'); end if;
    select * into v_team from public.teams where id = p_team;
    if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
    if public.season_is_locked(v_team.season) then return jsonb_build_object('ok', false, 'code', 'season_closed'); end if;
    if p_status is not null and p_status not in ('forming', 'locked', 'dissolved') then
        return jsonb_build_object('ok', false, 'code', 'bad_status');
    end if;
    if p_name is not null and trim(p_name) <> '' and exists (
        select 1 from public.teams
         where season = v_team.season and id <> v_team.id
           and lower(name) = lower(trim(p_name)) and status <> 'dissolved'
    ) then
        return jsonb_build_object('ok', false, 'code', 'name_taken');
    end if;
    update public.teams
       set name = coalesce(nullif(trim(p_name), ''), name),
           status = coalesce(p_status, status)
     where id = p_team;
    -- 解散即清空成员归属，名单里不会留下挂在一支废队上的人
    if p_status = 'dissolved' then
        update public.entries
           set status = 'withdrawn', withdrawn_at = now(), team_id = null
         where team_id = p_team and status = 'confirmed';
    end if;
    return jsonb_build_object('ok', true);
end $$;

-- 管理员账号一览（带各自的报名数与最近登录时间，控制台用来认人）
-- 最近登录时间取自 auth.users；用 to_jsonb 读，避免宿主库版本没有该列时整条查询失败。
create or replace function public.admin_list_users() returns jsonb
language sql stable security definer set search_path = public as $$
    select case when not public.is_admin() then jsonb_build_object('ok', false, 'code', 'not_admin')
    else jsonb_build_object('ok', true, 'users', coalesce((
        select jsonb_agg(row order by row->>'created_at')
          from (
            select jsonb_build_object(
                       'id', p.id,
                       'username', p.username,
                       'display_name', p.display_name,
                       'is_admin', p.is_admin,
                       'created_at', p.created_at,
                       'last_sign_in_at', (select to_jsonb(u) ->> 'last_sign_in_at'
                                             from auth.users u where u.id = p.id),
                       'contact_email', (select to_jsonb(u) -> 'raw_user_meta_data' ->> 'contact_email'
                                           from auth.users u where u.id = p.id),
                       'entries', (select count(*) from public.entries e
                                    where e.user_id = p.id and e.status = 'confirmed')
                   ) as row
              from public.profiles p
          ) s
    ), '[]'::jsonb)) end;
$$;

-- 授予 / 撤销管理员。两个动作都能立即生效，且拒绝把自己降级（否则可能把最后一个管理员锁在门外）
create or replace function public.admin_set_admin(p_user uuid, p_admin boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_uid uuid := auth.uid();
begin
    if not public.is_admin() then return jsonb_build_object('ok', false, 'code', 'not_admin'); end if;
    if p_user is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
    if exists (select 1 from public.profiles where id = p_user) = false then
        return jsonb_build_object('ok', false, 'code', 'not_found');
    end if;
    if p_admin = false then
        if p_user = v_uid then return jsonb_build_object('ok', false, 'code', 'self_demote'); end if;
        if (select count(*) from public.profiles where is_admin) <= 1 then
            return jsonb_build_object('ok', false, 'code', 'last_admin');
        end if;
    end if;
    update public.profiles set is_admin = p_admin where id = p_user;
    return jsonb_build_object('ok', true);
end $$;

-- 本人改显示名（登录后自助）。显示名只影响页面上的称呼，不动用户名，也不会影响登录。
create or replace function public.update_my_display_name(p_display_name text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_uid uuid := auth.uid();
    v_name text := trim(coalesce(p_display_name, ''));
begin
    if v_uid is null then return jsonb_build_object('ok', false, 'code', 'not_signed_in'); end if;
    if char_length(v_name) < 1 or char_length(v_name) > 24 then
        return jsonb_build_object('ok', false, 'code', 'incomplete');
    end if;
    update public.profiles set display_name = v_name where id = v_uid;
    if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
    -- 同步 auth.users 的元数据，下次登录时显示名不会退回旧值；宿主库结构不同就跳过。
    begin
        update auth.users
           set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb)
                                    || jsonb_build_object('display_name', v_name)
         where id = v_uid;
    exception when others then null;
    end;
    return jsonb_build_object('ok', true, 'display_name', v_name);
end $$;

-- 管理员改任意账号的显示名（账号管理里的「改名」）
create or replace function public.admin_update_user(p_user uuid, p_display_name text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_name text := trim(coalesce(p_display_name, ''));
begin
    if not public.is_admin() then return jsonb_build_object('ok', false, 'code', 'not_admin'); end if;
    if p_user is null or not exists (select 1 from public.profiles where id = p_user) then
        return jsonb_build_object('ok', false, 'code', 'not_found');
    end if;
    if char_length(v_name) < 1 or char_length(v_name) > 24 then
        return jsonb_build_object('ok', false, 'code', 'incomplete');
    end if;
    update public.profiles set display_name = v_name where id = p_user;
    begin
        update auth.users
           set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb)
                                    || jsonb_build_object('display_name', v_name)
         where id = p_user;
    exception when others then null;
    end;
    return jsonb_build_object('ok', true);
end $$;

-- 找回密码申请：不需要登录；同一用户名 10 分钟内只记一条，避免误点重复提交。
-- 不返回「这个账号存不存在」，只确认申请已收到。
create or replace function public.request_password_reset(
    p_username text, p_contact text, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_name text := trim(coalesce(p_username, ''));
    v_contact text := trim(coalesce(p_contact, ''));
    v_note text := nullif(trim(coalesce(p_note, '')), '');
    v_uid uuid;
begin
    if char_length(v_name) < 2 or char_length(v_name) > 24 then
        return jsonb_build_object('ok', false, 'code', 'bad_username');
    end if;
    if char_length(v_contact) < 1 or char_length(v_contact) > 100 then
        return jsonb_build_object('ok', false, 'code', 'bad_contact');
    end if;
    if v_note is not null and char_length(v_note) > 300 then
        return jsonb_build_object('ok', false, 'code', 'bad_note');
    end if;

    select id into v_uid from public.profiles
     where lower(username) = lower(v_name) limit 1;

    if exists (
        select 1 from public.password_reset_requests
         where lower(username) = lower(v_name)
           and status = 'pending'
           and created_at > now() - interval '10 minutes'
    ) then
        return jsonb_build_object('ok', true, 'duplicate', true);
    end if;

    insert into public.password_reset_requests(username, contact, note, user_id)
    values (v_name, v_contact, v_note, v_uid);
    return jsonb_build_object('ok', true);
end $$;

-- 管理员：找回密码申请列表（待处理优先）
create or replace function public.admin_list_reset_requests(p_limit integer default 50) returns jsonb
language sql stable security definer set search_path = public as $$
    select case when not public.is_admin() then jsonb_build_object('ok', false, 'code', 'not_admin')
    else jsonb_build_object('ok', true, 'requests', coalesce((
        select jsonb_agg(row order by (row->>'status' = 'pending') desc, row->>'created_at' desc)
          from (
            select jsonb_build_object(
                       'id', r.id,
                       'username', r.username,
                       'contact', r.contact,
                       'note', r.note,
                       'status', r.status,
                       'user_id', r.user_id,
                       'created_at', r.created_at,
                       'handled_at', r.handled_at,
                       'display_name', p.display_name,
                       'last_sign_in_at', (select to_jsonb(u) ->> 'last_sign_in_at'
                                             from auth.users u where u.id = r.user_id),
                       'contact_email', (select to_jsonb(u) -> 'raw_user_meta_data' ->> 'contact_email'
                                           from auth.users u where u.id = r.user_id)
                   ) as row
              from public.password_reset_requests r
              left join public.profiles p on p.id = r.user_id
             order by (r.status = 'pending') desc, r.created_at desc
             limit greatest(1, least(coalesce(p_limit, 50), 200))
          ) s
    ), '[]'::jsonb)) end;
$$;

-- 管理员：帮选手设置临时密码，并可选地把对应申请标记为已处理。
-- 改的是 auth.users.encrypted_password（bcrypt），与 Supabase Auth 登录校验一致。
create or replace function public.admin_reset_password(
    p_user uuid, p_password text, p_request uuid default null
) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
    v_pass text := coalesce(p_password, '');
begin
    if not public.is_admin() then return jsonb_build_object('ok', false, 'code', 'not_admin'); end if;
    if p_user is null or not exists (select 1 from public.profiles where id = p_user) then
        return jsonb_build_object('ok', false, 'code', 'not_found');
    end if;
    if char_length(v_pass) < 8 or char_length(v_pass) > 72 then
        return jsonb_build_object('ok', false, 'code', 'weak_password');
    end if;
    if p_request is not null and not exists (
        select 1 from public.password_reset_requests where id = p_request
    ) then
        return jsonb_build_object('ok', false, 'code', 'request_not_found');
    end if;

    begin
        update auth.users
           set encrypted_password = crypt(v_pass, gen_salt('bf', 10))
         where id = p_user;
        if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
    exception when others then
        return jsonb_build_object('ok', false, 'code', 'password_failed');
    end;

    -- 旧会话一并失效，避免临时密码发出去后旧设备还挂着登录态
    begin
        delete from auth.sessions where user_id::text = p_user::text;
    exception when others then null;
    end;
    begin
        delete from auth.refresh_tokens where user_id::text = p_user::text;
    exception when others then null;
    end;

    if p_request is not null then
        update public.password_reset_requests
           set status = 'handled', handled_at = now(), handled_by = auth.uid()
         where id = p_request;
    end if;
    return jsonb_build_object('ok', true);
end $$;

-- 管理员：把申请标记为已处理 / 已拒绝（不重置密码时用）
create or replace function public.admin_resolve_reset_request(
    p_request uuid, p_status text default 'handled'
) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
    if not public.is_admin() then return jsonb_build_object('ok', false, 'code', 'not_admin'); end if;
    if p_status not in ('handled', 'rejected') then
        return jsonb_build_object('ok', false, 'code', 'bad_status');
    end if;
    update public.password_reset_requests
       set status = p_status, handled_at = now(), handled_by = auth.uid()
     where id = p_request;
    if not found then return jsonb_build_object('ok', false, 'code', 'request_not_found'); end if;
    return jsonb_build_object('ok', true);
end $$;

-- 管理员：强制某个账号下线（不修改密码）
create or replace function public.admin_sign_out_user(p_user uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
    if not public.is_admin() then return jsonb_build_object('ok', false, 'code', 'not_admin'); end if;
    if p_user is null or not exists (select 1 from public.profiles where id = p_user) then
        return jsonb_build_object('ok', false, 'code', 'not_found');
    end if;
    begin
        delete from auth.sessions where user_id::text = p_user::text;
    exception when others then null;
    end;
    begin
        delete from auth.refresh_tokens where user_id::text = p_user::text;
    exception when others then null;
    end;
    return jsonb_build_object('ok', true);
end $$;

-- 赛季一览（含每个赛季的报名 / 队伍数）
create or replace function public.admin_list_seasons() returns jsonb
language sql stable security definer set search_path = public as $$
    select case when not public.is_admin() then jsonb_build_object('ok', false, 'code', 'not_admin')
    else jsonb_build_object('ok', true, 'active', public.active_season(), 'seasons', coalesce((
        select jsonb_agg(row order by row->>'id')
          from (
            select jsonb_build_object(
                       'id', s.id,
                       'name', s.name,
                       'open_date', s.open_date,
                       'close_date', s.close_date,
                       'is_open', s.is_open,
                       'is_test', s.is_test,
                       'is_archived', s.is_archived,
                       'note', s.note,
                       'entries', (select count(*) from public.entries e
                                    where e.season = s.id and e.status = 'confirmed'),
                       'teams', (select count(*) from public.teams t
                                  where t.season = s.id and t.status <> 'dissolved')
                   ) as row
              from public.seasons s
          ) x
    ), '[]'::jsonb)) end;
$$;

-- 新增 / 修改赛季（控制台里建测试赛季就靠它）
-- 校验规则分两种：
--   * 已存在的赛季（含 test 这种非纯数字 id）→ 允许更新开关，id 只要合法字符就放行；
--   * 新建赛季 → 要求 4–8 位数字，方便和届次对上。
-- 早先一律要求纯数字，导致控制台里对「测试赛季」开关报名/封存直接返回 bad_season。
create or replace function public.admin_upsert_season(
    p_id text, p_name text, p_open_date date default null, p_close_date date default null,
    p_is_open boolean default false, p_is_test boolean default false,
    p_is_archived boolean default false, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_id text := trim(coalesce(p_id, ''));
    v_exists boolean;
begin
    if not public.is_admin() then return jsonb_build_object('ok', false, 'code', 'not_admin'); end if;
    if v_id !~ '^[A-Za-z0-9][A-Za-z0-9_-]{1,15}$' then
        return jsonb_build_object('ok', false, 'code', 'bad_season');
    end if;
    select exists (select 1 from public.seasons where id = v_id) into v_exists;
    if not v_exists and v_id !~ '^[0-9]{4,8}$' then
        return jsonb_build_object('ok', false, 'code', 'bad_season');
    end if;
    if p_open_date is not null and p_close_date is not null and p_open_date > p_close_date then
        return jsonb_build_object('ok', false, 'code', 'bad_window');
    end if;
    insert into public.seasons (id, name, open_date, close_date, is_open, is_test, is_archived, note)
    values (v_id, coalesce(nullif(trim(p_name), ''), v_id || ' 届'),
            p_open_date, p_close_date, coalesce(p_is_open, false),
            coalesce(p_is_test, false), coalesce(p_is_archived, false), nullif(trim(p_note), ''))
    on conflict (id) do update
        set name = excluded.name,
            open_date = excluded.open_date,
            close_date = excluded.close_date,
            is_open = excluded.is_open,
            is_test = excluded.is_test,
            is_archived = excluded.is_archived,
            note = excluded.note;
    return jsonb_build_object('ok', true, 'id', v_id);
end $$;

-- 切换当前赛季：只改 config，不动任何历史数据
create or replace function public.admin_set_active_season(p_season text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_season text := trim(coalesce(p_season, ''));
begin
    if not public.is_admin() then return jsonb_build_object('ok', false, 'code', 'not_admin'); end if;
    if not exists (select 1 from public.seasons where id = v_season) then
        return jsonb_build_object('ok', false, 'code', 'bad_season');
    end if;
    update public.config set value = to_jsonb(v_season) where key = 'active_season';
    return jsonb_build_object('ok', true, 'active', v_season);
end $$;

-- 报名开关（也得能在控制台里一键切换，不用进 SQL Editor）
create or replace function public.admin_set_account_mode(p_mode text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
    if not public.is_admin() then return jsonb_build_object('ok', false, 'code', 'not_admin'); end if;
    if p_mode not in ('public', 'beta') then return jsonb_build_object('ok', false, 'code', 'bad_mode'); end if;
    update public.config set value = to_jsonb(p_mode) where key = 'account_mode';
    return jsonb_build_object('ok', true, 'mode', p_mode);
end $$;

-- 清空测试赛季的数据（只允许对 is_test 的赛季用，避免把正式名单删掉）
create or replace function public.admin_clear_season(p_season text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    v_season text := trim(coalesce(p_season, ''));
    v_is_test boolean;
    v_entries int;
    v_teams int;
begin
    if not public.is_admin() then return jsonb_build_object('ok', false, 'code', 'not_admin'); end if;
    select is_test into v_is_test from public.seasons where id = v_season;
    if not found then return jsonb_build_object('ok', false, 'code', 'bad_season'); end if;
    if not coalesce(v_is_test, false) then return jsonb_build_object('ok', false, 'code', 'not_test_season'); end if;

    delete from public.entries where season = v_season;
    get diagnostics v_entries = row_count;
    delete from public.teams where season = v_season;
    get diagnostics v_teams = row_count;
    return jsonb_build_object('ok', true, 'entries', v_entries, 'teams', v_teams);
end $$;

-- ---------- 表级授权 ----------
-- ⚠ 不能依赖建项目时的「Expose new tables in the public schema to the Data API」开关：
--   那个开关关着时，新表不会自动授权给 anon/authenticated，报名表/队伍列表会读不出来。
--   这里显式授权，让脚本在任何项目设置下行为一致。
--   只授予 SELECT；所有写操作都走上面的 security definer 函数（以属主身份运行，不受此限制）。

grant select on public.config, public.profiles, public.entries, public.teams, public.seasons to anon, authenticated;
-- 写权限一律收回：即便项目设置把整表权限都给了 anon，也只能读。
revoke insert, update, delete on public.config, public.entries, public.teams, public.seasons from anon, authenticated;
revoke insert, delete on public.profiles from anon, authenticated;
revoke update on public.profiles from anon, authenticated;
grant update (display_name) on public.profiles to authenticated;
-- 找回密码申请只走函数，表本身对前台完全关闭
revoke all on public.password_reset_requests from anon, authenticated;

-- ---------- RLS ----------

alter table public.config   enable row level security;
alter table public.profiles enable row level security;
alter table public.entries  enable row level security;
alter table public.teams    enable row level security;
alter table public.seasons  enable row level security;
alter table public.password_reset_requests enable row level security;

-- config：只读（account_mode / active_season 对前台可见）
drop policy if exists config_read on public.config;
create policy config_read on public.config for select using (true);

-- seasons：公开只读（前台用它判断报名窗口与归档态）
drop policy if exists seasons_read on public.seasons;
create policy seasons_read on public.seasons for select using (true);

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

-- ---------- 函数执行权 ----------

grant execute on function public.enroll_singles(text, text, text, integer, text) to authenticated;
grant execute on function public.create_team(text, text, text, text, text, integer) to authenticated;
grant execute on function public.join_team(text, text) to authenticated;
grant execute on function public.complete_team_entry(uuid, text, text, text, integer, text) to authenticated;
grant execute on function public.leave_team(text) to authenticated;
grant execute on function public.remove_member(uuid) to authenticated;
grant execute on function public.withdraw_singles(text) to authenticated;
grant execute on function public.am_i_admin() to authenticated;
grant execute on function public.committee_add_entry(text, text, text, text, uuid, integer, text) to authenticated;
grant execute on function public.committee_withdraw(uuid) to authenticated;
grant execute on function public.committee_update_entry(uuid, text, text, text, uuid) to authenticated;
grant execute on function public.committee_restore_entry(uuid) to authenticated;
grant execute on function public.committee_update_team(uuid, text, text) to authenticated;
grant execute on function public.admin_list_users() to authenticated;
grant execute on function public.admin_set_admin(uuid, boolean) to authenticated;
grant execute on function public.update_my_display_name(text) to authenticated;
grant execute on function public.admin_update_user(uuid, text) to authenticated;
grant execute on function public.admin_list_seasons() to authenticated;
grant execute on function public.admin_upsert_season(text, text, date, date, boolean, boolean, boolean, text) to authenticated;
grant execute on function public.admin_set_active_season(text) to authenticated;
grant execute on function public.admin_set_account_mode(text) to authenticated;
grant execute on function public.admin_clear_season(text) to authenticated;
grant execute on function public.request_password_reset(text, text, text) to anon, authenticated;
grant execute on function public.admin_list_reset_requests(integer) to authenticated;
grant execute on function public.admin_reset_password(uuid, text, uuid) to authenticated;
grant execute on function public.admin_resolve_reset_request(uuid, text) to authenticated;
grant execute on function public.admin_sign_out_user(uuid) to authenticated;
