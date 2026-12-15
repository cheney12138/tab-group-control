# Tab Group Search 原地更新脚本 (Windows PowerShell 5.1+ / 7+)
# 保持扩展目录路径不变，从而保留 Chrome 扩展 ID 与本地配置。

[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [string]$TargetDir,
    [string]$Id,
    [switch]$InstallBridge,
    [switch]$UninstallBridge,
    [switch]$Json,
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
$HostName = "com.cheney12138.tab_group_search.updater"
$HostManifestFileName = "$HostName.json"
$ShaFileName = ".tgs-update-sha"
$EnvFileName = ".tgs-updater-env"
$RequestHeaders = @{ "User-Agent" = "tab-group-search-updater" }
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

$Script:DetectedExtId = ""
$Script:SuppressJsonOutput = $false

function Write-JsonResult {
    param($Object)
    if ($Script:SuppressJsonOutput) { return }
    $jsonLine = $Object | ConvertTo-Json -Compress -Depth 10
    [Console]::Out.WriteLine($jsonLine)
}

function Write-Log {
    param([string]$Message)
    if (-not $Quiet -and -not $Json) {
        Write-Host $Message
    }
}

function Show-Help {
    Write-Host @"
Tab Group Search 原地更新脚本 (Windows PowerShell)

用法:
  .\update.ps1 [选项] [目标扩展目录]

选项:
  -Id <EXT_ID>      指定 Chrome 扩展 ID
  -InstallBridge    安装或更新 Chrome Native Messaging 本地更新桥
  -UninstallBridge  卸载 Chrome Native Messaging 本地更新桥与 .tgs-updater-env
  -Json             输出单行 JSON（适用于更新 / -Check / -Status / -Auto / -Unauto）
  -Check            仅检查本地与远端版本 / SHA，不改动任何文件
  -Force            忽略版本与 SHA 一致检查，强制拉取并覆盖
  -Quiet            静默模式（无更新时静默退出 0，仅在有更新或出错时输出）
  -Auto             注册本机定时自动更新任务（每 6 小时静默检查并原地更新）
  -Unauto           卸载本机定时自动更新任务
  -Status           查看当前本地版本、commit SHA、自动更新与本地桥状态
  -Help, -h         显示此帮助信息

参数:
  [目标扩展目录]    可选；未传入时若在扩展目录内运行则使用脚本所在目录，
                    否则自动扫描本机 Chromium 系浏览器配置定位扩展目录。

示例:
  .\update.ps1
  .\update.ps1 -Check
  .\update.ps1 -Status
  .\update.ps1 -InstallBridge
  .\update.ps1 "C:\Extensions\tab-group-search"
"@
}

if ($Help) {
    Show-Help
    exit 0
}

function Get-BrowserDataDirs {
    if (-not [string]::IsNullOrWhiteSpace($env:TGS_BROWSER_DATA_DIRS)) {
        return @($env:TGS_BROWSER_DATA_DIRS -split ';' | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    }
    $localApp = $env:LOCALAPPDATA
    if ([string]::IsNullOrWhiteSpace($localApp)) {
        return @()
    }
    return @(
        (Join-Path $localApp "Google\Chrome\User Data"),
        (Join-Path $localApp "Google\Chrome SxS\User Data"),
        (Join-Path $localApp "Google\Chrome Beta\User Data"),
        (Join-Path $localApp "Google\Chrome Dev\User Data"),
        (Join-Path $localApp "Microsoft\Edge\User Data"),
        (Join-Path $localApp "BraveSoftware\Brave-Browser\User Data"),
        (Join-Path $localApp "Chromium\User Data"),
        (Join-Path $localApp "Vivaldi\User Data")
    )
}

function Get-BrowserPrefFiles {
    $files = New-Object System.Collections.Generic.List[string]
    foreach ($root in (Get-BrowserDataDirs)) {
        if (-not (Test-Path -LiteralPath $root -PathType Container)) { continue }
        $profileDirs = New-Object System.Collections.Generic.List[string]
        $profileDirs.Add($root)
        try {
            $subDirs = Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue | Sort-Object Name
            foreach ($sd in $subDirs) {
                $profileDirs.Add($sd.FullName)
            }
        } catch {
        }
        foreach ($pdir in $profileDirs) {
            foreach ($fname in @("Secure Preferences", "Preferences")) {
                $fpath = Join-Path $pdir $fname
                if (Test-Path -LiteralPath $fpath -PathType Leaf) {
                    $files.Add($fpath)
                }
            }
        }
    }
    return $files
}

function Read-JsonSafe {
    param([string]$FilePath)
    try {
        $raw = Get-Content -LiteralPath $FilePath -Raw -Encoding UTF8
        if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
        return ($raw | ConvertFrom-Json)
    } catch {
        return $null
    }
}

function Find-ExtensionMatches {
    param([string]$FilterId = "")

    $filterLower = if ($FilterId) { $FilterId.ToLowerInvariant() } else { "" }
    $seen = @{}
    $results = New-Object System.Collections.Generic.List[object]

    foreach ($prefFile in (Get-BrowserPrefFiles)) {
        $data = Read-JsonSafe -FilePath $prefFile
        if ($null -eq $data) { continue }
        $exts = $data.PSObject.Properties["extensions"]
        if (-not $exts -or $null -eq $exts.Value) { continue }
        $settingsProp = $exts.Value.PSObject.Properties["settings"]
        if (-not $settingsProp -or $null -eq $settingsProp.Value) { continue }

        foreach ($prop in $settingsProp.Value.PSObject.Properties) {
            $extId = [string]$prop.Name
            $entry = $prop.Value
            if ($null -eq $entry) { continue }
            $pathProp = $entry.PSObject.Properties["path"]
            if (-not $pathProp -or [string]::IsNullOrWhiteSpace([string]$pathProp.Value)) { continue }

            $extPath = [string]$pathProp.Value
            if (-not (Test-Path -LiteralPath $extPath -PathType Container)) { continue }
            $manifestFile = Join-Path $extPath "manifest.json"
            if (-not (Test-Path -LiteralPath $manifestFile -PathType Leaf)) { continue }

            $resolvedPath = (Resolve-Path -LiteralPath $extPath).Path
            if ($filterLower) {
                if ($extId.ToLowerInvariant() -ne $filterLower) { continue }
            } else {
                $entryName = ""
                $manifestProp = $entry.PSObject.Properties["manifest"]
                if ($manifestProp -and $manifestProp.Value) {
                    $nameProp = $manifestProp.Value.PSObject.Properties["name"]
                    if ($nameProp) { $entryName = [string]$nameProp.Value }
                }
                $diskName = ""
                if ($entryName -ne "Tab Group Search") {
                    $diskManifest = Read-JsonSafe -FilePath $manifestFile
                    if ($diskManifest -and $diskManifest.PSObject.Properties["name"]) {
                        $diskName = [string]$diskManifest.name
                    }
                }
                if ($entryName -ne "Tab Group Search" -and $diskName -ne "Tab Group Search") {
                    continue
                }
            }

            $dedupeKey = $resolvedPath.ToLowerInvariant()
            if (-not $seen.ContainsKey($dedupeKey)) {
                $seen[$dedupeKey] = $true
                $results.Add([PSCustomObject]@{
                    Id   = $extId
                    Path = $resolvedPath
                })
            }
        }
    }

    return $results
}

function Find-ExtensionIdByPath {
    param([string]$ResolvedTargetDir)
    $targetKey = $ResolvedTargetDir.ToLowerInvariant()
    foreach ($prefFile in (Get-BrowserPrefFiles)) {
        $data = Read-JsonSafe -FilePath $prefFile
        if ($null -eq $data) { continue }
        $exts = $data.PSObject.Properties["extensions"]
        if (-not $exts -or $null -eq $exts.Value) { continue }
        $settingsProp = $exts.Value.PSObject.Properties["settings"]
        if (-not $settingsProp -or $null -eq $settingsProp.Value) { continue }

        foreach ($prop in $settingsProp.Value.PSObject.Properties) {
            $entry = $prop.Value
            if ($null -eq $entry) { continue }
            $pathProp = $entry.PSObject.Properties["path"]
            if (-not $pathProp -or [string]::IsNullOrWhiteSpace([string]$pathProp.Value)) { continue }
            $extPath = [string]$pathProp.Value
            if (Test-Path -LiteralPath $extPath -PathType Container) {
                $rp = (Resolve-Path -LiteralPath $extPath).Path
                if ($rp.ToLowerInvariant() -eq $targetKey) {
                    return [string]$prop.Name
                }
            }
        }
    }
    return ""
}

function Get-DeterministicExtensionId {
    param([string]$ResolvedTargetDir)
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = $Utf8NoBom.GetBytes($ResolvedTargetDir)
        $hash = $sha256.ComputeHash($bytes)
        $sb = New-Object System.Text.StringBuilder
        for ($i = 0; $i -lt 16; $i++) {
            $hi = ($hash[$i] -shr 4) -band 0xF
            $lo = $hash[$i] -band 0xF
            [void]$sb.Append([char]([int][char]'a' + $hi))
            [void]$sb.Append([char]([int][char]'a' + $lo))
        }
        return $sb.ToString()
    } finally {
        $sha256.Dispose()
    }
}

function Resolve-TargetDirectory {
    param([switch]$AllowMissing)

    if (-not [string]::IsNullOrWhiteSpace($TargetDir)) {
        if (-not (Test-Path -LiteralPath $TargetDir -PathType Container)) {
            throw "目标目录不存在: $TargetDir"
        }
        return (Resolve-Path -LiteralPath $TargetDir).Path
    }

    $scriptPath = $MyInvocation.ScriptName
    if ([string]::IsNullOrWhiteSpace($scriptPath)) {
        $scriptPath = $PSCommandPath
    }
    if ([string]::IsNullOrWhiteSpace($Id) -and -not [string]::IsNullOrWhiteSpace($scriptPath) -and (Test-Path -LiteralPath $scriptPath -PathType Leaf)) {
        $scriptDir = Split-Path -Parent $scriptPath
        if (Test-Path -LiteralPath (Join-Path $scriptDir "manifest.json") -PathType Leaf) {
            return (Resolve-Path -LiteralPath $scriptDir).Path
        }
    }

    $matches = Find-ExtensionMatches -FilterId $Id
    if ($matches.Count -eq 0) {
        if ($AllowMissing) { return "" }
        if (-not [string]::IsNullOrWhiteSpace($Id)) {
            throw "未在本机 Chromium 系浏览器配置中找到扩展 ID '$Id' 对应的已解压目录；请确认已在 chrome://extensions 加载，或手动传入目标扩展目录。"
        }
        throw "未在本机 Chromium 系浏览器配置中自动定位到 Tab Group Search 扩展目录；请显式传入 -Id <扩展ID> 或目标扩展目录路径。"
    }
    if ($matches.Count -gt 1) {
        if ($AllowMissing) { return "" }
        $lines = @("检测到多份 Tab Group Search 安装目录，请通过 -Id <扩展ID> 或显式目录路径指定其中一个：")
        foreach ($m in $matches) {
            $lines += "  - $($m.Path) (ID: $($m.Id))"
        }
        throw ($lines -join "`n")
    }

    $Script:DetectedExtId = $matches[0].Id
    return $matches[0].Path
}

function Import-UpdaterEnvIfNeeded {
    if ([string]::IsNullOrWhiteSpace($TargetDir)) { return }
    $envFile = Join-Path $TargetDir $EnvFileName
    if (-not (Test-Path -LiteralPath $envFile -PathType Leaf)) { return }

    $allowed = @(
        "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
        "http_proxy", "https_proxy", "all_proxy", "no_proxy"
    )
    $lines = [System.IO.File]::ReadAllLines($envFile, $Utf8NoBom)
    foreach ($rawLine in $lines) {
        $line = $rawLine.TrimEnd("`r")
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        if ($line.TrimStart().StartsWith("#")) { continue }
        $idx = $line.IndexOf("=")
        if ($idx -le 0) { continue }
        $key = $line.Substring(0, $idx).Trim()
        if ($allowed -notcontains $key) { continue }
        if (-not [string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($key, "Process"))) {
            continue
        }
        $val = $line.Substring($idx + 1)
        if ($val.Length -ge 2) {
            $first = $val.Substring(0, 1)
            $last = $val.Substring($val.Length - 1, 1)
            if (($first -eq '"' -and $last -eq '"') -or ($first -eq "'" -and $last -eq "'")) {
                $val = $val.Substring(1, $val.Length - 2)
            }
        }
        [Environment]::SetEnvironmentVariable($key, $val, "Process")
    }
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

function Get-NativeHostRegistryPaths {
    $localApp = $env:LOCALAPPDATA
    $candidates = @(
        @{ RegBase = "HKCU:\Software\Google\Chrome"; DataDir = (Join-Path $localApp "Google\Chrome"); Always = $true },
        @{ RegBase = "HKCU:\Software\Microsoft\Edge"; DataDir = (Join-Path $localApp "Microsoft\Edge"); Always = $false },
        @{ RegBase = "HKCU:\Software\BraveSoftware\Brave-Browser"; DataDir = (Join-Path $localApp "BraveSoftware\Brave-Browser"); Always = $false },
        @{ RegBase = "HKCU:\Software\Chromium"; DataDir = (Join-Path $localApp "Chromium"); Always = $false },
        @{ RegBase = "HKCU:\Software\Vivaldi"; DataDir = (Join-Path $localApp "Vivaldi"); Always = $false }
    )
    $paths = New-Object System.Collections.Generic.List[string]
    foreach ($item in $candidates) {
        $exists = $item.Always -or (Test-Path -LiteralPath $item.RegBase) -or (
            -not [string]::IsNullOrWhiteSpace($localApp) -and (Test-Path -LiteralPath $item.DataDir)
        )
        if ($exists) {
            $paths.Add("$($item.RegBase)\NativeMessagingHosts\$HostName")
        }
    }
    return $paths
}

function Test-BridgeInstalled {
    $manifestPath = Join-Path $TargetDir $HostManifestFileName
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        return $false
    }
    foreach ($regPath in (Get-NativeHostRegistryPaths)) {
        if (Test-Path -LiteralPath $regPath) {
            return $true
        }
    }
    return $false
}

$Script:ActiveProxyMode = ""
$Script:ActiveProxyUrl = ""

function Resolve-ProxyUrl {
    foreach ($name in @("HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy")) {
        $val = [Environment]::GetEnvironmentVariable($name, "Process")
        if (-not [string]::IsNullOrWhiteSpace($val)) {
            return $val.Trim()
        }
    }
    return ""
}

function Format-ProxyScheme {
    param(
        [string]$RawProxy,
        [string]$DefaultScheme = "http"
    )
    if ([string]::IsNullOrWhiteSpace($RawProxy)) { return "" }
    $trimmed = $RawProxy.Trim()
    if ($trimmed -match '^[a-zA-Z][a-zA-Z0-9+.-]*://') {
        return $trimmed
    }
    return "${DefaultScheme}://${trimmed}"
}

function Get-WindowsSystemProxyUrl {
    try {
        $regPath = "HKCU:\Software\Microsoft\CurrentVersion\Internet Settings"
        if (-not (Test-Path -LiteralPath $regPath)) { return "" }
        $props = Get-ItemProperty -LiteralPath $regPath -ErrorAction Stop
        if ([int]$props.ProxyEnable -ne 1) { return "" }
        $rawServer = [string]$props.ProxyServer
        if ([string]::IsNullOrWhiteSpace($rawServer)) { return "" }
        $rawServer = $rawServer.Trim()

        if ($rawServer -notmatch '=') {
            return (Format-ProxyScheme -RawProxy $rawServer -DefaultScheme "http")
        }

        $byProto = @{}
        foreach ($part in ($rawServer -split ';')) {
            $p = $part.Trim()
            $eq = $p.IndexOf('=')
            if ($eq -gt 0) {
                $proto = $p.Substring(0, $eq).Trim().ToLowerInvariant()
                $addr = $p.Substring($eq + 1).Trim()
                if (-not [string]::IsNullOrWhiteSpace($addr)) {
                    $byProto[$proto] = $addr
                }
            }
        }
        if ($byProto.ContainsKey("https")) {
            return (Format-ProxyScheme -RawProxy $byProto["https"] -DefaultScheme "http")
        }
        if ($byProto.ContainsKey("http")) {
            return (Format-ProxyScheme -RawProxy $byProto["http"] -DefaultScheme "http")
        }
        if ($byProto.ContainsKey("socks")) {
            return (Format-ProxyScheme -RawProxy $byProto["socks"] -DefaultScheme "socks5")
        }
        return ""
    } catch {
        return ""
    }
}

function Get-CachedUpdaterEnvProxyUrl {
    if ([string]::IsNullOrWhiteSpace($TargetDir)) { return "" }
    $envFile = Join-Path $TargetDir $EnvFileName
    if (-not (Test-Path -LiteralPath $envFile -PathType Leaf)) { return "" }

    $found = @{}
    $lines = [System.IO.File]::ReadAllLines($envFile, $Utf8NoBom)
    foreach ($rawLine in $lines) {
        $line = $rawLine.TrimEnd("`r")
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        if ($line.TrimStart().StartsWith("#")) { continue }
        $idx = $line.IndexOf("=")
        if ($idx -le 0) { continue }
        $key = $line.Substring(0, $idx).Trim()
        if (@("HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy") -notcontains $key) {
            continue
        }
        $val = $line.Substring($idx + 1)
        if ($val.Length -ge 2) {
            $first = $val.Substring(0, 1)
            $last = $val.Substring($val.Length - 1, 1)
            if (($first -eq '"' -and $last -eq '"') -or ($first -eq "'" -and $last -eq "'")) {
                $val = $val.Substring(1, $val.Length - 2)
            }
        }
        $val = $val.Trim()
        if (-not [string]::IsNullOrWhiteSpace($val)) {
            $found[$key] = $val
        }
    }

    foreach ($k in @("HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy")) {
        if ($found.ContainsKey($k)) {
            $scheme = if ($k -match '^all_proxy$' -or $k -eq "ALL_PROXY") { "socks5" } else { "http" }
            return (Format-ProxyScheme -RawProxy $found[$k] -DefaultScheme $scheme)
        }
    }
    return ""
}

function Clear-ProxyEnvVars {
    foreach ($name in @("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy")) {
        [Environment]::SetEnvironmentVariable($name, $null, "Process")
    }
}

function Set-ProxyEnvCandidate {
    param(
        [string]$Mode,
        [string]$Url = ""
    )
    $Script:ActiveProxyMode = $Mode
    switch ($Mode) {
        "env" {
            $Script:ActiveProxyUrl = Resolve-ProxyUrl
        }
        "proxy" {
            Clear-ProxyEnvVars
            if (-not [string]::IsNullOrWhiteSpace($Url)) {
                if ($Url -match '^socks') {
                    [Environment]::SetEnvironmentVariable("ALL_PROXY", $Url, "Process")
                    [Environment]::SetEnvironmentVariable("all_proxy", $Url, "Process")
                } else {
                    [Environment]::SetEnvironmentVariable("HTTPS_PROXY", $Url, "Process")
                    [Environment]::SetEnvironmentVariable("HTTP_PROXY", $Url, "Process")
                    [Environment]::SetEnvironmentVariable("https_proxy", $Url, "Process")
                    [Environment]::SetEnvironmentVariable("http_proxy", $Url, "Process")
                }
            }
            $Script:ActiveProxyUrl = $Url
        }
        "direct" {
            Clear-ProxyEnvVars
            $Script:ActiveProxyUrl = ""
        }
    }
}

function Invoke-WebRequestWithActiveProxy {
    param(
        [hashtable]$BaseParams
    )
    $params = @{}
    foreach ($k in $BaseParams.Keys) {
        $params[$k] = $BaseParams[$k]
    }
    $proxyUrl = if ($Script:ActiveProxyMode -eq "direct") { "" } elseif (-not [string]::IsNullOrWhiteSpace($Script:ActiveProxyUrl)) { $Script:ActiveProxyUrl } else { Resolve-ProxyUrl }
    $isPsCore = ($PSVersionTable.PSVersion.Major -ge 6)

    if ($Script:ActiveProxyMode -eq "direct") {
        if ($isPsCore) {
            $params["NoProxy"] = $true
            return (Invoke-WebRequest @params)
        }
        $prevDefaultProxy = [System.Net.WebRequest]::DefaultWebProxy
        try {
            [System.Net.WebRequest]::DefaultWebProxy = $null
            return (Invoke-WebRequest @params)
        } finally {
            [System.Net.WebRequest]::DefaultWebProxy = $prevDefaultProxy
        }
    }

    if ($isPsCore) {
        if ($proxyUrl -match '^(https?|socks[45]?h?)://') {
            $params["Proxy"] = $proxyUrl
        }
    } else {
        if ($proxyUrl -match '^https?://') {
            $params["Proxy"] = $proxyUrl
        }
    }
    return (Invoke-WebRequest @params)
}

function Invoke-HttpText {
    param(
        [string]$Url,
        [int]$TimeoutSec = 20
    )
    $resp = Invoke-WebRequestWithActiveProxy -BaseParams @{
        Uri             = $Url
        Headers         = $RequestHeaders
        TimeoutSec      = $TimeoutSec
        UseBasicParsing = $true
    }
    return [string]$resp.Content
}

function Invoke-HttpDownload {
    param(
        [string]$Url,
        [string]$OutFile,
        [int]$TimeoutSec = 60
    )
    Invoke-WebRequestWithActiveProxy -BaseParams @{
        Uri             = $Url
        Headers         = $RequestHeaders
        OutFile         = $OutFile
        TimeoutSec      = $TimeoutSec
        UseBasicParsing = $true
    } | Out-Null
}

function Get-RemoteInfo {
    $incomingProxy = Resolve-ProxyUrl
    $fromEnvFile = ([Environment]::GetEnvironmentVariable("TGS_PROXY_FROM_ENV_FILE", "Process") -eq "1")
    $explicitProxy = (-not [string]::IsNullOrWhiteSpace($incomingProxy)) -and (-not $fromEnvFile)

    Import-UpdaterEnvIfNeeded

    $candidates = New-Object System.Collections.Generic.List[hashtable]
    $seenUrls = New-Object System.Collections.Generic.List[string]

    if ($explicitProxy) {
        $seenUrls.Add($incomingProxy)
        $candidates.Add(@{ Mode = "env"; Url = $incomingProxy })
    }

    $sysProxyUrl = Get-WindowsSystemProxyUrl
    if (-not [string]::IsNullOrWhiteSpace($sysProxyUrl) -and (-not $seenUrls.Contains($sysProxyUrl))) {
        $seenUrls.Add($sysProxyUrl)
        $candidates.Add(@{ Mode = "proxy"; Url = $sysProxyUrl })
    }

    $cachedProxyUrl = Get-CachedUpdaterEnvProxyUrl
    if ([string]::IsNullOrWhiteSpace($cachedProxyUrl) -and $fromEnvFile -and (-not [string]::IsNullOrWhiteSpace($incomingProxy))) {
        $cachedProxyUrl = $incomingProxy
    }
    if (-not [string]::IsNullOrWhiteSpace($cachedProxyUrl) -and (-not $seenUrls.Contains($cachedProxyUrl))) {
        $seenUrls.Add($cachedProxyUrl)
        $candidates.Add(@{ Mode = "proxy"; Url = $cachedProxyUrl })
    }

    $candidates.Add(@{ Mode = "direct"; Url = "" })

    $remoteVer = ""
    $lastErr = ""
    foreach ($cand in $candidates) {
        Set-ProxyEnvCandidate -Mode $cand.Mode -Url $cand.Url
        try {
            $manifestRaw = Invoke-HttpText -Url $RemoteManifestUrl -TimeoutSec 15
            $manifestJson = $manifestRaw | ConvertFrom-Json
            $candidateVer = [string]$manifestJson.version
            if (-not [string]::IsNullOrWhiteSpace($candidateVer)) {
                $remoteVer = $candidateVer
                break
            }
            $lastErr = "远端 manifest.json 缺少 version 字段"
        } catch {
            $lastErr = $_.Exception.Message
        }
    }

    if ([string]::IsNullOrWhiteSpace($remoteVer)) {
        throw "无法获取或解析远端 manifest.json（已尝试实时系统代理、缓存代理与直连均失败，请检查网络或代理设置）: $lastErr"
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

function Format-Win32Arg {
    param([string]$Value)
    $escaped = $Value -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1'
    return '"' + $escaped + '"'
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
    foreach ($p in @($pwshExe, $scriptPath, $TargetDir)) {
        if ($p.IndexOf('"') -ge 0 -or $p -match '[\r\n]') {
            throw "路径包含非法引号或换行符，已拒绝注册定时任务"
        }
    }
    $quotedScript = Format-Win32Arg $scriptPath
    $quotedTarget = Format-Win32Arg $TargetDir
    $taskArgs = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File $quotedScript -Quiet -TargetDir $quotedTarget"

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
        $fullCmd = "$(Format-Win32Arg $pwshExe) $taskArgs"
        & schtasks.exe /Create /F /SC HOURLY /MO 6 /TN $TaskName /TR $fullCmd >$null 2>&1
        if ($LASTEXITCODE -ne 0) {
            throw "使用 schtasks.exe 注册定时任务失败 (退出码: $LASTEXITCODE)"
        }
    }

    if ($Json) {
        Write-JsonResult ([ordered]@{
            ok          = $true
            autoEnabled = $true
            message     = "已注册 Windows 定时自动更新任务（每 6 小时静默检查）"
        })
    } else {
        Write-Log "✅ 已注册 Windows 定时自动更新任务（每 6 小时静默检查）"
        Write-Log "   任务名称: $TaskName"
        Write-Log "   目标目录: $TargetDir"
    }
}

function Unregister-AutoTask {
    if (-not (Test-AutoTaskExists)) {
        if ($Json) {
            Write-JsonResult ([ordered]@{
                ok          = $true
                autoEnabled = $false
                message     = "未检测到已注册的 Windows 定时自动更新任务 ($TaskName)"
            })
        } else {
            Write-Log "ℹ️  未检测到已注册的 Windows 定时自动更新任务 ($TaskName)"
        }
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
        & schtasks.exe /Delete /TN $TaskName /F >$null 2>&1
        if ($LASTEXITCODE -ne 0) {
            throw "卸载定时任务 $TaskName 失败 (退出码: $LASTEXITCODE)"
        }
    }

    if ($Json) {
        Write-JsonResult ([ordered]@{
            ok          = $true
            autoEnabled = $false
            message     = "已卸载 Windows 定时自动更新任务 ($TaskName)"
        })
    } else {
        Write-Log "✅ 已卸载 Windows 定时自动更新任务 ($TaskName)"
    }
}

function Show-Status {
    Assert-TargetDirValid
    $localVer = Get-LocalVersion
    $localSha = Get-LocalSha
    $isGit = Test-Path -LiteralPath (Join-Path $TargetDir ".git")
    $autoEnabled = Test-AutoTaskExists
    $bridgeInstalled = Test-BridgeInstalled

    if ($Json) {
        Write-JsonResult ([ordered]@{
            ok              = $true
            version         = $localVer
            sha             = $localSha
            targetDir       = $TargetDir
            isGit           = [bool]$isGit
            autoEnabled     = [bool]$autoEnabled
            bridgeInstalled = [bool]$bridgeInstalled
        })
        return
    }

    Write-Host "Tab Group Search 状态"
    Write-Host "  扩展目录: $TargetDir"
    Write-Host ("  本地版本: {0}" -f ($(if ($localVer) { $localVer } else { "未知" })))
    Write-Host ("  本地 SHA: {0}" -f ($(if ($localSha) { $localSha } else { "未记录" })))
    Write-Host ("  自动更新: {0}" -f ($(if ($autoEnabled) { "已开启 (计划任务: $TaskName)" } else { "未开启" })))
    Write-Host ("  本地更新桥: {0}" -f ($(if ($bridgeInstalled) { "已安装 ($HostName)" } else { "未安装" })))
}

function Invoke-UpdateFlow {
    Assert-TargetDirValid

    $localVer = Get-LocalVersion
    $localSha = Get-LocalSha
    $remote = Get-RemoteInfo
    $remoteVer = $remote.Version
    $remoteSha = $remote.Sha
    $upToDate = Test-UpToDate -LocalVer $localVer -LocalSha $localSha -RemoteVer $remoteVer -RemoteSha $remoteSha

    if ($Check) {
        if ($Json) {
            Write-JsonResult ([ordered]@{
                ok            = $true
                targetDir     = $TargetDir
                localVersion  = $localVer
                localSha      = $localSha
                remoteVersion = $remoteVer
                remoteSha     = $remoteSha
                upToDate      = [bool]$upToDate
            })
            return
        }
        Write-Host "Tab Group Search 版本检查"
        Write-Host "  扩展目录: $TargetDir"
        Write-Host ("  本地版本: {0}" -f ($(if ($localVer) { $localVer } else { "未知" })))
        Write-Host ("  本地 SHA: {0}" -f ($(if ($localSha) { $localSha } else { "未记录" })))
        Write-Host "  远端版本: $remoteVer"
        Write-Host ("  远端 SHA: {0}" -f ($(if ($remoteSha) { $remoteSha } else { "获取失败(可能受 API 限流)" })))
        if ($upToDate) {
            Write-Host "  状态: 已是最新版本"
        } else {
            Write-Host "  状态: 发现新版本或新提交，可运行 .\update.ps1 原地更新"
        }
        return
    }

    if ((-not $Force) -and $upToDate) {
        $shaHint = if ($localSha) { ", $($localSha.Substring(0, [Math]::Min(7, $localSha.Length)))" } else { "" }
        if ($Json) {
            $outSha = if ($localSha) { $localSha } else { $remoteSha }
            Write-JsonResult ([ordered]@{
                ok          = $true
                updated     = $false
                prevVersion = $localVer
                newVersion  = $localVer
                sha         = $outSha
                message     = "已是最新版本 ($localVer$shaHint)"
            })
        } else {
            Write-Log "✅ 已是最新版本 ($localVer$shaHint)"
        }
        return
    }

    # Git 仓库保护与快速路径
    $gitDir = Join-Path $TargetDir ".git"
    if (Test-Path -LiteralPath $gitDir) {
        if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
            throw "检测到 .git 目录，但未找到 git 命令"
        }
        $dirty = (& git -C $TargetDir status --porcelain) -join "`n"
        if (-not [string]::IsNullOrWhiteSpace($dirty) -and $env:TGS_ALLOW_DIRTY -ne "1") {
            throw "检测到 Git 工作区存在未提交改动，已拒绝覆盖！请先 commit 或 stash 改动后再试（如确需强制覆盖请设置 TGS_ALLOW_DIRTY=1）。"
        }
        $currentBranch = ((& git -C $TargetDir rev-parse --abbrev-ref HEAD) | Out-String).Trim()
        if ($currentBranch -eq $Branch -and [string]::IsNullOrWhiteSpace($dirty)) {
            if ($Json) {
                $pullOut = (& git -C $TargetDir pull --ff-only origin $Branch 2>&1) | Out-String
                if ($LASTEXITCODE -ne 0) {
                    throw "git pull --ff-only origin $Branch 执行失败: $($pullOut.Trim())"
                }
            } else {
                & git -C $TargetDir pull --ff-only origin $Branch
                if ($LASTEXITCODE -ne 0) {
                    throw "git pull --ff-only origin $Branch 执行失败"
                }
            }
            $newVer = Get-LocalVersion
            $newSha = ((& git -C $TargetDir rev-parse HEAD) | Out-String).Trim()
            $shortSha = if ($newSha) { $newSha.Substring(0, [Math]::Min(7, $newSha.Length)) } else { "" }
            if ($Json) {
                Write-JsonResult ([ordered]@{
                    ok          = $true
                    updated     = $true
                    prevVersion = $localVer
                    newVersion  = $newVer
                    sha         = $newSha
                    message     = "Git 快速更新完成: $localVer -> $newVer ($shortSha)"
                })
            } else {
                Write-Host "✅ Git 快速更新完成: $localVer -> $newVer ($shortSha)"
                Write-Host "👉 请在扩展「设置 → 功能 → 版本更新」点击「重载扩展」，或在 chrome://extensions 点击刷新以生效。"
            }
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

        # 安全校验：禁止压缩包内包含符号链接 / 重解析点
        $reparseItems = @(Get-ChildItem -LiteralPath $extractDir -Recurse -Force | Where-Object {
            ($_.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0
        })
        if ($reparseItems.Count -gt 0) {
            throw "安全检查失败：解压包包含非法符号链接或重解析点，已中止覆盖。"
        }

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

        $srcItem = Get-Item -LiteralPath $srcDir -Force
        if (($srcItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "安全检查失败：解压包根目录为非法符号链接，已中止覆盖。"
        }
        $extractRootFull = [System.IO.Path]::GetFullPath($extractDir).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
        $srcDirFull = [System.IO.Path]::GetFullPath($srcDir)
        if (($srcDirFull -ne [System.IO.Path]::GetFullPath($extractDir).TrimEnd('\', '/')) -and
            (-not $srcDirFull.StartsWith($extractRootFull, [System.StringComparison]::OrdinalIgnoreCase))) {
            throw "安全检查失败：源码根目录越界，已中止覆盖。"
        }

        foreach ($required in @("manifest.json", "popup.html", "background.js")) {
            if (-not (Test-Path -LiteralPath (Join-Path $srcDir $required) -PathType Leaf)) {
                throw "完整性校验失败：解压包缺少必要文件 '$required'，已中止覆盖。"
            }
        }

        # 原地递归覆盖（保留目标目录本身及 .git / .tgs-update-sha / .tgs-updater-env / 本地桥清单）
        Get-ChildItem -LiteralPath $srcDir -Force | Where-Object {
            $_.Name -ne ".git" -and
            $_.Name -ne $ShaFileName -and
            $_.Name -ne $EnvFileName -and
            $_.Name -ne $HostManifestFileName
        } | ForEach-Object {
            Copy-Item -LiteralPath $_.FullName -Destination $TargetDir -Recurse -Force
        }

        if (-not [string]::IsNullOrWhiteSpace($remoteSha) -and -not (Test-Path -LiteralPath $gitDir)) {
            $shaPath = Join-Path $TargetDir $ShaFileName
            [System.IO.File]::WriteAllText($shaPath, "$remoteSha`n", $Utf8NoBom)
        }

        $newVer = Get-LocalVersion
        $outSha = if ($remoteSha) { $remoteSha } else { Get-LocalSha }
        $shortSha = if ($outSha) { " ($($outSha.Substring(0, [Math]::Min(7, $outSha.Length))))" } else { "" }
        if ($Json) {
            Write-JsonResult ([ordered]@{
                ok          = $true
                updated     = $true
                prevVersion = $localVer
                newVersion  = $newVer
                sha         = $outSha
                message     = "更新完成: $localVer -> $newVer$shortSha"
            })
        } else {
            Write-Host "✅ 更新完成: $localVer -> $newVer$shortSha"
            Write-Host "👉 请在扩展「设置 → 功能 → 版本更新」点击「重载扩展」，或在 chrome://extensions 点击刷新即可生效（路径未变，配置不会丢失）。"
        }
    } finally {
        Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Save-UpdaterEnvIfProxySet {
    $envLines = New-Object System.Collections.Generic.List[string]
    foreach ($var in @("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy")) {
        $val = [Environment]::GetEnvironmentVariable($var, "Process")
        if (-not [string]::IsNullOrWhiteSpace($val)) {
            $clean = $val -replace "[\r\n]", ""
            $envLines.Add("$var=$clean")
        }
    }
    if ($envLines.Count -gt 0) {
        $envFile = Join-Path $TargetDir $EnvFileName
        [System.IO.File]::WriteAllText($envFile, (($envLines -join "`n") + "`n"), $Utf8NoBom)
    }
}

function Install-NativeBridge {
    Assert-TargetDirValid
    Save-UpdaterEnvIfProxySet

    $hostPs1 = Join-Path $TargetDir "native-host.ps1"
    $hostCmd = Join-Path $TargetDir "native-host.cmd"
    if (-not (Test-Path -LiteralPath $hostPs1 -PathType Leaf) -or -not (Test-Path -LiteralPath $hostCmd -PathType Leaf)) {
        Write-Log "ℹ️  检测到当前目录缺少 native-host.ps1 / native-host.cmd，正在自动执行一次原地更新拉取本地桥..."
        $savedForce = $Force
        $savedSuppress = $Script:SuppressJsonOutput
        $Force = $true
        $Script:SuppressJsonOutput = $true
        try {
            Invoke-UpdateFlow
        } finally {
            $Force = $savedForce
            $Script:SuppressJsonOutput = $savedSuppress
        }
        if (-not (Test-Path -LiteralPath $hostPs1 -PathType Leaf) -or -not (Test-Path -LiteralPath $hostCmd -PathType Leaf)) {
            throw "原地更新后仍未找到 native-host.ps1 或 native-host.cmd"
        }
    }

    $extId = ""
    if (-not [string]::IsNullOrWhiteSpace($Id)) {
        $extId = $Id.Trim()
    } elseif (-not [string]::IsNullOrWhiteSpace($Script:DetectedExtId)) {
        $extId = $Script:DetectedExtId
    } else {
        $extId = Find-ExtensionIdByPath -ResolvedTargetDir $TargetDir
        if ([string]::IsNullOrWhiteSpace($extId)) {
            $extId = Get-DeterministicExtensionId -ResolvedTargetDir $TargetDir
        }
    }

    $manifestPath = Join-Path $TargetDir $HostManifestFileName
    $origin = "chrome-extension://$extId/"
    $origins = New-Object System.Collections.Generic.List[string]
    if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
        $existing = Read-JsonSafe -FilePath $manifestPath
        if ($existing -and $existing.PSObject.Properties["allowed_origins"] -and $existing.allowed_origins) {
            foreach ($item in $existing.allowed_origins) {
                $s = [string]$item
                if ($s -match '^chrome-extension://[^/]+/$' -and -not $origins.Contains($s)) {
                    $origins.Add($s)
                }
            }
        }
    }
    if (-not $origins.Contains($origin)) {
        $origins.Add($origin)
    }

    $doc = [ordered]@{
        name            = $HostName
        description     = "Tab Group Search local in-place updater bridge"
        path            = $hostCmd
        type            = "stdio"
        allowed_origins = [string[]]$origins.ToArray()
    }
    $docJson = ($doc | ConvertTo-Json -Depth 5) + "`n"
    [System.IO.File]::WriteAllText($manifestPath, $docJson, $Utf8NoBom)

    $regPaths = Get-NativeHostRegistryPaths
    $writtenRegPaths = New-Object System.Collections.Generic.List[string]
    $skippedRegPaths = New-Object System.Collections.Generic.List[string]
    foreach ($regPath in $regPaths) {
        try {
            New-Item -Path $regPath -Force | Out-Null
            Set-ItemProperty -Path $regPath -Name "(Default)" -Value $manifestPath | Out-Null
            $writtenRegPaths.Add($regPath)
        } catch {
            $skippedRegPaths.Add($regPath)
        }
    }
    if ($writtenRegPaths.Count -eq 0) {
        throw "未能写入任何浏览器的 NativeMessagingHosts 注册表项（可能无权限）"
    }

    if ($Json) {
        Write-JsonResult ([ordered]@{
            ok              = $true
            bridgeInstalled = $true
            extensionId     = $extId
            targetDir       = $TargetDir
            message         = "已安装 Chrome Native Messaging 本地更新桥"
        })
    } else {
        Write-Log "✅ 已安装 Chrome Native Messaging 本地更新桥"
        Write-Log "   Host 名称: $HostName"
        Write-Log "   扩展 ID:   $extId"
        Write-Log "   清单文件:  $manifestPath"
        foreach ($rp in $writtenRegPaths) {
            Write-Log "   注册表项:  $rp"
        }
        foreach ($sp in $skippedRegPaths) {
            Write-Log "   已跳过无权限注册表项: $sp"
        }
        Write-Log "👉 现在可在扩展「设置 → 功能 → 版本更新」中一键检测并原地更新。"
    }
}

function Uninstall-NativeBridge {
    $removedCount = 0
    foreach ($regPath in (Get-NativeHostRegistryPaths)) {
        if (Test-Path -LiteralPath $regPath) {
            Remove-Item -LiteralPath $regPath -Recurse -Force -ErrorAction SilentlyContinue
            $removedCount++
            Write-Log "🗑️  已移除注册表项: $regPath"
        }
    }

    if (-not [string]::IsNullOrWhiteSpace($TargetDir)) {
        $manifestPath = Join-Path $TargetDir $HostManifestFileName
        if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
            Remove-Item -LiteralPath $manifestPath -Force -ErrorAction SilentlyContinue
            $removedCount++
            Write-Log "🗑️  已移除清单文件: $manifestPath"
        }
        $envFile = Join-Path $TargetDir $EnvFileName
        if (Test-Path -LiteralPath $envFile -PathType Leaf) {
            Remove-Item -LiteralPath $envFile -Force -ErrorAction SilentlyContinue
            Write-Log "🗑️  已移除代理配置: $envFile"
        }
    }

    if ($Json) {
        Write-JsonResult ([ordered]@{
            ok              = $true
            bridgeInstalled = $false
            removedCount    = $removedCount
            message         = "已卸载 Chrome Native Messaging 本地更新桥"
        })
    } else {
        if ($removedCount -eq 0) {
            Write-Log "ℹ️  未检测到已安装的本地更新桥"
        } else {
            Write-Log "✅ 本地更新桥已卸载完成"
        }
    }
}

try {
    if ($UninstallBridge) {
        $TargetDir = Resolve-TargetDirectory -AllowMissing
        Uninstall-NativeBridge
    } else {
        $TargetDir = Resolve-TargetDirectory
        if ($InstallBridge) {
            Install-NativeBridge
        } elseif ($Auto) {
            Register-AutoTask
        } elseif ($Unauto) {
            Unregister-AutoTask
        } elseif ($Status) {
            Show-Status
        } else {
            Invoke-UpdateFlow
        }
    }
} catch {
    $msg = $_.Exception.Message
    if ($Json) {
        Write-JsonResult ([ordered]@{
            ok    = $false
            error = $msg
        })
    } else {
        Write-Host ("❌ {0}" -f $msg) -ForegroundColor Red
    }
    exit 1
}
