"""从 Supabase 导出报名名单到 data/entrants.json。

⚠ 需要 service_role key（绕过 RLS），**只能在本机运行**：
   在仓库根目录放 .env：
       SUPABASE_URL=https://xxxx.supabase.co
       SUPABASE_SERVICE_ROLE_KEY=eyJ...
   .env 已在 .gitignore 里，绝不提交。

用法：
    python tools/export_entries.py            # 导出并写入
    python tools/export_entries.py --check    # 只比较差异，不写盘

导出后建议接着跑：
    python tools/build_derived.py
    python tools/validate.py
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from datetime import date

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")


def load_env():
    path = os.path.join(ROOT, ".env")
    if not os.path.exists(path):
        return {}
    out = {}
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def fetch(url, key, table, query):
    req = urllib.request.Request(
        url.rstrip("/") + "/rest/v1/" + table + "?" + query,
        headers={"apikey": key, "Authorization": "Bearer " + key, "Accept": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def build_payload(entries, teams):
    team_name = {t["id"]: t["name"] for t in teams}
    out = []
    for e in entries:
        row = {
            "regId": "e" + str(e["id"]).replace("-", "")[:8],
            "realName": e["real_name"],
            "grade": e["grade"],
            "className": e["class_name"],
            "event": e["event"],
            "source": e.get("source") or "self",
        }
        if e.get("team_id"):
            row["teamId"] = e["team_id"]
            row["teamName"] = team_name.get(e["team_id"], "")
        if e.get("club_uid"):
            row["clubUid"] = e["club_uid"]
        out.append(row)

    # 单打按报名时间排种子（组委会可后续手改 seed）
    singles = sorted([r for r in out if r["event"] == "singles"], key=lambda r: r["regId"])
    for i, r in enumerate(singles, start=1):
        r["seed"] = i
    out = singles + [r for r in out if r["event"] == "team"]

    return {
        "version": 1,
        "exportedAt": date.today().isoformat(),
        "note": "报名名单快照。线上报名写入后导出到本文件，再由生成器推导对阵与积分表；visible=false 的条目不在前台展示。",
        "entries": out,
    }


def main():
    ap = argparse.ArgumentParser(description="导出报名名单")
    ap.add_argument("--check", action="store_true", help="只比较，不写盘")
    ap.add_argument("--season", default=os.environ.get("TT_SEASON", "2027"),
                    help="赛季目录，如 2026 / 2027 / test")
    args = ap.parse_args()

    global DATA
    DATA = os.path.join(ROOT, "data", args.season)

    env = {**load_env(), **os.environ}
    url = env.get("SUPABASE_URL")
    key = env.get("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        print("[FAIL] 缺少 SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY（写在仓库根目录的 .env 里，不会入库）")
        return 1

    # 只导出所选赛季：报名的赛季列决定归属，导出别的届不会串数据
    try:
        entries = fetch(url, key, "entries",
                        "season=eq.%s&status=eq.confirmed&select=*&order=created_at.asc" % args.season)
        teams = fetch(url, key, "teams", "season=eq.%s&status=neq.dissolved&select=id,name" % args.season)
    except urllib.error.HTTPError as exc:
        print("[FAIL] 读取失败（HTTP %s），请检查 key 与项目地址" % exc.code)
        return 1
    except Exception as exc:  # noqa: BLE001
        print("[FAIL] 读取失败：%s" % exc)
        return 1

    payload = build_payload(entries, teams)
    text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    path = os.path.join(DATA, "entrants.json")
    rel = "data/%s/entrants.json" % args.season

    if args.check:
        current = ""
        if os.path.exists(path):
            with open(path, "r", encoding="utf-8") as fh:
                current = fh.read()
        if current != text:
            print("[DIFF] 线上名单与 %s 不一致（%d 条线上 / %d 条本地）"
                  % (rel, len(entries), len(json.loads(current or '{"entries":[]}')["entries"])))
            return 1
        print("[OK] 线上名单与本地一致（%s，%d 条）" % (rel, len(entries)))
        return 0

    os.makedirs(DATA, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    print("[WRITE] %s（%d 条）" % (rel, len(entries)))
    print("       接着运行 python tools/build_derived.py --season %s && python tools/validate.py --season %s"
          % (args.season, args.season))
    return 0


if __name__ == "__main__":
    sys.exit(main())
