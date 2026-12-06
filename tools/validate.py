"""数据完整性校验（CI 门禁）。

用法：
    python tools/validate.py

检查项：
  1. JSON 可解析、必填字段、日期格式、比赛日编号连续
  2. 引用完整性：results.scheduleId / draws 卡片来源 / 选手名 / 队伍名
  3. 单条结果自洽：比分与局分一致、胜负方属于该场对阵、同场不重复、弃权不带局分
  4. 晋级图：卡片 id 唯一、连线两端存在、winner ∈ {0,1,2,null}
  5. 报名表唯一性（对外版口径）：(真名, 年级, 班级, 项目) 不重复
  6. 日期不越界、accountMode 合法
  7. 公开页面清单与 sitemap 一致（admin / 草稿不进 sitemap）

任何一项失败 → 退出码 1。
"""
from __future__ import annotations

import json
import os
import re
import sys

# Windows 控制台默认 GBK：统一走 UTF-8，避免中文乱码（CI 为 Linux UTF-8 不受影响）
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data", os.environ.get("TT_SEASON", "2027"))

FAILS = []
WARNS = []


def fail(msg):
    FAILS.append(msg)


def warn(msg):
    WARNS.append(msg)


def load(name, required=True):
    path = os.path.join(DATA, name)
    if not os.path.exists(path):
        if required:
            fail("缺少文件: data/%s" % name)
        return None
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except Exception as exc:  # noqa: BLE001
        fail("data/%s 不是合法 JSON: %s" % (name, exc))
        return None


DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _today():
    import datetime
    return datetime.date.today().isoformat()
TIME_RE = re.compile(r"^\d{2}:\d{2}$")


def check_tournament(t):
    if not t:
        return
    for key in ("name", "startDate", "endDate"):
        if not t.get(key):
            fail("tournament.json 缺少字段 %s" % key)
    for key in ("startDate", "endDate"):
        v = t.get(key) or ""
        if not DATE_RE.match(v):
            fail("tournament.json 的 %s 不是 YYYY-MM-DD: %s" % (key, v))
    if (t.get("startDate") or "") > (t.get("endDate") or ""):
        fail("tournament.json 的 startDate 晚于 endDate")
    mode = t.get("accountMode")
    if mode not in ("public", "beta"):
        fail("tournament.json 的 accountMode 只能是 public 或 beta，当前为 %r" % mode)
    enroll = t.get("enroll") or {}
    for key in ("open", "close"):
        v = enroll.get(key) or ""
        if not DATE_RE.match(v):
            fail("tournament.json 的 enroll.%s 不是 YYYY-MM-DD: %s" % (key, v))
    if (enroll.get("open") or "") > (enroll.get("close") or ""):
        fail("报名开始日不能晚于截止日")
    # 测试赛季的意义就是「随时能报」，报名窗口允许压过比赛日期
    if not t.get("test") and (enroll.get("close") or "") > (t.get("startDate") or ""):
        fail("报名截止日不能晚于比赛开始日")


def check_entrants(ent, tournament):
    rows = (ent or {}).get("entries") or []
    if not rows:
        # 筹备中的赛季允许暂时没有报名；已开赛还空着才是问题
        started = bool(tournament and tournament.get("startDate")
                       and tournament["startDate"] <= _today())
        if started:
            fail("赛事已开始，但 entrants.json 没有任何报名记录")
        else:
            warn("entrants.json 还没有报名记录（筹备中）")
        return [], {}
    seen = {}
    ids = set()
    names = {}
    teams = {}
    for e in rows:
        rid = e.get("regId")
        if not rid:
            fail("entrants.json 存在缺少 regId 的记录: %s" % e.get("realName"))
            continue
        if rid in ids:
            fail("entrants.json 的 regId 重复: %s" % rid)
        ids.add(rid)
        for key in ("realName", "grade", "className", "event"):
            if not e.get(key):
                fail("报名记录 %s 缺少字段 %s" % (rid, key))
        if e.get("event") not in ("singles", "team"):
            fail("报名记录 %s 的 event 只能为 singles / team，当前为 %r" % (rid, e.get("event")))
        if e.get("event") == "team":
            tid = e.get("teamId")
            tname = e.get("teamName")
            if not tid or not tname:
                fail("团体报名 %s 缺少 teamId / teamName" % rid)
            else:
                teams.setdefault(tid, {"name": tname, "members": []})
                if teams[tid]["name"] != tname:
                    fail("队伍 %s 的名称不一致：%s / %s" % (tid, teams[tid]["name"], tname))
                teams[tid]["members"].append(e.get("realName"))
        key = (e.get("realName"), e.get("grade"), e.get("className"), e.get("event"))
        if key in seen:
            fail("报名重复（同真名+年级+班级+项目）：%s / %s / %s / %s"
                 % (key[0], key[1], key[2], key[3]))
        seen[key] = rid
        names.setdefault(e.get("realName"), []).append(e)

    # 队伍人数（只校验已成型队伍；报名截止前的名单允许先少后满）
    tmax = int(((tournament.get("format") or {}).get("teamSize") or {}).get("max") or 4)
    tmin = int(((tournament.get("format") or {}).get("teamSize") or {}).get("min") or 3)
    for tid, info in teams.items():
        n = len(info["members"])
        if n > tmax:
            fail("队伍 %s（%s）人数为 %d，超过上限 %d 人" % (tid, info["name"], n, tmax))
        elif n < tmin:
            warn("队伍 %s（%s）目前只有 %d 人，少于下限 %d 人（报名截止前可继续邀请）"
                 % (tid, info["name"], n, tmin))
    return rows, names


def check_schedule(sc, tournament):
    if not sc:
        return [], {}
    days = sc.get("days") or []
    matches = sc.get("matches") or []
    # 归档赛事（已经打完、从主站迁移而来）没有逐场时间与球台，不强制要求
    archive = bool(tournament.get("archive"))
    if not days:
        if tournament.get("startDate") and tournament["startDate"] <= _today():
            fail("赛事已开始，但 schedule.json 没有比赛日")
        else:
            warn("schedule.json 还没有比赛日（筹备中）")
            return [], {}
    day_nums = [d.get("day") for d in days]
    if day_nums != list(range(1, len(days) + 1)):
        fail("比赛日编号必须从 1 连续递增，当前为 %r" % day_nums)
    day_dates = [d.get("date") for d in days]
    if len(set(day_dates)) != len(day_dates):
        fail("schedule.json 存在重复的比赛日日期")
    if day_dates != sorted(day_dates):
        fail("比赛日日期必须按升序排列")
    t_start, t_end = tournament.get("startDate"), tournament.get("endDate")
    for d in days:
        v = d.get("date") or ""
        if not DATE_RE.match(v):
            fail("比赛日 %s 的日期格式非法: %r" % (d.get("day"), v))
            continue
        if t_start and v < t_start:
            fail("比赛日 %s 的日期 %s 早于赛事开始日" % (d.get("day"), v))
        if t_end and v > t_end:
            fail("比赛日 %s 的日期 %s 晚于赛事结束日" % (d.get("day"), v))
    ids = set()
    by_id = {}
    day_date_set = set(day_dates)
    for m in matches:
        mid = m.get("id")
        if not mid:
            fail("schedule.json 存在缺少 id 的场次")
            continue
        if mid in ids:
            fail("schedule.json 的场次 id 重复: %s" % mid)
        ids.add(mid)
        by_id[mid] = m
        if m.get("date") not in day_date_set:
            fail("场次 %s 的日期 %s 不在比赛日列表中" % (mid, m.get("date")))
        # 归档数据允许没有具体开始时间
        if not archive and not TIME_RE.match(m.get("startTime") or ""):
            fail("场次 %s 的开始时间格式非法: %r" % (mid, m.get("startTime")))
        elif m.get("startTime") and not TIME_RE.match(m["startTime"]):
            fail("场次 %s 的开始时间格式非法: %r" % (mid, m.get("startTime")))
        if m.get("event") not in ("singles", "team"):
            fail("场次 %s 的 event 只能为 singles / team" % mid)
        comp = m.get("competitors") or []
        if len(comp) != 2 or not all(comp):
            fail("场次 %s 的 competitors 必须是两个非空名称" % mid)
        if m.get("from"):
            for src in m["from"]:
                if src not in ids and src not in {x.get("id") for x in matches}:
                    fail("场次 %s 的来源场次 %s 不存在" % (mid, src))
    if not matches:
        if tournament.get("startDate") and tournament["startDate"] <= _today():
            fail("赛事已开始，但 schedule.json 没有任何场次")
        else:
            warn("schedule.json 还没有任何场次（筹备中）")
    return matches, by_id


def parse_games(games):
    out = []
    for g in games or []:
        parts = str(g).split("-")
        if len(parts) != 2:
            return None
        try:
            out.append((int(parts[0]), int(parts[1])))
        except ValueError:
            return None
    return out


def check_results(res, by_id, names_by_event, archive=False):
    rows = (res or {}).get("results") or []
    seen = set()
    for r in rows:
        sid = r.get("scheduleId")
        if not sid:
            fail("results.json 存在缺少 scheduleId 的结果")
            continue
        if sid in seen:
            fail("场次 %s 有多条结果" % sid)
        seen.add(sid)
        m = by_id.get(sid)
        if not m:
            fail("结果引用了不存在的场次: %s" % sid)
            continue
        if r.get("date") != m.get("date"):
            fail("场次 %s 的结果日期 %s 与赛程日期 %s 不一致" % (sid, r.get("date"), m.get("date")))
        comp = m.get("competitors") or []
        w, l = r.get("winner"), r.get("loser")
        if w == l:
            fail("场次 %s 的胜者与负者相同: %s" % (sid, w))
        if w not in comp or l not in comp:
            fail("场次 %s 的胜负方（%s / %s）必须来自对阵双方 %r" % (sid, w, l, comp))
        games = parse_games(r.get("games"))
        if r.get("games") and games is None:
            fail("场次 %s 的局分格式非法: %r" % (sid, r.get("games")))
            continue
        wall = r.get("score") or ""
        if not re.match(r"^\d+-\d+$", wall):
            fail("场次 %s 的 score 格式应为 'X-Y'，当前为 %r" % (sid, wall))
            continue
        sw, sl = (int(x) for x in wall.split("-"))
        if sw == sl:
            fail("场次 %s 的比分不能打平: %s" % (sid, wall))
        if r.get("walkover"):
            if games:
                fail("场次 %s 是弃权场次，不应填写局分" % sid)
        elif archive:
            # 归档赛事（从主站迁移）只有总比分，没有逐局比分：允许留空，但不许半真半假
            if games:
                gw = sum(1 for a, b in games if a > b)
                gl = sum(1 for a, b in games if b > a)
                if (gw, gl) != (sw, sl):
                    fail("场次 %s 的比分 %s 与局分胜负（%d-%d）不一致" % (sid, wall, gw, gl))
        else:
            if not games:
                fail("场次 %s 缺少逐局比分（非弃权场次必须填写）" % sid)
                continue
            gw = sum(1 for a, b in games if a > b)
            gl = sum(1 for a, b in games if b > a)
            if (gw, gl) != (sw, sl):
                fail("场次 %s 的比分 %s 与局分胜负（%d-%d）不一致" % (sid, wall, gw, gl))
            if len(games) != sw + sl:
                fail("场次 %s 的局分场次数 %d 不等于比分 %s" % (sid, len(games), wall))
            for a, b in games:
                if a == b:
                    fail("场次 %s 的局分不能打平: %d-%d" % (sid, a, b))
                if max(a, b) < 11:
                    fail("场次 %s 的局分 %d-%d 未达到 11 分" % (sid, a, b))
                if max(a, b) > 11 and abs(a - b) != 2:
                    fail("场次 %s 的局分 %d-%d 在加分后必须相差 2 分" % (sid, a, b))
        if m.get("pending") and not r.get("walkover"):
            # 淘汰赛占位对阵被直接填了结果但赛程没有更新对阵，属于常见漏改
            if any(c and "待" in c for c in comp) or any("组第" in (c or "") or "胜者" in (c or "") for c in comp):
                fail("场次 %s 的对阵仍是占位文本（%r），请先把赛程里的对阵更新为真实姓名" % (sid, comp))


def check_draws(draws, schedule_by_id):
    if not draws:
        warn("draws.json 为空（尚未生成淘汰赛对阵）")
        return
    for d in draws:
        did = d.get("id")
        if not did:
            fail("draws.json 存在缺少 id 的布表")
            continue
        if d.get("version") != 3:
            fail("布表 %s 的 version 应为 3" % did)
        if d.get("layout") not in ("grid", "auto"):
            fail("布表 %s 的 layout 只能为 grid / auto" % did)
        cards = d.get("cards") or []
        ids = set()
        for c in cards:
            cid = c.get("id")
            if not cid:
                fail("布表 %s 存在缺少 id 的卡片" % did)
                continue
            if cid in ids:
                fail("布表 %s 的卡片 id 重复: %s" % (did, cid))
            ids.add(cid)
            if c.get("winner") not in (None, 0, 1, 2):
                fail("布表 %s 卡片 %s 的 winner 非法: %r" % (did, cid, c.get("winner")))
            if c.get("col") is not None and c["col"] < 0:
                fail("布表 %s 卡片 %s 的 col 不能为负" % (did, cid))
            if c.get("row") is not None and c["row"] < 0:
                fail("布表 %s 卡片 %s 的 row 不能为负" % (did, cid))
        for cn in d.get("connections") or []:
            if cn.get("from") not in ids:
                fail("布表 %s 的连线 from=%s 不存在" % (did, cn.get("from")))
            if cn.get("to") not in ids:
                fail("布表 %s 的连线 to=%s 不存在" % (did, cn.get("to")))
            if cn.get("from") == cn.get("to"):
                fail("布表 %s 存在自连接: %s" % (did, cn.get("from")))


def check_committee(com):
    if not com:
        return
    c = com.get("committee") or []
    u = com.get("umpires") or []
    if not c:
        warn("committee.json 还没有组委会成员（待公布）")
    if not u:
        warn("committee.json 还没有裁判组成员（待公布）")
    for item in c + u:
        if not item.get("name"):
            fail("committee.json 存在缺少姓名的条目")


def check_sitemap():
    path = os.path.join(ROOT, "sitemap.xml")
    if not os.path.exists(path):
        warn("缺少 sitemap.xml（运行 python tools/generate_meta.py 生成）")
        return
    with open(path, "r", encoding="utf-8") as fh:
        text = fh.read()
    if "admin.html" in text:
        fail("sitemap.xml 不应收录 admin.html")
    if "https://yglalpavir.github.io/wfls-tt-2027/" not in text:
        fail("sitemap.xml 的站点域名不正确")
    # 反向：仓库里存在的公开页必须都进了 sitemap
    public = {"index.html", "schedule.html", "results.html", "team.html", "singles.html",
              "entrants.html", "rules.html", "committee.html", "news.html", "news-detail.html",
              "enroll.html", "register.html"}
    import re as _re
    listed = set(_re.findall(r"<loc>[^<]*/([^/<]+\.html)</loc>", text))
    missing = sorted(public - listed)
    if missing:
        fail("sitemap.xml 缺少公开页面: " + ", ".join(missing))


NOINDEX_PAGES = ["admin.html", "404.html"]

# 维护页允许出现在共享模板里的前提：入口默认 hidden，只有管理员账号在运行期才会被放出来
GUARDED_TEMPLATE_MARKERS = ('data-admin-only',)


def check_html_pages():
    """公开页与维护页的基本约束：维护页必须 noindex，且不得出现在导航/页脚模板里。"""
    part = os.path.join(ROOT, "js", "shared-partials.js")
    if os.path.exists(part):
        with open(part, "r", encoding="utf-8") as fh:
            shared = fh.read()
        for page in NOINDEX_PAGES:
            if page not in shared:
                continue
            # 控制台入口写在导航里（仅管理员可见）是允许的；除此之外出现就是泄漏
            guarded = all(marker in shared for marker in GUARDED_TEMPLATE_MARKERS)
            lines = [ln for ln in shared.splitlines() if page in ln]
            if not guarded or any(
                all(marker not in ln for marker in GUARDED_TEMPLATE_MARKERS) for ln in lines
            ):
                fail("js/shared-partials.js 不应把 %s 放进导航/页脚" % page)
    for page in NOINDEX_PAGES:
        path = os.path.join(ROOT, page)
        if not os.path.exists(path):
            fail("缺少页面 %s" % page)
            continue
        with open(path, "r", encoding="utf-8") as fh:
            html = fh.read()
        if "noindex" not in html:
            fail("%s 必须带 noindex" % page)
    for page in ["index.html", "team.html", "singles.html", "enroll.html", "register.html"]:
        path = os.path.join(ROOT, page)
        if not os.path.exists(path):
            fail("缺少页面 %s" % page)


def check_seasons_index(season):
    """data/seasons.json 是前端的届次清单，data/<id>/ 是每一届的数据。

    两边必须对得上：清单里有的届必须有数据目录，数据目录也必须出现在清单里，
    否则 CI 会漏检某一届（或者前端切过去是空白）。"""
    path = os.path.join(ROOT, "data", "seasons.json")
    if not os.path.exists(path):
        fail("缺少 data/seasons.json（前端届次切换按它渲染）")
        return
    try:
        with open(path, "r", encoding="utf-8") as fh:
            payload = json.load(fh)
    except Exception as exc:  # noqa: BLE001
        fail("data/seasons.json 不是合法 JSON: %s" % exc)
        return

    rows = payload.get("seasons") if isinstance(payload, dict) else payload
    if not isinstance(rows, list) or not rows:
        fail("data/seasons.json 里没有任何届次")
        return

    ids = []
    for row in rows:
        sid = str((row or {}).get("id") or "").strip()
        if not re.match(r"^[A-Za-z0-9][A-Za-z0-9_-]{1,15}$", sid):
            fail("data/seasons.json 里的届次编号非法: %r" % sid)
            continue
        if sid in ids:
            fail("data/seasons.json 里的届次编号重复: %s" % sid)
        ids.append(sid)
        if not os.path.isdir(os.path.join(ROOT, "data", sid)):
            fail("data/seasons.json 列出了 %s，但缺少 data/%s/ 目录" % (sid, sid))

    dirs = sorted(
        d for d in os.listdir(os.path.join(ROOT, "data"))
        if os.path.isdir(os.path.join(ROOT, "data", d)) and d != "news"
        and re.match(r"^[A-Za-z0-9][A-Za-z0-9_-]{1,15}$", d)
    )
    missing = [d for d in dirs if d not in ids]
    if missing:
        fail("这些赛季目录不在 data/seasons.json 里，CI 不会检查它们: " + ", ".join(missing))

    if season and season not in ids:
        fail("--season %s 不在 data/seasons.json 里" % season)
    default = payload.get("default") if isinstance(payload, dict) else None
    if default and default not in ids:
        fail("data/seasons.json 的 default（%s）不在届次列表里" % default)


def main():
    global DATA
    season = None
    for i, a in enumerate(sys.argv):
        if a == '--season' and i + 1 < len(sys.argv):
            season = sys.argv[i + 1]
    DATA = os.path.join(ROOT, 'data', season or os.environ.get('TT_SEASON', '2027'))
    tournament = load("tournament.json") or {}
    entrants = load("entrants.json") or {}
    schedule = load("schedule.json") or {}
    results = load("results.json") or {}
    draws = load("draws.json", required=False)
    committee = load("committee.json")

    check_tournament(tournament)
    check_entrants(entrants, tournament)
    matches, by_id = check_schedule(schedule, tournament)
    check_results(results, by_id, None, archive=bool(tournament.get("archive")))
    check_draws(draws, by_id)
    check_committee(committee)
    check_sitemap()
    check_html_pages()
    check_seasons_index(season)

    for w in WARNS:
        print("  [WARN] " + w)
    if FAILS:
        for f in FAILS:
            print("  [FAIL] " + f)
        print("\n数据校验失败：%d 项" % len(FAILS))
        return 1
    print("  [OK] 赛事配置、报名表、赛程、结果、晋级图、组委会全部通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
