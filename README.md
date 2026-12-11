# 个人网站 · 维护手册

线上地址：https://www.myxnncfu.ccwu.cc/

> **日常操作看速查，出事再翻全文**
> - [音乐加歌速查](docs/音乐加歌速查.md)
> - [壁纸加图速查](docs/壁纸速查.md)

---

## 一、站点地图

| 页面 | 路径 | 源文件 | 内容来源 |
|:---:|:---:|:---:|:---:|
| 主页 | `/` | `index.html` | 静态 |
| 音乐 | `/music` | `music.html` + `playlist.json` | Release `music-v1` |
| 视频 | `/video` | `video.html` | 手写链接数组 |
| 壁纸 | `/wallpaper` | `wallpaper.html` | 仓库 `wallpapers-web` |

主页三个按钮分别跳 `/music`、`/video`、`/wallpaper`，都是根路径相对链接，换域名不用改。

---

## 二、架构总览

| 组件 | 作用 | 位置 |
|:---:|:---:|:---:|
| 站点仓库 | 所有页面代码 + 歌单 + 封面 | GitHub `LongAoXue/xnncfu.github.io` |
| 音频真源 | 存放所有 mp3 | GitHub Releases，tag `music-v1` |
| 反代函数 | 把 Release 附件转成可播放音频流 | `functions/api/audio/[file].js` |
| 壁纸图源 | 公开的壁纸原图 + 自动清单 | GitHub `LongAoXue/wallpapers-web`（Public） |
| 图片 CDN | 壁纸加速访问 | jsDelivr `cdn.jsdelivr.net/gh/...` |
| 部署平台 | 自动构建发布 | Cloudflare Pages 项目 `xnncfu-github-io` |
| 域名 | 对外访问 | `www.myxnncfu.ccwu.cc`（Cloudflare DNS） |

**音乐数据流**：浏览器请求 `/api/audio/001.mp3` → Cloudflare Function 转发到 GitHub Release → 改写响应头（`audio/mpeg` + `accept-ranges`）→ 返回给播放器。

**为什么音乐要反代**：Release 直链返回 `application/octet-stream` + `Content-Disposition: attachment`，浏览器会强制下载而不是播放。反代就是为了改这两个头。

**壁纸为什么不走反代**：图片不需要 Range，也不需要改 Content-Type，浏览器认扩展名就能显示。走 jsDelivr 更快，且不消耗 Cloudflare 函数调用次数。

---

## 三、五条铁律

1. **音频文件名永不改**。`001.mp3` 就是它的身份证，改名等于换 URL，缓存全废。歌名、歌手、封面全部写在 `playlist.json` 和 `images/covers/` 里。
2. **`audio/` 目录不进 git**。`.gitignore` 里必须写 `/audio/`（前导斜杠，只忽略根目录）。写成 `audio/` 会连带忽略 `functions/api/audio/`，反代代码就提交不上去——这个坑踩过一次。
3. **`playlist.json` 永远由脚本生成**，不手改。手改会在下次跑脚本时被覆盖。
4. **壁纸文件名不带中文、空格、括号**。中文会被转义成 `%E6%A3%AE%E6%9E%97`，出错时看不出是哪张。
5. **换图就换新文件名**。jsDelivr 对同名文件有缓存，覆盖后可能长时间返回旧图。

---

## 四、新电脑接手（环境准备）

### 克隆站点仓库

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

### 壁纸仓库（可选）

只想加壁纸的话，不需要克隆，直接在 GitHub 网页上传即可。想在本地看图才需要：

```bash
git clone https://github.com/LongAoXue/wallpapers-web.git
```

---

## 五、音乐页

### 5.1 增加歌曲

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

> **当前最大序号：007**。加歌前先确认，或者跑 `ls audio/ | sort | tail -1` 查一下。

### 5.2 删除歌曲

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

> 删歌后序号会出现空缺（比如 001、002、004）。**这是正常的，不要为了补齐而重命名后面的文件**，否则所有 URL 都变了。

### 5.3 修改歌名 / 歌手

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

### 5.4 更换封面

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

## 六、视频页

纯链接列表，不嵌播放器。

> **为什么不用 iframe**：B站大量视频被 UP 主关闭了嵌入权限，`player.bilibili.com` 加载失败率很高。链接列表永远打得开，还能顺手放非 B站的地址。

### 加一条链接

打开 `video.html`，找到 `LINKS` 数组：

```js
const LINKS = [
  { title: "视频标题一", url: "https://www.bilibili.com/video/BV1xx411c7mu", desc: "一句话简介", tag: "B站" },
];
```

加一行即可，`desc` 和 `tag` 可以省略：

```js
{ title: "新视频", url: "https://www.bilibili.com/video/BVxxxxxxx" },
```

提交：

```bash
git add video.html
git commit -m "加一个视频链接"
git push
```

`tag` 字段目前只影响右侧小徽章的文案，可以写「B站」「文章」「工具」等任意字符串。

---

## 七、壁纸库

### 7.1 两个仓库的分工

| 仓库 | 可见性 | 装什么 | 用途 |
|:---:|:---:|:---:|:---:|
| `Wallpapers` | Private | 全部原图（LFS） | 私人备份，不对外 |
| `wallpapers-web` | Public | 精选原图 | 网站图源 |

**为什么必须分开**：私有仓库的图片，网页上的 `<img>` 取不到（无法携带 token）。GitHub Pages 也不支持 LFS，LFS 跟踪的文件只会返回几行指针文本。所以对外展示的图必须放在公开仓库，且**不要用 LFS**。

### 7.2 自动化流程

`wallpapers-web` 里配了一个 GitHub Action（`.github/workflows/build-manifest.yml`），每次 push 都会：

1. 扫描仓库内所有图片（`.jpg/.jpeg/.png/.webp/.gif/.avif/.bmp`）
2. 生成 `manifest.json`，格式为 `[{ "file": "xxx.jpg", "name": "xxx" }]`
3. 自动 commit 回仓库

前端 `wallpaper.html` 通过 jsDelivr 读取这个 `manifest.json`，渲染卡片墙。

**所以你加图时什么都不用改**，Action 会处理清单。

### 7.3 加壁纸（唯一一步）

1. 打开 https://github.com/LongAoXue/wallpapers-web
2. **Add file** → **Upload files**
3. 拖入图片，文件名确保是英文数字
4. **Commit changes**

等 Action 跑完（约 20 秒），再等 jsDelivr 同步（几分钟到十几分钟），刷新 `/wallpaper` 就能看到。

### 7.4 图片地址格式

```
https://cdn.jsdelivr.net/gh/LongAoXue/wallpapers-web@main/文件名
```

子目录也支持，写成 `子目录/文件名` 即可，前端会自动逐段编码。

### 7.5 体积控制

- GitHub 单仓库建议 ≤ 1GB，单文件上限 100MB
- 壁纸压到 **2560 宽、质量 85** 就够看，一张约 1–2MB
- 50 张压缩后总共 50–100MB，很安全

批量压缩（ImageMagick）：

```bash
mogrify -resize '2560x2560>' -quality 85 *.jpg *.png
```

`>` 表示只缩不放，小图不会被拉糊。

### 7.6 批量改名

一次传十几张时，手动改名太累。先把图单独放一个文件夹，比如 `E:\壁纸待传`：

```powershell
cd E:\壁纸待传
$i = 1
Get-ChildItem *.jpg,*.png,*.webp | Sort-Object Name | ForEach-Object {
  $new = "{0:D3}{1}" -f $i, $_.Extension.ToLower()
  Rename-Item $_.FullName $new
  $i++
}
```

跑完变成 `001.jpg`、`002.png`、`003.jpg`……

**先在一份副本上试**，确认没问题再动原图。

---

## 八、部署机制

### 站点仓库

- 每次 `git push` 到 `main` → Cloudflare Pages 自动拉取构建 → 约 1 分钟上线
- 构建配置：Build command 留空，Build output directory 填 `.`（**不能填 `_site`**，否则 `functions/` 会被忽略）
- GitHub Pages 已禁用（Settings → Pages → Branch 设为 None），不要再启用，否则双重部署会互相干扰

**手动触发重新部署**：Cloudflare Dashboard → 项目 → Deployments → Retry deployment

### 壁纸仓库

不走 Pages，也不需要部署。push 之后靠 jsDelivr 拉取，Action 负责生成清单。

---

## 九、排错速查

### 音乐

| 症状 | 排查方向 |
|:---:|:---:|
| 音频链接返回首页 HTML | Functions 没编译。看部署日志有没有 `Found Functions directory` + `Compiled Worker successfully`；检查 Build output directory 是否为 `.` |
| 音频能播但不能拖进度条 | 反代没透传 Range。检查 `[file].js` 里有没有转发 `Range` 请求头和 `Content-Range` 响应头 |
| 歌名显示成 `001` | ID3 标签缺失，脚本退回了文件名解析。用 Mp3tag 补标签后重跑脚本 |
| 封面不显示 | 检查 `images/covers/default.jpg` 是否存在；json 里 `cover` 字段路径是否正确 |
| push 后线上没变化 | 等 1 分钟；去 Cloudflare Deployments 看最新一次是否成功 |
| `git add` 提示被 ignore | 检查 `.gitignore` 是不是写成了 `audio/` 而非 `/audio/` |

### 壁纸

| 症状 | 排查方向 |
|:---:|:---:|
| 页面显示「清单加载失败：HTTP 404」 | `manifest.json` 不在 `wallpapers-web` 根目录；或 Action 还没跑完 |
| 页面显示「清单加载失败：Unexpected token」 | `manifest.json` 被 LFS 接管了，内容是 `version https://git-lfs...`。删掉 `.gitattributes` 里的图片规则，重新提交 |
| 新图不出现 | jsDelivr 缓存。等 10 分钟，或临时在地址后加 `?v=123` 强刷 |
| 图片裂开 | 文件名含中文或空格；或 jsDelivr 尚未同步 |
| 卡片显示但名字是乱码 | 文件名本身有问题，改名后重新上传 |

### 通用

```bash
# 音乐：看响应头（重点 content-type 和 accept-ranges）
curl.exe -I "https://www.myxnncfu.ccwu.cc/api/audio/001.mp3"

# 音乐：看歌单数据
curl.exe -s "https://www.myxnncfu.ccwu.cc/playlist.json"

# 壁纸：看清单
curl.exe -s "https://cdn.jsdelivr.net/gh/LongAoXue/wallpapers-web@main/manifest.json"
```

---

## 十、文件职责一览

### 站点仓库 `xnncfu.github.io`

| 文件/目录 | 职责 | 进 git |
|:---:|:---:|:---:|
| `index.html` | 主页 | ✅ |
| `music.html` | 音乐页 | ✅ |
| `video.html` | 视频链接页 | ✅ |
| `wallpaper.html` | 壁纸页 | ✅ |
| `audio/` | 本地音频工作副本 | ❌ 被忽略 |
| `images/covers/` | 封面图（含 default.jpg） | ✅ |
| `playlist.json` | 歌单，脚本生成 | ✅ |
| `gen_playlist.py` | 歌单生成脚本 | ✅ |
| `probe_tags.py` | ID3 标签体检工具 | ✅ |
| `js/player.js` | 播放器逻辑 | ✅ |
| `css/player.css` | 播放器样式 | ✅ |
| `functions/api/audio/[file].js` | 音频反代 | ✅ |
| `functions/api/ping.js` | 连通性测试 | ✅ |

### 壁纸仓库 `wallpapers-web`

| 文件/目录 | 职责 | 进 git |
|:---:|:---:|:---:|
| `*.jpg` 等图片 | 壁纸原图 | ✅ |
| `manifest.json` | 自动生成的清单，**不要手改** | ✅（Action 写） |
| `.github/workflows/build-manifest.yml` | 扫描图片生成清单 | ✅ |

---

## 十一、踩过的坑（别再踩）

1. **`.gitignore` 写 `audio/`** → 连带忽略 `functions/api/audio/`，反代代码提交不上去，线上一直返回首页。必须写 `/audio/`。
2. **路由用 `[[path]].js`** → 带扩展名的末段匹配不稳定，改用单段 `[file].js` 更可靠。
3. **Build output directory 填 `_site`** → 那是 Jekyll 遗留配置，会导致 `functions/` 被完全忽略。
4. **Release 直链直接播放** → 返回 `application/octet-stream`，浏览器强制下载。必须走反代。
5. **Cloudflare R2 / 阿里云 OSS** → 前者网页验证过不了且需绑卡，后者太贵。GitHub Releases 免费且够用。
6. **B站 iframe 嵌播放器** → 大量视频被 UP 主关闭嵌入权限，失败率高。改用链接列表。
7. **私有仓库放对外图片** → 前端拿不到 token，必然 401。对外图必须放公开仓库。
8. **Git LFS 存对外图片** → GitHub Pages 不支持 LFS，只会返回指针文本。公开图不要用 LFS。
9. **壁纸用中文文件名** → 链接变成一长串百分号编码，排错困难。统一英文数字。