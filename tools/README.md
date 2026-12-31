# 加歌工具

一条命令把一首歌加进站里：读标签 → 自动编号 → 传 Release → 写歌单 → 自检 → 提交推送。

```
node tools/add-song.mjs "D:\歌\新歌.flac"
```

**批量**（一次加一整个文件夹）：

```
node tools/add-song.mjs "D:\歌\*.flac"
node tools/add-song.mjs "D:\歌\*.mp3" "D:\歌\*.m4a"
node tools/add-song.mjs "D:\歌\a.flac" "D:\歌\b.flac"
```

通配符由工具自己展开（PowerShell 不会展开，直接传过去就行），只挑音频文件，`.lrc`、封面图会被忽略；
编号按文件名顺序往后排，最后统一提交推送一次。批量时不能用 `--title / --artist / --id / --lrc`
（每首的参数不一样），单首才用。想先看看会加哪些：末尾加 `--dry`。

## 它会做什么

1. 读音频标签（FLAC / MP3 内置解析，不需要装 ffmpeg），读出歌名和歌手；
   读不到就用文件名 `歌手 - 歌名` 兜底；
2. 自动取下一个编号（现在最大 021，所以新歌是 022），资产名统一 `022.flac`（英文数字名，
   中文名上传会被 GitHub 清洗成 `-.-`，别再用了）；
3. 同目录有同名 `.lrc` 就一起收录成 `lyrics/022.lrc`；
4. 先删 Release 里的同名旧资产，再上传新文件；
5. 大文件（≥8MB）自动压一份 160k AAC 的 `<编号>.m4a` 给网页播放，原文件照样留在 Release 里，
   歌单里 `src` 指向轻量版、`hq` 留着原文件路径；
6. 上传后回查资产大小，和本地一致才写 `playlist.json`（不一致就中止，不写坏歌单）；
7. `git add/commit/push`，推送失败自动重试。

> 压缩这一步要 ffmpeg。装了并在 PATH 里，或设 `FFMPEG_PATH=D:\ffmpeg\bin\ffmpeg.exe` 就会自动压；
> 没装就照旧直传原文件，网页播放会有明显缓冲。用 `--no-lite` 可强制不压。

完事等 1 分钟左右 Cloudflare Pages 部署好，刷新页面就能放。

## 常用参数

```
node tools/add-song.mjs "新歌.flac" --title "歌名" --artist "歌手"   # 标签读不准时手动指定
node tools/add-song.mjs "新歌.flac" --lrc "D:\词\新歌.lrc"           # 指定歌词
node tools/add-song.mjs "新歌.flac" --cover "/images/covers/022.jpg" # 指定封面
node tools/add-song.mjs "新歌.flac" --dry                           # 只预览，不写不传
node tools/add-song.mjs "新歌.flac" --no-push                       # 只改本地，自己提交
node tools/add-song.mjs "新歌.flac" --replace --id 015              # 替换已有编号的音频
```

## 上传需要 GitHub 令牌

上传 Release 和推送代码要用一个有 `repo` 权限的 GitHub Personal Access Token。
优先级：`--token` > 环境变量 `GITHUB_TOKEN` > `%USERPROFILE%\.music-gh-token` 文件 >
**本机 git 里已存的 GitHub 凭据**（平时能用 `git push` 就说明有，工具会自动拿来用）。

所以最常见的情况是：什么都不用配，直接跑。真没有凭据时再任选一种：

1. 存成文件，之后完全不用管：
   ```
   notepad %USERPROFILE%\.music-gh-token
   ```
   把令牌粘进去存盘（只有一行）。
2. 每次命令行带上：`--token ghp_xxx`
3. 设置环境变量 `GITHUB_TOKEN`。

令牌在 GitHub → 头像 → Settings → Developer settings → Personal access tokens →
Tokens (classic) → Generate new token，勾选 `repo`，有效期自己定。

令牌等于密码，别写进仓库文件里，别发到聊天里。

## 歌词

见 `lyrics/README.md`。
