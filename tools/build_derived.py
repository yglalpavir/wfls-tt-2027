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
DATA = os.path.join(ROOT, "data", os.environ.get("TT_SEASON", "2027"))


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

    # 并列时的顺序：优先按报名种子（有种子即按种子），否则按赛程出现顺序
    seed_of = {}
    for e in (entrants or {}).get("entries") or []:
        if e.get("event") == "singles" and e.get("seed"):
            seed_of[e["realName"]] = int(e["seed"])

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
        # 排序 hint：有种子按种子，没有种子的排在后面（保持赛程顺序）
        hint = sorted(groups[g], key=lambda n: (seed_of.get(n, 999), groups[g].index(n)))
        ordered = sort_rows(rows, hint)
        expected = len(groups[g]) * (len(groups[g]) - 1) // 2
        played = sum(r["played"] for r in rows) // 2
        complete = played >= expected and expected > 0
        for i, row in enumerate(ordered):
            row["rank"] = i + 1
            # 出线标记只在该组打完之后才有意义，避免 0 场就显示「出线」
            row["qualified"] = bool(complete and i < advance)
            row["gamesDiff"] = row["gamesWon"] - row["gamesLost"]
            row["pointsDiff"] = row["pointsWon"] - row["pointsLost"]
        out_groups.append({"name": g, "advance": advance, "complete": complete, "rows": ordered})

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
    team_played = sum(r["played"] for r in team_rows) // 2
    team_expected = len(team_names) * (len(team_names) - 1) // 2
    team_complete = team_expected > 0 and team_played >= team_expected
    for i, row in enumerate(team_ordered):
        row["rank"] = i + 1
        row["qualified"] = bool(team_complete and i < 2)
        row["gamesDiff"] = row["gamesWon"] - row["gamesLost"]
        row["pointsDiff"] = row["pointsWon"] - row["pointsLost"]

    return {
        "version": 1,
        "generatedFrom": "data/schedule.json + data/results.json",
        "groups": out_groups,
        "team": {"name": "团体", "complete": team_complete, "rows": team_ordered},
    }


# ---------------------------------------------------------------- 晋级图


def note_card(cid, col, order, text):
    return {"id": cid, "type": "note", "col": col, "row": 0, "round": col, "order": order, "text": text}


def _card_for(m, res, col, order, names):
    """把一条赛程 + 可选结果转成 v3 match 卡片。"""
    card = {
        "id": m["id"],
        "col": col,
        "row": order * 2,
        "round": col,
        "order": order,
        "player1": {"name": names[0]},
        "player2": {"name": names[1]},
        "score": (res or {}).get("score", ""),
        "games": (res or {}).get("games", []),
        "winner": None,
        "status": "final" if res else "scheduled",
    }
    if m.get("date") and m.get("startTime"):
        card["time"] = "%s %s" % (m.get("date"), m.get("startTime"))
    if res:
        if res.get("winner") == names[0]:
            card["winner"] = 1
        elif res.get("winner") == names[1]:
            card["winner"] = 2
    return card


def build_draw(event, tournament, entrants, schedule, results, standings):
    """构造 v3 晋级图 = **只含淘汰赛**。

    小组赛的对阵归属已由各小组积分表（standings.json）表达，
    这里只排淘汰赛：个人赛 八强 → 半决赛 → 决赛/季军赛；
    团体赛 决赛/季军赛。未定对阵保留「A组第1」「八强赛第1场胜者」等占位文本，
    小组赛结束后由组委会把这些占位换成真实姓名（并用 tools/record_result.py 录结果）。
    """
    matches = [m for m in (schedule.get("matches") or []) if m.get("event") == event]
    by_id = {m["id"]: m for m in matches}
    res_by_id = {}
    for r in results.get("results") or []:
        if r.get("event") == event and r.get("scheduleId") in by_id:
            res_by_id[r["scheduleId"]] = r

    ko = [m for m in matches if m.get("stage") == "ko"]

    def ko_rank(m):
        label = m.get("roundLabel") or ""
        # 同一列内：决赛排在季军赛之前，其余按时间
        return 1 if label.startswith("季军") else 0

    ko.sort(key=lambda m: (m.get("date") or "", m.get("startTime") or "", ko_rank(m), m.get("id") or ""))

    cards = []
    connections = []
    roundLabels = {}

    def col_of(m):
        label = m.get("roundLabel") or ""
        if event != "singles":
            return 0
        if label.startswith("八强"):
            return 0
        if label.startswith("半决赛"):
            return 1
        # 决赛与季军赛同处最后一列：两条线都从半决赛向右引出，不会在半决赛列里绕回
        return 2

    label_map = {0: "八强赛", 1: "半决赛", 2: "决赛 / 季军赛"} if event == "singles" else {0: "决赛 / 季军赛"}

    order_by_col = {}
    for m in ko:
        col = col_of(m)
        roundLabels[str(col)] = label_map.get(col, "淘汰赛")
        order_by_col[col] = order_by_col.get(col, 0) + 1
        cards.append(_card_for(m, res_by_id.get(m["id"]), col, order_by_col[col],
                               m.get("competitors") or ["待定", "待定"]))

    for m in ko:
        for src in m.get("from") or []:
            if src in by_id:
                connections.append({"from": src, "to": m["id"]})

    cols = max([c.get("col", 0) for c in cards] or [0]) + 1
    rows = max([c.get("row", 0) for c in cards] or [0]) + 3
    title = "2027 校锦标赛 · " + ("个人赛淘汰赛" if event == "singles" else "团体赛决赛")
    return {
        "id": "d-" + event,
        "version": 3,
        "competitionId": None,
        "title": title,
        # auto 布局：按 round 分列、按 order 纵向排布并整体居中
        "layout": "auto",
        "grid": {"cols": cols, "rows": rows, "cellWidth": 300, "cellHeight": 74},
        "roundLabels": roundLabels,
        "theme": {"accent": "", "cardStyle": "classic", "showSeeds": False, "showTimes": True, "showLegend": True},
        "cards": cards,
        "connections": connections,
    }


def main():
    parser = argparse.ArgumentParser(description="生成 standings.json 与 draws.json")
    parser.add_argument("--check", action="store_true", help="只校验派生文件是否与源数据一致")
    parser.add_argument("--season", default=os.environ.get("TT_SEASON", "2027"), help="赛季目录，如 2026 / 2027")
    args = parser.parse_args()
    global DATA
    DATA = os.path.join(ROOT, "data", args.season)

    tournament = read_json("tournament.json")
    entrants = read_json("entrants.json")
    schedule = read_json("schedule.json")
    results = read_json("results.json")

    standings = build_standings(tournament, entrants, schedule, results)
    has_ko = any(m.get("stage") == "ko" for m in (schedule.get("matches") or []))
    if has_ko:
        draws = [build_draw("singles", tournament, entrants, schedule, results, standings),
                 build_draw("team", tournament, entrants, schedule, results, standings)]
    else:
        # 筹备中的赛季：还没有淘汰赛对阵，输出空数组（前端会显示「对阵表尚未生成」）
        draws = []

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
