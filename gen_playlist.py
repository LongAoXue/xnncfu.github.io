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
    from mutagen.flac import FLAC
    from mutagen.mp4 import MP4, MP4Cover
except ImportError:
    MutagenFile = None

# ========== 只改这四行 ==========
OWNER     = "longaoxue"
REPO      = "xnncfu.github.io"
TAG       = "music-v1"
AUDIO_DIR = "audio"
# ===============================

OUTPUT        = "playlist.json"
COVER_DIR     = "images/covers"
DEFAULT_COVER = "/images/covers/default.jpg"
AUDIO_EXTS    = {".mp3", ".wav", ".flac", ".m4a", ".ogg", ".aac"}


def warn(msg):
    print(f"[警告] {msg}", file=sys.stderr)


def parse_filename(filename):
    """从文件名兜底解析歌名/歌手。空段视为无效，退回整段。"""
    stem = os.path.splitext(filename)[0]
    parts = [p.strip() for p in stem.split("-")]
    if len(parts) >= 3:
        return parts[1] or stem, parts[2]
    elif len(parts) == 2:
        return parts[1] or stem, ""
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
    except Exception as e:
        warn(f"{os.path.basename(path)} 读标签失败：{e}")
        return "", ""


def extract_cover(path):
    """导出内嵌封面到 covers/，返回 (URL 路径, 磁盘路径)；没有则返回 ("", "")。"""
    if MutagenFile is None:
        return "", ""
    try:
        audio = MutagenFile(path)
    except Exception as e:
        warn(f"{os.path.basename(path)} 打开失败：{e}")
        return "", ""
    if audio is None:
        return "", ""

    data, ext = None, ".jpg"

    try:
        if isinstance(audio, MP4):
            covr = (audio.tags or {}).get("covr")
            if covr:
                data = bytes(covr[0])
                ext = ".png" if covr[0].imageformat == MP4Cover.FORMAT_PNG else ".jpg"

        elif isinstance(audio, FLAC):
            if audio.pictures:
                pic = audio.pictures[0]
                data = pic.data
                mime = (pic.mime or "").lower()
                ext = ".png" if "png" in mime else ".jpg"

        else:
            tags = getattr(audio, "tags", None)
            if tags is not None and hasattr(tags, "getall"):
                apics = tags.getall("APIC")
                if apics:
                    data = apics[0].data
                    mime = (apics[0].mime or "").lower()
                    ext = ".png" if "png" in mime else ".jpg"
    except Exception as e:
        warn(f"{os.path.basename(path)} 提取封面失败：{e}")
        return "", ""

    if not data:
        return "", ""

    os.makedirs(COVER_DIR, exist_ok=True)
    name = os.path.splitext(os.path.basename(path))[0] + ext
    disk = os.path.join(COVER_DIR, name)

    # 内容一致就不重写，避免 mtime 抖动
    need_write = True
    if os.path.exists(disk) and os.path.getsize(disk) == len(data):
        with open(disk, "rb") as fp:
            need_write = fp.read() != data
    if need_write:
        with open(disk, "wb") as fp:
            fp.write(data)

    return f"/{COVER_DIR}/{quote(name)}", disk


def build_base(mode):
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

    if MutagenFile is None:
        print("[错误] 未安装 mutagen，无法读取标签和封面。")
        print("       请先运行：python -m pip install mutagen")
        print("       不装也能跑，但所有歌都会退化成文件名、封面全丢。")
        sys.exit(1)

    if not os.path.isdir(AUDIO_DIR):
        print(f"[错误] 找不到目录：{AUDIO_DIR}（请在仓库根目录运行）")
        sys.exit(1)

    default_disk = DEFAULT_COVER.lstrip("/")
    if not os.path.exists(default_disk):
        warn(f"默认封面不存在：{default_disk}，无封面的歌会裂图")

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
    no_cover = []

    for f in files:
        full = os.path.join(AUDIO_DIR, f)
        name_title, name_artist = parse_filename(f)
        tag_title, tag_artist = read_tags(full)

        title = tag_title or name_title
        artist = tag_artist or name_artist

        cover_url, _ = extract_cover(full)

        entry = {
            "title":  title,
            "artist": artist,
            "src":    f"{base}/{quote(f)}"
        }

        entry["cover"] = cover_url or DEFAULT_COVER
        if not cover_url:
            no_cover.append(f)

        songs.append(entry)
        mark = "封面✓" if cover_url else "封面✗"
        print(f"  {f}  ->  {title} / {artist or '-'}  [{mark}]")

    with open(OUTPUT, "w", encoding="utf-8") as fp:
        json.dump(songs, fp, ensure_ascii=False, indent=2)

    print(f"[完成] 共 {len(songs)} 首 -> {OUTPUT}")
    print(f"[模式] {mode}")
    if no_cover:
        print(f"[提示] {len(no_cover)} 首无内嵌封面：{', '.join(no_cover)}")


if __name__ == "__main__":
    main()