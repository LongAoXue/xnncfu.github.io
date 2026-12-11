# 音乐站维护笔记

## 目录结构

```
xnncfu.github.io/
├── audio/              # 音频文件（不进 git，走 Release）
├── covers/             # 封面（可选）
├── lyrics/             # 歌词 .lrc（可选）
├── gen_playlist.py     # 生成 playlist.json
├── upload-music.ps1    # 增量上传到 Release
└── playlist.json       # 前端读取的歌单
```

## 支持的音频格式

`AUDIO_EXTS = {".mp3", ".wav", ".flac", ".m4a", ".ogg", ".aac"}`

浏览器播放层面全部可用。`.flac` 体积大，但 Release 单附件上限 2 GiB，放得下。

## 文件命名规则（重要）

脚本**不读内嵌标签**，`title`/`artist` 全靠文件名解析：

| 文件名 | 解析结果 |
|---|---|
| `001 - 夜空中最亮的星 - 逃跑计划.flac` | title=夜空中最亮的星，artist=逃跑计划 |
| `夜空中最亮的星.flac` | title=夜空中最亮的星，artist 空 |
| `周杰伦-稻香.flac` | title=稻香，artist 空（误判） |

结论：统一用 `序号 - 歌名 - 歌手.ext`。

## 日常流程

### 1. 加歌

把文件放进 `audio/`，按上面的规则命名。

### 2. 上传到 Release

```powershell
# 先看计划
.\upload-music.ps1 -DryRun

# 确认后执行
.\upload-music.ps1
```

脚本行为：
- 远端没有 → 新增，批量上传
- 远端有但大小不同 → 视为变更，逐个 `--clobber`
- 大小一致 → 跳过

手动上传单个文件：

```powershell
gh release upload music-v1 audio/003.flac
gh release upload music-v1 audio/001.mp3 --clobber   # 覆盖
```

### 3. 重新生成歌单

```powershell
python gen_playlist.py --proxy     # 线上用（走 /api/audio 反代）
python gen_playlist.py --local     # 本地测试
python gen_playlist.py             # 直链 GitHub Release
```

### 4. 提交

```powershell
git add playlist.json
git commit -m "更新歌单"
git push
```

## 常见错误

| 报错 | 原因 | 处理 |
|---|---|---|
| `asset under the same name already exists` | Release 已有同名附件 | 加 `--clobber`，或用增量脚本 |
| `gh release view` 读不到 | tag 名写错 / 未登录 | 核对 `TAG`，跑 `gh auth status` |
| 页面有歌名但播不出 | `src` 路径错 / 反代未部署 | 先用 `--local` 测，再查 `/api/audio` |
| 歌名显示成文件名 | 命名不符合 `序号 - 歌名 - 歌手` | 改名后重新生成 |

## 待办 / 可选项

- [ ] 换壳：改 CSS 变量即可，不动 `player.js` 的 id
- [ ] 读内嵌标签：替代文件名解析，需按扩展名分发 `ID3`/`MP4`/`FLAC`
- [ ] 歌词：`playlist.json` 加 `lrc` 字段，复用 `parseLRC`

---

## 附录 A：upload-music.ps1

放在仓库根目录。只传「远端没有」和「大小不一致」的文件。

```powershell
<#
  增量上传 audio/ 到 GitHub Release。
  只传「远端没有」和「大小不一致」的文件，其余跳过。
  用法：
    .\upload-music.ps1              实际执行
    .\upload-music.ps1 -DryRun      只看计划，不动手
#>
[CmdletBinding()]
param(
    [string]$Tag      = "music-v1",
    [string]$AudioDir = "audio",
    [switch]$DryRun
)

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$exts = @(".mp3", ".wav", ".flac", ".m4a", ".ogg", ".aac")

if (-not (Test-Path $AudioDir)) {
    Write-Host "[错误] 找不到目录: $AudioDir" -ForegroundColor Red
    exit 1
}

# ---- 1. 读远端资产 ----
Write-Host "[1/3] 读取 release '$Tag' 现有资产..." -ForegroundColor Cyan
$raw = gh release view $Tag --json assets 2>$null
if ($LASTEXITCODE -ne 0 -or -not $raw) {
    Write-Host "[错误] 读不到 release '$Tag'，检查 tag 名和 gh auth status。" -ForegroundColor Red
    exit 1
}

$remote = @{}
foreach ($a in ($raw | ConvertFrom-Json).assets) {
    $remote[$a.name] = [int64]$a.size
}
Write-Host "      远端已有 $($remote.Count) 个资产"

# ---- 2. 比对 ----
Write-Host "[2/3] 扫描本地文件..." -ForegroundColor Cyan
$local = Get-ChildItem -Path $AudioDir -File |
         Where-Object { $exts -contains $_.Extension.ToLower() -and -not $_.Name.StartsWith(".") }

$toAdd = @(); $toReplace = @(); $same = @()
foreach ($f in $local) {
    if (-not $remote.ContainsKey($f.Name)) {
        $toAdd += $f
    } elseif ($remote[$f.Name] -ne $f.Length) {
        $toReplace += $f
    } else {
        $same += $f
    }
}

Write-Host "      新增 $($toAdd.Count) / 变更 $($toReplace.Count) / 未变 $($same.Count)"
$same | ForEach-Object { Write-Host "        = $($_.Name)" -ForegroundColor DarkGray }

if ($toAdd.Count -eq 0 -and $toReplace.Count -eq 0) {
    Write-Host "`n没有需要上传的文件。" -ForegroundColor Green
    exit 0
}

if ($DryRun) {
    Write-Host "`n[DryRun] 计划：" -ForegroundColor Yellow
    $toAdd     | ForEach-Object { Write-Host "  + $($_.Name)" }
    $toReplace | ForEach-Object { Write-Host "  ~ $($_.Name)  (覆盖)" -ForegroundColor Yellow }
    exit 0
}

# ---- 3. 上传 ----
Write-Host "[3/3] 上传..." -ForegroundColor Cyan

if ($toAdd.Count -gt 0) {
    Write-Host "  -> 新增 $($toAdd.Count) 个"
    $paths = $toAdd | ForEach-Object { $_.FullName }
    gh release upload $Tag @paths
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[错误] 新增上传失败（退出码 $LASTEXITCODE）" -ForegroundColor Red
        exit $LASTEXITCODE
    }
}

if ($toReplace.Count -gt 0) {
    Write-Host "  -> 变更 $($toReplace.Count) 个（逐个覆盖）"
    foreach ($f in $toReplace) {
        Write-Host "     ~ $($f.Name)" -ForegroundColor Yellow
        gh release upload $Tag $f.FullName --clobber
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[错误] $($f.Name) 覆盖失败（退出码 $LASTEXITCODE）" -ForegroundColor Red
            exit $LASTEXITCODE
        }
    }
}

Write-Host "`n[完成]" -ForegroundColor Green
```

若报「禁止运行脚本」：

```powershell
powershell -ExecutionPolicy Bypass -File .\upload-music.ps1 -DryRun
```

## 附录 B：gen_playlist.py 关键片段

配置区（只改这几行）：

```python
OWNER     = "longaoxue"
REPO      = "xnncfu.github.io"
TAG       = "music-v1"
AUDIO_DIR = "audio"
```

三种模式对应的 `src` 前缀：

| 模式 | 前缀 | 用途 |
|---|---|---|
| 默认 | `https://github.com/{OWNER}/{REPO}/releases/download/{TAG}` | 直链 |
| `--proxy` | `/api/audio` | 线上推荐，走 Pages Functions 反代 |
| `--local` | `/audio` | 本地测试 |