# AGENTS.md — WFLS TT 2027 校锦标赛官网

纯静态站（HTML / CSS / JS，无构建、无测试框架），部署在 GitHub Pages。
本仓库是 `wfls-tt-club` 的**赛事专用派生站**：设计系统与对阵表查看器来自主站，但**不**包含社团积分引擎。

## 关键命令

改完 `data/{news}/` 或赛果后必须重跑生成器（CI 会比对生成物）：

```bash
python tools/build_derived.py          # data/<赛季>/results.json + schedule.json → standings.json / draws.json
python tools/sync_content.py           # data/news/{id}/{id}.json → index.json / search.json
python tools/generate_meta.py          # sitemap.xml / feed.xml
```

校验（CI 门禁，四条都要绿；前两条要按 `data/seasons.json` 里的每个届次各跑一遍）：

```bash
python tools/build_derived.py --check
python tools/sync_content.py --check
python tools/validate.py
python tools/generate_meta.py --check
```

比赛日录入：

```bash
python tools/record_result.py <场次号> <胜者> <比分> --games 11-7,9-11,11-6
python tools/record_result.py <场次号> <胜者> 3-0 --walkover    # 弃权
python tools/record_result.py <场次号> <胜者> 3-0 --season 2026  # 指定届次
```

## 数据流

- `data/seasons.json` — 前端届次清单（`id` / `label` / `badge` / `state`）。**新增一届要同时改这里、`data/<id>/` 目录、数据库 `public.seasons`**；`validate.py` 会比对前两者，少一处就 FAIL
- `data/<赛季>/tournament.json` — 赛事配置单一真源（日期、场地、局制、每队人数、出线名额、报名窗口、首页取数窗口 `ui.*`）。`test: true` 表示测试赛季，`editionLabel` / `heroTitle` 用来覆盖首页标题
- `data/<赛季>/schedule.json` — 全部场次；淘汰赛阶段用占位文本（`A组第1` / `半决赛第1场胜者`），小组赛结束由组委会换成真实姓名
- `data/<赛季>/results.json` — 赛果；**只用 `record_result.py` 写入**，它会在写入后重建派生数据并回滚失败的写入
- `data/<赛季>/standings.json` / `draws.json` — **生成物，禁止手改**（CI 用 `--check` 比对）
- `data/<赛季>/entrants.json` — 报名名单快照；线上报名在 Supabase，由 `tools/export_entries.py --season <届次>` 导出（需本机 `.env` 的 service_role key，绝不入库）
- `data/news/{id}/{id}.json` — 资讯真源（全站共用，不按赛季切）；`index.json` / `search.json` 是生成物

## 架构要点

- **无构建**：所有 JS 通过 `<script>` 加载，模块是全局作用域，不是 ES module
- **共享导航/页脚/二维码模态**：`js/shared-partials.js`（`data-partial="nav|footer|qr-modal"`），改模板只改这里，不要逐页改 markup
- **渲染层**：`js/tournament.js` 按容器上的 `data-tt="模块名"` 自动挂载（`results` / `upcoming` / `news` / `stage` / `standings` / `draw` / `schedule` / `results-full` / `entrants` / `teams` / `committee` / `hero`）。新增区块 = 加一个 `data-tt` + 一个渲染函数
- **前端不重算**：积分表与晋级图全部读 `standings.json` / `draws.json`，排序与晋级规则只在 `tools/build_derived.py` 里实现一次
- **对阵表查看器**：`js/draws-core.js` + `js/draws-viewer.js` 从主站整文件拷贝，同步约定见 `docs/tech/draws-sync.md`。容器必须有确定高度（`tournament.css` 的 `.tt-draw-box`），否则视口 `calc(100% - 56px)` 会塌
- **账号**：`js/auth.js` 封装 Supabase Auth（用户名映射为 `<username>@players.wfls-tt-2027.invalid`）；未配置 `SUPABASE_URL` / `SUPABASE_ANON_KEY` 时整站降级为只读，报名页提示走 QQ 群代报。写库一律走 `seasonRpc()`，它会自动补上 `p_season`
- **权限**：所有写操作走 `supabase/schema.sql` 里的 `security definer` 函数，前端只持 anon key，表只开放 `select`。普通报名用 `enroll_singles` / `create_team` / `join_team` / `complete_team_entry` / `leave_team` / `remove_member` / `withdraw_singles`，账号自助用 `update_my_display_name`；组委会用 `committee_*` 与 `admin_*`（两者都先判 `is_admin()`）。
  `create_team` 建队时**同时写入队长本人的团体报名**（`event='team'`），否则队长会被当成还没报名；改它要连带 `complete_team_entry` 的重复身份校验一起看
- **赛季隔离**：`entries` / `teams` 都有 `season` 列，函数默认取 `norm_season(p_season)` → `active_season()`。任何新加的写函数都必须带赛季参数并调 `season_is_open` / `season_is_locked`，否则会跨届串数据
- **控制台**：`admin.html` + `js/admin.js`，六个分区（概览 / 报名名单 / 队伍 / 账号与权限 / 赛季 / 连接自检）。
  左栏是固定的「当前届次 + 分区导航」（sticky），右栏只放当前分区内容；≤900px 左栏折叠成顶部横向标签条。
  导航与页脚里的入口是 `<a data-admin-only hidden>`，只有 `setNavAccount()` 判定 `isAdmin` 才放出来；
  页面自身仍要过 `am_i_admin` 探测，真正的闸门在数据库

## 文案规则

访客可见的每一个字都要读起来像给选手看的，不能像给开发者看的：

- 不出现文件名、脚本名、`data/xxx.json`、部署 / git / CI、`run …` 之类字样
- 不把原始数据键（`winner` / `score` / `event`）直接当标签；一律先过 `ttEventLabel()` / `ttNewsTagName()` 等映射
- 数据源取不到时**整块安静隐藏**，不显示技术错误；「找组委会代报」是业务动作，不是报错兜底
- 维护页（`admin.html`）可以写具体操作，但必须 `noindex` 且不进导航 / 页脚 / sitemap

## 账号（Supabase）

- `supabase/schema.sql` 是唯一建表入口；改完**必须**用真实 Postgres 验一遍（五个脚本都要绿）：
  `node tools/test_schema.mjs`（68 项，含 RLS、跨赛季隔离、赛季管理与提权攻击）、`node tools/test_admin_queries.mjs`、
  `node tools/test_bootstrap.mjs`（首次接入：种子届次 + 第一个管理员）、
  `node tools/test_season_switch.mjs`（控制台对 test 这类非纯数字 id 开关报名 / 封存）、
  `node tools/test_verify_sql.mjs`（verify.sql 在空库上必须返回 MISSING 而不是报错）；
  `supabase/verify.sql` 也要能全绿（表 / 函数 / 策略 / 权限四类）
- **`verify.sql` 里不能直接子查询业务表**：PostgreSQL 在解析阶段就要求引用的表存在，
  `case when to_regclass(...) is null then 'MISSING' else (select … from public.config) end` 保护不了子查询，
  表不在时整条语句直接报错，一行都看不到。它在 `pg_temp` 里用 `cfg_value()` / `safe_exists()` 两个动态 SQL 助手绕过。
- `supabase/bootstrap.sql` 是给组委会看的「三段式」操作单（建表 → 设管理员 → 自检），
  只放可照抄的语句与解释，不放业务逻辑；改它要同步跑 `test_verify_sql.mjs`
- **脚本自带表级授权，不要依赖 Supabase 建项目时的「Expose new tables to the Data API」开关**：
  那项关着时新表不会授权给 anon/authenticated，报名表会 `permission denied`。
  脚本只 `grant select`，并 `revoke` 所有写权限——写操作只能走 `security definer` 函数。
  测试台故意**不**模拟自动授权，就是为了保证这个不变量
- 所有写操作走 `security definer` 函数；表只开放 `select`（撤回是软删除 `status='withdrawn'`，不留 delete 策略）
- `public.seasons` 是报名开关的真源：`is_open` 控制能不能报、`is_archived` 封存后整届只读、`is_test` 才允许清空。
  清空只对测试赛季开放（`admin_clear_season` 会返回 `not_test_season`）
- `admin_list_users` / `admin_list_seasons` / `admin_set_admin` / `admin_upsert_season` / `admin_set_active_season` /
  `admin_set_account_mode` / `admin_clear_season` / `admin_list_reset_requests` / `admin_reset_password` /
  `admin_resolve_reset_request` / `admin_sign_out_user` 全部先判 `is_admin()`；`admin_set_admin` 额外拒绝「撤销自己」，
  避免把最后一位管理员锁在门外
- **`profiles` 只授予 `display_name` 列级更新**，且触发器 `guard_profile_columns` 拦 `is_admin` 变更。
  只靠 `using (auth.uid() = id)` 的 RLS 策略挡不住提权——UPDATE 策略的 USING 兼作 WITH CHECK，
  而 `id` 不变，等于允许改自己那行的任意列
- 触发器按「请求里有没有 `request.jwt.claim.sub`」区分 API 与 SQL Editor；
  若改成只认 `service_role`，SQL Editor 里提升管理员会被自己挡住，永远建不出管理员
- 邀请码用 `gen_random_uuid()`，**不要**用 pgcrypto 的 `gen_random_bytes()`——
  在 `set search_path = public` 的函数里解析不到，会让建队直接报错
- 项目必须关掉 **Confirm email**：用户名映射成 `@players.wfls-tt-2027.invalid` 合成邮箱，收不到信

## 生成物的坑

1. `standings.json` / `draws.json` / `news/index.json` / `news/search.json` 全是生成物，手改会被 `--check` 拦下
2. `sitemap.xml` 的 `lastmod` 只取 HEAD 提交日期与内容里最新 `date`，**不能用 `date.today()`**——它是提交进仓库的文件，用今天做种子会让 gate 每天变红。改了内容要先提交、再生成
3. `.gitattributes` 强制 LF：Python 生成器在 Windows 写 `\r\n` 会让 Linux CI 的 `--check` 误报漂移
4. 结果必须自洽：`score` 与 `games` 的胜负局数一致、加分后相差 2 分、弃权场次不带 `games`
5. 淘汰赛结果落库前，先把 `schedule.json` 里那场对阵的占位文本替换成真实姓名，否则 `validate.py` 会拦
6. 团体报名名单在报名截止前允许少于 3 人（发出 WARN 而非 FAIL），满 4 人以上才是硬错误

## 不要做的事

- 在 `js/draws-core.js` / `js/draws-viewer.js` 里塞本站特有逻辑（改数据，不改库）
- 在页面里重算积分或晋级（只在 `tools/build_derived.py` 实现）
- 把 `service_role` key、`.env`、Supabase 密码写进任何入库文件
- 让 `admin.html` 出现在导航、页脚或 sitemap（唯一例外：带 `data-admin-only hidden` 的入口，只有管理员在运行期能看到）
- 用 `innerHTML` 拼接未转义的姓名（一律走 `escapeHtml()`）
- 往 `data/` 根目录塞赛季数据（会同时被 `seasons.json` 校验和 CI 漏掉）；`data/news/` 与 `data/seasons.json` 是仅有的两个非赛季目录/文件

## 赛季（届次）与手机端

- 数据按赛季分目录：`data/2027/`（当前）、`data/2026/`（归档）、`data/test/`（联调用测试赛季）。
  **工具必须带 `--season`**：`python tools/build_derived.py --season 2026`。
  默认赛季是 2027，常规命令不带参数即可；CI 按 `data/seasons.json` 里的届次逐个跑。
- 前端按 `?season=` 或 localStorage 选择赛季（`ttCurrentSeason()`），`loadDataFile()` 自动拼赛季路径；
  `data/news/` 是全站共用，**不**按赛季切分。届次清单由 `ttSeasons()` 读 `data/seasons.json`，
  取不到就退回内置的 2027 / 2026，页面照常可用。
- **届次切换有三个入口，共用一套渲染**（`js/common.js` 的 `ttSeasonButtonHtml()` / `ttBindSeasonButtons()` /
  `initSeasonBar()`）：顶栏下拉（桌面常驻）、抽屉导航（手机）、页脚上方胶囊条；报名页另有一份就地切换
  （`js/enroll.js` 的 `seasonSwitcherHtml()`）。不要再给某处单独写一份届次按钮。
- 赛季 id 会拼进 URL 与数据库参数，一律先过 `ttIsSeasonId()`（字母数字 + `_-`，2–16 位）白名单。
- `tournament.json` 的 `archive: true` 会切换首页文案（战报 / 晋级树 / 赛程回顾）并放宽部分校验；
  `test: true` 表示测试赛季（报名窗口不受「截止日早于开赛日」约束、首页标题用 `heroTitle` 覆盖）。
- **测试赛季**：`data/test/` 开箱即可报名（`enroll.close` 写到 2099 年）。数据库侧对应的 `public.seasons`
  行才是报名开关的真源，控制台「赛季」页签可以开关报名、封存、以及一键清空（只对测试赛季出现清空按钮）。
- 手机端为主力：`mobile.css` 在 ≤768px 生效——底部标签栏（`.mtab-bar`，含站内搜索）、压缩后的 hero、
  表格卡片化、控件 ≥44px。桌面端不受影响。
- **`style.css` 是首轮从主站裁剪而来，曾漏掉 `.modal-overlay` 等规则**（导致二维码模态框常驻显示）。
  改完页面先跑 `node tools/_mcheck.cjs`（手机端）与 `node tools/_audit.js`（桌面端），两者都通过再提交；
  控制台另有本地冒烟脚本（需先起静态服务器）：`node .preview/admin-e2e.cjs`。