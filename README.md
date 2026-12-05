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
| `admin.html` | 组委会控制台（`noindex`，不在导航与 sitemap 里） |
| `404.html` | 404 |

## 命令

改完 `data/` 之后必须跑生成器，否则 CI 会红：

```bash
python tools/build_derived.py       # 赛果 + 赛程 → standings.json / draws.json
python tools/build_derived.py --check
python tools/sync_content.py        # data/news/{id}/ → index.json / search.json
python tools/sync_content.py --check
python tools/validate.py            # 数据完整性（引用、比分自洽、报名唯一性、页面清单）
python tools/generate_meta.py       # sitemap.xml / feed.xml
python tools/generate_meta.py --check
```

比赛日录入一场：

```bash
python tools/record_result.py m017 任峻贤 3-1 --games 11-7,9-11,11-6,11-8
```

报名名单从线上导出（需要本机 `.env` 里的 service_role key）：

```bash
python tools/export_entries.py
```

详细操作见 `docs/tech/content.md`；机器人契约见 `docs/bot-spec.md`；
对阵表核心库的同步约定见 `docs/tech/draws-sync.md`。

## 目录

```
data/            赛事数据（schedule/results/entrants/committee/tournament）+ 生成物
data/news/       资讯：一条一个目录，{id}.json 是真源
js/              common（UI/取数）· tournament（渲染）· auth/enroll（账号报名）· draws-*
tools/           生成器、校验器、录入工具（不入部署产物）
supabase/        schema.sql：表、RLS、报名与组队的 security definer 函数
docs/            机器人规格与操作手册
```

## 部署

`deploy.yml` 在 push 到 `main` 时把仓库打包上传到 GitHub Pages（排除 `tools/`、`supabase/`、`docs/`）。
首次启用需要在仓库 Settings → Pages 里把 Source 选为 **GitHub Actions**。

## 账号服务

`js/site-config.js` 里填 `SUPABASE_URL` 与 `SUPABASE_ANON_KEY` 后登录/报名生效；
留空时站点进入只读模式——报名页提示通过 QQ 群找组委会代报，其余页面完全不受影响。
`supabase/schema.sql` 在 Supabase 的 SQL Editor 里整段执行一次即可建表、策略与函数。
