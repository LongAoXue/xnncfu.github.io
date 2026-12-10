#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
扫描 audio/ 目录，生成 playlist.json
用法：
    python gen_playlist.py           # 生成 Releases 链接（线上用）
    python gen_playlist.py --local   # 生成本地路径（测试用）
"""

import os
import sys
import json
import argparse
from urllib.parse import quote

# ========== 只改这四行 ==========
OWNER = "longaoxue"
REPO  = "xnncfu.github.io"
TAG   = "music-v1"
AUDIO_DIR = "audio"
# ===============================

OUTPUT = "playlist.json"
AUDIO_EXTS = {".mp3", ".wav", ".flac", ".m4a", ".ogg", ".aac"}


def parse_filename(filename):
    """
    从文件名解析 (title, artist)，支持三种格式：
        001.mp3                          -> ("001", "")
        夜空中最亮的星.mp3                -> ("夜空中最亮的星", "")
        001 - 夜空中最亮的星 - 逃跑计划.mp3 -> ("夜空中最亮的星", "逃跑计划")
    """
    stem = os.path.splitext(filename)[0]
    parts = [p.strip() for p in stem.split("-")]
    if len(parts) >= 3:
        return parts[1], parts[2]
    elif len(parts) == 2:
        return parts[1], ""
    else:
        return stem, ""


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--local", action="store_true",
                        help="生成本地路径 /audio/xxx.mp3（测试用）")
    args = parser.parse_args()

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

    base = (
        f"/{AUDIO_DIR}"
        if args.local
        else f"https://github.com/{OWNER}/{REPO}/releases/download/{TAG}"
    )

    songs = []
    for f in files:
        title, artist = parse_filename(f)
        songs.append({
            "title": title,
            "artist": artist,
            "src": f"{base}/{quote(f)}"
        })

    with open(OUTPUT, "w", encoding="utf-8") as fp:
        json.dump(songs, fp, ensure_ascii=False, indent=2)

    print(f"[完成] 共 {len(songs)} 首 -> {OUTPUT}")
    print(f"[前缀] {base}")


if __name__ == "__main__":
    main()