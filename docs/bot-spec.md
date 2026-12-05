# WFLS-tt-2027 机器人助手 · 规格与数据契约

本文档面向 QQ 群机器人（`WFLS-tt-2027 机器人助手`）的实现者。机器人 **只读** 本仓库部署后的公开 JSON，不写任何数据，也不需要站点提供私有接口。

站点地址：`https://yglalpavir.github.io/wfls-tt-2027/`
数据根：`https://yglalpavir.github.io/wfls-tt-2027/data/`

---

## 1. 定位

比赛信息的主要发布渠道是 **QQ 群 + 群动态**。机器人负责把站内数据（赛程、赛果、资讯）主动推给关注者，并在无法回答时转人工。站内页面与机器人展示同一份数据，不各自维护。

## 2. 添加后的引导三问

好友通过后立即发送（可一次发完，也可逐条）：

1. **「您的官网注册名：______」**
   - 填「无」表示纯球迷；后续可以随时修改。
   - 用于把机器人这边的关注对象与官网账号对上，**不要求真的有官网账号**。
2. **「您希望我自动推送比赛提醒的频率是：______」**
   - `A` 每次比赛前
   - `B` 每周日
   - `C` 不推送
   - 纯球迷填 `C`。选择 `C` 之后同样可以随时改成 `A` / `B`；不推送不得作为退群或刷屏的理由，机器人也不会因此反复追问。
3. **「您是否有所关注的几名球员（填真名）。若有，我将重点推送。」**
   - 可填 0–5 个真名，用「、」或逗号分隔。
   - 命中的比赛会在推送里置顶，并在文案前加「⭐」。

三个问题都可以用「修改引导」重新回答；答案存机器人侧，不写回站点。

## 3. 推送节奏

| 频率 | 触发时机 | 内容 |
|---|---|---|
| `A 每次比赛前` | 每个比赛日**第一场开始前 60 分钟**，以及该日每场比赛前 15 分钟（同一日合并成一条，避免刷屏） | 当日全部场次（时间、球台、项目、对阵），关注的球员场次置顶 |
| `B 每周日` | 每 **周日 20:00** | 本周（周一至周日）赛果摘要 + 下周赛程预告 + 本周新资讯标题 |
| `C 不推送` | — | 只在被 @ 或私聊时回复 |
| 每日战报（所有关注者） | 每个比赛日**当天全部场次结束后**（或固定 21:30） | 当日战报：各场比分、晋级变化、次日赛程 |

每日战报同时发到 **社群** 与 **群动态**，文案模板见 §5。

## 4. 数据契约（只读）

### 4.1 端点

| 文件 | 用途 | 关键字段 |
|---|---|---|
| `data/tournament.json` | 赛事元信息、取数窗口 | `name` `startDate` `endDate` `venue` `enroll.open` `enroll.close` `format.matchFormat` `ui.*` |
| `data/schedule.json` | 全部场次 | `days[]`、`matches[]`：`id` `event` `date` `startTime` `table` `stage` `roundLabel` `competitors[]` `status` `pending` `origin[]` `from[]` |
| `data/results.json` | 全部赛果 | `results[]`：`scheduleId` `date` `event` `winner` `loser` `score` `games[]` `walkover` `note` |
| `data/standings.json` | 小组/团体积分表（生成物） | `groups[]`：`name` `advance` `complete` `rows[]`（`name` `played` `won` `lost` `gamesWon` `gamesLost` `pointsWon` `pointsLost` `rank` `qualified`）；`team.rows[]` 同构 |
| `data/draws.json` | 淘汰赛对阵（生成物，v3） | `id` `title` `cards[]`（`id` `player1.name` `player2.name` `score` `games[]` `winner`） `connections[]` |
| `data/entrants.json` | 报名名单快照 | `exportedAt`、`entries[]`：`realName` `grade` `className` `event` `teamName` `seed` |
| `data/committee.json` | 组委会与裁判组 | `committee[]` `umpires[]` |
| `data/news/index.json` | 资讯索引 | `id` `date` `title` `excerpt` `tag` `visible` |
| `data/news/{id}/{id}.json` | 单条资讯正文 | `content`（Markdown） |

### 4.2 约定

- **只追加、不改形状**：站点新增字段只会追加，不会重命名或删除现有字段；机器人不要依赖字段顺序。
- 日期一律 `YYYY-MM-DD`，时间一律 `HH:MM`（本地时间，无时区后缀）。
- `event` 取值只有 `singles` / `team`；`stage` 只有 `group` / `ko`。
- `competitors` 恒为两个字符串；对阵未定时是占位文本（如 `A组第1`、`半决赛第1场胜者`），此时 `pending: true`。**不要**把占位文本当成姓名推送。
- `score` 形如 `3-1`（胜者视角）；弃权场次带 `walkover: true` 且 `games` 为空。
- `standings.json` / `draws.json` 是生成物：同一场比赛的结果变化会在数分钟内反映到这两个文件，但不保证与 `results.json` 同一秒更新。

### 4.3 轮询建议

| 数据 | 频率 |
|---|---|
| `results.json` | 比赛日每 5 分钟；非比赛日每小时 |
| `schedule.json` / `news/index.json` | 每小时 |
| `standings.json` / `draws.json` | 比赛日每 10 分钟 |

用 `ETag` / `If-None-Match` 或对比内容哈希，避免无变化时重复处理。

## 5. 文案模板

**赛前提醒（A）**

```
【第 {day} 比赛日 · {date} {weekday}】
{time} {table} {event} · {roundLabel}
{playerA} vs {playerB}
...
完整赛程：https://yglalpavir.github.io/wfls-tt-2027/schedule.html
```

**周日汇总（B）**

```
【本周赛果】共 {n} 场
{winner} {score} {loser} ...
【下周安排】
{第 n 比赛日 · 日期}：{场次数} 场
详情：https://yglalpavir.github.io/wfls-tt-2027/
```

**每日战报**

```
【{第 n} 比赛日战报 · {date}】
{项目} {winner} {score} {loser}
...
晋级：{哪位选手/队伍进入下一轮}
明日：{第 n+1 比赛日 · 日期}，共 {m} 场
详情：https://yglalpavir.github.io/wfls-tt-2027/results.html
```

## 6. 兜底与转人工

- 无法自主回答的咨询（**如比赛时间变更申请**）一律转管理层群，并在转出时附上原问题与提问人昵称。
- 机器人不承诺「申请已批准」：只回「已转给组委会，请等待答复」。
- 涉及个人隐私的请求（查某人报名信息、改别人名单）不回答，直接转人工。

## 7. 本期不包含

- QQ 协议端 / 部署（需要一台常开设备）
- 用机器人写数据（报名、改赛程）
- 与官网账号系统联动的鉴权

站内数据仍然是唯一真源：组委会用 `tools/record_result.py` 录入、提交仓库，站点与机器人各自读取同一份 JSON。
