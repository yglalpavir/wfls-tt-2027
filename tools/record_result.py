"""比赛日录入工具：把一场比赛的结果写入 data/<赛季>/results.json，并自动重建派生数据。

用法（三个位置参数都必填）：
    python tools/record_result.py <场次号> <胜者> <比分>
    python tools/record_result.py m005 任峻贤 3-0 --games 11-6,11-4,11-8
    python tools/record_result.py m031 高三三班一队 3-1 --games 11-7,9-11,11-6,11-8 --walkover
    python tools/record_result.py m005 任峻贤 3-0 --games 11-6,11-4,11-8 --season 2026

说明：
  * 比分写成「胜-负」（胜者视角）。总局分与逐局胜负必须一致，否则拒绝写入。
  * --walkover 表示弃权：只记总局分，不写局分。
  * --season 指定届次，默认 2027；写哪个赛季的 results.json 就重建哪个赛季的派生数据。
  * 写入成功后自动运行 build_derived.py 与 validate.py；任一步失败即回滚，磁盘保持原样。
  * 结果只是本机改动，报送方式仍是提交到仓库（组委会统一推送）。
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")


def read(name):
    with open(os.path.join(DATA, name), "r", encoding="utf-8") as fh:
        return json.load(fh)


def write_atomic(name, payload):
    path = os.path.join(DATA, name)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
    os.replace(tmp, path)


def run(script, *args):
    proc = subprocess.run([sys.executable, os.path.join(ROOT, "tools", script), *args],
                          cwd=ROOT, capture_output=True, text=True,
                          encoding="utf-8", errors="replace")
    return proc.returncode, (proc.stdout or "") + (proc.stderr or "")


def main():
    ap = argparse.ArgumentParser(description="录入一场比赛结果")
    ap.add_argument("schedule_id", help="赛程里的场次号，例如 m005")
    ap.add_argument("winner", help="胜者名称（单打填姓名，团体填队名）")
    ap.add_argument("score", help="总局分，胜者视角，例如 3-0")
    ap.add_argument("--games", default="", help="逐局比分，胜者视角，逗号分隔，例如 11-6,9-11,11-6")
    ap.add_argument("--walkover", action="store_true", help="弃权/退赛：只记总局分，不写局分")
    ap.add_argument("--note", default="", help="备注（可选）")
    ap.add_argument("--season", default=os.environ.get("TT_SEASON", "2027"),
                    help="赛季目录，如 2026 / 2027 / test")
    args = ap.parse_args()

    global DATA
    DATA = os.path.join(ROOT, "data", args.season)

    schedule = read("schedule.json")
    matches = schedule.get("matches") or []
    match = next((m for m in matches if m.get("id") == args.schedule_id), None)
    if not match:
        print("[FAIL] 找不到场次 %s" % args.schedule_id)
        return 1
    competitors = match.get("competitors") or []
    if args.winner not in competitors:
        print("[FAIL] 胜者 %r 不在该场对阵中：%r" % (args.winner, competitors))
        return 1
    loser = competitors[0] if competitors[1] == args.winner else competitors[1]

    try:
        sw, sl = (int(x) for x in args.score.split("-"))
    except ValueError:
        print("[FAIL] 比分格式应为 X-Y，例如 3-0")
        return 1
    games = [g.strip() for g in (args.games or "").split(",") if g.strip()]
    if args.walkover:
        games = []
    else:
        if not games:
            print("[FAIL] 非弃权场次必须提供 --games 逐局比分")
            return 1
        gw = sum(1 for g in games if int(g.split("-")[0]) > int(g.split("-")[1]))
        gl = len(games) - gw
        if (gw, gl) != (sw, sl):
            print("[FAIL] 逐局胜负 %d-%d 与总局分 %s 不一致" % (gw, gl, args.score))
            return 1

    results = read("results.json")
    rows = results.get("results") or []
    if any(r.get("scheduleId") == args.schedule_id for r in rows):
        print("[FAIL] 场次 %s 已有结果；如需更正请先删除旧记录" % args.schedule_id)
        return 1
    record = {
        "scheduleId": args.schedule_id,
        "date": match.get("date"),
        "event": match.get("event"),
        "winner": args.winner,
        "loser": loser,
        "score": args.score,
        "games": games,
    }
    if args.walkover:
        record["walkover"] = True
    if match.get("event") == "team":
        record["unit"] = "team"
    if args.note:
        record["note"] = args.note
    rows.append(record)
    rows.sort(key=lambda r: (r.get("date") or "", r.get("scheduleId") or ""))
    results["results"] = rows
    write_atomic("results.json", results)

    for script, sargs in (("build_derived.py", ("--season", args.season)),
                          ("validate.py", ("--season", args.season))):
        code, out = run(script, *sargs)
        print(out.rstrip())
        if code != 0:
            write_atomic("results.json", {**results, "results": [r for r in rows if r is not record]})
            run("build_derived.py", "--season", args.season)
            print("[ROLLBACK] %s 未通过，结果已回滚" % script)
            return 1

    print("[OK] 已记录：%s %s 胜 %s（%s）" % (args.schedule_id, args.winner, loser, args.score))
    print("     记得把 data/%s/ 下的改动提交回仓库，线上才会更新。" % args.season)
    return 0


if __name__ == "__main__":
    sys.exit(main())
