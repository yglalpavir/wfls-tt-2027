-- ========================================
-- 建表后自检（在 Supabase SQL Editor 里执行）
-- 全部应当返回 OK；出现 MISSING / FAIL 就说明 schema.sql 没跑完整。
-- ========================================

with expected_tables(name) as (
    values ('config'), ('profiles'), ('entries'), ('teams'), ('seasons')
),
expected_funcs(name) as (
    values ('enroll_singles'), ('create_team'), ('join_team'), ('complete_team_entry'),
           ('leave_team'), ('remove_member'), ('withdraw_singles'), ('am_i_admin'),
           ('committee_add_entry'), ('committee_withdraw'),
           ('committee_update_entry'), ('committee_restore_entry'), ('committee_update_team'),
           ('admin_list_users'), ('admin_set_admin'), ('admin_list_seasons'),
           ('admin_upsert_season'), ('admin_set_active_season'), ('admin_set_account_mode'),
           ('admin_clear_season'),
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
select '开关', 'account_mode = public',
       case when (select value #>> '{}' from public.config where key = 'account_mode') = 'public'
            then 'OK' else 'CHECK' end
union all
select '开关', 'active_season 已登记',
       case when exists (select 1 from public.seasons s
                          where s.id = (select value #>> '{}' from public.config where key = 'active_season'))
            then 'OK' else 'FAIL' end
union all
select '开关', '五张表都已启用 RLS',
       case when (select count(*) from pg_class
                   where relname in ('config','profiles','entries','teams','seasons')
                     and relnamespace = 'public'::regnamespace
                     and relrowsecurity) = 5
            then 'OK' else 'FAIL' end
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
order by 类别, 对象;
