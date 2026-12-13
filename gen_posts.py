#!/usr/bin/env python3
"""扫描 docs/posts/*.md，生成 docs/posts/index.json"""

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
POSTS = ROOT / "docs" / "posts"

FM_RE = re.compile(r"^---\s*\n(.*?)\n---\s*\n", re.S)


def parse_front_matter(text):
    m = FM_RE.match(text)
    if not m:
        return {}, text
    raw, body = m.group(1), text[m.end():]
    meta = {}
    for line in raw.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or ":" not in line:
            continue
        key, val = line.split(":", 1)
        key, val = key.strip(), val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in "\"'":
            val = val[1:-1]
        if val.startswith("[") and val.endswith("]"):
            inner = val[1:-1].strip()
            val = [x.strip().strip("\"'") for x in inner.split(",") if x.strip()] if inner else []
        meta[key] = val
    return meta, body


def main():
    if not POSTS.exists():
        print(f"目录不存在：{POSTS}")
        sys.exit(1)

    items = []
    for f in sorted(POSTS.glob("*.md")):
        text = f.read_text(encoding="utf-8")
        meta, body = parse_front_matter(text)
        items.append({
            "file": f.name,
            "title": meta.get("title") or f.stem,
            "author": meta.get("author", ""),
            "date": meta.get("date", ""),
            "summary": meta.get("summary", ""),
            "tags": meta.get("tags", []),
            "words": len(re.sub(r"\s", "", body)),
        })

    items.sort(key=lambda x: (x["date"], x["file"]), reverse=True)
    out = POSTS / "index.json"
    out.write_text(
        json.dumps({"items": items}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"共 {len(items)} 篇 -> {out}")


if __name__ == "__main__":
    main()