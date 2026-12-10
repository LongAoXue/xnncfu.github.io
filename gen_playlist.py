#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
扫描 audio/ 目录，生成 playlist.json

用法：
    python gen_playlist.py            # 生成 GitHub Releases 直链（默认）
    python gen_playlist.py --proxy    # 生成 Pages Functions 反代路径（推荐）
    python gen_playlist.py --local    # 生成本地路径（本地测试用）

歌名/歌手优先读 ID3 标签，读不到再退回文件名解析。
封面优先用 images/covers/<文件名>.jpg，没有就用 images/covers/default.jpg。
"""

import os
import sys
import json
import argparse
from urllib.parse import quote

try:
    from mutagen.id3 import ID3
except ImportError:
    ID3 = None

# ========== 只改这几行 ==========
OWNER         = "longaoxue"
REPO          = "xnncfu.github.io"
TAG           = "music-v1"
AUDIO_DIR     = "audio"
COVER_DIR     = "images/covers"
DEFAULT_COVER = "default.jpg"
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
    """读 ID3 标签，返回 (title, artist)；读不到返回 (None, None)"""
    if ID3 is None or not path.lower().endswith(".mp3"):
        return None, None
    try:
        tags = ID3(path)
    except Exception:
        return None, None
    title = str(tags.get("TIT2", "")).strip() or None
    artist = str(tags.get("TPE1", "")).strip() or None
    return title, artist


def cover_for(filename):
    """有专属封面就用，没有就退回默认封面"""
    stem = os.path.splitext(filename)[0]
    own = os.path.join(COVER_DIR, stem + ".jpg")
    name = stem + ".jpg" if os.path.isfile(own) else DEFAULT_COVER
    return f"/{COVER_DIR}/{quote(name)}"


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
    used_id3 = used_name = 0
    for f in files:
        t_title, t_artist = read_tags(os.path.join(AUDIO_DIR, f))
        f_title, f_artist = parse_filename(f)
        title = t_title or f_title
        artist = t_artist or f_artist
        if t_title or t_artist:
            used_id3 += 1
        else:
            used_name += 1
        songs.append({
            "title":  title,
            "artist": artist,
            "cover":  cover_for(f),
            "src":    f"{base}/{quote(f)}"
        })

    with open(OUTPUT, "w", encoding="utf-8") as fp:
        json.dump(songs, fp, ensure_ascii=False, indent=2)

    print(f"[完成] 共 {len(songs)} 首 -> {OUTPUT}")
    print(f"[模式] {mode}")
    print(f"[前缀] {base}")
    print(f"[标签] ID3 {used_id3} 首 / 文件名 {used_name} 首")
    print(f"[示例] {songs[0]['title']} - {songs[0]['artist']} | {songs[0]['cover']}")


if __name__ == "__main__":
    main()