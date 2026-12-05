"""把主站 wfls-tt-club 的 2026 校乒赛数据迁移为本站数据集。

数据来源全部是**主站的结构化文件**（不靠手抄截图）：
  wfls-tt-club/data/players.json    → 球员姓名 / uid / 入学年份
  wfls-tt-club/data/score-log.json  → 校乒赛单打/团体全部对局
  wfls-tt-club/data/draws.json d1   → 单打淘汰赛对阵与总比分
  wfls-tt-club/data/draws.json d2   → 团体淘汰赛对阵与总比分

⚠ 重要口径：主站的对阵图**只有总比分，没有逐局比分**（每条 card 都没有 games 字段）。
   本站也**不补造局分**——体育记录站宁可留空，不可编造。
   因此 results.json 里不带 games，页面上的「逐局比分」一栏会自动隐藏。

⚠ 另一层口径差异：主站的「单打淘汰赛」总比分里出现了 3-4 / 4-0 这类值，
   说明它记录的是**多盘累加**（一场由 4 盘组成），与本站「五局三胜」的单场口径不同。
   迁移时原样保留数字，但在数据里用 `units: "boards"` 标注，让页面显示成「盘比分」而不是「局比分」。

输出（覆盖本站 data/）：
  tournament.json  entrants.json  schedule.json  results.json  standings.json  draws.json

用法：
    python tools/import_2026.py --dry-run   # 只看统计
    python tools/import_2026.py             # 写盘
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from collections import OrderedDict

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
CLUB = os.path.abspath(os.path.join(ROOT, "..", "wfls-tt-club"))
CLUB_DATA = os.path.join(CLUB, "data")

# 2026 校乒赛时间线（来自主站 score-log 的实际比赛日期）
TOURNAMENT = {
    "id": "wfls-tt-2026",
    "name": "武汉外国语学校2026年校乒乓球锦标赛",
    "nameShort": "2026 校锦标赛",
    "nameEn": "WFLS Table Tennis Championship 2026",
    "edition": 2026,
    "school": "武汉外国语学校",
    "organizer": "武汉外国语学校乒乓球社",
    "venue": "体育馆三楼乒乓球台",
    "startDate": "2026-03-16",
    "endDate": "2026-04-24",
    "archive": True,
    "period": "归档数据 · 2026 届已结束",
    "format": {
        "groupSize": 4,
        "advancePerGroup": 2,
        "matchFormat": "bo5",
        "teamSize": {"min": 3, "max": 4},
        "teamMatch": {
            "singles": 3,
            "doubles": 1,
            "note": "团体赛每场：3 场单打 + 1 场双打；主站归档的是多盘累加比分"
        },
        "tiebreak": ["胜场", "净胜局", "净胜分", "抽签"]
    },
    "enroll": {"open": "2026-03-02", "close": "2026-03-13", "note": "报名已于 2026 年 3 月截止"},
    "ui": {"results": {"days": 3, "initial": 6}, "upcoming": {"days": 3, "initial": 6},
           "news": {"days": 400, "initial": 6}, "pollSeconds": 60},
    "accountMode": "public",
    "links": {
        "clubSite": "https://yglalpavir.github.io/wfls-tt-club",
        "clubRanking": "https://yglalpavir.github.io/wfls-tt-club/ranking.html",
        "clubPlayer": "https://yglalpavir.github.io/wfls-tt-club/player.html"
    }
}


def read_club(name):
    with open(os.path.join(CLUB_DATA, name), "r", encoding="utf-8") as fh:
        return json.load(fh)


def club_players():
    raw = read_club("players.json")
    rows = raw.get("players") if isinstance(raw, dict) else raw
    out = {}
    for p in rows:
        if p.get("visible") is False:
            continue
        grade = p.get("grade") or {}
        out[p["name"]] = {"uid": p.get("uid"), "enroll": grade.get("enroll")}
        for a in p.get("aliases") or []:
            out.setdefault(a, out[p["name"]])
    return out


def grade_label(enroll, year=2026):
    """按学年推算年级：当年 9 月起为 高三/高二/高一。"""
    if not enroll:
        return ""
    diff = year - int(enroll)
    return {1: "高一", 2: "高二", 3: "高三"}.get(diff, "")


def resolve(person, players):
    name = person.get("name") if isinstance(person, dict) else person
    if not name:
        return "", None, ""
    p = players.get(name)
    if p:
        return name, p["uid"], grade_label(p["enroll"])
    base = re.sub(r"\d+$", "", name)
    if base in players:
        return base, players[base]["uid"], grade_label(players[base]["enroll"])
    return name, None, ""


def parse_score(score):
    if not score:
        return None, None
    m = re.match(r"^(\d+)-(\d+)$", str(score).strip())
    if not m:
        return None, None
    return int(m.group(1)), int(m.group(2))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    if not os.path.isdir(CLUB_DATA):
        print("[FAIL] 找不到主站数据目录: " + CLUB_DATA)
        return 1

    players = club_players()
    draws = read_club("draws.json")
    d1 = next(d for d in draws if d["id"] == "d1")   # 单打淘汰赛
    d2 = next(d for d in draws if d["id"] == "d2")   # 团体淘汰赛
    log = read_club("score-log.json")
    records = log if isinstance(log, list) else (log.get("records") or [])

    print("[1] 主站读取：球员 %d，单打对阵 %d 场，团体对阵 %d 场，比赛记录 %d 条"
          % (len(players), len(d1["cards"]), len(d2["cards"]), len(records)))

    singles_games = [r for r in records if r.get("类型") == "校乒赛单打"]
    team_games = [r for r in records if r.get("类型") == "校乒赛团体"]
    print("[2] 校乒赛单打对局 %d 条，团体对局 %d 条（这些是「每盘单人」粒度）"
          % (len(singles_games), len(team_games)))

    # ---- 单打出场名单（来自淘汰赛对阵图，含未进积分系统的替补） ----
    entrants = []
    seen = set()
    order = 0
    for c in d1["cards"]:
        for slot in ("player1", "player2"):
            real, uid, gl = resolve(c.get(slot), players)
            if not real or real in seen:
                continue
            seen.add(real)
            order += 1
            entrants.append({
                "regId": "s%03d" % order,
                "realName": real,
                "grade": gl or "—",
                # 主站没有班级字段，归档名单不臆造班级
                "className": "—",
                "event": "singles",
                "seed": order,
                "source": "archive",
                **({"clubUid": uid} if uid else {}),
            })

    # ---- 团体队伍：解析「队名 队员、队员」并归一化 ----
    # 对阵图里同一支队在不同轮次写法不同（有时少一个替补），按「队员集合重叠」归并。
    def split_team_label(label):
        """'高二6班、高二5班 祁子傲、李南熠（替补）' → (班名, [队员])"""
        m = re.match(r"^(.*?)\s+(.*)$", label or "")
        klass = (m.group(1).strip() if m else (label or "").strip())
        rest = re.sub(r"（.*?）", "", m.group(2) if m else "")
        names = [x.strip() for x in re.split(r"[、,，]", rest) if x.strip()]
        return klass, names

    raw_teams = []   # [(label, klass, names)]
    for c in d2["cards"]:
        for slot in ("player1", "player2"):
            p = c.get(slot)
            label = p.get("name") if isinstance(p, dict) else p
            if not label:
                continue
            klass, names = split_team_label(label)
            if names and all(names != r[2] for r in raw_teams):
                raw_teams.append((label, klass, names))

    teams = []       # [{label, klass, names}]
    for label, klass, names in raw_teams:
        target = None
        for t in teams:
            if len(set(names) & set(t["names"])) >= 2:
                target = t
                break
        if target is None:
            teams.append({"label": label, "klass": klass, "names": list(names)})
        else:
            for n in names:
                if n not in target["names"]:
                    target["names"].append(n)
            # 队名取更长（信息更全）的那个写法
            if len(names) > len(split_team_label(target["label"])[1]):
                target["label"] = label
                target["klass"] = klass

    team_entries = []
    for tid, t in enumerate(teams, start=1):
        team_name = re.sub(r"\s+", " ", t["label"]).strip()
        for nm in t["names"]:
            real, uid, gl = resolve(nm, players)
            team_entries.append({
                "regId": "t%02d_%s" % (tid, real),
                "realName": real,
                "grade": gl or "—",
                "className": "—",
                "event": "team",
                "teamId": "t%d" % tid,
                "teamName": team_name,
                "source": "archive",
                **({"clubUid": uid} if uid else {}),
            })

    print("[3] 单打出场 %d 人，团体队伍 %d 支 / 队员 %d 条"
          % (len(entrants), len(teams), len(team_entries)))

    if args.dry_run:
        for t in teams:
            print("    - %s → %s" % (t["klass"], "、".join(t["names"])))
        print("\n（dry-run，不写盘）")
        return 0

    # ---------------- schedule.json ----------------
    matches = []
    seq = 0

    def add_match(date, event, stage, round_label, p1, p2, score, comp):
        nonlocal seq
        seq += 1
        mid = "m%03d" % seq
        matches.append({
            "id": mid, "event": event, "date": date, "startTime": "",
            "table": "", "stage": stage, "roundLabel": round_label,
            "competitors": [p1, p2], "status": "final",
            "score": score or "", "roundIdx": comp,
        })
        return mid

    # 单打：按列（轮次）分组
    col_names = {0: "第一轮", 1: "第二轮", 2: "1/4 决赛", 3: "半决赛", 4: "决赛"}
    singles_ids = {}
    for c in d1["cards"]:
        n1, _, _ = resolve(c.get("player1"), players)
        n2, _, _ = resolve(c.get("player2"), players)
        if not n2:
            n2 = "轮空"
        col = c.get("col", 0)
        date = {0: "2026-04-20", 1: "2026-04-24", 2: "2026-04-24", 3: "2026-04-24", 4: "2026-04-24"}.get(col, "2026-04-24")
        mid = add_match(date, "singles", "ko", col_names.get(col, "第%d轮" % (col + 1)),
                        n1, n2, c.get("score"), col)
        singles_ids[c["id"]] = (mid, date)

    # 团体淘汰赛
    team_col = {0: "第一轮", 2: "第二轮", 3: "决赛"}
    team_ids = {}
    for c in d2["cards"]:
        p1 = c.get("player1")
        p2 = c.get("player2")
        n1 = p1.get("name") if isinstance(p1, dict) else p1
        n2 = p2.get("name") if isinstance(p2, dict) else p2
        col = c.get("col", 0)
        date = "2026-03-26" if col == 0 else ("2026-03-31" if col == 2 else "2026-04-01")
        mid = add_match(date, "team", "ko", team_col.get(col, "团体第%d轮" % (col + 1)),
                        n1 or "", n2 or "", c.get("score"), col)
        team_ids[c["id"]] = (mid, date)

    # ---------------- results.json ----------------
    results = []
    for c in d1["cards"]:
        w, l = parse_score(c.get("score"))
        if w is None:
            continue
        n1, _, _ = resolve(c.get("player1"), players)
        n2, _, _ = resolve(c.get("player2"), players) or ("轮空", None, "")
        if not n2:
            n2 = "轮空"
        winner = c.get("winner")
        if winner == 1:
            wname, lname = n1, n2
        elif winner == 2:
            wname, lname = n2, n1
        else:
            continue
        results.append({
            "scheduleId": singles_ids[c["id"]][0], "date": singles_ids[c["id"]][1],
            "event": "singles", "winner": wname, "loser": lname,
            "score": "%d-%d" % (max(w, l), min(w, l)), "units": "boards",
        })
    for c in d2["cards"]:
        w, l = parse_score(c.get("score"))
        if w is None:
            continue
        p1, p2 = c.get("player1"), c.get("player2")
        n1 = p1.get("name") if isinstance(p1, dict) else p1
        n2 = p2.get("name") if isinstance(p2, dict) else p2
        winner = c.get("winner")
        if winner == 1:
            wname, lname = n1, n2
        elif winner == 2:
            wname, lname = n2, n1
        else:
            continue
        results.append({
            "scheduleId": team_ids[c["id"]][0], "date": team_ids[c["id"]][1],
            "event": "team", "winner": wname, "loser": lname,
            "score": "%d-%d" % (max(w, l), min(w, l)), "units": "boards", "unit": "team",
        })

    print("[4] 可迁移结果 %d 条（%d 单打 / %d 团体）"
          % (len(results), sum(1 for r in results if r["event"] == "singles"),
             sum(1 for r in results if r["event"] == "team")))

    # ---------------- 写盘 ----------------
    def write(name, payload):
        with open(os.path.join(DATA, name), "w", encoding="utf-8", newline="\n") as fh:
            fh.write(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
        print("[WRITE] data/" + name)

    write("tournament.json", TOURNAMENT)
    write("entrants.json", {
        "version": 1, "exportedAt": "2026-04-24",
        "note": "2026 届归档名单：取自主站淘汰赛对阵图，含未进积分系统的替补；班级字段主站没有，故留空。",
        "entries": entrants + team_entries,
    })
    write("schedule.json", {
        "version": 1, "generatedFrom": "wfls-tt-club draws.json (d1/d2)",
        "days": [
            {"day": 1, "date": "2026-03-16", "label": "团体赛第一轮", "note": "A/B 区首轮"},
            {"day": 2, "date": "2026-03-26", "label": "团体赛第二轮", "note": "六进三"},
            {"day": 3, "date": "2026-03-31", "label": "团体决赛与铜牌赛", "note": ""},
            {"day": 4, "date": "2026-04-01", "label": "团体决赛（补）", "note": ""},
            {"day": 5, "date": "2026-04-20", "label": "单打第一轮", "note": "20 进 12"},
            {"day": 6, "date": "2026-04-24", "label": "单打淘汰赛", "note": "第二轮到决赛"},
        ],
        "matches": matches,
    })
    write("results.json", {
        "version": 1,
        "note": "2026 届归档结果。主站对阵图只提供总比分（多盘累加），不含逐局比分，本站不补造。",
        "results": results,
    })
    print("\n[OK] 迁移完成。接着跑 build_derived.py 生成积分表与晋级图。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
