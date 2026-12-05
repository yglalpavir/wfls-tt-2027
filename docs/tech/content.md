# 赛事数据与内容操作手册

本页面向组委会：比赛日怎么录成绩、怎么改赛程、怎么发通知、报名怎么导出。

## 1. 数据文件一览

| 文件 | 谁改 | 说明 |
|---|---|---|
| `data/tournament.json` | 手工 | 赛事名、起止日期、场地、局制、每队人数、出线名额、报名窗口、首页取数窗口 |
| `data/entrants.json` | 导出 | 报名名单快照；`exportedAt` 是快照日期，页面上会显示 |
| `data/schedule.json` | 手工 / 脚本 | 比赛日与全部场次；淘汰赛用占位文本（`A组第1`）等小组赛结束再替换 |
| `data/results.json` | `record_result.py` | 赛果；**不要手写**，用工具录入 |
| `data/standings.json` | 生成 | 小组/团体积分表 |
| `data/draws.json` | 生成 | 淘汰赛对阵图（v3） |
| `data/committee.json` | 手工 | 组委会与裁判组名单 |
| `data/news/{id}/{id}.json` | 手工 | 资讯正文（Markdown） |
| `data/news/index.json`、`search.json` | 生成 | 资讯索引 |

**生成物不得手改**：`standings.json` / `draws.json` / `news/index.json` / `news/search.json`。CI 会比对，改了会被拦下。

## 2. 比赛日：录一场成绩

```bash
python tools/record_result.py m017 任峻贤 3-1 --games 11-7,9-11,11-6,11-8
```

- 第一个参数是赛程里的场次号（`schedule.json` 的 `id`）。
- 第二个参数是胜者：单打填姓名，团体填队名。
- 第三个参数是总局分，胜者视角。
- `--games` 是逐局比分（胜者视角），必须与总局分一致，否则拒绝写入。
- 弃权场次加 `--walkover`，不要写 `--games`。

工具会自动：

1. 追加到 `results.json`（按日期、场次排序）
2. 运行 `build_derived.py` 重建积分表与晋级图
3. 运行 `validate.py` 校验；任一步失败自动回滚

录入完成后提交仓库，线上会在 Pages 重建后更新（约 1–2 分钟）。

## 3. 小组赛结束：把占位对阵换成真实姓名

```bash
# 编辑 data/schedule.json，把 m033 的 competitors 从 ["A组第1","B组第2"] 改成 ["任峻贤","付大卫"]
# 然后重建 + 校验
python tools/build_derived.py
python tools/validate.py
```

同时把 `data/news/n4/n4.json` 的正文更新为真实晋级名单，再跑：

```bash
python tools/sync_content.py
python tools/generate_meta.py
```

## 4. 改赛程（时间 / 球台 / 顺延）

直接改 `data/schedule.json` 里对应场次的 `startTime` / `table` / `date`，然后：

```bash
python tools/build_derived.py && python tools/validate.py && python tools/generate_meta.py
```

改完请务必发一条 `change` 标签的资讯（见 §5），否则选手不知道。

## 5. 发一条资讯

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

## 6. 报名名单导出

线上报名写入 Supabase；导出到 `data/entrants.json` 的脚本需要本机 `service_role` key（**绝不入库**）：

```bash
# 在本机 .env 里放 SUPABASE_URL 与 SUPABASE_SERVICE_ROLE_KEY
python tools/export_entries.py
```

导出后页面顶部会显示「名单快照：<日期>」，赛事对阵仍使用仓库内的数据文件。

## 7. 提问与自检

```bash
python tools/build_derived.py --check   # 派生文件有没有漂移
python tools/sync_content.py --check    # 资讯索引有没有漂移
python tools/validate.py                # 数据完整性
python tools/generate_meta.py --check   # sitemap / feed 是否最新
```

四条全绿再提交，CI 才不会红。
