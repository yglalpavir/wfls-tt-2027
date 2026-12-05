"""生成 sitemap.xml 与 feed.xml（RSS）。

用法：
    python tools/generate_meta.py            # 写入
    python tools/generate_meta.py --check    # CI 门禁：有漂移退出 1

约定（与社团主站相同的坑）：
  * lastmod 只取决于提交历史（HEAD 提交日期）与内容里最新的 date，
    **不能**用 date.today()——sitemap.xml 是提交进仓库的文件，
    用今天做种子会让 gate 每天变红。
  * 因此改了内容要先提交，再运行本脚本。
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from xml.sax.saxutils import escape

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = "https://yglalpavir.github.io/wfls-tt-2027/"

# 公开、可收录页面（admin.html / 404 不进这里）
PAGES = [
    "index.html",
    "schedule.html",
    "results.html",
    "team.html",
    "singles.html",
    "entrants.html",
    "rules.html",
    "committee.html",
    "news.html",
    "news-detail.html",
    "enroll.html",
    "register.html",
]


def git_head_lastmod():
    try:
        out = subprocess.run(["git", "log", "-1", "--format=%cI"], cwd=ROOT,
                             capture_output=True, text=True, encoding="utf-8")
        if out.returncode == 0 and out.stdout.strip():
            return out.stdout.strip()[:10]
    except Exception:  # noqa: BLE001
        pass
    return "2026-12-05"


def newest_content_date():
    dates = []
    index_path = os.path.join(ROOT, "data", "news", "index.json")
    if os.path.exists(index_path):
        with open(index_path, "r", encoding="utf-8") as fh:
            for row in json.load(fh):
                if row.get("date"):
                    dates.append(row["date"])
    return max(dates) if dates else None


def build_sitemap(lastmod):
    lines = ['<?xml version="1.0" encoding="UTF-8"?>',
             '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
    for page in PAGES:
        lines.append("\t<url>")
        lines.append("\t\t<loc>%s%s</loc>" % (SITE, page))
        lines.append("\t\t<lastmod>%s</lastmod>" % lastmod)
        lines.append("\t</url>")
    lines.append("</urlset>")
    return "\n".join(lines) + "\n"


def build_feed(lastmod):
    index_path = os.path.join(ROOT, "data", "news", "index.json")
    items = []
    if os.path.exists(index_path):
        with open(index_path, "r", encoding="utf-8") as fh:
            rows = json.load(fh)
        items = [r for r in rows if r.get("visible", True) is not False][:20]
    lines = ['<?xml version="1.0" encoding="UTF-8"?>',
             '<rss version="2.0">',
             '  <channel>',
             '    <title>武汉外国语学校2027年校乒乓球锦标赛</title>',
             '    <link>%s</link>' % SITE,
             '    <description>2027 年校乒乓球锦标赛赛程、战报与通知</description>',
             '    <language>zh-CN</language>',
             '    <lastBuildDate>%s</lastBuildDate>' % lastmod]
    for it in items:
        link = "%snews-detail.html?id=%s" % (SITE, escape(str(it.get("id") or "")))
        lines += [
            "    <item>",
            "      <title>%s</title>" % escape(str(it.get("title") or "")),
            "      <link>%s</link>" % link,
            '      <guid isPermaLink="true">%s</guid>' % link,
            "      <pubDate>%s</pubDate>" % (it.get("date") or lastmod),
            "      <description>%s</description>" % escape(str(it.get("excerpt") or "")),
            "    </item>"
        ]
    lines += ["  </channel>", "</rss>"]
    return "\n".join(lines) + "\n"


def main():
    ap = argparse.ArgumentParser(description="生成 sitemap.xml 与 feed.xml")
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()

    lastmod = git_head_lastmod()
    content_date = newest_content_date()
    if content_date and content_date > lastmod:
        lastmod = content_date

    payloads = {
        "sitemap.xml": build_sitemap(lastmod),
        "feed.xml": build_feed(lastmod),
    }

    if args.check:
        drift = []
        for name, text in payloads.items():
            path = os.path.join(ROOT, name)
            current = ""
            if os.path.exists(path):
                with open(path, "r", encoding="utf-8") as fh:
                    current = fh.read()
            if current != text:
                drift.append(name)
        if drift:
            print("[FAIL] 元数据与内容不同步: " + ", ".join(drift))
            print("       运行 python tools/generate_meta.py 重新生成后再提交")
            return 1
        print("[OK] sitemap.xml / feed.xml 与内容一致（lastmod %s）" % lastmod)
        return 0

    for name, text in payloads.items():
        with open(os.path.join(ROOT, name), "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        print("[WRITE] " + name)
    print("[OK] lastmod = %s" % lastmod)
    return 0


if __name__ == "__main__":
    sys.exit(main())
