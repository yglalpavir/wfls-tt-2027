-- 清理端到端测试留下的数据（用户名以 e2e 开头）
-- 在 Supabase SQL Editor 里执行。只删测试账号，不影响真实报名。

-- 先看一眼会删掉什么
select username, display_name, created_at
  from public.profiles
 where username like 'e2e%'
 order by created_at;

-- 测试报名（真名以「测试」开头）
delete from public.entries
 where real_name like '测试%';

-- 测试队伍（队名以「测试队」开头）
delete from public.teams
 where name like '测试队%';

-- 测试账号资料（删 auth.users 会级联删 profiles）
delete from auth.users
 where email like 'e2e%@players.wfls-tt-2027.invalid';

-- 确认已清空
select
  (select count(*) from public.entries) as entries_left,
  (select count(*) from public.teams) as teams_left,
  (select count(*) from public.profiles) as profiles_left;
