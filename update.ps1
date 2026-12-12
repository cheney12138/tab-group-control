# Tab Group Search 原地更新脚本 (Windows PowerShell 5.1+ / 7+)
# 保持扩展目录路径不变，从而保留 Chrome 扩展 ID 与本地配置。

[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [string]$TargetDir,
    [switch]$Check,
    [switch]$Force,
    [switch]$Quiet,
    [switch]$Auto,
    [switch]$Unauto,
    [switch]$Status,
    [Alias("h")]
    [switch]$Help
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

# 确保 PowerShell 5.1 默认启用 TLS 1.2
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
}

$Repo = "cheney12138/tab-group-control"
$Branch = "main"
$RemoteManifestUrl = "https://raw.githubusercontent.com/$Repo/$Branch/manifest.json"
$RemoteCommitApi = "https://api.github.com/repos/$Repo/commits/$Branch"
$ArchiveZipUrl = "https://github.com/$Repo/archive/refs/heads/$Branch.zip"
$TaskName = "TabGroupSearchAutoUpdate"
$ShaFileName = ".tgs-update-sha"
$RequestHeaders = @{ "User-Agent" = "tab-group-search-updater" }

if ([string]::IsNullOrWhiteSpace($TargetDir)) {
    if ($MyInvocation.MyCommand.Path) {
        $TargetDir = Split-Path -Parent $MyInvocation.MyCommand.Path
    } else {
        $TargetDir = (Get-Location).Path
    }
}

if (-not (Test-Path -LiteralPath $TargetDir -PathType Container)) {
    Write-Error "目标目录不存在: $TargetDir"
    exit 1
}
$TargetDir = (Resolve-Path -LiteralPath $TargetDir).Path

function Write-Log {
    param([string]$Message)
    if (-not $Quiet) {
        Write-Host $Message
    }
}

function Show-Help {
    Write-Host @"
Tab Group Search 原地更新脚本 (Windows PowerShell)

用法:
  .\update.ps1 [选项] [目标扩展目录]

选项:
  -Check      仅检查本地与远端版本 / SHA，不改动任何文件
  -Force      忽略版本与 SHA 一致检查，强制拉取并覆盖
  -Quiet      静默模式（无更新时静默退出 0，仅在有更新或出错时输出）
  -Auto       注册本机定时自动更新任务（每 6 小时静默检查并原地更新）
  -Unauto     卸载本机定时自动更新任务
  -Status     查看当前本地版本、commit SHA 与自动更新任务状态
  -Help, -h   显示此帮助信息

参数:
  [目标扩展目录]  可选，默认为脚本所在目录。

示例:
  .\update.ps1
  .\update.ps1 -Check
  .\update.ps1 -Auto
  .\update.ps1 "C:\Extensions\tab-group-search"
"@
}

if ($Help) {
    Show-Help
    exit 0
}

function Assert-TargetDirValid {
    $manifestPath = Join-Path $TargetDir "manifest.json"
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        throw "安全检查失败：目标目录 '$TargetDir' 中未找到 manifest.json，已中止以免误覆盖无关目录。"
    }
}

function Get-LocalVersion {
    $manifestPath = Join-Path $TargetDir "manifest.json"
    $raw = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8
    $json = $raw | ConvertFrom-Json
    return [string]$json.version
}

function Get-LocalSha {
    $shaPath = Join-Path $TargetDir $ShaFileName
    if (Test-Path -LiteralPath $shaPath -PathType Leaf) {
        return ((Get-Content -LiteralPath $shaPath -Raw -Encoding UTF8).Trim())
    }
    $gitDir = Join-Path $TargetDir ".git"
    if ((Test-Path -LiteralPath $gitDir) -and (Get-Command git -ErrorAction SilentlyContinue)) {
        try {
            $sha = (& git -C $TargetDir rev-parse HEAD 2>$null)
            if ($LASTEXITCODE -eq 0 -and $sha) {
                return ([string]$sha).Trim()
            }
        } catch {
        }
    }
    return ""
}

function Invoke-HttpText {
    param(
        [string]$Url,
        [int]$TimeoutSec = 20
    )
    $params = @{
        Uri             = $Url
        Headers         = $RequestHeaders
        TimeoutSec      = $TimeoutSec
        UseBasicParsing = $true
    }
    if ($PSVersionTable.PSVersion.Major -lt 6 -and $env:HTTPS_PROXY -match '^https?://') {
        $params["Proxy"] = $env:HTTPS_PROXY
    }
    $resp = Invoke-WebRequest @params
    return [string]$resp.Content
}

function Invoke-HttpDownload {
    param(
        [string]$Url,
        [string]$OutFile,
        [int]$TimeoutSec = 60
    )
    $params = @{
        Uri             = $Url
        Headers         = $RequestHeaders
        OutFile         = $OutFile
        TimeoutSec      = $TimeoutSec
        UseBasicParsing = $true
    }
    if ($PSVersionTable.PSVersion.Major -lt 6 -and $env:HTTPS_PROXY -match '^https?://') {
        $params["Proxy"] = $env:HTTPS_PROXY
    }
    Invoke-WebRequest @params
}

function Get-RemoteInfo {
    try {
        $manifestRaw = Invoke-HttpText -Url $RemoteManifestUrl -TimeoutSec 20
        $manifestJson = $manifestRaw | ConvertFrom-Json
        $remoteVer = [string]$manifestJson.version
    } catch {
        throw "无法获取或解析远端 manifest.json（请检查网络或代理设置）: $($_.Exception.Message)"
    }

    if ([string]::IsNullOrWhiteSpace($remoteVer)) {
        throw "远端 manifest.json 缺少 version 字段"
    }

    $remoteSha = ""
    try {
        $commitRaw = Invoke-HttpText -Url $RemoteCommitApi -TimeoutSec 20
        $commitJson = $commitRaw | ConvertFrom-Json
        if ($commitJson.sha) {
            $remoteSha = [string]$commitJson.sha
        }
    } catch {
        $remoteSha = ""
    }

    return @{
        Version = $remoteVer
        Sha     = $remoteSha
    }
}

function Test-UpToDate {
    param(
        [string]$LocalVer,
        [string]$LocalSha,
        [string]$RemoteVer,
        [string]$RemoteSha
    )
    if (-not [string]::IsNullOrWhiteSpace($LocalSha) -and -not [string]::IsNullOrWhiteSpace($RemoteSha)) {
        return ($LocalSha -eq $RemoteSha)
    }
    return (-not [string]::IsNullOrWhiteSpace($LocalVer) -and ($LocalVer -eq $RemoteVer))
}

function Test-AutoTaskExists {
    if (Get-Command Get-ScheduledTask -ErrorAction SilentlyContinue) {
        $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        return ($null -ne $task)
    }
    $prevEap = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        & schtasks.exe /Query /TN $TaskName >$null 2>&1
        return ($LASTEXITCODE -eq 0)
    } finally {
        $ErrorActionPreference = $prevEap
    }
}

function Register-AutoTask {
    Assert-TargetDirValid
    $scriptPath = Join-Path $TargetDir "update.ps1"
    if (-not (Test-Path -LiteralPath $scriptPath -PathType Leaf)) {
        throw "目标目录缺少 update.ps1，无法注册自动更新任务: $scriptPath"
    }

    $pwshExe = (Get-Process -Id $PID).Path
    if ([string]::IsNullOrWhiteSpace($pwshExe)) {
        $pwshExe = "powershell.exe"
    }
    $taskArgs = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$scriptPath`" -Quiet -TargetDir `"$TargetDir`""

    $registered = $false
    if (Get-Command Register-ScheduledTask -ErrorAction SilentlyContinue) {
        try {
            $action = New-ScheduledTaskAction -Execute $pwshExe -Argument $taskArgs
            $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Hours 6)
            $settings = New-ScheduledTaskSettingsSet -Hidden -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
            Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description "Tab Group Search 每 6 小时自动检查并原地更新" -Force | Out-Null
            $registered = $true
        } catch {
            $registered = $false
        }
    }

    if (-not $registered) {
        $fullCmd = "`"$pwshExe`" $taskArgs"
        & schtasks.exe /Create /F /SC HOURLY /MO 6 /TN $TaskName /TR $fullCmd | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "使用 schtasks.exe 注册定时任务失败 (退出码: $LASTEXITCODE)"
        }
    }

    Write-Log "✅ 已注册 Windows 定时自动更新任务（每 6 小时静默检查）"
    Write-Log "   任务名称: $TaskName"
    Write-Log "   目标目录: $TargetDir"
}

function Unregister-AutoTask {
    if (-not (Test-AutoTaskExists)) {
        Write-Log "ℹ️  未检测到已注册的 Windows 定时自动更新任务 ($TaskName)"
        return
    }

    $unregistered = $false
    if (Get-Command Unregister-ScheduledTask -ErrorAction SilentlyContinue) {
        try {
            Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop
            $unregistered = $true
        } catch {
            $unregistered = $false
        }
    }

    if (-not $unregistered) {
        & schtasks.exe /Delete /TN $TaskName /F | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "卸载定时任务 $TaskName 失败 (退出码: $LASTEXITCODE)"
        }
    }

    Write-Log "✅ 已卸载 Windows 定时自动更新任务 ($TaskName)"
}

function Show-Status {
    Assert-TargetDirValid
    $localVer = Get-LocalVersion
    $localSha = Get-LocalSha
    $autoEnabled = Test-AutoTaskExists

    Write-Host "Tab Group Search 状态"
    Write-Host "  扩展目录: $TargetDir"
    Write-Host ("  本地版本: {0}" -f ($(if ($localVer) { $localVer } else { "未知" })))
    Write-Host ("  本地 SHA: {0}" -f ($(if ($localSha) { $localSha } else { "未记录" })))
    Write-Host ("  自动更新: {0}" -f ($(if ($autoEnabled) { "已开启 (计划任务: $TaskName)" } else { "未开启" })))
}

function Invoke-UpdateFlow {
    Assert-TargetDirValid

    $localVer = Get-LocalVersion
    $localSha = Get-LocalSha
    $remote = Get-RemoteInfo
    $remoteVer = $remote.Version
    $remoteSha = $remote.Sha

    if ($Check) {
        Write-Host "Tab Group Search 版本检查"
        Write-Host "  扩展目录: $TargetDir"
        Write-Host ("  本地版本: {0}" -f ($(if ($localVer) { $localVer } else { "未知" })))
        Write-Host ("  本地 SHA: {0}" -f ($(if ($localSha) { $localSha } else { "未记录" })))
        Write-Host "  远端版本: $remoteVer"
        Write-Host ("  远端 SHA: {0}" -f ($(if ($remoteSha) { $remoteSha } else { "获取失败(可能受 API 限流)" })))
        if (Test-UpToDate -LocalVer $localVer -LocalSha $localSha -RemoteVer $remoteVer -RemoteSha $remoteSha) {
            Write-Host "  状态: 已是最新版本"
        } else {
            Write-Host "  状态: 发现新版本或新提交，可运行 .\update.ps1 原地更新"
        }
        return
    }

    if ((-not $Force) -and (Test-UpToDate -LocalVer $localVer -LocalSha $localSha -RemoteVer $remoteVer -RemoteSha $remoteSha)) {
        $shaHint = if ($localSha) { ", $($localSha.Substring(0, [Math]::Min(7, $localSha.Length)))" } else { "" }
        Write-Log "✅ 已是最新版本 ($localVer$shaHint)"
        return
    }

    # Git 仓库保护与快速路径
    $gitDir = Join-Path $TargetDir ".git"
    if (Test-Path -LiteralPath $gitDir) {
        if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
            throw "检测到 .git 目录，但未找到 git 命令"
        }
        $dirty = (& git -C $TargetDir status --porcelain) -join "`n"
        if (-not [string]::IsNullOrWhiteSpace($dirty) -and (-not $Force)) {
            throw "检测到 Git 工作区存在未提交改动，已拒绝覆盖！请先 commit 或 stash 改动后再试（或明确使用 -Force）。"
        }
        $currentBranch = ((& git -C $TargetDir rev-parse --abbrev-ref HEAD) | Out-String).Trim()
        if ($currentBranch -eq $Branch -and [string]::IsNullOrWhiteSpace($dirty)) {
            & git -C $TargetDir pull --ff-only origin $Branch
            if ($LASTEXITCODE -ne 0) {
                throw "git pull --ff-only origin $Branch 执行失败"
            }
            $newVer = Get-LocalVersion
            $newSha = ((& git -C $TargetDir rev-parse HEAD) | Out-String).Trim()
            $shortSha = if ($newSha) { $newSha.Substring(0, [Math]::Min(7, $newSha.Length)) } else { "" }
            Write-Host "✅ Git 快速更新完成: $localVer -> $newVer ($shortSha)"
            Write-Host "👉 请在扩展「设置 → 功能 → 版本更新」点击「重载扩展」，或在 chrome://extensions 点击刷新以生效。"
            return
        } elseif (-not $Force) {
            throw "当前 Git 分支为 '$currentBranch'（非 '$Branch'），为保护本地开发状态已中止；请切换至 '$Branch' 或使用 -Force。"
        }
    }

    # 普通解压用户路径（或 -Force 强制覆盖）
    $tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("tgs-update-" + [System.Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

    try {
        $zipPath = Join-Path $tmpDir "main.zip"
        $extractDir = Join-Path $tmpDir "extract"
        New-Item -ItemType Directory -Path $extractDir -Force | Out-Null

        Invoke-HttpDownload -Url $ArchiveZipUrl -OutFile $zipPath -TimeoutSec 60
        Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir -Force

        $srcDir = $null
        if (Test-Path -LiteralPath (Join-Path $extractDir "manifest.json") -PathType Leaf) {
            $srcDir = $extractDir
        } else {
            $subDirs = Get-ChildItem -LiteralPath $extractDir -Directory
            foreach ($dir in $subDirs) {
                if (Test-Path -LiteralPath (Join-Path $dir.FullName "manifest.json") -PathType Leaf) {
                    $srcDir = $dir.FullName
                    break
                }
            }
        }

        if (-not $srcDir) {
            throw "解压包中未找到包含 manifest.json 的源码根目录，已中止"
        }

        foreach ($required in @("manifest.json", "popup.html", "background.js")) {
            if (-not (Test-Path -LiteralPath (Join-Path $srcDir $required) -PathType Leaf)) {
                throw "完整性校验失败：解压包缺少必要文件 '$required'，已中止覆盖。"
            }
        }

        # 原地递归覆盖（保留目标目录本身及 .git / .tgs-update-sha）
        Get-ChildItem -LiteralPath $srcDir -Force | Where-Object {
            $_.Name -ne ".git" -and $_.Name -ne $ShaFileName
        } | ForEach-Object {
            Copy-Item -LiteralPath $_.FullName -Destination $TargetDir -Recurse -Force
        }

        if (-not [string]::IsNullOrWhiteSpace($remoteSha) -and -not (Test-Path -LiteralPath $gitDir)) {
            $shaPath = Join-Path $TargetDir $ShaFileName
            $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
            [System.IO.File]::WriteAllText($shaPath, "$remoteSha`n", $utf8NoBom)
        }

        $newVer = Get-LocalVersion
        $shortSha = if ($remoteSha) { " ($($remoteSha.Substring(0, [Math]::Min(7, $remoteSha.Length))))" } else { "" }
        Write-Host "✅ 更新完成: $localVer -> $newVer$shortSha"
        Write-Host "👉 请在扩展「设置 → 功能 → 版本更新」点击「重载扩展」，或在 chrome://extensions 点击刷新即可生效（路径未变，配置不会丢失）。"
    } finally {
        Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

try {
    if ($Auto) {
        Register-AutoTask
    } elseif ($Unauto) {
        Unregister-AutoTask
    } elseif ($Status) {
        Show-Status
    } else {
        Invoke-UpdateFlow
    }
} catch {
    Write-Host ("❌ {0}" -f $_.Exception.Message) -ForegroundColor Red
    exit 1
}
