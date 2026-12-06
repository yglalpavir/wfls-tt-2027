# 赛事数据与内容操作手册

本页面向组委会：赛季怎么开、比赛日怎么录成绩、怎么改赛程、怎么发通知、报名怎么导出。

## 1. 数据文件一览

每个赛季的数据都在 `data/<赛季>/` 下（`2027` = 当前届、`2026` = 归档、`test` = 联调用测试赛季）：

| 文件 | 谁改 | 说明 |
|---|---|---|
| `data/seasons.json` | 手工 | 前端届次切换的清单；**加一届要同时加数据库 `public.seasons` 的一行** |
| `data/<赛季>/tournament.json` | 手工 | 赛事名、起止日期、场地、局制、每队人数、出线名额、报名窗口、首页取数窗口 |
| `data/<赛季>/entrants.json` | 导出 | 报名名单快照；`exportedAt` 是快照日期，页面上会显示 |
| `data/<赛季>/schedule.json` | 手工 / 脚本 | 比赛日与全部场次；淘汰赛用占位文本（`A组第1`）等小组赛结束再替换 |
| `data/<赛季>/results.json` | `record_result.py` | 赛果；**不要手写**，用工具录入 |
| `data/<赛季>/standings.json` | 生成 | 小组/团体积分表 |
| `data/<赛季>/draws.json` | 生成 | 淘汰赛对阵图（v3） |
| `data/<赛季>/committee.json` | 手工 | 组委会与裁判组名单 |
| `data/news/{id}/{id}.json` | 手工 | 资讯正文（Markdown）；**资讯全站共用，不按赛季切分** |
| `data/news/index.json`、`search.json` | 生成 | 资讯索引 |

**生成物不得手改**：`standings.json` / `draws.json` / `news/index.json` / `news/search.json`。CI 会比对，改了会被拦下。

## 2. 赛季：开一届、切一届、封存一届

### 测试赛季（联调用）

仓库里已经有一个 `test` 赛季：报名窗口写着「不限时间」，`tournament.json` 带 `"test": true`，
所以报名页永远可以提交，方便一遍遍走流程。访问 `?season=test` 或点页脚的「测试赛季」就能进去。

清空测试赛季的数据有两种方式：

- **控制台**：`/admin.html` → 赛季 → 「清空数据」（只对测试赛季出现这个按钮）
- **SQL**：`supabase/admin-queries.sql` 里的「清空测试赛季」

正式赛季（`2027` / `2026`）永远不会出现清空按钮，数据库函数也会用 `not_test_season` 拒绝。

### 新增一届

1. 复制一份 `data/2027/` 改名成新届次（如 `2028`），把报名窗口、日期改掉。
2. 在 `data/seasons.json` 的 `seasons` 里加一条。
3. 在数据库里执行一次 `admin_upsert_season`（或去控制台的「赛季」页签里填表）。

三处都齐了 CI 才认：`validate.py` 会检查 `data/seasons.json` 与 `data/*/` 目录是否一一对应，
少一处就报「CI 不会检查它们」。

### 封存一届

往届的名单是归档快照，封存之后**只读**：报名、撤回、改名、代报全部被数据库拒绝（`season_closed`），
前台仍然能正常浏览。控制台「赛季」页签里点「封存」即可，也可用 SQL：

```sql
update public.seasons set is_archived = true, is_open = false where id = '2026';
```

## 3. 比赛日：录一场成绩

```bash
python tools/record_result.py m017 任峻贤 3-1 --games 11-7,9-11,11-6,11-8
python tools/record_result.py m017 任峻贤 3-1 --games 11-7,9-11,11-6,11-8 --season 2026
```

- 第一个参数是赛程里的场次号（`schedule.json` 的 `id`）。
- 第二个参数是胜者：单打填姓名，团体填队名。
- 第三个参数是总局分，胜者视角。
- `--games` 是逐局比分（胜者视角），必须与总局分一致，否则拒绝写入。
- 弃权场次加 `--walkover`，不要写 `--games`。
- `--season` 指定届次，默认 2027。

工具会自动：

1. 追加到该赛季的 `results.json`（按日期、场次排序）
2. 运行 `build_derived.py --season <届次>` 重建积分表与晋级图
3. 运行 `validate.py --season <届次>` 校验；任一步失败自动回滚

录入完成后提交仓库，线上会在 Pages 重建后更新（约 1–2 分钟）。

## 4. 小组赛结束：把占位对阵换成真实姓名

```bash
# 编辑 data/2027/schedule.json，把 m033 的 competitors 从 ["A组第1","B组第2"] 改成 ["任峻贤","付大卫"]
# 然后重建 + 校验
python tools/build_derived.py
python tools/validate.py
```

同时把对应资讯的正文更新为真实晋级名单，再跑：

```bash
python tools/sync_content.py
python tools/generate_meta.py
```

## 5. 改赛程（时间 / 球台 / 顺延）

直接改 `data/<赛季>/schedule.json` 里对应场次的 `startTime` / `table` / `date`，然后：

```bash
python tools/build_derived.py && python tools/validate.py && python tools/generate_meta.py
```

改完请务必发一条 `change` 标签的资讯（见 §6），否则选手不知道。

## 6. 发一条资讯

1. 新建目录 `data/news/n5/`，在里面放 `n5.json`：

```json
{
  "id": "n5",
  "date": "2027-03-09",
  "title": "3 月 9 日团体赛顺延 30 分钟",
  "excerpt": "因高三年级临时集会，3 月 9 日全部场次顺延 30 分钟开始。",
  "tag": "change",
  "visible": true,
  "content": "## 调整说明\n\n3 月 9 日…（Markdown）",
  "media": []
}
```

2. `tag` 只能用 `notice` / `change` / `report` / `result` / `schedule`。
3. 正文可以用 `{{media:1}}` 在指定位置插入 `media` 数组里的第 1 个附件。
4. 跑生成器：

```bash
python tools/sync_content.py
python tools/generate_meta.py
```

## 7. 报名名单导出

线上报名写入 Supabase；导出到 `data/<赛季>/entrants.json` 的脚本需要本机 `service_role` key（**绝不入库**）：

```bash
# 在本机 .env 里放 SUPABASE_URL 与 SUPABASE_SERVICE_ROLE_KEY
python tools/export_entries.py --season 2027
python tools/export_entries.py --season test
```

只导出所选赛季的报名（`entries.season` 决定归属），导错届不会串数据。
导出后页面顶部会显示「名单快照：<日期>」，赛事对阵仍使用仓库内的数据文件。

## 8. 提问与自检

```bash
# 单个赛季
python tools/build_derived.py --season 2027 --check   # 派生文件有没有漂移
python tools/validate.py --season 2027                # 数据完整性

# 全站生成物
python tools/sync_content.py --check    # 资讯索引有没有漂移
python tools/generate_meta.py --check   # sitemap / feed 是否最新
```

CI 会按 `data/seasons.json` 里的届次逐个跑上面两条，四类检查全绿再提交。
