# Tab Group Search Chrome Native Messaging 本地更新桥 (Windows PowerShell)
# 协议: 4 字节 little-endian uint32 长度头 + UTF-8 JSON，单条入站上限 524288 字节。

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$MaxMsgBytes = 524288
$MaxBackupReadBytes = 850000
$MaxHistoryEntries = 50
$BackupFileName = "tab_group_rule_bak.json"
$RulesFileName = "tab-group-rules.json"
$TargetDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$TargetDir = (Resolve-Path -LiteralPath $TargetDir).Path
$UpdatePs1 = Join-Path $TargetDir "update.ps1"
$ManifestPath = Join-Path $TargetDir "manifest.json"
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

# 安全加载 .tgs-updater-env（逐行解析，仅允许代理白名单键）
function Import-UpdaterEnv {
    $envFile = Join-Path $TargetDir ".tgs-updater-env"
    if (-not (Test-Path -LiteralPath $envFile -PathType Leaf)) {
        return
    }
    $proxyKeys = @("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy")
    $hadProcessProxy = $false
    foreach ($pKey in $proxyKeys) {
        if (-not [string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($pKey, "Process"))) {
            $hadProcessProxy = $true
            break
        }
    }
    $loadedProxyFromFile = $false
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
        if (($proxyKeys -contains $key) -and (-not [string]::IsNullOrWhiteSpace($val))) {
            $loadedProxyFromFile = $true
        }
    }
    if ((-not $hadProcessProxy) -and $loadedProxyFromFile) {
        [Environment]::SetEnvironmentVariable("TGS_PROXY_FROM_ENV_FILE", "1", "Process")
    }
}

Import-UpdaterEnv

$InStream = [Console]::OpenStandardInput()
$OutStream = [Console]::OpenStandardOutput()

function Read-ExactBytes {
    param(
        [System.IO.Stream]$Stream,
        [int]$Count
    )
    $buf = New-Object byte[] $Count
    $offset = 0
    while ($offset -lt $Count) {
        $read = $Stream.Read($buf, $offset, $Count - $offset)
        if ($read -le 0) { break }
        $offset += $read
    }
    if ($offset -eq $Count) {
        return $buf
    }
    if ($offset -eq 0) {
        return New-Object byte[] 0
    }
    $partial = New-Object byte[] $offset
    [Array]::Copy($buf, 0, $partial, 0, $offset)
    return $partial
}

function Send-NativeMessage {
    param($Object)
    $jsonText = $Object | ConvertTo-Json -Compress -Depth 10
    $payload = $Utf8NoBom.GetBytes($jsonText)
    $len = [uint32]$payload.Length
    $header = New-Object byte[] 4
    $header[0] = [byte]($len -band 0xFF)
    $header[1] = [byte](($len -shr 8) -band 0xFF)
    $header[2] = [byte](($len -shr 16) -band 0xFF)
    $header[3] = [byte](($len -shr 24) -band 0xFF)

    $OutStream.Write($header, 0, 4)
    $OutStream.Write($payload, 0, $payload.Length)
    $OutStream.Flush()
}

function Invoke-UpdatePs1 {
    param([string[]]$ExtraArgs)

    $pwshExe = (Get-Process -Id $PID).Path
    if ([string]::IsNullOrWhiteSpace($pwshExe)) {
        $pwshExe = "powershell.exe"
    }

    $argList = @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $UpdatePs1) + $ExtraArgs
    $quotedArgs = ($argList | ForEach-Object {
        $escaped = $_ -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1'
        '"' + $escaped + '"'
    }) -join " "

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $pwshExe
    $psi.Arguments = $quotedArgs
    $psi.WorkingDirectory = $TargetDir
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $Utf8NoBom
    $psi.StandardErrorEncoding = $Utf8NoBom

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
    $proc.StandardInput.Close()

    $outTask = $proc.StandardOutput.ReadToEndAsync()
    $errTask = $proc.StandardError.ReadToEndAsync()
    $proc.WaitForExit()

    $outText = ($outTask.Result).Trim()
    $errText = ($errTask.Result).Trim()
    $exitCode = $proc.ExitCode
    $proc.Dispose()

    if (-not [string]::IsNullOrWhiteSpace($outText)) {
        try {
            $parsed = $outText | ConvertFrom-Json
            if ($parsed -is [PSCustomObject] -and $parsed.PSObject.Properties["ok"]) {
                return @{ Result = $parsed; Error = "" }
            }
        } catch {
        }
    }

    $errMsg = if (-not [string]::IsNullOrWhiteSpace($errText)) {
        $errText
    } elseif (-not [string]::IsNullOrWhiteSpace($outText)) {
        $outText
    } else {
        "update.ps1 执行失败 (退出码 $exitCode)"
    }
    return @{ Result = $null; Error = $errMsg }
}

function Test-PlainObject {
    param($Value)
    return ($null -ne $Value) -and (($Value -is [PSCustomObject]) -or ($Value -is [System.Collections.IDictionary]))
}

function Get-ObjectProperty {
    param($Obj, [string]$Name)
    if ($null -eq $Obj) { return $null }
    if ($Obj -is [System.Collections.IDictionary]) {
        if ($Obj.Contains($Name)) { return $Obj[$Name] }
        return $null
    }
    $prop = $Obj.PSObject.Properties[$Name]
    if ($prop) { return $prop.Value }
    return $null
}

function Set-ObjectProperty {
    param($Obj, [string]$Name, $Value)
    if ($Obj -is [System.Collections.IDictionary]) {
        $Obj[$Name] = $Value
        return
    }
    Add-Member -InputObject $Obj -MemberType NoteProperty -Name $Name -Value $Value -Force
}

function ConvertTo-SafeString {
    param($Value)
    if ($null -eq $Value) { return "" }
    if ($Value -is [string]) { return $Value }
    if ($Value -is [bool]) { return if ($Value) { "true" } else { "false" } }
    return [string]$Value
}

function Get-HomeDir {
    $homeDir = [Environment]::GetFolderPath("UserProfile")
    if (-not [string]::IsNullOrEmpty($homeDir) -and $homeDir.Length -gt 3) {
        $homeDir = $homeDir.TrimEnd('\', '/')
    }
    return $homeDir
}

function Get-BackupDir {
    $envDir = [Environment]::GetEnvironmentVariable("TGS_BACKUP_DIR")
    $raw = if (-not [string]::IsNullOrEmpty($envDir)) {
        $envDir
    } else {
        Join-Path (Get-HomeDir) "Downloads"
    }
    $full = [System.IO.Path]::GetFullPath($raw)
    if ($full.Length -gt 3) {
        $full = $full.TrimEnd('\', '/')
    }
    return $full
}

function Format-DisplayPath {
    param([string]$FullPath)
    $homeDir = Get-HomeDir
    if (-not [string]::IsNullOrEmpty($homeDir)) {
        if ([string]::Equals($FullPath, $homeDir, [System.StringComparison]::OrdinalIgnoreCase)) {
            return "~"
        }
        $prefixSlash = $homeDir + "\"
        $prefixFwd = $homeDir + "/"
        if ($FullPath.StartsWith($prefixSlash, [System.StringComparison]::OrdinalIgnoreCase) -or
            $FullPath.StartsWith($prefixFwd, [System.StringComparison]::OrdinalIgnoreCase)) {
            return "~" + $FullPath.Substring($homeDir.Length)
        }
    }
    return $FullPath
}

function Append-JsonEscapedString {
    param(
        [System.Text.StringBuilder]$Sb,
        [string]$Text
    )
    [void]$Sb.Append('"')
    for ($i = 0; $i -lt $Text.Length; $i++) {
        $ch = $Text[$i]
        $code = [int][char]$ch
        switch ($code) {
            34 { [void]$Sb.Append('\"'); continue }
            92 { [void]$Sb.Append('\\'); continue }
            8  { [void]$Sb.Append('\b'); continue }
            12 { [void]$Sb.Append('\f'); continue }
            10 { [void]$Sb.Append('\n'); continue }
            13 { [void]$Sb.Append('\r'); continue }
            9  { [void]$Sb.Append('\t'); continue }
            default {
                if ($code -lt 32) {
                    [void]$Sb.Append(('\u{0:x4}' -f $code))
                } else {
                    [void]$Sb.Append($ch)
                }
            }
        }
    }
    [void]$Sb.Append('"')
}

function Write-JsonNode {
    param(
        [System.Text.StringBuilder]$Sb,
        $Value,
        [bool]$Pretty,
        [bool]$SortKeys,
        [int]$Depth
    )
    if ($null -eq $Value) {
        [void]$Sb.Append("null")
        return
    }
    if ($Value -is [bool]) {
        [void]$Sb.Append($(if ($Value) { "true" } else { "false" }))
        return
    }
    if ($Value -is [string]) {
        Append-JsonEscapedString -Sb $Sb -Text $Value
        return
    }
    if (($Value -is [int]) -or ($Value -is [long]) -or ($Value -is [double]) -or ($Value -is [decimal]) -or ($Value -is [float])) {
        [void]$Sb.Append([System.Convert]::ToString($Value, [System.Globalization.CultureInfo]::InvariantCulture))
        return
    }
    if (($Value -is [System.Collections.IDictionary]) -or ($Value -is [PSCustomObject])) {
        $keys = New-Object System.Collections.Generic.List[string]
        if ($Value -is [System.Collections.IDictionary]) {
            foreach ($k in $Value.Keys) { [void]$keys.Add([string]$k) }
        } else {
            foreach ($p in $Value.PSObject.Properties) { [void]$keys.Add([string]$p.Name) }
        }
        if ($SortKeys) {
            $keys.Sort([System.StringComparer]::Ordinal)
        }
        if ($keys.Count -eq 0) {
            [void]$Sb.Append("{}")
            return
        }
        [void]$Sb.Append("{")
        if ($Pretty) { [void]$Sb.Append("`n") }
        for ($i = 0; $i -lt $keys.Count; $i++) {
            $k = $keys[$i]
            $v = Get-ObjectProperty -Obj $Value -Name $k
            if ($Pretty) { [void]$Sb.Append(("  " * ($Depth + 1))) }
            Append-JsonEscapedString -Sb $Sb -Text $k
            [void]$Sb.Append($(if ($Pretty) { ": " } else { ":" }))
            Write-JsonNode -Sb $Sb -Value $v -Pretty $Pretty -SortKeys $SortKeys -Depth ($Depth + 1)
            if ($i -lt ($keys.Count - 1)) { [void]$Sb.Append(",") }
            if ($Pretty) { [void]$Sb.Append("`n") }
        }
        if ($Pretty) { [void]$Sb.Append(("  " * $Depth)) }
        [void]$Sb.Append("}")
        return
    }
    if ($Value -is [System.Collections.IEnumerable]) {
        $items = New-Object System.Collections.ArrayList
        foreach ($item in $Value) { [void]$items.Add($item) }
        if ($items.Count -eq 0) {
            [void]$Sb.Append("[]")
            return
        }
        [void]$Sb.Append("[")
        if ($Pretty) { [void]$Sb.Append("`n") }
        for ($i = 0; $i -lt $items.Count; $i++) {
            if ($Pretty) { [void]$Sb.Append(("  " * ($Depth + 1))) }
            Write-JsonNode -Sb $Sb -Value $items[$i] -Pretty $Pretty -SortKeys $SortKeys -Depth ($Depth + 1)
            if ($i -lt ($items.Count - 1)) { [void]$Sb.Append(",") }
            if ($Pretty) { [void]$Sb.Append("`n") }
        }
        if ($Pretty) { [void]$Sb.Append(("  " * $Depth)) }
        [void]$Sb.Append("]")
        return
    }
    Append-JsonEscapedString -Sb $Sb -Text ([string]$Value)
}

function ConvertTo-CanonicalJson {
    param($Value)
    $sb = New-Object System.Text.StringBuilder
    Write-JsonNode -Sb $sb -Value $Value -Pretty $false -SortKeys $true -Depth 0
    return $sb.ToString()
}

function ConvertTo-PrettyJson {
    param($Value, [bool]$SortKeys = $false)
    $sb = New-Object System.Text.StringBuilder
    Write-JsonNode -Sb $sb -Value $Value -Pretty $true -SortKeys $SortKeys -Depth 0
    [void]$sb.Append("`n")
    return $sb.ToString()
}

function Write-AtomicUtf8 {
    param(
        [string]$TargetDir,
        [string]$FullPath,
        [string]$Text
    )
    if (-not (Test-Path -LiteralPath $TargetDir -PathType Container)) {
        [void][System.IO.Directory]::CreateDirectory($TargetDir)
    }
    $bytes = $Utf8NoBom.GetBytes($Text)
    $base = [System.IO.Path]::GetFileName($FullPath)
    $rand = [System.Guid]::NewGuid().ToString("N").Substring(0, 8)
    $tmpPath = Join-Path $TargetDir (".$base.tmp.$PID.$rand")
    try {
        [System.IO.File]::WriteAllBytes($tmpPath, $bytes)
        if (Test-Path -LiteralPath $FullPath -PathType Leaf) {
            [System.IO.File]::Replace($tmpPath, $FullPath, $null)
        } else {
            [System.IO.File]::Move($tmpPath, $FullPath)
        }
    } catch {
        if (Test-Path -LiteralPath $tmpPath -PathType Leaf) {
            Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue
        }
        throw
    }
    return $bytes.Length
}

function Invoke-BackupAppend {
    param($Req)
    $snap = Get-ObjectProperty -Obj $Req -Name "snapshot"
    $snapFmt = Get-ObjectProperty -Obj $snap -Name "format"
    $snapData = Get-ObjectProperty -Obj $snap -Name "data"
    if (-not (Test-PlainObject $snap) -or -not ($snapFmt -is [string]) -or ($snapFmt -cne "tgs-backup") -or -not (Test-PlainObject $snapData)) {
        return [ordered]@{ ok = $false; error = "备份快照格式无效" }
    }

    $snapCounts = Get-ObjectProperty -Obj $snap -Name "counts"
    $entry = [ordered]@{
        exportedAt = ConvertTo-SafeString (Get-ObjectProperty -Obj $snap -Name "exportedAt")
        app        = ConvertTo-SafeString (Get-ObjectProperty -Obj $snap -Name "app")
        counts     = if (Test-PlainObject $snapCounts) { $snapCounts } else { [ordered]@{} }
        data       = $snapData
    }

    $backupDir = Get-BackupDir
    $fullPath = Join-Path $backupDir $BackupFileName
    $displayPath = Format-DisplayPath -FullPath $fullPath

    $history = New-Object System.Collections.ArrayList
    $mode = "created"

    if (Test-Path -LiteralPath $fullPath) {
        if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
            return [ordered]@{ ok = $false; error = "默认目录下已有非本插件格式的 tab_group_rule_bak.json，已中止写入" }
        }
        $existing = $null
        try {
            $rawText = [System.IO.File]::ReadAllText($fullPath, $Utf8NoBom)
            $existing = $rawText | ConvertFrom-Json
        } catch {
            return [ordered]@{ ok = $false; error = "默认目录下已有非本插件格式的 tab_group_rule_bak.json，已中止写入" }
        }

        $existFmt = Get-ObjectProperty -Obj $existing -Name "format"
        if (-not (Test-PlainObject $existing) -or -not ($existFmt -is [string]) -or ($existFmt -cne "tgs-backup")) {
            return [ordered]@{ ok = $false; error = "默认目录下已有非本插件格式的 tab_group_rule_bak.json，已中止写入" }
        }

        $rawHistoryProp = $existing.PSObject.Properties["history"]
        if ($rawHistoryProp -and ($rawHistoryProp.Value -is [System.Collections.IList])) {
            foreach ($item in $rawHistoryProp.Value) {
                $itemData = Get-ObjectProperty -Obj $item -Name "data"
                if ((Test-PlainObject $item) -and (Test-PlainObject $itemData)) {
                    [void]$history.Add($item)
                }
            }
        } else {
            $existData = Get-ObjectProperty -Obj $existing -Name "data"
            if (Test-PlainObject $existData) {
                $existCounts = Get-ObjectProperty -Obj $existing -Name "counts"
                [void]$history.Add([ordered]@{
                    exportedAt = ConvertTo-SafeString (Get-ObjectProperty -Obj $existing -Name "exportedAt")
                    app        = ConvertTo-SafeString (Get-ObjectProperty -Obj $existing -Name "app")
                    counts     = if (Test-PlainObject $existCounts) { $existCounts } else { [ordered]@{} }
                    data       = $existData
                })
            }
        }

        if ($history.Count -gt 0) {
            $lastItem = $history[$history.Count - 1]
            $lastData = Get-ObjectProperty -Obj $lastItem -Name "data"
            if ((ConvertTo-CanonicalJson $lastData) -ceq (ConvertTo-CanonicalJson $entry.data)) {
                Set-ObjectProperty -Obj $lastItem -Name "exportedAt" -Value $entry.exportedAt
                Set-ObjectProperty -Obj $lastItem -Name "app" -Value $entry.app
                Set-ObjectProperty -Obj $lastItem -Name "counts" -Value $entry.counts
                $mode = "updated-latest"
            } else {
                [void]$history.Add($entry)
                if ($history.Count -gt $MaxHistoryEntries) {
                    $trimmed = New-Object System.Collections.ArrayList
                    $start = $history.Count - $MaxHistoryEntries
                    for ($i = $start; $i -lt $history.Count; $i++) {
                        [void]$trimmed.Add($history[$i])
                    }
                    $history = $trimmed
                }
                $mode = "appended"
            }
        } else {
            [void]$history.Add($entry)
            $mode = "appended"
        }
    } else {
        [void]$history.Add($entry)
        $mode = "created"
    }

    $doc = [ordered]@{
        format     = "tgs-backup"
        version    = 1
        app        = $entry.app
        exportedAt = $entry.exportedAt
        counts     = $entry.counts
        data       = $entry.data
        history    = $history
    }

    $outText = ConvertTo-PrettyJson -Value $doc -SortKeys $false
    try {
        $writtenBytes = Write-AtomicUtf8 -TargetDir $backupDir -FullPath $fullPath -Text $outText
    } catch {
        return [ordered]@{ ok = $false; error = "写入备份失败: $($_.Exception.Message)" }
    }

    return [ordered]@{
        ok           = $true
        mode         = $mode
        file         = $BackupFileName
        path         = $displayPath
        fullPath     = $fullPath
        totalEntries = $history.Count
        bytes        = $writtenBytes
    }
}

function Invoke-BackupRead {
    $backupDir = Get-BackupDir
    $fullPath = Join-Path $backupDir $BackupFileName
    $displayPath = Format-DisplayPath -FullPath $fullPath

    if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
        return [ordered]@{ ok = $false; notFound = $true; error = "默认目录下未找到 tab_group_rule_bak.json" }
    }

    try {
        $info = Get-Item -LiteralPath $fullPath
        if ($info.Length -gt $MaxBackupReadBytes) {
            return [ordered]@{ ok = $false; error = "备份文件过大，请手动拖入恢复" }
        }
        $content = [System.IO.File]::ReadAllText($fullPath, $Utf8NoBom)
    } catch {
        return [ordered]@{ ok = $false; error = "读取备份失败: $($_.Exception.Message)" }
    }

    return [ordered]@{
        ok       = $true
        file     = $BackupFileName
        path     = $displayPath
        fullPath = $fullPath
        content  = $content
    }
}

function Test-ValidRulesMap {
    param($Obj)
    if (-not (Test-PlainObject $Obj)) { return $false }
    if ($Obj -is [System.Collections.IDictionary]) {
        foreach ($v in $Obj.Values) {
            if (-not ($v -is [System.Collections.IList])) { return $false }
            foreach ($h in $v) {
                if (-not ($h -is [string])) { return $false }
            }
        }
        return $true
    }
    foreach ($p in $Obj.PSObject.Properties) {
        $v = $p.Value
        if (-not ($v -is [System.Collections.IList])) { return $false }
        foreach ($h in $v) {
            if (-not ($h -is [string])) { return $false }
        }
    }
    return $true
}

function Invoke-RulesAppend {
    param($Req)
    $rules = Get-ObjectProperty -Obj $Req -Name "rules"
    if (-not (Test-ValidRulesMap $rules)) {
        return [ordered]@{ ok = $false; error = "规则格式无效" }
    }

    $backupDir = Get-BackupDir
    $fullPath = Join-Path $backupDir $RulesFileName
    $displayPath = Format-DisplayPath -FullPath $fullPath

    $merged = @{}
    $seen = @{}
    $mode = "created"

    if (Test-Path -LiteralPath $fullPath) {
        if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
            return [ordered]@{ ok = $false; error = "默认目录下已有格式无效的 tab-group-rules.json，已中止写入" }
        }
        $existing = $null
        try {
            $rawText = [System.IO.File]::ReadAllText($fullPath, $Utf8NoBom)
            $existing = $rawText | ConvertFrom-Json
        } catch {
            return [ordered]@{ ok = $false; error = "默认目录下已有格式无效的 tab-group-rules.json，已中止写入" }
        }
        if (-not (Test-ValidRulesMap $existing)) {
            return [ordered]@{ ok = $false; error = "默认目录下已有格式无效的 tab-group-rules.json，已中止写入" }
        }
        foreach ($p in $existing.PSObject.Properties) {
            $g = [string]$p.Name
            $list = New-Object System.Collections.ArrayList
            $set = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
            foreach ($h in $p.Value) {
                [void]$list.Add($h)
                [void]$set.Add($h)
            }
            $merged[$g] = $list
            $seen[$g] = $set
        }
        $mode = "appended"
    }

    $addGroupHosts = {
        param([string]$GroupName, $HostsList)
        if (-not $merged.ContainsKey($GroupName)) {
            $merged[$GroupName] = New-Object System.Collections.ArrayList
            $seen[$GroupName] = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
        }
        $groupList = $merged[$GroupName]
        $groupSet = $seen[$GroupName]
        foreach ($h in $HostsList) {
            if ($groupSet.Add($h)) {
                [void]$groupList.Add($h)
            }
        }
    }

    if ($rules -is [System.Collections.IDictionary]) {
        foreach ($k in $rules.Keys) {
            & $addGroupHosts ([string]$k) $rules[$k]
        }
    } else {
        foreach ($p in $rules.PSObject.Properties) {
            & $addGroupHosts ([string]$p.Name) $p.Value
        }
    }

    $sortedKeys = New-Object System.Collections.Generic.List[string]
    foreach ($k in $merged.Keys) { [void]$sortedKeys.Add([string]$k) }
    $sortedKeys.Sort([System.StringComparer]::Ordinal)

    $ordered = [ordered]@{}
    $totalHosts = 0
    foreach ($k in $sortedKeys) {
        $ordered[$k] = $merged[$k]
        $totalHosts += $merged[$k].Count
    }

    $outText = ConvertTo-PrettyJson -Value $ordered -SortKeys $false
    try {
        [void](Write-AtomicUtf8 -TargetDir $backupDir -FullPath $fullPath -Text $outText)
    } catch {
        return [ordered]@{ ok = $false; error = "写入规则失败: $($_.Exception.Message)" }
    }

    return [ordered]@{
        ok       = $true
        mode     = $mode
        file     = $RulesFileName
        path     = $displayPath
        fullPath = $fullPath
        groups   = $sortedKeys.Count
        hosts    = $totalHosts
    }
}

function Invoke-BridgeRequest {
    param($Req)

    if (-not (Test-PlainObject $Req)) {
        return [ordered]@{ ok = $false; error = "无效请求" }
    }
    if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
        return [ordered]@{ ok = $false; error = "目标目录缺少 manifest.json" }
    }
    if (-not (Test-Path -LiteralPath $UpdatePs1 -PathType Leaf)) {
        return [ordered]@{ ok = $false; error = "目标目录缺少 update.ps1" }
    }

    $actionVal = Get-ObjectProperty -Obj $Req -Name "action"
    $action = if ($null -ne $actionVal) { [string]$actionVal } else { "" }

    if ($action -eq "ping") {
        $call = Invoke-UpdatePs1 -ExtraArgs @("-Status", "-Json", "-TargetDir", $TargetDir)
        if ($null -eq $call.Result) {
            return [ordered]@{ ok = $false; error = $call.Error }
        }
        $res = $call.Result
        if (-not [bool]$res.ok) {
            $errMsg = if ($res.error) { [string]$res.error } else { "获取状态失败" }
            return [ordered]@{ ok = $false; error = $errMsg }
        }
        return [ordered]@{
            ok            = $true
            bridgeVersion = 1
            version       = [string]$res.version
            targetDir     = if ($res.targetDir) { [string]$res.targetDir } else { $TargetDir }
            isGit         = [bool]$res.isGit
            autoEnabled   = [bool]$res.autoEnabled
        }
    }

    if ($action -eq "update") {
        $args = @("-Json")
        $forceVal = Get-ObjectProperty -Obj $Req -Name "force"
        if (($forceVal -is [bool]) -and [bool]$forceVal) {
            $args += "-Force"
        }
        $args += @("-TargetDir", $TargetDir)

        $call = Invoke-UpdatePs1 -ExtraArgs $args
        if ($null -eq $call.Result) {
            return [ordered]@{ ok = $false; error = $call.Error }
        }
        $res = $call.Result
        if (-not [bool]$res.ok) {
            $errMsg = if ($res.error) { [string]$res.error } else { "更新失败" }
            return [ordered]@{ ok = $false; error = $errMsg }
        }
        return [ordered]@{
            ok          = $true
            updated     = [bool]$res.updated
            prevVersion = [string]$res.prevVersion
            newVersion  = [string]$res.newVersion
            sha         = [string]$res.sha
            message     = [string]$res.message
        }
    }

    if ($action -eq "set-auto") {
        $enabledVal = Get-ObjectProperty -Obj $Req -Name "enabled"
        if (-not ($enabledVal -is [bool])) {
            return [ordered]@{ ok = $false; error = "无效请求: enabled 必须为布尔值" }
        }
        $enabled = [bool]$enabledVal
        $flag = if ($enabled) { "-Auto" } else { "-Unauto" }
        $call = Invoke-UpdatePs1 -ExtraArgs @($flag, "-Json", "-TargetDir", $TargetDir)
        if ($null -eq $call.Result) {
            return [ordered]@{ ok = $false; error = $call.Error }
        }
        $res = $call.Result
        if (-not [bool]$res.ok) {
            $errMsg = if ($res.error) { [string]$res.error } else { "设置自动更新失败" }
            return [ordered]@{ ok = $false; error = $errMsg }
        }
        $autoOut = if ($res.PSObject.Properties["autoEnabled"]) { [bool]$res.autoEnabled } else { $enabled }
        return [ordered]@{
            ok          = $true
            autoEnabled = $autoOut
            message     = [string]$res.message
        }
    }

    if ($action -eq "backup-append") {
        return Invoke-BackupAppend -Req $Req
    }

    if ($action -eq "backup-read") {
        return Invoke-BackupRead
    }

    if ($action -eq "rules-append") {
        return Invoke-RulesAppend -Req $Req
    }

    return [ordered]@{ ok = $false; error = "不支持的操作" }
}

while ($true) {
    $header = Read-ExactBytes -Stream $InStream -Count 4
    if ($header.Length -eq 0) { break }
    if ($header.Length -lt 4) {
        Send-NativeMessage ([ordered]@{ ok = $false; error = "无效请求" })
        break
    }

    $msgLen = [uint32]$header[0] + ([uint32]$header[1] -shl 8) + ([uint32]$header[2] -shl 16) + ([uint32]$header[3] -shl 24)
    if ($msgLen -eq 0 -or $msgLen -gt $MaxMsgBytes) {
        Send-NativeMessage ([ordered]@{ ok = $false; error = "无效请求" })
        break
    }

    $payload = Read-ExactBytes -Stream $InStream -Count ([int]$msgLen)
    if ($payload.Length -lt $msgLen) {
        Send-NativeMessage ([ordered]@{ ok = $false; error = "无效请求" })
        break
    }

    $reqObj = $null
    try {
        $jsonStr = $Utf8NoBom.GetString($payload)
        $reqObj = $jsonStr | ConvertFrom-Json
    } catch {
        Send-NativeMessage ([ordered]@{ ok = $false; error = "无效请求" })
        continue
    }

    if (-not (Test-PlainObject $reqObj)) {
        Send-NativeMessage ([ordered]@{ ok = $false; error = "无效请求" })
        continue
    }

    $resp = Invoke-BridgeRequest -Req $reqObj
    Send-NativeMessage $resp
}
