#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
扫描 audio/ 目录，生成 playlist.json

用法：
    python gen_playlist.py            # 生成 GitHub Releases 直链（默认）
    python gen_playlist.py --proxy    # 生成 Pages Functions 反代路径（推荐）
    python gen_playlist.py --local    # 生成本地路径（本地测试用）
"""

import os
import sys
import json
import argparse
from urllib.parse import quote

try:
    from mutagen import File as MutagenFile
except ImportError:
    MutagenFile = None

# ========== 只改这四行 ==========
OWNER     = "longaoxue"
REPO      = "xnncfu.github.io"
TAG       = "music-v1"
AUDIO_DIR = "audio"
# ===============================

OUTPUT     = "playlist.json"
AUDIO_EXTS = {".mp3", ".wav", ".flac", ".m4a", ".ogg", ".aac"}


def parse_filename(filename):
    """
    从文件名解析 (title, artist)，支持三种格式：
        001.mp3                            -> ("001", "")
        夜空中最亮的星.mp3                  -> ("夜空中最亮的星", "")
        001 - 夜空中最亮的星 - 逃跑计划.mp3  -> ("夜空中最亮的星", "逃跑计划")
    """
    stem = os.path.splitext(filename)[0]
    parts = [p.strip() for p in stem.split("-")]
    if len(parts) >= 3:
        return parts[1], parts[2]
    elif len(parts) == 2:
        return parts[1], ""
    else:
        return stem, ""


def read_tags(path):
    """读内嵌标签，任何异常都返回空串。"""
    if MutagenFile is None:
        return "", ""
    try:
        audio = MutagenFile(path, easy=True)
        if not audio:
            return "", ""

        def pick(key):
            val = audio.get(key)
            return val[0].strip() if val else ""

        return pick("title"), pick("artist")
    except Exception:
        return "", ""


def build_base(mode):
    """根据模式返回 src 前缀"""
    if mode == "local":
        return f"/{AUDIO_DIR}"
    if mode == "proxy":
        return "/api/audio"
    return f"https://github.com/{OWNER}/{REPO}/releases/download/{TAG}"


def main():
    parser = argparse.ArgumentParser(description="生成 playlist.json")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--local", action="store_true",
                       help="生成本地路径 /audio/xxx.mp3（本地测试用）")
    group.add_argument("--proxy", action="store_true",
                       help="生成反代路径 /api/audio/xxx.mp3（线上推荐）")
    args = parser.parse_args()

    mode = "proxy" if args.proxy else ("local" if args.local else "release")

    if not os.path.isdir(AUDIO_DIR):
        print(f"[错误] 找不到目录：{AUDIO_DIR}（请在仓库根目录运行）")
        sys.exit(1)

    files = sorted(
        f for f in os.listdir(AUDIO_DIR)
        if os.path.splitext(f)[1].lower() in AUDIO_EXTS
        and not f.startswith(".")
    )

    if not files:
        print(f"[错误] {AUDIO_DIR}/ 里没有音频文件")
        sys.exit(1)

    base = build_base(mode)

    songs = []
    for f in files:
        name_title, name_artist = parse_filename(f)
        tag_title, tag_artist = read_tags(os.path.join(AUDIO_DIR, f))

        title = tag_title or name_title
        artist = tag_artist or name_artist

        songs.append({
            "title":  title,
            "artist": artist,
            "src":    f"{base}/{quote(f)}"
        })
        print(f"  {f}  ->  {title} / {artist or '-'}")

    with open(OUTPUT, "w", encoding="utf-8") as fp:
        json.dump(songs, fp, ensure_ascii=False, indent=2)

    print(f"[完成] 共 {len(songs)} 首 -> {OUTPUT}")
    print(f"[模式] {mode}")
    print(f"[前缀] {base}")
    print(f"[示例] {songs[0]['src']}")


if __name__ == "__main__":
    main()