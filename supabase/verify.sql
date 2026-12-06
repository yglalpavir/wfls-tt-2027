-- ========================================
-- 建表后自检（在 Supabase SQL Editor 里执行）
-- 全部应当返回 OK；出现 MISSING / FAIL 就说明 schema.sql 没跑完整。
-- 表还没建时也能安全跑：只会返回 MISSING，不会整条报错。
-- ========================================

-- 小工具：安全读取 config 里的一个键。
--
-- 为什么需要它：PostgreSQL 在**解析阶段**就要求语句里引用的表存在，
-- `case when to_regclass('public.config') is null then ... else (select … from public.config) end`
-- 保护不了子查询——表不在时整条语句直接报错，一行都看不到，
-- 就失去了「告诉你缺什么」的意义。plpgsql 的 EXECUTE 是运行期解析，配合 exception 才真能兜住。
-- 放在 pg_temp 里，只在本会话有效，不污染 public schema。
create or replace function pg_temp.cfg_value(p_key text) returns text
language plpgsql as $$
declare
    v text;
begin
    execute 'select value #>> ''{}'' from public.config where key = $1' into v using p_key;
    return v;
exception when others then
    return null;
end $$;

-- 同理：safe_exists() 在运行期才拼 SQL，表不存在时返回 false 而不是让整条查询炸掉。
create or replace function pg_temp.safe_exists(p_sql text) returns boolean
language plpgsql as $$
declare
    v boolean;
begin
    execute 'select exists (' || p_sql || ')' into v;
    return v;
exception when others then
    return false;
end $$;

with expected_tables(name) as (
    values ('config'), ('profiles'), ('entries'), ('teams'), ('seasons'), ('password_reset_requests')
),
expected_funcs(name) as (
    values ('enroll_singles'), ('create_team'), ('join_team'), ('complete_team_entry'),
           ('leave_team'), ('remove_member'), ('withdraw_singles'), ('am_i_admin'),
           ('committee_add_entry'), ('committee_withdraw'),
           ('committee_update_entry'), ('committee_restore_entry'), ('committee_update_team'),
           ('admin_list_users'), ('admin_set_admin'), ('admin_list_seasons'),
           ('admin_upsert_season'), ('admin_set_active_season'), ('admin_set_account_mode'),
           ('admin_clear_season'), ('update_my_display_name'), ('admin_update_user'),
           ('request_password_reset'), ('admin_list_reset_requests'), ('admin_reset_password'),
           ('admin_resolve_reset_request'), ('admin_sign_out_user'),
           ('account_mode'), ('active_season'), ('norm_season'), ('season_is_open'),
           ('season_is_locked'), ('is_admin'), ('handle_new_user'), ('guard_profile_columns')
),
expected_policies(name) as (
    values ('config_read'), ('seasons_read'), ('profiles_read'), ('profiles_update_self'),
           ('entries_read'), ('teams_read')
)
select '表' as 类别, t.name as 对象,
       case when c.relname is not null then 'OK' else 'MISSING' end as 状态
  from expected_tables t
  left join pg_class c
         on c.relname = t.name
        and c.relnamespace = 'public'::regnamespace
union all
select '函数', f.name,
       case when p.proname is not null then 'OK' else 'MISSING' end
  from expected_funcs f
  left join pg_proc p
         on p.proname = f.name
        and p.pronamespace = 'public'::regnamespace
union all
select '策略', po.name,
       case when count(pol.policyname) > 0 then 'OK' else 'MISSING' end
  from expected_policies po
  left join pg_policies pol
         on pol.schemaname = 'public'
        and pol.policyname = po.name
 group by po.name
union all
-- 下面两行走 pg_temp.cfg_value()：表不存在时返回 null，而不是整条语句报错。
select '开关', 'account_mode = public',
       case when to_regclass('public.config') is null then 'MISSING'
            when pg_temp.cfg_value('account_mode') = 'public' then 'OK'
            else 'CHECK' end
union all
select '开关', 'active_season 已登记',
       case when to_regclass('public.config') is null or to_regclass('public.seasons') is null then 'MISSING'
            when pg_temp.safe_exists(
                'select 1 from public.seasons s where s.id = ' || quote_literal(coalesce(pg_temp.cfg_value('active_season'), ''))
            ) then 'OK' else 'FAIL' end
union all
select '开关', '六张表都已启用 RLS',
       -- 只统计「已经存在的」那几张：空库上应当是 MISSING，而不是 FAIL
       case when (select count(*) from pg_class
                   where relname in ('config','profiles','entries','teams','seasons','password_reset_requests')
                     and relnamespace = 'public'::regnamespace) < 6 then 'MISSING'
            when (select count(*) from pg_class
                   where relname in ('config','profiles','entries','teams','seasons','password_reset_requests')
                     and relnamespace = 'public'::regnamespace
                     and relrowsecurity) = 6 then 'OK'
            else 'FAIL' end
union all
-- 注意：这里用 to_regclass 判空，否则表不存在时整个查询直接报错，
-- 就看不到「缺的是哪张表」了。
select '权限', 'anon 能读报名表',
       case when to_regclass('public.entries') is null then 'MISSING'
            when has_table_privilege('anon', 'public.entries', 'select') then 'OK'
            else 'FAIL' end
union all
select '权限', 'anon 不能写报名表',
       case when to_regclass('public.entries') is null then 'MISSING'
            when not has_table_privilege('anon', 'public.entries', 'insert') then 'OK'
            else 'FAIL' end
union all
select '权限', 'anon 不能写赛季表',
       case when to_regclass('public.seasons') is null then 'MISSING'
            when not has_table_privilege('anon', 'public.seasons', 'insert') then 'OK'
            else 'FAIL' end
union all
select '权限', 'authenticated 只能走函数写（不能直接 insert）',
       case when to_regclass('public.entries') is null then 'MISSING'
            when not has_table_privilege('authenticated', 'public.entries', 'insert') then 'OK'
            else 'FAIL' end
union all
select '权限', 'authenticated 不能直接改 is_admin',
       case when to_regclass('public.profiles') is null then 'MISSING'
            when not has_column_privilege('authenticated', 'public.profiles', 'is_admin', 'update') then 'OK'
            else 'FAIL' end
union all
select '权限', 'anon 不能读找回密码申请',
       case when to_regclass('public.password_reset_requests') is null then 'MISSING'
            when not has_table_privilege('anon', 'public.password_reset_requests', 'select') then 'OK'
            else 'FAIL' end
order by 类别, 对象;
