# WFLS TT 2027 — 武汉外国语学校 2027 年校乒乓球锦标赛官网

纯静态站（HTML / CSS / JS，无构建步骤），部署在 GitHub Pages：
<https://yglalpavir.github.io/wfls-tt-2027/>

由社团主站 `wfls-tt-club` 的设计系统派生，积分口径不在这里——社团积分仍在主站。

## 页面

| 文件 | 说明 |
|---|---|
| `index.html` | 首页：最新战报 / 实时晋级树 / 赛程前瞻 / 最新资讯 |
| `team.html` · `singles.html` | 团体赛 / 个人赛（报名表、完整赛程、积分图、晋级图、比赛结果、相关资讯） |
| `schedule.html` · `results.html` · `entrants.html` | 完整赛程 / 全部赛果 / 报名表 |
| `rules.html` · `committee.html` | 赛制说明 / 赛事组委会 |
| `news.html` · `news-detail.html` | 资讯列表 / 资讯详情 |
| `enroll.html` · `register.html` | 报名与组队 / 登录注册 |
| `admin.html` | 组委会控制台（`noindex`；入口只对管理员账号显示） |
| `404.html` | 404 |

## 赛季（届次）

赛事数据按届次分目录：`data/2027/`（进行中）、`data/2026/`（归档）、`data/test/`（联调用测试赛季）。
页脚的届次条切换，也可以用 `?season=2026` / `?season=test` 直接进。
`data/seasons.json` 是前端届次清单，**加一届要同时加这里、`data/<id>/` 目录和数据库 `public.seasons` 的一行**。

测试赛季开箱即可报名（报名窗口不限时间），数据与正式赛季完全隔离；控制台「赛季」页签可以一键清空它，
正式赛季永远不会出现清空按钮。

## 命令

改完 `data/` 之后必须跑生成器，否则 CI 会红（CI 按 `data/seasons.json` 里的届次逐个跑）：

```bash
python tools/build_derived.py --season 2027   # 赛果 + 赛程 → standings.json / draws.json
python tools/build_derived.py --season 2027 --check
python tools/sync_content.py                  # data/news/{id}/ → index.json / search.json
python tools/sync_content.py --check
python tools/validate.py --season 2027        # 数据完整性（引用、比分自洽、报名唯一性、页面与届次清单）
python tools/generate_meta.py                 # sitemap.xml / feed.xml
python tools/generate_meta.py --check
```

不带 `--season` 时默认 2027。

比赛日录入一场：

```bash
python tools/record_result.py m017 任峻贤 3-1 --games 11-7,9-11,11-6,11-8
```

报名名单从线上导出（需要本机 `.env` 里的 service_role key）：

```bash
python tools/export_entries.py --season 2027
```

详细操作见 `docs/tech/content.md`；机器人契约见 `docs/bot-spec.md`；
对阵表核心库的同步约定见 `docs/tech/draws-sync.md`。

## 目录

```
data/seasons.json  届次清单（前端切换用）
data/<赛季>/       赛事数据（tournament/schedule/results/entrants/committee）+ 生成物
data/news/         资讯：一条一个目录，{id}.json 是真源（全站共用，不按届次切）
js/                common（UI/取数/赛季）· tournament（渲染）· auth/enroll（账号报名）· admin（控制台）· draws-*
tools/             生成器、校验器、录入工具（不入部署产物）
supabase/          schema.sql：表、RLS、报名组队与组委会函数的 security definer 实现
docs/              机器人规格与操作手册
```

## 部署

`deploy.yml` 在 push 到 `main` 时把仓库打包上传到 GitHub Pages（排除 `tools/`、`supabase/`、`docs/`）。
首次启用需要在仓库 Settings → Pages 里把 Source 选为 **GitHub Actions**。

## 账号服务

`js/site-config.js` 里填 `SUPABASE_URL` 与 `SUPABASE_ANON_KEY` 后登录/报名生效；
留空时站点进入只读模式——报名页提示通过 QQ 群找组委会代报，其余页面完全不受影响。
`supabase/schema.sql` 在 Supabase 的 SQL Editor 里整段执行一次即可建表、策略与函数。

**逐步操作见 [`docs/tech/supabase-setup.md`](docs/tech/supabase-setup.md)。**
其中「关掉 Confirm email」是必做项——本项目用「用户名 → 合成邮箱」登录，那个地址收不到确认信。

常用运维 SQL（设管理员、切一人一号模式、建/封存赛季、更正报名）在 `supabase/admin-queries.sql`。

### 组委会控制台

管理员账号登录后，导航与页脚会出现「组委会控制台」（`admin.html`）。
左栏是固定的「当前届次 + 分区导航」，右栏只放当前分区的内容；手机上左栏折叠成顶部横向标签条。六个分区：

| 分区 | 能做什么 |
|---|---|
| 概览 | 本届关键数字、系统自动挑出的待处理清单（队伍人数不足 / 同名同班 / 队伍被解散后留下的报名）、报名开关与封存的一键操作 |
| 报名名单 | 代报（没账号也能录）、按项目 / 来源 / 关键字筛选、就地更正、移除 / 恢复、导出 CSV |
| 队伍 | 复制邀请码、改名、锁定 / 解锁、解散 |
| 账号与权限 | 授予 / 撤销管理员、改显示名、重置密码、强制下线、处理找回密码申请、切换对外版 / 内测版校验强度 |
| 赛季 | 新建 / 修改届次、开关报名、封存只读、切换当前赛季、清空测试赛季 |
| 连接自检 | 线上库是否已升到这一版（赛季表 / 届次字段 / 账号服务），缺什么就告诉组委会怎么补 |

页面自身只是入口，**真正的权限闸门是数据库里的 `profiles.is_admin`**：每个 `committee_*` / `admin_*` 函数都会先判 `is_admin()`。

> **改过 `supabase/schema.sql` 之后一定要在 Supabase SQL Editor 里重跑一次。**
> 赛季化那一版给库加了 `public.seasons` 表、`entries`/`teams` 的 `season` 列，以及带 `p_season`
> 的函数签名。线上库如果还停在旧版，前端带赛季的调用会被 PostgREST 拒成
> `PGRST202 Could not find the function ...`——报名页只会显示「操作没有成功」，谁都看不出是哪一步错了。
> 现在前端会先探测库的能力：只有主届退回旧签名继续可用，测试赛季 / 往届会明确提示「还没开通」，
> 控制台「连接自检」也会把缺的那几项直接列出来。

### 校验数据库脚本

改过 `supabase/*.sql` 之后，用真实 Postgres（PGlite / WASM，无需装数据库）跑一遍：

```bash
npm install                 # 只装 @electric-sql/pglite（本地用，不入部署产物）
node tools/test_schema.mjs          # 建表 + 报名/组队/代报/跨赛季/赛季管理/提权 共 68 项
node tools/test_admin_queries.mjs   # admin-queries.sql 里每条语句可执行
```

`test_schema.mjs` 会在沙盒里重建 `auth.users`/`auth.uid`/RLS 角色，原样执行 `schema.sql`，
然后模拟多人并发报名、组队满员、非队长移除、普通账号提权、跨赛季隔离、封存只读等场景。

线上建完库之后，可以粘 `supabase/verify.sql` 自检（50 项：表 / 函数 / 策略 / 开关 / 权限）。
