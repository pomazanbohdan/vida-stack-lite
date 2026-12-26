#requires -Version 5.1
[CmdletBinding()]
param(
    [ValidateSet('install', 'update', 'uninstall')][string] $Action = 'update',
    [string] $Source
)
$ErrorActionPreference = 'Stop'
# Use this PowerShell's built-ins even when a Node/Bun caller inherited PSModulePath.
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1') -ErrorAction Stop
$productRoot = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\vida-agent'
$binRoot = Join-Path $productRoot 'bin'
$command = Join-Path $binRoot 'vida-agent.exe'
$receiptPath = Join-Path $binRoot 'installation.json'
$pending = Join-Path $binRoot 'vida-agent.pending'
$backup = Join-Path $binRoot 'vida-agent.previous'
$lockPath = Join-Path $binRoot 'installation.lock'
$lock = $null
$replacementStarted = $false
$committed = $false
$candidateHash = $null
$priorHash = $null
$priorReceiptHash = ''
$receiptCandidateHash = $null
$stage = $null
$pathChanged = $false
$uninstallStaged = $false
$oldUserPath = $null
$writtenUserPath = $null

function Assert-SafePath([string] $Path) {
    $cursor = [IO.Path]::GetFullPath($Path)
    while ($cursor) {
        $item = $null
        try { $item = Get-Item -LiteralPath $cursor -Force -ErrorAction Stop }
        catch [Management.Automation.ItemNotFoundException] { }
        if ($item -and (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType)) {
            throw 'Input or installation path is linked.'
        }
        $cursor = [IO.Path]::GetDirectoryName($cursor)
    }
}
function Get-InstallFileItem([string] $Path, [switch] $AllowMissing) {
    $absolute = [IO.Path]::GetFullPath($Path)
    $parent = [IO.Path]::GetDirectoryName($absolute)
    if ($parent) { Assert-SafePath $parent }
    try { $item = Get-Item -LiteralPath $absolute -Force -ErrorAction Stop }
    catch [Management.Automation.ItemNotFoundException] {
        if ($AllowMissing) { return }
        throw
    }
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType) { throw 'Input or installation path is linked.' }
    if ($item.PSIsContainer -or $item.Length -lt 1 -or $item.Length -gt 268435456) { throw 'Invalid input or installation file.' }
    return $item
}
function Get-FileDigest([string] $Path, [switch] $AllowMissing) {
    $item = Get-InstallFileItem $Path -AllowMissing:$AllowMissing
    if (-not $item) { return '' }
    return (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash
}
function Restore-InstallReplacement([string] $Target, [string] $Staged, [string] $Previous, [string] $CandidateHash, [string] $OriginalHash) {
    $targetHash = Get-FileDigest $Target -AllowMissing
    $stagedHash = Get-FileDigest $Staged -AllowMissing
    $previousHash = Get-FileDigest $Previous -AllowMissing
    if ($targetHash -ieq $OriginalHash -and $stagedHash -ieq $CandidateHash -and -not $previousHash) { return $false }
    if (-not $targetHash -and $stagedHash -ieq $CandidateHash -and $OriginalHash -and $previousHash -ieq $OriginalHash) {
        [IO.File]::Move($Previous, $Target)
    } elseif ($targetHash -ieq $CandidateHash -and -not $stagedHash -and $previousHash -ieq $OriginalHash) {
        if ($OriginalHash) { [IO.File]::Replace($Previous, $Target, $Staged) }
        else { [IO.File]::Move($Target, $Staged) }
    } else { throw 'Replacement files differ from their recorded hashes; preserve recovery files.' }
    if ((Get-FileDigest $Target -AllowMissing) -ine $OriginalHash -or
        (Get-FileDigest $Staged) -ine $CandidateHash -or (Get-FileDigest $Previous -AllowMissing)) {
        throw 'Rollback readback differs; preserve recovery files.'
    }
    return $true
}
function Copy-Limited([IO.Stream] $InputStream, [IO.Stream] $OutputStream, [long] $MaximumBytes, [Diagnostics.Stopwatch] $Clock = $null, [long] $MaximumMilliseconds = 0) {
    $buffer = New-Object byte[] 65536
    $total = 0L
    while ($true) {
        if ($Clock -and $Clock.ElapsedMilliseconds -ge $MaximumMilliseconds) { throw 'Download time limit exceeded.' }
        $count = $InputStream.Read($buffer,0,$buffer.Length)
        if ($Clock -and $Clock.ElapsedMilliseconds -ge $MaximumMilliseconds) { throw 'Download time limit exceeded.' }
        if ($count -le 0) { break }
        $total += $count
        if ($total -gt $MaximumBytes) { throw 'Input exceeds its byte bound.' }
        $OutputStream.Write($buffer,0,$count)
    }
    return $total
}
function Read-InstallFileCapture([IO.FileInfo] $Item, [long] $MaximumBytes, [switch] $Digest) {
    $buffer = [IO.MemoryStream]::new()
    $fileStream = $null
    try {
        $fileStream = [IO.File]::OpenRead($Item.FullName)
        [void](Copy-Limited $fileStream $buffer $MaximumBytes)
        $sha256 = ''
        if ($Digest) {
            $buffer.Position = 0
            $sha256 = (Get-FileHash -InputStream $buffer -Algorithm SHA256).Hash
        }
        return @{ Bytes = $buffer.ToArray(); Sha256 = $sha256 }
    } finally {
        if ($fileStream) { $fileStream.Dispose() }
        $buffer.Dispose()
    }
}
function Read-InstallManifestBytes([string] $Path, [string] $ExpectedHash) {
    $maximumBytes = 1048576
    $item = Get-InstallFileItem $Path
    if ($item.Length -gt $maximumBytes) { throw 'Manifest exceeds 1 MiB.' }
    $capture = Read-InstallFileCapture $item $maximumBytes -Digest:([bool]$ExpectedHash)
    if ($ExpectedHash -and $capture.Sha256 -ine $ExpectedHash) { throw 'Release bytes differ from their checksums.' }
    return ,($capture.Bytes)
}
function Read-InstallReceipt([string] $Path, [string] $ExpectedCommand) {
    $item = Get-InstallFileItem $Path -AllowMissing
    if (-not $item) { return }
    $capture = Read-InstallFileCapture $item 268435456 -Digest
    $stream = [IO.MemoryStream]::new($capture.Bytes, $false)
    $reader = $null
    try {
        $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::UTF8, $true)
        $receipt = $reader.ReadToEnd() | ConvertFrom-Json
    } finally {
        if ($reader) { $reader.Dispose() }
        else { $stream.Dispose() }
    }
    if ($receipt.path -cne $ExpectedCommand -or $receipt.sha256 -notmatch '^[A-Fa-f0-9]{64}$' -or $receipt.path_added -isnot [bool]) {
        throw 'Invalid installation receipt.'
    }
    return @{ Receipt = $receipt; Sha256 = $capture.Sha256 }
}
function New-HttpsRequest([Uri] $Uri) {
    return [Net.HttpWebRequest]::Create($Uri)
}
function Save-HttpsFile([Uri] $Uri, [string] $Destination, [long] $MaximumBytes, [int] $MaximumRedirects, [string] $LatestOrigin = '', [switch] $NativeExecutable) {
    if ($LatestOrigin -and $LatestOrigin -cnotin @('api.github.com', 'github.com')) { throw 'Invalid latest origin.' }
    $clock = if ($LatestOrigin) { [Diagnostics.Stopwatch]::StartNew() } else { $null }
    $maximumMilliseconds = if ($NativeExecutable) { 900000 } else { 300000 }
    for ($redirects = 0; ; $redirects++) {
        if ($clock -and $clock.ElapsedMilliseconds -ge $maximumMilliseconds) { throw 'Download time limit exceeded.' }
        if ($Uri.Scheme -cne 'https' -or $Uri.UserInfo) { throw 'Use HTTPS without credentials.' }
        if ($LatestOrigin -and ($Uri.Port -ne 443 -or
            ($redirects -eq 0 -and $Uri.DnsSafeHost -cne $LatestOrigin) -or
            ($redirects -gt 0 -and ($LatestOrigin -cne 'github.com' -or $Uri.DnsSafeHost -cne 'release-assets.githubusercontent.com')))) {
            throw 'Latest release download host or port is invalid.'
        }
        $request = New-HttpsRequest $Uri
        $request.AllowAutoRedirect = $false
        $request.Timeout = 60000
        $request.ReadWriteTimeout = 60000
        $request.UserAgent = 'vida-agent-installer'
        $response = $request.GetResponse()
        try {
            if ($clock -and $clock.ElapsedMilliseconds -ge $maximumMilliseconds) { throw 'Download time limit exceeded.' }
            $status = [int]$response.StatusCode
            if ($status -in @(301, 302, 303, 307, 308)) {
                if ($redirects -ge $MaximumRedirects -or -not $response.Headers['Location']) { throw 'Download redirect limit or location is invalid.' }
                $Uri = [Uri]::new($Uri, [string]$response.Headers['Location'])
                continue
            }
            if ($status -ne 200 -or $response.ContentLength -gt $MaximumBytes) { throw 'Invalid download response.' }
            $stream = $response.GetResponseStream()
            try {
                $target = [IO.File]::Open($Destination, 'CreateNew', 'Write', 'None')
                try { [void](Copy-Limited $stream $target $MaximumBytes $clock $maximumMilliseconds) }
                finally { $target.Dispose() }
            } finally { $stream.Dispose() }
            return
        } finally { $response.Dispose() }
    }
}
# VidaStandaloneBuild/v1 identity of the Windows asset. Callers own the version and byte-length checks.
function Test-NativeManifest($Manifest, [string] $NativeHash) {
    return $Manifest -is [pscustomobject] -and $Manifest.asset -is [pscustomobject] -and
        $Manifest.schema -ceq 'VidaStandaloneBuild/v1' -and $Manifest.target -ceq 'bun-windows-x64' -and
        $Manifest.asset.file -ceq 'vida-agent-bun-windows-x64.exe' -and $Manifest.asset.sha256 -ieq $NativeHash
}
function Get-LatestNativeRelease([string] $Stage) {
    $latest = Join-Path $Stage 'latest.json'
    Save-HttpsFile ([Uri]'https://api.github.com/repos/pomazanbohdan/vida-stack-lite/releases/latest') $latest 1048576 5 'api.github.com'
    $selection = Get-Content -LiteralPath $latest -Raw | ConvertFrom-Json
    if ($selection.tag_name -isnot [string] -or $selection.tag_name.Length -gt 128 -or
        $selection.tag_name -cnotmatch '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' -or
        $selection.draft -isnot [bool] -or $selection.draft -or
        $selection.prerelease -isnot [bool] -or $selection.prerelease) { throw 'Latest release identity is invalid.' }
    $version = $selection.tag_name.Substring(1)
    $base = 'https://github.com/pomazanbohdan/vida-stack-lite/releases/download/' + $selection.tag_name
    $checksums = Join-Path $Stage 'SHA256SUMS-windows-x64'
    Save-HttpsFile ([Uri]($base + '/SHA256SUMS-windows-x64')) $checksums 1024 5 'github.com'
    $manifestHash = $null
    $nativeHash = $null
    $lines = [IO.File]::ReadAllLines($checksums)
    if ($lines.Count -ne 2) { throw 'Release checksums are incomplete.' }
    foreach ($line in $lines) {
        if ($line -cnotmatch '^([a-f0-9]{64})  (vida-agent-bun-windows-x64\.manifest\.json|vida-agent-bun-windows-x64\.exe)$') { throw 'Release checksum entry is invalid.' }
        if ($Matches[2] -ceq 'vida-agent-bun-windows-x64.manifest.json') {
            if ($manifestHash) { throw 'Duplicate manifest checksum.' }
            $manifestHash = $Matches[1]
        } else {
            if ($nativeHash) { throw 'Duplicate executable checksum.' }
            $nativeHash = $Matches[1]
        }
    }
    if (-not $manifestHash -or -not $nativeHash) { throw 'Release checksums are incomplete.' }
    $manifest = Join-Path $Stage 'manifest.json'
    $inputPath = Join-Path $Stage 'download'
    Save-HttpsFile ([Uri]($base + '/vida-agent-bun-windows-x64.manifest.json')) $manifest 1048576 5 'github.com'
    $manifestBytes = Read-InstallManifestBytes $manifest $manifestHash
    $manifestValue = [Text.Encoding]::UTF8.GetString($manifestBytes) | ConvertFrom-Json
    if (-not (Test-NativeManifest $manifestValue $nativeHash) -or $manifestValue.version -cne $version) {
        throw 'Manifest differs from the selected release.'
    }
    Save-HttpsFile ([Uri]($base + '/vida-agent-bun-windows-x64.exe')) $inputPath 268435456 5 'github.com' -NativeExecutable
    if ((Get-FileDigest $inputPath) -ine $nativeHash) { throw 'Release bytes differ from their checksums.' }
    if ($manifestValue.asset.bytes -ne (Get-Item -LiteralPath $inputPath).Length) {
        throw 'Manifest differs from the selected release.'
    }
    return @{ Version = $version; InputPath = $inputPath; InputHash = $nativeHash; ManifestHash = $manifestHash; Manifest = $manifestValue }
}
# Validate the small release ZIP directory before .NET allocates its entries.
# Layout: https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT sections 4.3.12/4.3.16.
function Assert-BuildZip([string] $Path) {
    $file = [IO.File]::OpenRead($Path)
    try {
        if ($file.Length -lt 22) { throw 'ZIP footer is missing.' }
        [void]$file.Seek(-22,[IO.SeekOrigin]::End)
        $footer = New-Object byte[] 22
        if ($file.Read($footer,0,22) -ne 22 -or [BitConverter]::ToUInt32($footer,0) -ne 101010256 -or [BitConverter]::ToUInt16($footer,20) -ne 0) { throw 'Use a standard release ZIP without archive comments.' }
        $count = [BitConverter]::ToUInt16($footer,10)
        $size = [BitConverter]::ToUInt32($footer,12)
        [long]$offset = [BitConverter]::ToUInt32($footer,16)
        if ($count -lt 1 -or $count -gt 6 -or $size -gt 65536 -or $offset + $size -ne $file.Length - 22 -or [BitConverter]::ToUInt16($footer,4) -ne 0 -or [BitConverter]::ToUInt16($footer,6) -ne 0 -or [BitConverter]::ToUInt16($footer,8) -ne $count) { throw 'Unsupported release ZIP directory.' }
        [void]$file.Seek($offset,[IO.SeekOrigin]::Begin)
        $directory = New-Object byte[] $size
        $read = 0
        while ($read -lt $size) {
            $part = $file.Read($directory,$read,$size-$read)
            if ($part -eq 0) { throw 'Incomplete ZIP directory.' }
            $read += $part
        }
        $position = 0
        for ($index=0; $index -lt $count; $index++) {
            if ($position + 46 -gt $size -or [BitConverter]::ToUInt32($directory,$position) -ne 33639248) { throw 'Invalid ZIP directory record.' }
            $nameBytes = [BitConverter]::ToUInt16($directory,$position+28)
            if ($nameBytes -lt 1 -or $nameBytes -gt 128) { throw 'ZIP member name exceeds its bound.' }
            $position += 46 + $nameBytes + [BitConverter]::ToUInt16($directory,$position+30) + [BitConverter]::ToUInt16($directory,$position+32)
            if ($position -gt $size) { throw 'ZIP directory record exceeds its bound.' }
        }
        if ($position -ne $size) { throw 'Unexpected ZIP directory data.' }
    } finally { $file.Dispose() }
}
function Invoke-Native([string] $Arguments) {
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = $command
    $start.Arguments = $Arguments
    $start.WorkingDirectory = $stage
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    foreach ($name in @('NODE_OPTIONS','BUN_OPTIONS','VIDA_STANDALONE_ROOT','VIDA_STANDALONE_EXECUTABLE','BUN_BE_BUN')) { $start.EnvironmentVariables.Remove($name) }
    $child = New-Object Diagnostics.Process
    $child.StartInfo = $start
    try {
        if (-not $child.Start()) { throw 'Native command did not start.' }
        $output = $child.StandardOutput.ReadToEndAsync()
        $errors = $child.StandardError.ReadToEndAsync()
        if (-not $child.WaitForExit(30000)) { $child.Kill(); [void]$child.WaitForExit(5000); throw "Native command timed out: $Arguments" }
        if (-not $output.Wait(5000) -or -not $errors.Wait(5000)) { throw 'Native output did not close; outcome is UNKNOWN.' }
        $body = $output.GetAwaiter().GetResult()
        if ($child.ExitCode -ne 0 -or $errors.GetAwaiter().GetResult().Trim()) { throw "Native command failed: $Arguments" }
        return ($body | ConvertFrom-Json)
    } finally { $child.Dispose() }
}

try {
    Assert-SafePath $binRoot
    [void][IO.Directory]::CreateDirectory($binRoot)
    Assert-SafePath $lockPath
    $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None')
    foreach ($path in @($pending, $backup)) {
        if (Test-Path -LiteralPath $path) { throw 'Earlier installation is incomplete. Inspect recovery files before retry.' }
    }
    $priorReceipt = $null
    $receiptCapture = Read-InstallReceipt $receiptPath $command
    if ($receiptCapture) {
        $priorReceiptHash = $receiptCapture.Sha256
        $priorReceipt = $receiptCapture.Receipt
    }
    $exists = Test-Path -LiteralPath $command
    if ($Action -eq 'install' -and $exists) { throw 'Already installed. Use -Action update.' }
    if ($Action -ne 'install' -and -not $exists) { throw 'Not installed. Use -Action install.' }
    if ($exists) {
        $priorHash = Get-FileDigest $command
        if ($priorReceipt -and $priorReceipt.sha256 -ine $priorHash) { throw 'Installed file differs from its receipt.' }
    }
    $stage = Join-Path $binRoot ('install-' + [Guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($stage)
    $receiptPrevious = Join-Path $stage 'installation.previous.json'
    if ($Action -eq 'uninstall') {
        if (-not $priorReceipt) { throw 'No installer ownership receipt. Update with this installer before uninstall.' }
        $oldUserPath = [Environment]::GetEnvironmentVariable('Path','User')
        if ($priorReceipt.path_added -and @($oldUserPath -split ';' | Where-Object { $_.TrimEnd('\') -ieq $binRoot }).Count -gt 1) { throw 'Duplicate user PATH entries make ownership ambiguous. No uninstall performed.' }
        if ((Get-FileDigest $receiptPath -AllowMissing) -ine $priorReceiptHash) { throw 'Installation receipt changed before uninstall.' }
        [IO.File]::Move($command, $backup)
        $uninstallStaged = $true
        if ((Get-FileDigest $backup) -ine $priorHash) { throw 'Moved executable differs from the installer-owned bytes.' }
        if ($priorReceipt.path_added) {
            $removed = $false
            $remaining = @(foreach ($part in ($oldUserPath -split ';')) {
                if (-not $removed -and $part.TrimEnd('\') -ieq $binRoot) { $removed = $true }
                else { $part }
            })
            $writtenUserPath = $remaining -join ';'
            $pathChanged = $true
            [Environment]::SetEnvironmentVariable('Path', $writtenUserPath, 'User')
        }
        [IO.File]::Move($receiptPath, $receiptPrevious)
        if ((Get-FileDigest $receiptPrevious) -ine $priorReceiptHash) { throw 'Moved receipt differs from the installer-owned bytes.' }
        $committed = $true
        Remove-Item -LiteralPath $backup
        Assert-SafePath $stage
        Remove-Item -LiteralPath $stage -Recurse -Force
        $stage = $null
        Write-Output 'Uninstalled vida-agent. Project data and configuration are preserved.'
        return
    }
    $latestVersion = $null
    $latestManifestHash = $null
    $manifest = $null
    $hasManifest = $false
    if (-not $Source) {
        $latest = Get-LatestNativeRelease $stage
        $inputPath = $latest.InputPath
        Assert-SafePath $inputPath
        $inputHash = $latest.InputHash
        $latestVersion = $latest.Version
        $latestManifestHash = $latest.ManifestHash
        $manifest = $latest.Manifest
        $hasManifest = $true
    } else {
        $uri = $null
        if ([Uri]::TryCreate($Source, [UriKind]::Absolute, [ref] $uri) -and $uri.Scheme -in @('http','https')) {
            if ($uri.Scheme -ne 'https' -or $uri.UserInfo) { throw 'Use a direct HTTPS URL without credentials.' }
            $inputPath = Join-Path $stage 'download'
            Save-HttpsFile $uri $inputPath 268435456 0
        } else { $inputPath = (Resolve-Path -LiteralPath $Source).Path }
        $inputHash = Get-FileDigest $inputPath
    }
    $header = [IO.File]::OpenRead($inputPath)
    try { $isZip = $header.ReadByte() -eq 80 -and $header.ReadByte() -eq 75 } finally { $header.Dispose() }
    if ($isZip) {
        if ($latestVersion) { throw 'Selected release requires a native executable.' }
        Assert-BuildZip $inputPath
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zip = [IO.Compression.ZipFile]::OpenRead($inputPath)
        try {
            $names = @{}
            foreach ($entry in $zip.Entries) {
                $name = $entry.FullName
                if ($name -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$' -or $names.ContainsKey($name) -or (($entry.ExternalAttributes -shr 16) -band 61440) -eq 40960) { throw 'ZIP has duplicate, linked or non-flat entries.' }
                $names[$name] = $entry
            }
            $native = $names['vida-agent-bun-windows-x64.exe']
            if (-not $native -or $native.FullName -cne 'vida-agent-bun-windows-x64.exe' -or $native.Length -lt 1 -or $native.Length -gt 251658240) { throw 'ZIP requires the Windows x64 native executable.' }
            $nativeStream = $native.Open()
            $nativeOutput = [IO.File]::Open($pending, 'CreateNew', 'Write', 'None')
            try {
                if ((Copy-Limited $nativeStream $nativeOutput $native.Length) -ne $native.Length) { throw 'Native ZIP length differs.' }
            } finally { $nativeOutput.Dispose(); $nativeStream.Dispose() }
            if ($names.ContainsKey('manifest.json')) {
                $hasManifest = $true
                $entry = $names['manifest.json']
                if ($entry.Length -gt 1048576 -or $entry.FullName -cne 'manifest.json') { throw 'Invalid manifest entry.' }
                $manifestStream = $entry.Open()
                $manifestBuffer = New-Object IO.MemoryStream
                try {
                    if ((Copy-Limited $manifestStream $manifestBuffer $entry.Length) -ne $entry.Length) { throw 'Manifest ZIP length differs.' }
                    $manifest = [Text.Encoding]::UTF8.GetString($manifestBuffer.ToArray()) | ConvertFrom-Json
                } finally { $manifestBuffer.Dispose(); $manifestStream.Dispose() }
            }
        } finally { $zip.Dispose() }
    } else {
        $localInput = [IO.File]::OpenRead($inputPath)
        $localOutput = [IO.File]::Open($pending, 'CreateNew', 'Write', 'None')
        try { [void](Copy-Limited $localInput $localOutput 268435456) }
        finally { $localOutput.Dispose(); $localInput.Dispose() }
        if (-not $latestVersion) {
            $adjacent = Join-Path ([IO.Path]::GetDirectoryName($inputPath)) 'manifest.json'
            if (Test-Path -LiteralPath $adjacent) {
                $hasManifest = $true
                $manifest = [Text.Encoding]::UTF8.GetString((Read-InstallManifestBytes $adjacent)) | ConvertFrom-Json
            }
        }
    }
    if ((Get-FileDigest $inputPath) -ine $inputHash) { throw 'Input changed during preparation.' }
    $candidateHash = Get-FileDigest $pending
    if (-not $isZip -and $candidateHash -ine $inputHash) { throw 'Copied executable differs from the selected input.' }
    if ($hasManifest -and (-not (Test-NativeManifest $manifest $candidateHash) -or $manifest.asset.bytes -ne (Get-Item -LiteralPath $pending).Length)) { throw 'Native bytes differ from the manifest.' }
    if ($latestVersion -and (-not $hasManifest -or $manifest.version -cne $latestVersion -or
        (Get-FileDigest (Join-Path $stage 'manifest.json')) -ine $latestManifestHash)) { throw 'Selected release manifest changed.' }
    if ($exists -and (Get-FileDigest $command) -ine $priorHash) { throw 'Installed file changed before replacement.' }
    $replacementStarted = $true
    if ($exists) { [IO.File]::Replace($pending, $command, $backup) }
    else { [IO.File]::Move($pending, $command) }
    $version = Invoke-Native 'version'
    if ($hasManifest -and $version.version -cne $manifest.version) { throw 'Installed version differs from the selected manifest.' }
    if ($version.schema -cne 'VidaAgentPackage/v1' -or $version.name -cne 'vida-agent' -or (Get-FileDigest $command) -ine $candidateHash) { throw 'Installed native postcheck failed.' }
    $userPath = [Environment]::GetEnvironmentVariable('Path','User')
    $pathAdded = $priorReceipt -and $priorReceipt.path_added
    if (-not (@($userPath -split ';') | Where-Object { $_.TrimEnd('\') -ieq $binRoot })) {
        $oldUserPath = $userPath
        $writtenUserPath = $binRoot + ';' + $userPath
        $pathChanged = $true
        [Environment]::SetEnvironmentVariable('Path', $writtenUserPath, 'User')
        $pathAdded = $true
    }
    $receipt = @{ path=$command; sha256=$candidateHash; path_added=[bool]$pathAdded } | ConvertTo-Json
    $receiptTemporary = Join-Path $stage 'installation.json'
    [IO.File]::WriteAllText($receiptTemporary, $receipt)
    if ((Get-FileDigest $receiptPath -AllowMissing) -ine $priorReceiptHash) { throw 'Installation receipt changed before replacement.' }
    $receiptCandidateHash = Get-FileDigest $receiptTemporary
    if ($priorReceipt) { [IO.File]::Replace($receiptTemporary, $receiptPath, $receiptPrevious) }
    else { [IO.File]::Move($receiptTemporary, $receiptPath) }
    $committed = $true
    if ($exists) { Remove-Item -LiteralPath $backup }
    $env:Path = $binRoot + ';' + $env:Path
    Assert-SafePath $stage
    Remove-Item -LiteralPath $stage -Recurse -Force
    $stage = $null
    Write-Output (@{ schema='VidaNativeInstallationResult/v1'; action=$Action; path=$command; version=$version.version; bytes=(Get-Item -LiteralPath $command).Length; sha256=$candidateHash; path_added=[bool]$pathAdded; cleanup_complete=$true; runtime_accepted=$false } | ConvertTo-Json -Compress)
} catch {
    $failure = $_
    if ($committed) { Write-Warning 'Native operation committed; cleanup is incomplete. Retain files and inspect before retry.' }
    else { Write-Warning 'Operation did not commit. Retain pending, previous and staging files; inspect before retry.' }
    if ($pathChanged -and -not $committed) {
        try {
            if ([Environment]::GetEnvironmentVariable('Path','User') -cne $writtenUserPath) { throw 'User PATH drifted.' }
            [Environment]::SetEnvironmentVariable('Path', $oldUserPath, 'User')
        } catch { Write-Warning 'User PATH restoration is UNKNOWN; do not overwrite a drifted value.' }
    }
    if ($uninstallStaged -and -not $committed) {
        try {
            if ((Test-Path -LiteralPath $command) -or (Get-FileDigest $backup) -ine $priorHash) { throw 'Uninstall target drifted.' }
            [IO.File]::Move($backup, $command)
            if (-not (Test-Path -LiteralPath $receiptPath)) {
                if ((Get-FileDigest $receiptPrevious) -ine $priorReceiptHash) { throw 'Uninstall receipt drifted.' }
                [IO.File]::Move($receiptPrevious, $receiptPath)
            } elseif ((Get-FileDigest $receiptPath) -ine $priorReceiptHash) { throw 'Uninstall receipt drifted.' }
            Write-Warning 'Uninstall rolled back; inspect retained staging before retry.'
        } catch { Write-Warning 'Uninstall recovery is UNKNOWN. Retain all files.' }
    }
    if ($replacementStarted -and -not $committed) {
        try {
            $receiptRestored = $false
            if ($receiptCandidateHash) {
                $receiptRestored = Restore-InstallReplacement $receiptPath $receiptTemporary $receiptPrevious $receiptCandidateHash $priorReceiptHash
            }
            $binaryRestored = Restore-InstallReplacement $command $pending $backup $candidateHash $priorHash
            if ($receiptRestored -or $binaryRestored) { Write-Warning 'Native replacement rolled back. Inspect retained files before retry.' }
        } catch { Write-Warning 'Recovery is UNKNOWN. Retain all installation files and inspect before retry.' }
    }
    if ($stage -and (Test-Path -LiteralPath $stage)) {
        try { [IO.File]::WriteAllText((Join-Path $stage 'failure.operator-only.txt'), ($failure | Out-String)) } catch { }
    }
    Write-Error 'Operation failed. Inspect installer-created staging and recovery files; do not retry blindly.'
    exit 1
} finally { if ($lock) { $lock.Dispose() } }
