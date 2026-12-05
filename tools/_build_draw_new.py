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


