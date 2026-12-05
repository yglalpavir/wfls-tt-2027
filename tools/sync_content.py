"""内容索引生成器：data/news/{id}/{id}.json → data/news/index.json + search.json。

与社团主站的 sync_content.py 同构（一个文件夹一条内容、生成物不得手改），
但只保留本站需要的字段：id / date / title / excerpt / content / tag / media / visible。

用法：
    python tools/sync_content.py            # 生成
    python tools/sync_content.py --check    # 只比对（CI 门禁），有漂移退出 1

字段约定见 docs/tech/content.md。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NEWS = os.path.join(ROOT, "data", "news")

TAG_WHITELIST = {"notice", "change", "report", "result", "schedule"}
REQUIRED = ("id", "date", "title", "excerpt", "tag")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
MEDIA_REF_RE = re.compile(r"\{\{media:([\w\-]+)\}\}")

FAILS = []


def fail(msg):
    FAILS.append(msg)


def entry_paths():
    if not os.path.isdir(NEWS):
        return []
    out = []
    for name in sorted(os.listdir(NEWS)):
        d = os.path.join(NEWS, name)
        if not os.path.isdir(d):
            continue
        f = os.path.join(d, name + ".json")
        if os.path.exists(f):
            out.append(f)
        else:
            fail("内容目录 %s 下缺少同名文件 %s.json" % (name, name))
    return out


def read_item(path):
    rel = os.path.relpath(path, ROOT).replace("\\", "/")
    try:
        with open(path, "r", encoding="utf-8") as fh:
            item = json.load(fh)
    except Exception as exc:  # noqa: BLE001
        fail("%s 不是合法 JSON: %s" % (rel, exc))
        return None
    for key in REQUIRED:
        if not item.get(key):
            fail("%s 缺少必填字段 %s" % (rel, key))
    if item.get("date") and not DATE_RE.match(item["date"]):
        fail("%s 的 date 不是 YYYY-MM-DD" % rel)
    if item.get("tag") and item["tag"] not in TAG_WHITELIST:
        fail("%s 的 tag %r 不在白名单 %r" % (rel, item["tag"], sorted(TAG_WHITELIST)))
    folder = os.path.basename(os.path.dirname(path))
    if item.get("id") != folder:
        fail("%s 的 id（%r）必须与目录名（%r）一致" % (rel, item.get("id"), folder))
    media_ids = {m.get("mid") for m in (item.get("media") or []) if m.get("mid")}
    for ref in MEDIA_REF_RE.findall(item.get("content") or ""):
        if ref.isdigit():
            idx = int(ref)
            if idx < 1 or idx > len(item.get("media") or []):
                fail("%s 的 {{media:%s}} 找不到对应附件" % (rel, ref))
        elif ref not in media_ids:
            fail("%s 的 {{media:%s}} 找不到 mid 匹配的附件" % (rel, ref))
    return item


def build_index(items):
    rows = []
    for it in items:
        rows.append({
            "id": it.get("id"),
            "date": it.get("date"),
            "title": it.get("title"),
            "excerpt": it.get("excerpt"),
            "tag": it.get("tag"),
            "visible": it.get("visible", True) is not False,
            "media": it.get("media") or [],
        })
    rows.sort(key=lambda r: (r.get("date") or "", r.get("id") or ""), reverse=True)
    return rows


def build_search(items):
    rows = []
    for it in items:
        body = it.get("content") or ""
        body = MEDIA_REF_RE.sub("", body)
        rows.append({
            "id": it.get("id"),
            "date": it.get("date"),
            "title": it.get("title"),
            "excerpt": it.get("excerpt"),
            "tag": it.get("tag"),
            "visible": it.get("visible", True) is not False,
            "content": body,
        })
    rows.sort(key=lambda r: (r.get("date") or "", r.get("id") or ""), reverse=True)
    return rows


def dump(payload):
    return json.dumps(payload, ensure_ascii=False, indent=2) + "\n"


def write(name, text):
    with open(os.path.join(NEWS, name), "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)


def main():
    ap = argparse.ArgumentParser(description="生成资讯索引")
    ap.add_argument("--check", action="store_true", help="只校验，不写盘")
    args = ap.parse_args()

    items = [it for it in (read_item(p) for p in entry_paths()) if it]
    if FAILS:
        for f in FAILS:
            print("  [FAIL] " + f)
        print("\n内容校验失败：%d 项" % len(FAILS))
        return 1

    payloads = {
        "index.json": dump(build_index(items)),
        "search.json": dump(build_search(items)),
    }

    if args.check:
        drift = []
        for name, text in payloads.items():
            path = os.path.join(NEWS, name)
            current = ""
            if os.path.exists(path):
                with open(path, "r", encoding="utf-8") as fh:
                    current = fh.read()
            if current != text:
                drift.append(name)
        if drift:
            print("[FAIL] 内容索引与源文件不一致: " + ", ".join(drift))
            print("       运行 python tools/sync_content.py 重新生成后再提交")
            return 1
        print("[OK] 内容索引与源文件一致（%d 条）" % len(items))
        return 0

    for name, text in payloads.items():
        write(name, text)
        print("[WRITE] data/news/" + name)
    print("[OK] 已索引 %d 条资讯" % len(items))
    return 0


if __name__ == "__main__":
    sys.exit(main())
