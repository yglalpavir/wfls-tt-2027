-- ========================================
-- 运维速查（在 Supabase SQL Editor 里执行）
-- 这不是建表脚本；建表用 schema.sql。
-- ========================================

-- ---------- 管理员 ----------

-- 看当前所有账号
select username, display_name, is_admin, created_at
  from public.profiles
 order by created_at;

-- 设为管理员（把 admin 换成注册时用的用户名）
update public.profiles set is_admin = true  where username = 'admin';
update public.profiles set is_admin = false where username = 'admin';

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
select id, real_name, grade, class_name, event, status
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
select real_name, grade, class_name, event, count(*) as n
  from public.entries
 where status = 'confirmed'
 group by real_name, grade, class_name, event
having count(*) > 1;
