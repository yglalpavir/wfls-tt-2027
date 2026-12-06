# Supabase 接入操作指南

**全程约 20 分钟**，都在浏览器里点，不需要装任何东西。
做完之后，报名 / 组队 / 代报才会真正生效；在此之前站点是「只读模式」——一切正常，只是报名页提示去找组委会。

> 站点：<https://yglalpavir.github.io/wfls-tt-2027/>
> 你只需要碰两样东西：`supabase/schema.sql`（复制粘贴一次）、`js/site-config.js`（填两个值）

**三步概览**（细节在下面）：

1. 建一个 Supabase 项目 → **关掉 Confirm email** → 在 SQL Editor 粘贴 `schema.sql`
2. 复制 Project URL + anon key → 填进 `js/site-config.js` → 推送
3. 注册一个账号 → 在 SQL Editor 里把自己设为管理员

---

## 第 0 步：先想清楚三件事（30 秒）

| 决定 | 在哪改 | 默认 |
|---|---|---|
| 报名要不要限制「一人一号」 | `account_mode` = `public` / `beta` | `public`（一人一号） |
| 谁有组委会权限 | 手动把自己设为管理员（第 6 步） | 无管理员 |
| 要不要留真实邮箱 | 注册页可选填 | 不填也能用 |

**「一人一号」的准确含义**（对应手稿的对外版/内测版）：

- `public`：同一「真名 + 年级 + 班级」在**同一项目**里只能有一条有效报名。同一个人换号再报，会被拒。
- `beta`：放开这条检查，方便内测时一人多号试流程。**正式报名前记得切回 `public`。**

---

## 第 1 步：建 Supabase 项目

打开 <https://supabase.com/dashboard>，用 GitHub 账号登录（免密）→ **New project**。

对着表单逐项填：

| 表单项 | 选什么 | 说明 |
|---|---|---|
| **Organization** | 保持默认（`wfls-tt-club FREE`） | 免费组织，够用 |
| **GitHub (optional)** | **不要点 Connect** | 那是「用 GitHub 仓库管 schema」的协作功能。我们的 schema 是手工粘进 SQL Editor 的，接了反而多一个可能覆盖你改动的来源 |
| **Project name** | `wfls-tt-2027` | |
| **Database password** | 点 **Generate a password**，**立刻存进密码管理器** | 这是**数据库超级密码**，不是学生登录用的密码；后面几乎用不到，但丢了很麻烦 |
| **Region** | **Asia-Pacific** → 有子选项就选 **Singapore** | 国内访问比 Americas 快明显；截图里默认勾的是 Americas（那只是 Supabase 的全局推荐，不是对你最优） |
| **Expose new tables in the public schema to the Data API** | **勾上**（更省事） | 见下方说明——不勾也能用 |
| **Enable RLS on new tables automatically** | **勾上** | 我们的脚本本来就会逐表 `enable row level security`，勾上是双保险 |

然后点 **Create new project**，等 1–2 分钟初始化。

> **关于那两个勾选框**：`schema.sql` 已经自己写了表级授权（只给 `select`）和 RLS，
> 所以**勾不勾都能正常工作**——这一点是用「不自动授权」的环境实测过的（26 项全过）。
> 勾上只是让默认行为和脚本一致，少一层困惑。
> 如果你习惯把这两个都关掉，也完全可以，脚本不依赖它们。

> Free 版：500 MB 数据库、5 万月活、**连续 7 天无请求会暂停**。
> 你的规模（几十人、几百行）完全够用。真被暂停，后台点一次 Restore 即可，数据不丢。

---

## 第 2 步：关掉「邮箱确认」（**必做，否则没人能登录**）

Supabase 默认开启 **Confirm email**：注册后必须点邮件里的链接才能登录。
但本项目用「用户名 → 合成邮箱」的方式登录（`xxx@players.wfls-tt-2027.invalid`），**这个地址收不到信**，
所以开着它 = 所有人注册完都登不进去。

1. 左侧栏 **Authentication** → **Sign In / Providers**（或旧版 **Providers**）
2. 找到 **Email**，把 **Confirm email** 关掉
3. **Save**

（`Authentication → Rate Limits` 里可以顺便把注册速率调低，防刷。）

---

## 第 3 步：执行建表脚本

1. 左侧栏 **SQL Editor** → **New query**。
2. 打开仓库里的 [`supabase/schema.sql`](../supabase/schema.sql)，**整段**复制粘贴进去。
3. 点 **Run**（或 `Ctrl+Enter`）。

应该看到 `Success. No rows returned`。

### 立刻自检（30 秒，强烈建议）

**New query** 里改粘 [`supabase/verify.sql`](../supabase/verify.sql) 的内容 → Run。

它返回一张 50 行的表，`状态` 列**全部是 `OK`** 才算建对了：

| 类别 | 检查什么 |
|---|---|
| 表 | `config` / `profiles` / `seasons` / `entries` / `teams` / `password_reset_requests` 都存在 |
| 函数 | 报名、组队、赛季、账号与找回密码相关函数（含注册触发器）都在 |
| 策略 | 6 条 RLS 策略都在 |
| 开关 | `account_mode = public`、`active_season` 已登记、六张表都已启用 RLS |
| 权限 | anon 能读报名表、**不能**写；authenticated 也只能走函数写，且改不了 `is_admin` |

出现 `MISSING` 说明 `schema.sql` 没粘全（最常见是只复制了一部分）；出现 `FAIL` 说明权限没按预期落下。
两种情况都把 `schema.sql` 重新整段跑一次即可——脚本里全是 `create or replace` / `if not exists`，重复执行是安全的。

这个脚本会创建：

| 对象 | 作用 |
|---|---|
| `config` | 键值配置，`account_mode` = 一人一号开关，`active_season` = 当前届次 |
| `profiles` | 账号资料（用户名、显示名、是否管理员） |
| `seasons` | 赛季（届次）开关：`is_open` 报名开放、`is_archived` 封存只读、`is_test` 允许清空 |
| `entries` | 报名记录（赛季、单打 / 团体，真名+年级+班级+所属队伍） |
| `teams` | 队伍（赛季、队名、队长、6 位邀请码） |
| `password_reset_requests` | 找回密码申请（联系方式、备注、处理状态；表本身不开放给前台） |
| 9 个报名 / 组队函数 | 报名、建队、入队、退队、移除成员、撤回、查权限 |
| 组委会与账号管理函数（`committee_*` / `admin_*`） | 代报、更正、恢复、队伍维护、账号授权、重置密码、强制下线、赛季管理 |
| RLS 策略 + 列级授权 | 表只开放 `select`，所有写操作必须走函数 |
| 注册触发器 | 新账号自动建 `profiles` 行 |

### 脚本里已经帮你堵掉的六个坑

写这份脚本时踩过、也已用真实 Postgres 验证修复，你不需要处理，但值得知道：

1. **建队会直接报错**：邀请码原来用 `gen_random_bytes()`（pgcrypto 的函数），在 `set search_path = public` 的函数里解析不到 → 一建队就 `function gen_random_bytes(integer) does not exist`。已改为内置的 `gen_random_uuid()`。
2. **任何登录用户都能把自己变成管理员**：`UPDATE` 的 RLS 策略 `using (auth.uid() = id)` 只限制「改自己那行」，`id` 不变就不会被拦，于是 `is_admin` 也能改。已用「列级授权只给 `display_name`」+ 触发器双保险封死。
3. **管理员永远建不出来**：第一版触发器把 SQL Editor 的提权也挡了。改成按「请求里有没有用户 JWT」判断：SQL Editor / service_role 放行，前端 API 必须现任管理员。
4. **重复报名提示错了原因**：先查同名同班再查本人已报名，返回的是 `duplicate_name`。已调换顺序。
5. **表读不出来**：原先依赖 Supabase 建项目时的「Expose new tables to the Data API」自动授权；那个开关关着时，报名表/队伍列表会 `permission denied`。已改为脚本内显式 `grant select`，并收回所有写权限（写入只能走函数）。
6. **上一届的数据会串到这一届**：`entries` / `teams` 现在都有 `season` 列，函数默认取 `config.active_season`，前端每次写库都带 `?season=` 对应的届次；建队、入队、代报都按届次隔离，邀请码也换届即失效。**老库升级不用重建**：`schema.sql` 里有 `add column if not exists`，重跑一次就补上赛季列（已有数据默认落到 `2027`）。

### ⚠ 接入了赛季之后，一定要重跑一次脚本

浏览器里点「提交单打报名 / 创建队伍」只看到一句 **「操作没有成功，请稍后再试。」**，最常见的原因不是选手填错，
而是**线上库还停在赛季化之前的那一版**。那一版：

| 缺的东西 | 后果 |
|---|---|
| `public.seasons` 表 | 报名开关、封存、测试赛季、切换当前赛季全部用不了 |
| `entries` / `teams` 的 `season` 列 | 所有届次共用一份名单，测试数据会混进正式名单 |
| 函数签名里的 `p_season` | 前端每次写库都会带赛季，PostgREST 直接回 `PGRST202 Could not find the function …` |

判断方法（两步都很快）：

1. 管理员登录 → 控制台 → **「连接自检」**。三项里只要有一项是红的，就是脚本没跟上。
2. Supabase **SQL Editor** → 把仓库里的 [`supabase/schema.sql`](../supabase/schema.sql) 整段粘进去 → **Run**。

脚本全是 `create or replace` / `add column if not exists` / `on conflict do nothing`，**重复执行不会清掉已有名单**。

> 现在前端会先探测库的能力，不会再把这件事变成一句玄学报错：
> 只有「正在进行的届次」会退回旧签名继续可用，测试赛季与往届会明确提示「这一届还没开通报名」，
> 报名页的报错也改成了「报名通道正在维护，请稍后再试 / 先找组委会代报」。

---

## 第 4 步：拿到两个公开值

左侧栏 **Project Settings**（齿轮）→ **API**：

| 要复制的 | 长什么样 | 安全性 |
|---|---|---|
| **Project URL** | `https://abcdefghijkl.supabase.co` | 公开 |
| **anon public** | `eyJhbGciOi...`（很长的 JWT） | **公开**，可以进仓库 |

⚠ 同一页还有一个 **`service_role` secret** —— 它**绕过所有 RLS**，等于数据库管理员。
它**只能**放在你本机的 `.env` 里（导出报名名单时用），**绝不能**写进 `js/site-config.js`、不能提交、不能发群里。

---

## 第 5 步：填进站点

编辑 `js/site-config.js` 顶部的两行：

```js
window.SITE_CONFIG = {
    SUPABASE_URL: 'https://abcdefghijkl.supabase.co',
    SUPABASE_ANON_KEY: 'eyJhbGciOi...',
    ...
```

提交推送即可（或者告诉我，我来改并部署）：

```bash
git add js/site-config.js && git commit -m "chore: 接入 Supabase 账号服务" && git push
```

1–2 分钟后线上生效。**验证方法**：打开 <https://yglalpavir.github.io/wfls-tt-2027/register.html>，
看到的应该是**登录/注册表单**（而不是「账号功能暂未开放」）。

---

## 第 6 步：把自己设为管理员

报名、组队现在就能用了。但**组委会控制台**（`admin.html`）需要管理员身份。

1. 先去 <https://yglalpavir.github.io/wfls-tt-2027/register.html> **注册一个账号**（比如用户名 `admin`）。
2. 回到 Supabase **SQL Editor**，执行（常用运维 SQL 都已收进 [`supabase/admin-queries.sql`](../supabase/admin-queries.sql)，含改模式、查名单、更正报名、建赛季）：

```sql
update public.profiles set is_admin = true where username = 'admin';
```

3. 重新登录该账号，导航里会多出一个「组委会控制台」入口（页脚也有一份）；直接访问 `/admin.html` 也能进。

控制台是「左栏分区 + 右栏内容」的结构（手机上左栏折成顶部标签条），六个分区：

| 分区 | 能做什么 |
|---|---|
| 概览 | 本届关键数字、系统自动挑出的待处理项（队伍不足 3 人 / 超过 4 人 / 有空队 / 同名同班 / 队伍解散后留下的报名）、报名开关与封存一键切换 |
| 报名名单 | 代报（没账号的同学也能录）、按项目 / 来源 / 关键字筛选、就地更正、移除 / 恢复、导出 CSV |
| 队伍 | 复制邀请码、改名、锁定（不再进人）、解锁、解散（同时撤下队员的团体报名） |
| 账号与权限 | 授予 / 撤销管理员、一键切「对外版 / 内测版」校验强度 |
| 赛季 | 新建 / 修改届次、开关报名、封存（只读）、切换当前赛季、清空测试赛季 |
| 连接自检 | 线上库是否已升到这一版（赛季表 / 届次字段 / 账号服务）；缺什么、怎么补都写在页面上 |

> 想把别人也设为管理员：直接控制台「账号与权限」里点「设为管理员」，或 SQL 里把 `username` 换掉再执行一次。
> 取消管理员：控制台点「撤销」，或 `set is_admin = false`。**不能撤销自己**，避免把最后一位管理员锁在门外。

---

## 第 7 步：跑一遍验收（5 分钟）

依次做，每步都该符合预期：

| # | 操作 | 预期 |
|---|---|---|
| 1 | 注册 A 账号，单打报「张三 / 高二 / 高二1班」 | 成功；`/entrants.html` 能看到张三 |
| 2 | 再点一次提交单打 | 提示「你已报过单打」 |
| 3 | 注册 B 账号，单打报「张三 / 高二 / 高二1班」 | 提示「这位同学（同名同班）已经报过名了」 |
| 4 | B 改报「李四」 | 成功 |
| 5 | B 在「团体」页建队「高二1班一队」 | 成功，页面显示 6 位邀请码 |
| 6 | 注册 C、D、E 账号，用邀请码入队 | C、D 成功；E 提示「这支队伍已满 4 人」 |
| 7 | B（队长）移除 C | 成功，C 可以再入别的队 |
| 8 | D（非队长）尝试移除别人 | 没有移除按钮；即便直接调接口也返回「只有队长可以移除队员」 |
| 9 | 用管理员账号进 `/admin.html` 代报「王五」 | 成功，王五出现在报名表，概览数字同步 +1 |
| 10 | 用普通账号访问 `/admin.html` | 显示「这个账号还不是管理员」 |
| 11 | 切到页脚「测试赛季」，登录后报名 | 成功；报名卡顶部写明「报名届次：测试赛季」 |
| 12 | 回管理员控制台 → 赛季 → 测试赛季「清空数据」 | 测试赛季报名清零；`2027` 那一行没有清空按钮 |
| 13 | 控制台 → 赛季 → 给 `2026` 点「封存」后去报名页回看 2026 | 页面正常显示，但提交报名会提示该届已封存 |

第 3 步如果**没有**拦住，说明 `account_mode` 是 `beta`，改回 `public`：

```sql
update public.config set value = '"public"'::jsonb where key = 'account_mode';
```

---

## 第 8 步：导出名单到站点（对战用）

线上报名存在 Supabase，**晋级图/积分表用的还是仓库里的 `data/entrants.json`**。报名截止后导出一次：

1. 本机仓库根目录建 `.env`（**已在 .gitignore 里，不会入库**）：

```
SUPABASE_URL=https://abcdefghijkl.supabase.co
SUPABASE_SERVICE_ROLE_KEY=eyJhbGciOi...（service_role，不是 anon）
```

2. 运行（`--season` 指定导哪一届，默认 2027）：

```bash
python tools/export_entries.py --season 2027
python tools/build_derived.py --season 2027
python tools/validate.py --season 2027
```

3. 提交 `data/<赛季>/` 的改动。页面上报名表会显示「名单快照：<日期>」。

> `export_entries.py --check --season 2027` 只比较不写盘，可以用来确认线上和仓库是否一致。

---

## 常见问题

**Q：注册后登录不上，提示「还没有通过邮箱验证」？**
A：多半是 Supabase 默认开了**邮箱确认**，而我们的用户名打的是合成邮箱（`xxx@players.wfls-tt-2027.invalid`），确认邮件永远收不到。
回到第 2 步把 **Confirm email** 关掉。这是本项目必须改的默认设置，否则没人能登录。

**Q：用户忘记密码？**
A：注册时留了真实邮箱的，可以在后台 **Authentication → Users** 里给他发重置邮件。
没留的，让用户重新注册一个账号──只要 `public` 模式下真名+班级没重复，旧报名记录不会冲突；或者组委会在控制台代报。

**Q：项目被暂停了（7 天没请求）？**
A：登录后台点 Restore，几分钟恢复，数据不丢。比赛期间每天有人访问就不会触发。

**Q：能不能不用 Supabase？**
A：可以退回纯只读模式：把 `js/site-config.js` 的两个值清空，报名页就会显示「通过 QQ 群找组委会代报」，其余页面完全正常。这是刻意的降级设计。

**Q：报名改了真名/班级怎么纠正？**
A：现在没有自助改真名的入口（避免冒名）。让组委会在 `/admin.html` 的「报名名单」里点「更正」就地改，或者「移除」后让本人重报。

**Q：想先试一遍流程，又怕弄脏正式名单？**
A：用测试赛季。页脚「测试赛季」→ 报名，数据落在 `test` 届，和 `2027` 互不影响；
试完在控制台「赛季」页签点「清空数据」即可，正式赛季永远不会出现这个按钮。

**Q：加了新的届次，但页面上下拉里没有？**
A：三处要一起加：`data/seasons.json` 里的一条、`data/<新id>/` 目录、数据库 `public.seasons` 的一行（控制台赛季页签能建）。
`python tools/validate.py --season <新id>` 会直接告诉你缺哪一处。

---

## 安全边界（值得知道的一页）

| 数据 | 谁能读 | 谁能写 |
|---|---|---|
| 报名表 `entries` | 任何人（含未登录） | 只能通过函数；本人只能撤回自己那一届的 |
| 队伍 `teams` | 任何人 | 只能通过函数；队长可管理本队 |
| 赛季 `seasons` | 任何人（前台要判断报名窗口与归档态） | 只能通过 `admin_*` 函数，必须管理员 |
| 账号资料 `profiles` | 任何人（只有用户名/显示名） | 本人只能改显示名；`is_admin` 只有管理员能改 |
| 邀请码 | 任何人可读 `teams.invite_code` | 建队时生成，按赛季隔离 |

**已知取舍**：`teams` 表对所有人可读，意味着**任何人拿到队名也能看到邀请码**，可以挤进别人的队伍。
在校园赛的规模下（几十人、实名报名表本来就是公开的）这是可接受的；真要收紧，把 `invite_code` 改成只对队长可读的视图即可——需要时我可以加。

**没有做的事**：短信/邮箱验证、图形验证码、限流。如果担心有人刷报名，在 Supabase **Authentication → Rate Limits** 里把注册速率调低即可。
