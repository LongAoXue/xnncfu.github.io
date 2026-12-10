# 个人网站 · 音乐页维护手册

线上地址：https://www.myxnncfu.ccwu.cc/music

---

## 一、架构总览

| 组件 | 作用 | 位置 |
|:---:|:---:|:---:|
| 源码仓库 | 网站代码 + 歌单元数据 | GitHub `LongAoXue/xnncfu.github.io` |
| 音频真源 | 存放所有 mp3 | GitHub Releases，tag `music-v1` |
| 反代函数 | 把 Release 附件转成可播放音频流 | `functions/api/audio/[file].js` |
| 部署平台 | 自动构建发布 | Cloudflare Pages 项目 `xnncfu-github-io` |
| 域名 | 对外访问 | `www.myxnncfu.ccwu.cc`（Cloudflare DNS） |

**数据流**：浏览器请求 `/api/audio/001.mp3` → Cloudflare Function 转发到 GitHub Release → 改写响应头（`audio/mpeg` + `accept-ranges`）→ 返回给播放器。

**为什么需要反代**：GitHub Release 直链返回 `application/octet-stream` + `Content-Disposition: attachment`，浏览器会强制下载而不是播放。反代就是为了改这两个头。

---

## 二、三条铁律

1. **音频文件名永不改**。`001.mp3` 就是它的身份证，改名等于换 URL，缓存全废。歌名、歌手、封面全部写在 `playlist.json` 和 `images/covers/` 里。
2. **`audio/` 目录不进 git**。`.gitignore` 里写的是 `/audio/`（前导斜杠，只忽略根目录）。注意不能写成 `audio/`，那样会连带忽略 `functions/api/audio/`，反代代码就提交不上去了——这个坑踩过一次。
3. **`playlist.json` 永远由脚本生成**，不手改。手改会在下次跑脚本时被覆盖。

---

## 三、新电脑接手（环境准备）

### 通用步骤

```bash
git clone https://github.com/LongAoXue/xnncfu.github.io.git
cd xnncfu.github.io
```

### 安装依赖

**GitHub CLI**（用于管理 Release）

```bash
# Ubuntu
sudo apt install gh -y

# Windows
winget install GitHub.cli
```

登录：

```bash
gh auth login
# 选 GitHub.com → HTTPS → Yes → Login with a web browser
gh auth status   # 看到 ✓ Logged in 即可
```

**Python 依赖**

```bash
pip install mutagen
# Ubuntu 若报 externally-managed-environment：
pip install mutagen --break-system-packages
# 或
sudo apt install python3-mutagen -y
```

### 拉取音频（可选）

只在需要扫 ID3 或改标签时才需要本地有音频：

```bash
mkdir -p audio
gh release download music-v1 -D audio -p '*.mp3' --skip-existing
```

`--skip-existing` 是增量同步，已下过的跳过。想覆盖同名文件加 `--clobber`。

> 网络慢的话不必全量拉，用到哪首拉哪首：
> `gh release download music-v1 -D audio -p '001.mp3' --clobber`

---

## 四、日常操作

### 4.1 增加歌曲

**第 1 步**：准备好 mp3，命名为下一个序号（当前最大号 +1，三位数补零，如 `003.mp3`）。放进 `audio/` 目录。

**第 2 步**：检查/补全 ID3 标签（歌名、歌手）。工具任选：

- Windows：Mp3tag（图形界面，批量改很方便）
- Linux：`mid3v2 -t "歌名" -a "歌手" audio/003.mp3`

**第 3 步**：上传到 Release

```bash
gh release upload music-v1 audio/003.mp3
```

**第 4 步**：重新生成歌单

```bash
python3 gen_playlist.py --proxy
```

**第 5 步**：提交推送

```bash
git add playlist.json
git commit -m "新增歌曲 003"
git push
```

等 1 分钟左右 Cloudflare 自动部署完成，刷新 `/music` 即可看到。

---

### 4.2 删除歌曲

**第 1 步**：从 Release 删掉音频

```bash
gh release delete-asset music-v1 003.mp3 -y
```

**第 2 步**：删本地副本和专属封面（如果有）

```bash
rm -f audio/003.mp3 images/covers/003.jpg
```

**第 3 步**：重新生成歌单并推送

```bash
python3 gen_playlist.py --proxy
git add playlist.json
git rm --cached images/covers/003.jpg 2>/dev/null || true
git commit -m "删除歌曲 003"
git push
```

> 注意：删歌后序号会出现空缺（比如 001、002、004）。**这是正常的，不要为了补齐而重命名后面的文件**，否则所有 URL 都变了。

---

### 4.3 修改歌名 / 歌手

两种方式，按情况选：

**方式 A：改 ID3 标签（推荐，源头干净）**

```bash
# Linux
mid3v2 -t "新的歌名" -a "新的歌手" audio/001.mp3

# Windows 用 Mp3tag 图形界面改
```

改完重新上传覆盖：

```bash
gh release upload music-v1 audio/001.mp3 --clobber
python3 gen_playlist.py --proxy
git add playlist.json
git commit -m "修正 001 的歌名"
git push
```

**方式 B：直接改 `playlist.json`（临时应急）**

只改 json 不改 ID3 的话，下次跑脚本会被覆盖回去。所以要么改完别再跑脚本，要么就老老实实走方式 A。

---

### 4.4 更换封面

**默认封面**：`images/covers/default.jpg`，所有没有专属封面的歌都用它。想全局换风格，直接替换这个文件。

**单首专属封面**：放一张图到 `images/covers/`，文件名跟音频同名（`001.mp3` → `001.jpg`），然后重跑脚本：

```bash
python3 gen_playlist.py --proxy
git add images/covers/001.jpg playlist.json
git commit -m "为 001 添加专属封面"
git push
```

脚本逻辑是：有 `001.jpg` 就用它，没有就退回 `default.jpg`。

---

## 五、部署机制

- 每次 `git push` 到 `main` 分支 → Cloudflare Pages 自动拉取构建 → 约 1 分钟上线
- 构建配置：Build command 留空，Build output directory 填 `.`（**不能填 `_site`**，否则 `functions/` 会被忽略）
- GitHub Pages 已禁用（Settings → Pages → Branch 设为 None），不要再启用，否则双重部署会互相干扰

**手动触发重新部署**：Cloudflare Dashboard → 项目 → Deployments → Retry deployment

---

## 六、排错速查

| 症状 | 排查方向 |
|------|---------|
| 音频链接返回首页 HTML | Functions 没编译。看部署日志有没有 `Found Functions directory` + `Compiled Worker successfully`；检查 Build output directory 是否为 `.` |
| 音频能播但不能拖进度条 | 反代没透传 Range。检查 `[file].js` 里有没有转发 `Range` 请求头和 `Content-Range` 响应头 |
| 歌名显示成 `001` | ID3 标签缺失，脚本退回了文件名解析。用 Mp3tag 补标签后重跑脚本 |
| 封面不显示 | 检查 `images/covers/default.jpg` 是否存在；json 里 `cover` 字段路径是否正确 |
| push 后线上没变化 | 等 1 分钟；去 Cloudflare Deployments 看最新一次是否成功 |
| `git add` 提示被 ignore | 检查 `.gitignore` 是不是写成了 `audio/` 而非 `/audio/` |

**验证命令**：

```bash
# 看响应头（重点：content-type 和 accept-ranges）
curl.exe -I "https://www.myxnncfu.ccwu.cc/api/audio/001.mp3"

# 看歌单数据
curl.exe -s "https://www.myxnncfu.ccwu.cc/playlist.json"
```

---

## 七、文件职责一览

| 文件/目录 | 职责 | 进 git |
|-----------|------|--------|
| `audio/` | 本地音频工作副本 | ❌ 被忽略 |
| `images/covers/` | 封面图（含 default.jpg） | ✅ |
| `playlist.json` | 歌单，脚本生成 | ✅ |
| `gen_playlist.py` | 歌单生成脚本 | ✅ |
| `probe_tags.py` | ID3 标签体检工具 | ✅ |
| `js/player.js` | 播放器逻辑 | ✅ |
| `music.html` | 音乐页 | ✅ |
| `functions/api/audio/[file].js` | 音频反代 | ✅ |
| `functions/api/ping.js` | 连通性测试 | ✅ |
| `functions/api/audio/test.js` | 路由测试（学习样本） | ✅ |
| `.github/workflows/` | 已清空，GitHub Pages 停用 | — |

---

## 八、踩过的坑（别再踩）

1. **`.gitignore` 写 `audio/`** → 连带忽略 `functions/api/audio/`，反代代码提交不上去，线上一直返回首页。必须写 `/audio/`。
2. **路由用 `[[path]].js`** → 带扩展名的末段匹配不稳定，改用单段 `[file].js` 更可靠。
3. **Build output directory 填 `_site`** → 那是 Jekyll 遗留配置，会导致 `functions/` 被完全忽略。
4. **Release 直链直接播放** → 返回 `application/octet-stream`，浏览器强制下载。必须走反代。
5. **Cloudflare R2 / 阿里云 OSS** → 前者网页验证过不了且需绑卡，后者太贵。GitHub Releases 免费且够用。
```

---

## 提交

```bash
git add README.md
git commit -m "添加维护手册"
git push
```

推完这份笔记就在仓库首页显示了，以后换电脑、换设备，打开 GitHub 就能照着做。

有一点你可以自己再补：**第 4.1 节第 1 步的"下一个序号"**，等你歌多了以后容易记混。可以在 README 里加一行当前最大序号，或者干脆跑 `ls audio/ | sort | tail -1` 查一下。