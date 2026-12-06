-- ========================================
-- 运维速查（在 Supabase SQL Editor 里执行）
-- 这不是建表脚本；建表用 schema.sql。
-- 日常操作大多能在控制台 /admin.html 里点完，这里只留进不去控制台时的兜底。
-- ========================================

-- ---------- 管理员 ----------

-- 看当前所有账号
select username, display_name, is_admin, created_at
  from public.profiles
 order by created_at;

-- 设为管理员（把 admin 换成注册时用的用户名）
update public.profiles set is_admin = true  where username = 'admin';
update public.profiles set is_admin = false where username = 'admin';

-- ---------- 赛季 ----------

-- 看所有赛季与各自的报名数
select s.id, s.name, s.is_open, s.is_test, s.is_archived,
       s.open_date, s.close_date,
       (select count(*) from public.entries e where e.season = s.id and e.status = 'confirmed') as entries,
       (select count(*) from public.teams   t where t.season = s.id and t.status <> 'dissolved') as teams
  from public.seasons s
 order by s.id;

-- 当前赛季
select value #>> '{}' as active_season from public.config where key = 'active_season';

-- 建一个用于测试的赛季（报名开放、标记为测试）
insert into public.seasons (id, name, open_date, close_date, is_open, is_test, is_archived, note)
values ('test', '测试赛季', current_date - 1, current_date + 30, true, true, false, '联调用')
on conflict (id) do update
   set is_open = true, is_test = true, is_archived = false,
       open_date = excluded.open_date, close_date = excluded.close_date;

-- 切换当前赛季
update public.config set value = '"test"'::jsonb where key = 'active_season';

-- 封存一个赛季（封存后谁都不能再报名或改名单）
update public.seasons set is_archived = true, is_open = false where id = 'test';

-- 清空测试赛季的数据（只对 is_test = true 的赛季有效）
delete from public.entries where season = 'test';
delete from public.teams   where season = 'test';

-- ---------- 报名开关 ----------

-- 看当前模式
select value #>> '{}' as account_mode from public.config where key = 'account_mode';

-- 对外版（一人一号）：同名同班同项目只能报一次
update public.config set value = '"public"'::jsonb where key = 'account_mode';

-- 内测版（一人多号）：放开唯一性检查，方便一个人开多个号试流程
update public.config set value = '"beta"'::jsonb where key = 'account_mode';

-- ---------- 查看报名情况 ----------

-- 单打报名
select real_name, grade, class_name, source, created_at
  from public.entries
 where event = 'singles' and status = 'confirmed'
 order by real_name;

-- 团体报名（含队名、邀请码）
select t.name as team, t.invite_code, e.real_name, e.grade, e.class_name
  from public.entries e
  join public.teams t on t.id = e.team_id
 where e.event = 'team' and e.status = 'confirmed'
 order by t.name, e.created_at;

-- 队伍人数一览（满 4 人就不能再加）
select t.name, t.invite_code, count(e.id) as members
  from public.teams t
  left join public.entries e
         on e.team_id = t.id and e.status = 'confirmed'
 where t.status <> 'dissolved'
 group by t.name, t.invite_code
 order by members desc;

-- ---------- 更正单条报名 ----------

-- 姓名/班级填错：先找到那条记录
select id, season, real_name, grade, class_name, event, status
  from public.entries
 where real_name = '张三';

-- 改真名（按姓名定位，避免手抄 UUID；会绕过「一人一号」检查，改完请确认没有重复）
update public.entries set real_name = '张三丰'
 where real_name = '张三' and status = 'confirmed';

-- 或者：撤回旧记录（本人可重新报名）
update public.entries
   set status = 'withdrawn', withdrawn_at = now(), team_id = null
 where real_name = '张三' and event = 'singles' and status = 'confirmed';

-- 解散一支队伍
update public.teams set status = 'dissolved' where name = '高二1班一队';

-- ---------- 比赛日前后的检查 ----------

-- 是否有队伍人数不足 3 人（报名截止后应当没有）
select t.name, count(e.id) as members
  from public.teams t
  left join public.entries e on e.team_id = t.id and e.status = 'confirmed'
 where t.status <> 'dissolved'
 group by t.name
having count(e.id) < 3;

-- 是否有重复报名（public 模式下应当为空）
select season, real_name, grade, class_name, event, count(*) as n
  from public.entries
 where status = 'confirmed'
 group by season, real_name, grade, class_name, event
having count(*) > 1;
