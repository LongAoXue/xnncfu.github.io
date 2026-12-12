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
    foreach ($f in $toAdd) {
        Write-Host "     + $($f.Name)"
        gh release upload $Tag -- $f.FullName
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[错误] $($f.Name) 上传失败（退出码 $LASTEXITCODE）" -ForegroundColor Red
            exit $LASTEXITCODE
        }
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