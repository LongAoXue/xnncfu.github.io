import os, json

BASE = "https://github.com/longaoxue/xnncfu.github.io/releases/download/music-v1"
songs = []

for f in sorted(os.listdir("audio")):
    if f.lower().endswith(".mp3"):
        num = f[:-4]
        songs.append({
            "title": f"歌曲 {num}",   # 之后替换成真实歌名
            "artist": "",
            "src": f"{BASE}/{f}"
        })

with open("playlist.json", "w", encoding="utf-8") as fp:
    json.dump(songs, fp, ensure_ascii=False, indent=2)

print(f"生成 {len(songs)} 首")