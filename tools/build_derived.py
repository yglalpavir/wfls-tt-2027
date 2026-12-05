"""生成派生数据：data/standings.json 与 data/draws.json。

这是「积分表 / 晋级图」的唯一实现：浏览器只渲染，不重算，
因此刷新赛果后必须重新运行本脚本（CI 用 --check 校验漂移）。

用法：
    python tools/build_derived.py           # 写入派生文件
    python tools/build_derived.py --check   # 只比对，不写盘；有漂移退出 1

输入：data/tournament.json, data/entrants.json, data/schedule.json, data/results.json
输出：data/standings.json（小组积分表）、data/draws.json（晋级图，v3 schema）
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from collections import OrderedDict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")


# ---------------------------------------------------------------- 读取


def read_json(name):
    path = os.path.join(DATA, name)
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def write_json(name, payload):
    path = os.path.join(DATA, name)
    text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    return text


# ---------------------------------------------------------------- 积分表


def empty_row(name):
    return {
        "name": name,
        "played": 0,
        "won": 0,
        "lost": 0,
        "gamesWon": 0,
        "gamesLost": 0,
        "pointsWon": 0,
        "pointsLost": 0,
        "walkovers": 0,
    }


def parse_games(result):
    """返回 (胜者局分列表, 负者局分列表)。"""
    w, l = [], []
    for g in result.get("games") or []:
        parts = str(g).split("-")
        if len(parts) != 2:
            continue
        try:
            a, b = int(parts[0]), int(parts[1])
        except ValueError:
            continue
        w.append(a)
        l.append(b)
    return w, l


def apply_result(row_w, row_l, result):
    row_w["played"] += 1
    row_l["played"] += 1
    row_w["won"] += 1
    row_l["lost"] += 1
    gw, gl = parse_games(result)
    if gw:
        row_w["gamesWon"] += sum(1 for a, b in zip(gw, gl) if a > b)
        row_w["gamesLost"] += sum(1 for a, b in zip(gw, gl) if a < b)
        row_l["gamesWon"] += sum(1 for a, b in zip(gw, gl) if b > a)
        row_l["gamesLost"] += sum(1 for a, b in zip(gw, gl) if b < a)
        row_w["pointsWon"] += sum(gw)
        row_w["pointsLost"] += sum(gl)
        row_l["pointsWon"] += sum(gl)
        row_l["pointsLost"] += sum(gw)
    if result.get("walkover"):
        row_w["walkovers"] += 1


def sort_rows(rows, order_hint):
    """胜场 → 净胜局 → 净胜分 → 名单顺序（对应抽签序，避免随机）。"""
    hint = {name: i for i, name in enumerate(order_hint)}

    def key(row):
        return (
            -row["won"],
            -(row["gamesWon"] - row["gamesLost"]),
            -(row["pointsWon"] - row["pointsLost"]),
            hint.get(row["name"], 999),
        )

    return sorted(rows, key=key)


def build_standings(tournament, entrants, schedule, results):
    advance = int((tournament.get("format") or {}).get("advancePerGroup") or 2)
    matches = schedule.get("matches") or []
    by_id = {m["id"]: m for m in matches}
    groups = OrderedDict()

    # 分组名单来自赛程（group 字段），保持赛程里的出现顺序
    for m in matches:
        if m.get("event") != "singles" or m.get("stage") != "group":
            continue
        g = m.get("group") or "A"
        groups.setdefault(g, [])
        for name in m.get("competitors") or []:
            if name and name not in groups[g]:
                groups[g].append(name)

    rows_by_group = OrderedDict((g, [empty_row(n) for n in names]) for g, names in groups.items())
    index = {g: {r["name"]: r for r in rows} for g, rows in rows_by_group.items()}

    for res in results.get("results") or []:
        m = by_id.get(res.get("scheduleId"))
        if not m or m.get("event") != "singles" or m.get("stage") != "group":
            continue
        g = m.get("group")
        if g not in index:
            continue
        w, l = res.get("winner"), res.get("loser")
        if w not in index[g] or l not in index[g]:
            continue
        apply_result(index[g][w], index[g][l], res)

    out_groups = []
    for g, rows in rows_by_group.items():
        ordered = sort_rows(rows, groups[g])
        for i, row in enumerate(ordered):
            row["rank"] = i + 1
            row["qualified"] = i < advance
            row["gamesDiff"] = row["gamesWon"] - row["gamesLost"]
            row["pointsDiff"] = row["pointsWon"] - row["pointsLost"]
        out_groups.append({"name": g, "advance": advance, "rows": ordered})

    # 团体赛：整体排名（同口径）
    team_names = []
    for m in matches:
        if m.get("event") != "team" or m.get("stage") != "group":
            continue
        for name in m.get("competitors") or []:
            if name and name not in team_names:
                team_names.append(name)
    team_rows = [empty_row(n) for n in team_names]
    team_index = {r["name"]: r for r in team_rows}
    for res in results.get("results") or []:
        m = by_id.get(res.get("scheduleId"))
        if not m or m.get("event") != "team" or m.get("stage") != "group":
            continue
        w, l = res.get("winner"), res.get("loser")
        if w in team_index and l in team_index:
            apply_result(team_index[w], team_index[l], res)
    team_ordered = sort_rows(team_rows, team_names)
    for i, row in enumerate(team_ordered):
        row["rank"] = i + 1
        row["qualified"] = i < 2
        row["gamesDiff"] = row["gamesWon"] - row["gamesLost"]
        row["pointsDiff"] = row["pointsWon"] - row["pointsLost"]

    return {
        "version": 1,
        "generatedFrom": "data/schedule.json + data/results.json",
        "groups": out_groups,
        "team": {"name": "团体", "rows": team_ordered},
    }


# ---------------------------------------------------------------- 晋级图


def note_card(cid, col, order, text):
    return {"id": cid, "type": "note", "col": col, "row": 0, "round": col, "order": order, "text": text}


def build_draw(event, tournament, entrants, schedule, results, standings):
    """构造 v3 晋级图：小组赛列（每组一列单循环）+ 淘汰赛列。"""
    matches = [m for m in (schedule.get("matches") or []) if m.get("event") == event]
    by_id = {m["id"]: m for m in matches}
    res_by_id = {}
    for r in results.get("results") or []:
        if r.get("event") == event and r.get("scheduleId") in by_id:
            res_by_id[r["scheduleId"]] = r

    cards = []
    connections = []
    roundLabels = {}
    mid = 1

    def new_id():
        nonlocal mid
        v = "m%d" % mid
        mid += 1
        return v

    if event == "singles":
        group_names = [g["name"] for g in standings.get("groups") or []]
        for gi, g in enumerate(standings.get("groups") or []):
            roundLabels[str(gi)] = "%s组" % g["name"]
            cards.append(note_card("g%d" % (gi + 1), gi, 0, "%s组 单循环" % g["name"]))
            group_match_ids = [m["id"] for m in matches if m.get("stage") == "group" and m.get("group") == g["name"]]
            group_match_ids.sort(key=lambda mid_: (by_id[mid_].get("startTime") or "", mid_))
            for order, sid in enumerate(group_match_ids, start=1):
                m = by_id[sid]
                r = res_by_id.get(sid)
                card = {
                    "id": sid,
                    "col": gi,
                    "row": order * 2,
                    "round": gi,
                    "order": order,
                    "player1": {"name": (m.get("competitors") or ["", ""])[0]},
                    "player2": {"name": (m.get("competitors") or ["", ""])[1]},
                    "score": (r or {}).get("score", ""),
                    "games": (r or {}).get("games", []),
                    "winner": None,
                }
                if r:
                    if r.get("winner") == card["player1"]["name"]:
                        card["winner"] = 1
                    elif r.get("winner") == card["player2"]["name"]:
                        card["winner"] = 2
                    card["status"] = "final"
                else:
                    card["status"] = "scheduled"
                cards.append(card)

        # 淘汰赛：按赛程里的 roundLabel 分列
        ko = [m for m in matches if m.get("stage") == "ko"]
        ko.sort(key=lambda m: (m.get("date") or "", m.get("startTime") or "", m.get("id") or ""))
        col_of = {}
        label_of = {}
        base_col = len(group_names)
        for m in ko:
            label = m.get("roundLabel") or ""
            if label.startswith("八强"):
                col = base_col
            elif label.startswith("半决赛"):
                col = base_col + 1
            else:
                col = base_col + 2
            col_of[m["id"]] = col
            label_of.setdefault(col, "淘汰赛" if col == base_col else ("半决赛" if col == base_col + 1 else "决赛"))
        for col in sorted(set(col_of.values())):
            roundLabels[str(col)] = label_of.get(col, "淘汰赛")

        order_by_col = {}
        prev_ids = {}
        for m in ko:
            col = col_of[m["id"]]
            order = order_by_col.get(col, 0) + 1
            order_by_col[col] = order
            r = res_by_id.get(m["id"])
            names = m.get("competitors") or ["待定", "待定"]
            card = {
                "id": m["id"],
                "col": col,
                "row": order * 2,
                "round": col,
                "order": order,
                "player1": {"name": names[0]},
                "player2": {"name": names[1]},
                "score": (r or {}).get("score", ""),
                "games": (r or {}).get("games", []),
                "winner": None,
                "status": "final" if r else "scheduled",
                "time": "%s %s" % (m.get("date", ""), m.get("startTime", "")),
            }
            if r:
                if r.get("winner") == names[0]:
                    card["winner"] = 1
                elif r.get("winner") == names[1]:
                    card["winner"] = 2
            cards.append(card)
            prev_ids.setdefault(col, []).append(m["id"])
        # 连线：由赛程里的 from 直接给出（半决赛 ← 八强赛，决赛 ← 半决赛）
        for m in ko:
            for src in m.get("from") or []:
                if src in by_id:
                    connections.append({"from": src, "to": m["id"]})
    else:
        # 团体赛：一列单循环 + 决赛/季军赛
        roundLabels["0"] = "团体循环"
        roundLabels["1"] = "决赛 / 季军赛"
        cards.append(note_card("g1", 0, 0, "团体赛 单循环"))
        tm = [m for m in matches if m.get("stage") == "group"]
        tm.sort(key=lambda m: (m.get("startTime") or "", m.get("id") or ""))
        for order, m in enumerate(tm, start=1):
            r = res_by_id.get(m["id"])
            names = m.get("competitors") or ["", ""]
            card = {
                "id": m["id"], "col": 0, "row": order * 2, "round": 0, "order": order,
                "player1": {"name": names[0]}, "player2": {"name": names[1]},
                "score": (r or {}).get("score", ""), "games": (r or {}).get("games", []), "winner": None,
                "status": "final" if r else "scheduled",
            }
            if r:
                if r.get("winner") == names[0]:
                    card["winner"] = 1
                elif r.get("winner") == names[1]:
                    card["winner"] = 2
            cards.append(card)
        ko_team = [m for m in matches if m.get("stage") == "ko"]
        ko_team.sort(key=lambda m: (m.get("startTime") or "", m.get("id") or ""))
        for order, m in enumerate(ko_team, start=1):
            r = res_by_id.get(m["id"])
            names = (m.get("competitors") or ["待定", "待定"])
            card = {
                "id": m["id"], "col": 1, "row": order * 4, "round": 1, "order": order,
                "player1": {"name": names[0]}, "player2": {"name": names[1]},
                "score": (r or {}).get("score", ""), "games": (r or {}).get("games", []), "winner": None,
                "status": "final" if r else "scheduled",
            }
            if r:
                if r.get("winner") == names[0]:
                    card["winner"] = 1
                elif r.get("winner") == names[1]:
                    card["winner"] = 2
            cards.append(card)

    cols = max([c.get("col", 0) for c in cards] or [0]) + 1
    rows = max([c.get("row", 0) for c in cards] or [0]) + 3
    title = "2027 校锦标赛 · " + ("个人赛" if event == "singles" else "团体赛")
    return {
        "id": "d-" + event,
        "version": 3,
        "competitionId": None,
        "title": title,
        "layout": "grid",
        "grid": {"cols": cols, "rows": rows, "cellWidth": 260, "cellHeight": 72},
        "roundLabels": roundLabels,
        "theme": {"accent": "", "cardStyle": "classic", "showSeeds": False, "showTimes": True, "showLegend": True},
        "cards": cards,
        "connections": connections,
    }


def main():
    parser = argparse.ArgumentParser(description="生成 standings.json 与 draws.json")
    parser.add_argument("--check", action="store_true", help="只校验派生文件是否与源数据一致")
    args = parser.parse_args()

    tournament = read_json("tournament.json")
    entrants = read_json("entrants.json")
    schedule = read_json("schedule.json")
    results = read_json("results.json")

    standings = build_standings(tournament, entrants, schedule, results)
    draws = [build_draw("singles", tournament, entrants, schedule, results, standings),
             build_draw("team", tournament, entrants, schedule, results, standings)]

    payloads = {
        "standings.json": json.dumps(standings, ensure_ascii=False, indent=2) + "\n",
        "draws.json": json.dumps(draws, ensure_ascii=False, indent=2) + "\n",
    }

    if args.check:
        drift = []
        for name, text in payloads.items():
            path = os.path.join(DATA, name)
            current = ""
            if os.path.exists(path):
                with open(path, "r", encoding="utf-8") as fh:
                    current = fh.read()
            if current != text:
                drift.append(name)
        if drift:
            print("[FAIL] 派生文件与源数据不一致: " + ", ".join(drift))
            print("       运行 python tools/build_derived.py 重新生成后再提交")
            return 1
        print("[OK] 派生文件与源数据一致")
        return 0

    for name, text in payloads.items():
        write_json(name, json.loads(text))
        print("[WRITE] data/" + name)
    print("[OK] 派生完成：%d 个小组、%d 张晋级图" %
          (len(standings["groups"]), len(draws)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
