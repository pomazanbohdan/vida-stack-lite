#requires -Version 5.1
[CmdletBinding()]
param([string] $Installer)
$ErrorActionPreference = 'Stop'
if (-not $PSBoundParameters.ContainsKey('Installer')) { $Installer = Join-Path $PSScriptRoot '../tooling/install-windows.ps1' }
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1') -ErrorAction Stop
$tokens = $null
$parseErrors = $null
$scriptAst = [Management.Automation.Language.Parser]::ParseFile((Resolve-Path -LiteralPath $Installer), [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
$functions = $scriptAst.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] }, $true)
foreach ($name in @(
    'Assert-SafePath', 'Get-InstallFileItem', 'Get-FileDigest', 'Restore-InstallReplacement',
    'Copy-Limited', 'Read-InstallFileCapture', 'Read-InstallManifestBytes', 'Read-InstallReceipt',
    'New-HttpsRequest', 'Save-HttpsFile', 'Test-NativeManifest', 'Get-LatestNativeRelease'
)) {
    $definitions = @($functions.Where({ $_.Name -ceq $name }))
    if ($definitions.Count -ne 1) { throw "Expected one maintained function: $name" }
    . ([scriptblock]::Create($definitions[0].Extent.Text))
}

class FixtureResponse {
    [int] $StatusCode
    [long] $ContentLength
    [hashtable] $Headers
    [byte[]] $Bytes
    FixtureResponse([int] $status, [byte[]] $bytes, [string] $location) {
        $this.StatusCode = $status
        $this.Bytes = $bytes
        $this.ContentLength = $bytes.Length
        $this.Headers = @{ Location = $location }
    }
    [IO.Stream] GetResponseStream() { return [IO.MemoryStream]::new($this.Bytes, $false) }
    [void] Dispose() { }
}
class SlowFixtureStream : IO.MemoryStream {
    [Diagnostics.Stopwatch] $Clock
    [int] $Reads
    SlowFixtureStream([byte[]] $bytes, [Diagnostics.Stopwatch] $clock) : base($bytes, $false) { $this.Clock = $clock }
    [int] Read([byte[]] $buffer, [int] $offset, [int] $count) {
        $this.Reads++
        if ($this.Reads -eq 2) {
            $this.Clock.Start()
            [Threading.Thread]::Sleep(30)
        }
        return ([IO.MemoryStream]$this).Read($buffer, $offset, 1)
    }
}
class FixtureRequest {
    [bool] $AllowAutoRedirect
    [int] $Timeout
    [int] $ReadWriteTimeout
    [string] $UserAgent
    [FixtureResponse] $Response
    FixtureRequest([FixtureResponse] $response) { $this.Response = $response }
    [FixtureResponse] GetResponse() { return $this.Response }
}
$script:responses = [Collections.Generic.Queue[object]]::new()
$script:requests = [Collections.Generic.List[object]]::new()
function Queue-Response([string] $Url, [int] $Status, [byte[]] $Body, [string] $Location = '') {
    $script:responses.Enqueue(@{ Url = $Url; Response = [FixtureResponse]::new($Status, $Body, $Location) })
}
function New-HttpsRequest([Uri] $Uri) {
    if ($script:responses.Count -eq 0) { throw "Unexpected request $Uri" }
    $next = $script:responses.Dequeue()
    if ($Uri.AbsoluteUri -cne $next.Url) { throw "Unexpected request $Uri" }
    $request = [FixtureRequest]::new($next.Response)
    $script:requests.Add($request)
    return $request
}
function Expect-Failure([scriptblock] $Action, [string] $Pattern) {
    $failed = $false
    try { & $Action } catch {
        if ($Pattern -and $_.Exception.Message -notmatch $Pattern) { throw }
        $failed = $true
    }
    if (-not $failed) { throw 'Expected operation to fail.' }
}
function Hash([byte[]] $Bytes) {
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($algorithm.ComputeHash($Bytes))).Replace('-', '').ToLowerInvariant() }
    finally { $algorithm.Dispose() }
}
function Utf8([string] $Text) { return ,([Text.Encoding]::UTF8.GetBytes($Text)) }

$tempRoot = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).ProviderPath
$root = Join-Path $tempRoot ('vida-latest-fixture-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($root)
$completed = $false
try {
    $tag = 'v1.2.3'
    $release = 'https://github.com/pomazanbohdan/vida-stack-lite/releases/download/' + $tag
    $latest = 'https://api.github.com/repos/pomazanbohdan/vida-stack-lite/releases/latest'
    $native = Utf8 'inert executable bytes; not executed'
    $manifest = Utf8 ('{"schema":"VidaStandaloneBuild/v1","version":"1.2.3","target":"bun-windows-x64","asset":{"file":"vida-agent-bun-windows-x64.exe","sha256":"' + (Hash $native) + '","bytes":' + $native.Length + '}}')
    $sums = Utf8 ((Hash $manifest) + "  vida-agent-bun-windows-x64.manifest.json`n" + (Hash $native) + "  vida-agent-bun-windows-x64.exe`n")
    Queue-Response $latest 200 (Utf8 '{"tag_name":"v1.2.3","draft":false,"prerelease":false}')
    Queue-Response ($release + '/SHA256SUMS-windows-x64') 302 ([byte[]]@()) 'https://release-assets.githubusercontent.com/sums'
    Queue-Response 'https://release-assets.githubusercontent.com/sums' 200 $sums
    Queue-Response ($release + '/vida-agent-bun-windows-x64.manifest.json') 200 $manifest
    Queue-Response ($release + '/vida-agent-bun-windows-x64.exe') 200 $native
    $copy = ${function:Copy-Limited}
    $deadlines = [Collections.Generic.List[long]]::new()
    try {
        function Copy-Limited {
            if ($args.Count -eq 5 -and $args[3]) { $deadlines.Add($args[4]) }
            & $copy @args
        }
        $result = Get-LatestNativeRelease $root
    } finally { ${function:Copy-Limited} = $copy }
    if (($deadlines -join ',') -ne '300000,300000,300000,900000') { throw 'Release download deadlines differ.' }
    if ($result.Version -cne '1.2.3' -or $result.InputPath -cne (Join-Path $root 'download')) { throw 'Selected release differs.' }
    if ($result.InputHash -cne (Hash $native)) { throw 'Selected release did not keep the verified executable digest.' }
    if ($result.Manifest.version -cne '1.2.3' -or $result.ManifestHash -cne (Hash $manifest)) { throw 'Selected manifest capture differs.' }
    if ((Hash ([IO.File]::ReadAllBytes($result.InputPath))) -cne (Hash $native)) { throw 'Native bytes differ.' }
    if ((Hash ([IO.File]::ReadAllBytes((Join-Path $root 'manifest.json')))) -cne (Hash $manifest)) { throw 'Manifest bytes differ.' }
    if ($script:responses.Count -ne 0 -or $script:requests.Count -ne 5) { throw 'Latest selection or download count differs.' }
    foreach ($request in $script:requests) {
        if ($request.AllowAutoRedirect -or $request.Timeout -ne 60000 -or $request.ReadWriteTimeout -ne 60000 -or -not $request.UserAgent) { throw 'Request timeout or redirect contract differs.' }
    }
    $unsafe = Join-Path $root 'unsafe'
    Queue-Response 'https://example.test/start' 302 ([byte[]]@()) 'http://example.test/unsafe'
    Expect-Failure { Save-HttpsFile ([Uri]'https://example.test/start') $unsafe 1024 5 } 'HTTPS'
    if (Test-Path -LiteralPath $unsafe) { throw 'Unsafe redirect wrote a file.' }
    Queue-Response 'https://example.test/credential' 302 ([byte[]]@()) 'https://user:secret@example.test/file'
    Expect-Failure { Save-HttpsFile ([Uri]'https://example.test/credential') $unsafe 1024 5 } 'credentials'
    Queue-Response 'https://example.test/direct' 302 ([byte[]]@()) 'https://example.test/target'
    Expect-Failure { Save-HttpsFile ([Uri]'https://example.test/direct') $unsafe 1024 0 } 'redirect'
    for ($i = 0; $i -lt 6; $i++) { Queue-Response 'https://example.test/loop' 302 ([byte[]]@()) 'https://example.test/loop' }
    Expect-Failure { Save-HttpsFile ([Uri]'https://example.test/loop') $unsafe 1024 5 } 'redirect'
    $oversized = Join-Path $root 'oversized'
    Queue-Response 'https://example.test/large' 200 (Utf8 '0123456789')
    Expect-Failure { Save-HttpsFile ([Uri]'https://example.test/large') $oversized 4 5 } 'Invalid download response'
    $streamed = Join-Path $root 'streamed'
    Queue-Response 'https://example.test/streamed' 200 (Utf8 '0123456789')
    $script:responses.Peek().Response.ContentLength = -1
    Expect-Failure { Save-HttpsFile ([Uri]'https://example.test/streamed') $streamed 4 5 } 'Input exceeds'
    foreach ($badTag in @('v1.2.03', 'v1.2.3/other')) {
        $invalid = Join-Path $root ([Guid]::NewGuid().ToString('N'))
        [void][IO.Directory]::CreateDirectory($invalid)
        Queue-Response $latest 200 (Utf8 ('{"tag_name":"' + $badTag + '","draft":false,"prerelease":false}'))
        Expect-Failure { Get-LatestNativeRelease $invalid } 'Latest release identity'
    }
    $bad = Join-Path $root 'bad'
    [void][IO.Directory]::CreateDirectory($bad)
    Queue-Response $latest 200 (Utf8 '{"tag_name":"v1.2.3","draft":false,"prerelease":false}')
    Queue-Response ($release + '/SHA256SUMS-windows-x64') 200 (Utf8 ('0' * 64 + "  vida-agent-bun-windows-x64.exe`n"))
    Expect-Failure { Get-LatestNativeRelease $bad } 'checksums are incomplete'
    $tampered = Join-Path $root 'tampered'
    [void][IO.Directory]::CreateDirectory($tampered)
    Queue-Response $latest 200 (Utf8 '{"tag_name":"v1.2.3","draft":false,"prerelease":false}')
    Queue-Response ($release + '/SHA256SUMS-windows-x64') 200 $sums
    Queue-Response ($release + '/vida-agent-bun-windows-x64.manifest.json') 200 $manifest
    Queue-Response ($release + '/vida-agent-bun-windows-x64.exe') 200 (Utf8 'changed executable')
    Expect-Failure { Get-LatestNativeRelease $tampered } 'Release bytes differ'
    $wrongVersion = Join-Path $root 'wrong-version'
    [void][IO.Directory]::CreateDirectory($wrongVersion)
    $wrongManifest = Utf8 ([Text.Encoding]::UTF8.GetString($manifest).Replace('1.2.3', '1.2.4'))
    $wrongSums = Utf8 ((Hash $wrongManifest) + "  vida-agent-bun-windows-x64.manifest.json`n" + (Hash $native) + "  vida-agent-bun-windows-x64.exe`n")
    Queue-Response $latest 200 (Utf8 '{"tag_name":"v1.2.3","draft":false,"prerelease":false}')
    Queue-Response ($release + '/SHA256SUMS-windows-x64') 200 $wrongSums
    Queue-Response ($release + '/vida-agent-bun-windows-x64.manifest.json') 200 $wrongManifest
    Expect-Failure { Get-LatestNativeRelease $wrongVersion } 'Manifest differs'
    $wrongDigest = Join-Path $root 'wrong-manifest-digest'
    [void][IO.Directory]::CreateDirectory($wrongDigest)
    Queue-Response $latest 200 (Utf8 '{"tag_name":"v1.2.3","draft":false,"prerelease":false}')
    Queue-Response ($release + '/SHA256SUMS-windows-x64') 200 $sums
    Queue-Response ($release + '/vida-agent-bun-windows-x64.manifest.json') 200 $wrongManifest
    Expect-Failure { Get-LatestNativeRelease $wrongDigest } 'Release bytes differ'
    $substitution = Join-Path $root 'manifest-substitution'
    [void][IO.Directory]::CreateDirectory($substitution)
    Queue-Response $latest 200 (Utf8 '{"tag_name":"v1.2.3","draft":false,"prerelease":false}')
    Queue-Response ($release + '/SHA256SUMS-windows-x64') 200 $wrongSums
    Queue-Response ($release + '/vida-agent-bun-windows-x64.manifest.json') 200 $wrongManifest
    $acceptedManifestBytes = $manifest
    & {
        function Get-FileHash {
            [CmdletBinding()]
            param([string] $LiteralPath, [IO.Stream] $InputStream, [string] $Algorithm)
            $hash = Microsoft.PowerShell.Utility\Get-FileHash @PSBoundParameters
            if ($LiteralPath -ceq (Join-Path $substitution 'manifest.json')) {
                [IO.File]::WriteAllBytes($LiteralPath, $acceptedManifestBytes)
            }
            return $hash
        }
        Expect-Failure { Get-LatestNativeRelease $substitution } 'Manifest differs'
    }
    if ((Hash ([IO.File]::ReadAllBytes((Join-Path $substitution 'manifest.json')))) -cne (Hash $wrongManifest)) {
        throw 'Manifest validation did not use its captured bytes.'
    }
    # One substituted field per case, refused by release selection and by the installer itself.
    $manifestText = [Text.Encoding]::UTF8.GetString($manifest)
    $otherHash = '0' * 64
    $substitutions = [ordered]@{
        schema = @('VidaStandaloneBuild/v1', 'VidaStandaloneBuild/v2')
        version = @('"1.2.3"', '"1.2.4"')
        target = @('"bun-windows-x64"', '"bun-linux-x64"')
        file = @('vida-agent-bun-windows-x64.exe', 'vida-agent-bun-linux-x64')
        sha256 = @((Hash $native), $otherHash)
        bytes = @(('"bytes":' + $native.Length), ('"bytes":' + ($native.Length + 1)))
        asset = @('"asset":{', '"asset":null,"other":{')
    }
    foreach ($field in $substitutions.Keys) {
        $mutated = Utf8 $manifestText.Replace($substitutions[$field][0], $substitutions[$field][1])
        if ((Hash $mutated) -ceq (Hash $manifest)) { throw "Substitution $field changed nothing." }
        $stageRoot = Join-Path $root ('field-' + $field)
        [void][IO.Directory]::CreateDirectory($stageRoot)
        $mutatedSums = Utf8 ((Hash $mutated) + "  vida-agent-bun-windows-x64.manifest.json`n" + (Hash $native) + "  vida-agent-bun-windows-x64.exe`n")
        Queue-Response $latest 200 (Utf8 '{"tag_name":"v1.2.3","draft":false,"prerelease":false}')
        Queue-Response ($release + '/SHA256SUMS-windows-x64') 200 $mutatedSums
        Queue-Response ($release + '/vida-agent-bun-windows-x64.manifest.json') 200 $mutated
        # Length is only known once the executable has been downloaded.
        if ($field -ceq 'bytes') { Queue-Response ($release + '/vida-agent-bun-windows-x64.exe') 200 $native }
        Expect-Failure { Get-LatestNativeRelease $stageRoot } 'Manifest differs'
        if ($script:responses.Count -ne 0) { throw "Refusal of $field left a queued response." }
    }

    # Run the maintained script against a fixture profile: its known folder and user PATH are substituted.
    $fixtureUser = @{ Path = 'C:\fixture' }
    $installerText = [IO.File]::ReadAllText((Resolve-Path -LiteralPath $Installer).ProviderPath)
    foreach ($pair in @(
        @("[Environment]::GetFolderPath('LocalApplicationData')", ("'" + (Join-Path $root 'profile') + "'")),
        @("[Environment]::GetEnvironmentVariable('Path','User')", '$fixtureUser.Path'),
        @("[Environment]::SetEnvironmentVariable('Path', ", '$fixtureUser.Path = @(')
    )) {
        if (-not $installerText.Contains($pair[0])) { throw "Installer isolation point is missing: $($pair[0])" }
        $installerText = $installerText.Replace($pair[0], $pair[1])
    }
    $installerText = $installerText.Replace(", 'User')", ')[0]')
    if ($installerText -match 'GetFolderPath|(Get|Set)EnvironmentVariable\(') { throw 'Installer still reaches the real profile.' }
    $isolated = Join-Path $root 'isolated-installer.ps1'
    [IO.File]::WriteAllText($isolated, $installerText)
    $installedBin = Join-Path $root 'profile\Programs\vida-agent\bin'
    [void][IO.Directory]::CreateDirectory($installedBin)
    $installed = Join-Path $installedBin 'vida-agent.exe'
    $previousBytes = Utf8 'previous installed bytes'
    [IO.File]::WriteAllBytes($installed, $previousBytes)
    $sourceRoot = Join-Path $root 'local-source'
    [void][IO.Directory]::CreateDirectory($sourceRoot)
    $localSource = Join-Path $sourceRoot 'vida-agent-bun-windows-x64.exe'
    [IO.File]::WriteAllBytes($localSource, $native)
    # Only release selection knows the expected version before replacement.
    foreach ($field in @($substitutions.Keys).Where({ $_ -cne 'version' }) + @('none')) {
        $text = if ($field -ceq 'none') { $manifestText } else { $manifestText.Replace($substitutions[$field][0], $substitutions[$field][1]) }
        [IO.File]::WriteAllText((Join-Path $sourceRoot 'manifest.json'), $text)
        $warnings = [Collections.Generic.List[string]]::new()
        # A matching manifest reaches replacement; the inert executable then fails its postcheck.
        & {
            function Write-Warning([string] $Message) { $warnings.Add($Message) }
            Expect-Failure { & $isolated -Action update -Source $localSource } 'Operation failed'
        }
        $rolledBack = @($warnings | Where-Object { "$_" -match 'Native replacement rolled back' }).Count -eq 1
        if ($rolledBack -ne ($field -ceq 'none')) { throw "Replacement outcome differs for $field." }
        if ((Hash ([IO.File]::ReadAllBytes($installed))) -cne (Hash $previousBytes)) { throw "Previous bytes were not kept for $field." }
        $stages = @(Get-ChildItem -LiteralPath $installedBin -Directory -Filter 'install-*')
        $failure = [IO.File]::ReadAllText((Join-Path $stages[0].FullName 'failure.operator-only.txt'))
        if ($field -cne 'none' -and $failure -notmatch 'Native bytes differ from the manifest') { throw "Wrong refusal for $field." }
        foreach ($leftover in @($stages.FullName) + @((Join-Path $installedBin 'vida-agent.pending'))) {
            if (Test-Path -LiteralPath $leftover) { Remove-Item -LiteralPath $leftover -Recurse -Force }
        }
    }
    if ($fixtureUser.Path -cne 'C:\fixture') { throw 'Fixture user PATH changed.' }
    $userManifest = Join-Path $root 'local-manifest.json'
    [IO.File]::WriteAllBytes($userManifest, $manifest)
    if ((Hash (Read-InstallManifestBytes $userManifest)) -cne (Hash $manifest)) { throw 'Local manifest bytes differ.' }
    [IO.File]::WriteAllBytes($userManifest, [byte[]]::new(1048577))
    Expect-Failure { Read-InstallManifestBytes $userManifest } 'Manifest exceeds 1 MiB'
    $receiptFixture = Join-Path $root 'receipt-snapshot.json'
    $receiptCommand = Join-Path $root ('vida-agent-' + [char]0x03a9 + '.exe')
    $receiptFields = @{ path=$receiptCommand; sha256=(Hash $native); path_added=$false }
    $originalReceipt = $receiptFields | ConvertTo-Json -Compress
    [IO.File]::WriteAllText($receiptFixture, $originalReceipt)
    $receiptFields.path_added = $true
    $foreignReceipt = $receiptFields | ConvertTo-Json -Compress
    $readOriginal = (Get-Command Read-InstallFileCapture -CommandType Function).ScriptBlock
    & {
        function Read-InstallFileCapture {
            [CmdletBinding()]
            param([IO.FileInfo] $Item, [long] $MaximumBytes, [switch] $Digest)
            $capture = & $readOriginal @PSBoundParameters
            if ($Item.FullName -ceq $receiptFixture) { [IO.File]::WriteAllText($receiptFixture, $foreignReceipt) }
            return $capture
        }
        $observation = Read-InstallReceipt $receiptFixture $receiptCommand
        if ($observation.Sha256 -ine (Hash (Utf8 $originalReceipt)) -or $observation.Receipt.path_added -ne $false) {
            throw 'Receipt ownership was not parsed from the captured bytes.'
        }
        if ((Get-FileDigest $receiptFixture) -ieq $observation.Sha256) { throw 'Fresh receipt drift was not observed.' }
    }
    [IO.File]::WriteAllText($receiptFixture, $originalReceipt, [Text.Encoding]::Unicode)
    if ((Read-InstallReceipt $receiptFixture $receiptCommand).Receipt.path -cne $receiptCommand) {
        throw 'BOM-encoded receipt did not preserve its command path.'
    }
    Expect-Failure { Read-InstallReceipt $receiptFixture (Join-Path $root 'foreign.exe') } 'Invalid installation receipt'
    if ($script:responses.Count -ne 0) { throw 'Fixture response was not consumed.' }
    # A release asset redirect must not reach an unqualified host.
    $unqualified = Join-Path $root 'unqualified-host'
    Queue-Response ($release + '/SHA256SUMS-windows-x64') 302 ([byte[]]@()) 'https://unqualified.example.test/sums'
    Queue-Response 'https://unqualified.example.test/sums' 200 $sums
    Expect-Failure { Save-HttpsFile ([Uri]($release + '/SHA256SUMS-windows-x64')) $unqualified 1024 5 'github.com' } 'host'
    if (Test-Path -LiteralPath $unqualified) { throw 'Unqualified redirect wrote a file.' }
    if ($script:responses.Count -ne 1) { throw 'Unqualified host was contacted.' }
    $script:responses.Clear()
    foreach ($location in @('https://release-assets.githubusercontent.com.evil.test/file', 'https://release-assets.githubusercontent.com:444/file', 'http://release-assets.githubusercontent.com/file', 'https://user:secret@release-assets.githubusercontent.com/file')) {
        Queue-Response ($release + '/asset') 302 ([byte[]]@()) $location
        Expect-Failure { Save-HttpsFile ([Uri]($release + '/asset')) $unqualified 1024 5 'github.com' } ''
        if ((Test-Path -LiteralPath $unqualified) -or $script:responses.Count -ne 0) { throw 'Invalid redirect was contacted or wrote a file.' }
    }
    Expect-Failure { Save-HttpsFile ([Uri]'https://unqualified.example.test/start') $unqualified 1024 5 'github.com' } 'host'
    Expect-Failure { Save-HttpsFile ([Uri]'https://github.com:444/file') $unqualified 1024 5 'github.com' } 'port'
    Queue-Response $latest 302 ([byte[]]@()) 'https://release-assets.githubusercontent.com/metadata'
    Expect-Failure { Save-HttpsFile ([Uri]$latest) $unqualified 1024 5 'api.github.com' } 'host'
    if ($script:responses.Count -ne 0) { throw 'Unexpected metadata redirect request.' }
    $explicit = Join-Path $root 'explicit-source'
    Queue-Response 'https://example.test:444/file' 200 (Utf8 'explicit bytes')
    Save-HttpsFile ([Uri]'https://example.test:444/file') $explicit 1024 0
    if ([IO.File]::ReadAllText($explicit) -cne 'explicit bytes') { throw 'Explicit HTTPS source changed.' }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $timeInput = [IO.MemoryStream]::new((Utf8 'bounded input'), $false)
    $timeOutput = [IO.MemoryStream]::new()
    try {
        Expect-Failure { [void](Copy-Limited $timeInput $timeOutput 1024 $clock 0) } 'time limit'
        if ($timeOutput.Length -ne 0) { throw 'Expired download wrote bytes.' }
    } finally { $timeInput.Dispose(); $timeOutput.Dispose() }
    $slowClock = [Diagnostics.Stopwatch]::new()
    $slowInput = [SlowFixtureStream]::new((Utf8 'slow drip bytes'), $slowClock)
    $slowOutput = [IO.MemoryStream]::new()
    try {
        Expect-Failure { [void](Copy-Limited $slowInput $slowOutput 1024 $slowClock 5) } 'time limit'
        if ($slowInput.Reads -ne 2 -or $slowOutput.Length -ne 1) { throw 'A read exceeding the limit wrote bytes or started another read.' }
    } finally { $slowInput.Dispose(); $slowOutput.Dispose() }
    $candidateHash = Hash (Utf8 'candidate')
    $replacementCases = @(
        @{ Name='before-update'; Initial=@('prior','candidate',''); Prior='prior'; Restored=$false },
        @{ Name='displaced-prior'; Initial=@('','candidate','prior'); Prior='prior'; Restored=$true },
        @{ Name='published-update'; Initial=@('candidate','','prior'); Prior='prior'; Restored=$true },
        @{ Name='before-install'; Initial=@('','candidate',''); Prior=''; Restored=$false },
        @{ Name='published-install'; Initial=@('candidate','',''); Prior=''; Restored=$true },
        @{ Name='same-bytes-update'; Initial=@('candidate','','candidate'); Prior='candidate'; Restored=$true },
        @{ Name='foreign-target'; Initial=@('foreign','','prior'); Prior='prior'; Refused=$true },
        @{ Name='foreign-staged'; Initial=@('candidate','foreign','prior'); Prior='prior'; Refused=$true },
        @{ Name='foreign-backup'; Initial=@('','candidate','foreign'); Prior='prior'; Refused=$true }
    )
    foreach ($case in $replacementCases) {
        $caseRoot = Join-Path $root $case.Name
        [void][IO.Directory]::CreateDirectory($caseRoot)
        $target, $staged, $previous = @('target', 'staged', 'previous') | ForEach-Object { Join-Path $caseRoot $_ }
        $paths = @($target, $staged, $previous)
        for ($index = 0; $index -lt $paths.Count; $index++) {
            if ($case.Initial[$index]) { [IO.File]::WriteAllText($paths[$index], $case.Initial[$index]) }
        }
        $originalHash = if ($case.Prior) { Hash (Utf8 $case.Prior) } else { '' }
        if ($case.Refused) {
            Expect-Failure { Restore-InstallReplacement $target $staged $previous $candidateHash $originalHash } 'Replacement files differ'
            $expected = $case.Initial
        } else {
            $restored = Restore-InstallReplacement $target $staged $previous $candidateHash $originalHash
            if ($restored -isnot [bool] -or $restored -ne $case.Restored) { throw "Wrong rollback outcome for $($case.Name)." }
            $expected = @($case.Prior, 'candidate', '')
        }
        for ($index = 0; $index -lt $paths.Count; $index++) {
            $actual = if ([IO.File]::Exists($paths[$index])) { [IO.File]::ReadAllText($paths[$index]) } else { '' }
            if ($actual -cne $expected[$index]) { throw "Rollback changed the wrong bytes for $($case.Name)." }
        }
    }
    Expect-Failure { Get-FileDigest $root -AllowMissing } 'Invalid input or installation file'
    $completed = $true
    Write-Output 'PASS: latest selection, tag-bound assets, digest checks, redirects and timeout settings'
    Write-Output 'PASS: nine replacement rollback states, receipt capture and non-file refusal'
} finally {
    if ($completed) {
        Assert-SafePath $root
        $resolvedRoot = (Resolve-Path -LiteralPath $root).ProviderPath
        if ($resolvedRoot -ine $root -or [IO.Path]::GetDirectoryName($resolvedRoot) -ine $tempRoot.TrimEnd([IO.Path]::DirectorySeparatorChar)) {
            throw 'Fixture root escaped the temporary directory.'
        }
        Remove-Item -LiteralPath $resolvedRoot -Recurse -Force
    }
    else { Write-Warning "Retained failed fixture: $root" }
}
