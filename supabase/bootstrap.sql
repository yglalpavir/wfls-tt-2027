-- ========================================
-- 首次接入 · 在 Supabase SQL Editor 里按顺序跑三段
--
-- 第 1 段：建表（必跑，整段复制 supabase/schema.sql）
-- 第 2 段：注册账号之后，把自己设为管理员（改掉用户名）
-- 第 3 段：自检（全绿才算建对）
--
-- 重要：schema.sql 可以重复执行，不会清掉已有名单。
--       改过 schema.sql 之后要重跑一次，否则报名会一直失败。
-- ========================================


-- ============================================================
-- 第 1 段 · 建表
-- ============================================================
-- 不要手抄下面的片段：打开仓库里的 supabase/schema.sql，
-- 全选（Ctrl+A）→ 复制 → 粘进 SQL Editor → Run。
--
-- 跑完应该看到：Success. No rows returned
--
-- 它会建好 6 张表（config / seasons / profiles / entries / teams / password_reset_requests）、
-- 20 多个 security definer 函数、RLS 策略、注册触发器，
-- 并把 data/seasons.json 里的三个届次（2027 / 2026 / test）播种进 seasons 表。
-- 2027 的种子是「报名未开始」；正式开放前在控制台「赛季」里打开报名即可。


-- ============================================================
-- 第 2 段 · 把自己设为管理员
-- ============================================================
-- 前提：先在网站上注册一个账号（register.html），用户名记牢。
-- 下面的 'admin' 换成你注册时填的用户名，可以填中文。
--
-- 这条为什么能生效：触发器 guard_profile_columns 按「请求里有没有用户 JWT」
-- 判断来源——SQL Editor 里没有 JWT，属于运维操作，放行；
-- 而浏览器带 JWT 的请求必须先通过 is_admin() 检查。
-- 所以这一条只能在 SQL Editor 里执行，前端永远做不到同样的事。

-- 先看看有哪些账号，确认用户名没写错
select username, display_name, is_admin, created_at
  from public.profiles
 order by created_at;

-- 定为管理员（把 admin 换成你的用户名；中文名要带单引号，如 '张三'）
update public.profiles set is_admin = true where username = 'admin';

-- 确认改成功了：is_admin 那一列应当为 true
select username, is_admin from public.profiles where username = 'admin';


-- ============================================================
-- 第 3 段 · 自检
-- ============================================================
-- 粘 supabase/verify.sql 的内容跑一遍，返回的表里「状态」列必须全是 OK。
-- 出现 MISSING → 第 1 段没粘全；出现 FAIL → 权限没按预期落下。
-- 两种情况都把 schema.sql 整段重跑一次即可。

-- 如果只是想快速确认关键几项，也可以用下面这段。
--
-- 这几行只查系统目录（pg_class / information_schema / pg_proc），不碰业务表，
-- 所以表还没建的时候也能安全跑，只会返回 MISSING。
-- 届次是否播种、有没有管理员这两项故意没放进来：它们必须真的去查表，
-- 而 PostgreSQL 在解析阶段就要求语句里引用的表存在——写成
-- `case when to_regclass(...) is null then 'MISSING' else (select count(*) from public.seasons) end`
-- 也保护不了子查询，表不在时整条语句直接报错。verify.sql 里用 pg_temp 的动态 SQL 助手解决了这个问题，
-- 所以完整结论请用 verify.sql。
select '赛季表' as 检查项,
       case when to_regclass('public.seasons') is not null then 'OK' else 'MISSING' end as 状态
union all
select '名单表',
       case when to_regclass('public.entries') is not null then 'OK' else 'MISSING' end
union all
select '账号表',
       case when to_regclass('public.profiles') is not null then 'OK' else 'MISSING' end
union all
select '届次字段',
       case when exists (
         select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'entries' and column_name = 'season'
       ) then 'OK' else 'MISSING' end
union all
select '带赛季的函数',
       case when exists (
         select 1 from pg_proc
          where proname = 'enroll_singles'
            and pronamespace = 'public'::regnamespace
            and pg_get_function_arguments(oid) like '%p_season%'
       ) then 'OK' else 'MISSING' end;
