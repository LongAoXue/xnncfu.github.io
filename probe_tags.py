import glob
from mutagen.id3 import ID3

for f in sorted(glob.glob("audio/*.mp3")):
    try:
        t = ID3(f)
        title = str(t.get("TIT2", "(无标题)"))
        artist = str(t.get("TPE1", "(无歌手)"))
        cover = "有封面" if t.getall("APIC") else "无封面"
        print(f"{f} | {title} | {artist} | {cover}")
    except Exception as e:
        print(f"{f} | 读取失败: {e}")
