#Requires -Version 7.2
[CmdletBinding()]
param(
    [string]$RepositoryRoot = (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent),
    [Parameter(Mandatory)][ValidatePattern('^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$')][string]$Tag,
    [string]$DevEcoHome = 'C:\Program Files\Huawei\DevEco Studio',
    [Parameter(Mandatory)][string]$KeyStorePath,
    [Parameter(Mandatory)][string]$CertificatePath,
    [Parameter(Mandatory)][string]$ProfilePath,
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9._-]{1,128}$')][string]$KeyAlias,
    [string]$NodePath = (Get-Command node -ErrorAction Stop).Source,
    [string]$GitPath = (Get-Command git -ErrorAction Stop).Source
)

$ErrorActionPreference = 'Stop'
$requestStreams = [Collections.Generic.List[IO.FileStream]]::new()
$privateBuffers = [Collections.Generic.List[byte[]]]::new()
$secretValues = @{}
$passwords = [Collections.Generic.List[Security.SecureString]]::new()
$stage = 'preflight'
$exitCode = 0

function Test-PathWithinRepository([string]$Repository, [string]$Path) {
    $relative = [IO.Path]::GetRelativePath($Repository, $Path)
    return (-not [IO.Path]::IsPathRooted($relative) -and $relative -ne '..' -and
        -not $relative.StartsWith('..' + [IO.Path]::DirectorySeparatorChar, [StringComparison]::Ordinal) -and
        -not $relative.StartsWith('..' + [IO.Path]::AltDirectorySeparatorChar, [StringComparison]::Ordinal))
}

function Test-CloudReparseTag([uint32]$ReparseTag) {
    # IO_REPARSE_TAG_CLOUD and its _1 through _F variants do not redirect names.
    return ($ReparseTag -band 0xFFFF0FFFL) -eq 0x9000001AL
}

function Get-PathReparseTag([string]$Path) {
    if ($null -eq ('OrcaSqlRelease.NativePath' -as [type])) {
        Add-Type -TypeDefinition @'
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
namespace OrcaSqlRelease {
    public static class NativePath {
        [StructLayout(LayoutKind.Sequential)]
        private struct AttributeTagInfo {
            public uint FileAttributes;
            public uint ReparseTag;
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFile(string path, uint access, uint share,
            System.IntPtr security, uint disposition, uint flags, System.IntPtr template);
        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetFileInformationByHandleEx(SafeFileHandle handle,
            int informationClass, out AttributeTagInfo information, uint size);
        public static uint GetReparseTag(string path) {
            using (SafeFileHandle handle = CreateFile(path, 0x80, 7, System.IntPtr.Zero,
                3, 0x02200000, System.IntPtr.Zero)) {
                if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
                AttributeTagInfo information;
                if (!GetFileInformationByHandleEx(handle, 9, out information, 8))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                return information.ReparseTag;
            }
        }
    }
}
'@
    }
    return [OrcaSqlRelease.NativePath]::GetReparseTag($Path)
}

function Get-CanonicalPath([string]$Path, [switch]$PrivateFile, [switch]$AllowCloudPlaceholders) {
    if ($AllowCloudPlaceholders -and -not $PrivateFile) {
        throw 'Cloud placeholders are permitted only for external signing inputs.'
    }
    $full = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($Path))
    $item = Get-Item -LiteralPath $full -Force
    $current = $item
    while ($null -ne $current) {
        if (($current.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            if (-not $AllowCloudPlaceholders -or -not (Test-CloudReparseTag (Get-PathReparseTag $current.FullName))) {
                throw 'Local release paths must not traverse symbolic links or unsupported reparse points.'
            }
        }
        $current = if ($current -is [IO.DirectoryInfo]) { $current.Parent } else { $current.Directory }
    }
    if ($PrivateFile) {
        if ($item -isnot [IO.FileInfo] -or
            (Test-PathWithinRepository -Repository $RepositoryRoot -Path $full)) {
            throw 'Signing files must be regular files outside the repository.'
        }
    }
    return $full
}

function New-Request([object]$Value) {
    $path = Join-Path $requestRoot (([guid]::NewGuid().ToString('N')) + '.json')
    $stream = [IO.FileStream]::new($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite,
        ([IO.FileShare]::Read -bor [IO.FileShare]::Delete), 4096, [IO.FileOptions]::DeleteOnClose)
    $requestStreams.Add($stream)
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes(($Value | ConvertTo-Json -Depth 30 -Compress))
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush($true)
    return [IO.Path]::GetRelativePath($RepositoryRoot, $path).Replace('\', '/')
}

function Invoke-Node([string[]]$Arguments, [hashtable]$Secrets = @{}, [switch]$Json) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $NodePath
    $start.WorkingDirectory = $RepositoryRoot
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    # ProcessStartInfo uses a Unicode environment block, not the size-limited ANSI launch path.
    $start.Environment.Clear()
    foreach ($name in @('PATH', 'SystemRoot', 'ComSpec', 'TEMP', 'TMP', 'HOME', 'USERPROFILE')) {
        $value = [Environment]::GetEnvironmentVariable($name, 'Process')
        if ($null -ne $value) { $start.Environment[$name] = $value }
    }
    foreach ($name in $Secrets.Keys) {
        if ($Secrets[$name].Length -gt 30000) {
            throw 'A signing value exceeds the supported per-variable environment limit.'
        }
        $start.Environment[$name] = $Secrets[$name]
    }
    if ($Secrets.Count -gt 0) { $start.Environment['RELEASE_SIGNING_ENABLED'] = 'true' }
    foreach ($argument in $Arguments) { $start.ArgumentList.Add($argument) }
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $start
    $started = $false
    $outputLimitExceeded = $false
    $streams = @()
    try {
        if (-not $process.Start()) { throw 'The local release child could not start.' }
        $started = $true
        foreach ($reader in @($process.StandardOutput, $process.StandardError)) {
            $buffer = [char[]]::new(4096)
            $streams += @{
                Reader = $reader; Buffer = $buffer; Text = [Text.StringBuilder]::new()
                Pending = $reader.ReadAsync($buffer, 0, $buffer.Length); End = $false
            }
        }
        $clock = [Diagnostics.Stopwatch]::StartNew()
        while (-not $process.HasExited -or @($streams | Where-Object { -not $_.End }).Count -gt 0) {
            if ($clock.ElapsedMilliseconds -ge 3600000) { throw 'The local release child exceeded its deadline.' }
            foreach ($stream in $streams) {
                if ($stream.End -or -not $stream.Pending.IsCompleted) { continue }
                $count = $stream.Pending.GetAwaiter().GetResult()
                if ($count -eq 0) {
                    $stream.End = $true
                    continue
                }
                if ($count -gt 1048576 - $stream.Text.Length) {
                    $outputLimitExceeded = $true
                    throw 'Release child output limit exceeded.'
                }
                [void]$stream.Text.Append($stream.Buffer, 0, $count)
                $stream.Pending = $stream.Reader.ReadAsync($stream.Buffer, 0, $stream.Buffer.Length)
            }
            $pending = [Threading.Tasks.Task[]]@($streams |
                Where-Object { -not $_.End } | ForEach-Object { $_.Pending })
            if ($pending.Length -gt 0) { [void][Threading.Tasks.Task]::WaitAny($pending, 50) }
            elseif (-not $process.HasExited) { [void]$process.WaitForExit(50) }
        }
        $text = $streams[0].Text.ToString()
        $errorText = $streams[1].Text.ToString()
        if ($process.ExitCode -ne 0) {
            if ([regex]::IsMatch($errorText, '(?m)^ORCASQL_RELEASE_CLEANUP_REQUIRED\r?$')) {
                [Console]::Error.WriteLine('Private signing files may remain. Inspect .release-output\signing-temp before retrying.')
            }
            if ([regex]::IsMatch($errorText, '(?m)^ORCASQL_RELEASE_PROFILE_PERMISSION_MISSING\r?$')) {
                [Console]::Error.WriteLine('Release Profile must include AppGallery ACL ohos.permission.FILE_ACCESS_PERSIST. Request and download an updated Profile in AGC before signing again.')
            }
            throw "Local release $stage failed; child diagnostics are withheld."
        }
        if ($Json) { return ConvertFrom-Json -InputObject $text -Depth 30 }
    } finally {
        try {
            if ($outputLimitExceeded) {
                [Console]::Error.WriteLine('Release child output limit exceeded; refusing its result.')
                [Console]::Error.WriteLine('Private signing files may remain. Inspect .release-output\signing-temp before retrying.')
            }
            if ($started -and -not $process.HasExited) {
                # An exceeded output budget stops immediately; other interruptions retain the cleanup grace.
                if ($outputLimitExceeded -or -not $process.WaitForExit(900000)) {
                    try { $process.Kill($true) } catch { if (-not $process.HasExited) { throw } }
                    if (-not $process.WaitForExit(5000)) { throw 'Release child termination could not be confirmed.' }
                    if (-not $outputLimitExceeded) {
                        [Console]::Error.WriteLine('Release child terminated. Private-workspace cleanup requires operator inspection.')
                    }
                }
            }
        } finally {
            $start.Environment.Clear()
            $process.Dispose()
            foreach ($stream in $streams) {
                [Array]::Clear($stream.Buffer, 0, $stream.Buffer.Length)
                [void]$stream.Text.Clear()
            }
        }
    }
}

function Read-PrivateBytes([string]$Path) {
    $stream = [IO.FileStream]::new($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
        if ($stream.Length -lt 1 -or $stream.Length -gt 22500) {
            throw 'A signing file exceeds the local environment handoff limit (22500 bytes).'
        }
        $bytes = [byte[]]::new([int]$stream.Length)
        $privateBuffers.Add($bytes)
        $offset = 0
        while ($offset -lt $bytes.Length) {
            $count = $stream.Read($bytes, $offset, $bytes.Length - $offset)
            if ($count -eq 0) { throw 'A signing file changed during its bounded read.' }
            $offset += $count
        }
        if ($stream.Length -ne $bytes.Length) { throw 'A signing file changed during its bounded read.' }
        return ,$bytes
    } finally { $stream.Dispose() }
}

function Get-Digest([byte[]]$Bytes) {
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Bytes)).ToLowerInvariant()
}

function Get-SignerDigest([byte[]]$Bytes) {
    $pem = [Text.Encoding]::ASCII.GetString($Bytes)
    $matches = [regex]::Matches($pem, '-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----')
    $certificates = [Collections.Generic.List[Security.Cryptography.X509Certificates.X509Certificate2]]::new()
    try {
        if ($matches.Count -eq 0) {
            $certificates.Add([Security.Cryptography.X509Certificates.X509Certificate2]::new($Bytes))
        } else {
            if ($matches.Count -gt 16) { throw 'Certificate chain exceeds its limit.' }
            foreach ($match in $matches) {
                $certificates.Add([Security.Cryptography.X509Certificates.X509Certificate2]::new(
                    [Convert]::FromBase64String($match.Groups[1].Value)))
            }
        }
        $leaves = @($certificates | Where-Object {
            $constraints = $_.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.19' }
            $null -eq $constraints -or -not $constraints.CertificateAuthority
        })
        if ($leaves.Count -ne 1 -or $leaves[0].NotBefore.ToUniversalTime() -gt [DateTime]::UtcNow -or
            $leaves[0].NotAfter.ToUniversalTime() -le [DateTime]::UtcNow) {
            throw 'A single currently valid leaf signing certificate is required.'
        }
        return Get-Digest $leaves[0].RawData
    } finally {
        foreach ($certificate in $certificates) { $certificate.Dispose() }
    }
}

try {
    $RepositoryRoot = Get-CanonicalPath $RepositoryRoot
    $NodePath = Get-CanonicalPath $NodePath
    $GitPath = Get-CanonicalPath $GitPath
    $DevEcoHome = Get-CanonicalPath $DevEcoHome
    $KeyStorePath = Get-CanonicalPath $KeyStorePath -PrivateFile -AllowCloudPlaceholders
    $CertificatePath = Get-CanonicalPath $CertificatePath -PrivateFile -AllowCloudPlaceholders
    $ProfilePath = Get-CanonicalPath $ProfilePath -PrivateFile -AllowCloudPlaceholders
    $checker = Join-Path $RepositoryRoot 'tools/release/check-release-readiness.mjs'
    $cli = Join-Path $RepositoryRoot 'tools/release/release-cli.mjs'
    Invoke-Node -Arguments @($checker, '--require-app-build-ready')
    $releaseRoot = Join-Path $RepositoryRoot '.release-output'
    [IO.Directory]::CreateDirectory($releaseRoot) | Out-Null
    $releaseRoot = Get-CanonicalPath $releaseRoot
    $requestRoot = Join-Path $releaseRoot 'requests'
    [IO.Directory]::CreateDirectory($requestRoot) | Out-Null
    $requestRoot = Get-CanonicalPath $requestRoot
    $toolchain = [ordered]@{
        hvigorw = Join-Path $DevEcoHome 'tools/hvigor/bin/hvigorw.bat'
        node = Join-Path $DevEcoHome 'tools/node/node.exe'
        ohpm = Join-Path $DevEcoHome 'tools/ohpm/bin/ohpm.bat'
        sdk = Join-Path $DevEcoHome 'sdk'
        java = Join-Path $DevEcoHome 'jbr/bin/java.exe'
        signTool = Join-Path $DevEcoHome 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar'
        git = $GitPath
    }
    $buildInput = [ordered]@{
        schemaVersion = 1; tag = $Tag; toolchain = $toolchain
        destination = ".release-output/$Tag/unsigned"
        commandTimeoutMs = 1200000; maximumOutputBytes = 16777216
    }
    $stage = 'build'
    $buildRequest = New-Request $buildInput
    $build = Invoke-Node -Arguments @($cli, 'build-app', '--input', $buildRequest) -Json
    if ($build.signed -ne $false -or $build.published -ne $false -or $build.artifact.role -ne 'app') {
        throw 'The local build returned an unexpected result.'
    }
    $stage = 'signing preflight'
    Invoke-Node -Arguments @($checker, '--require-signing-ready')
    $output = Join-Path $RepositoryRoot ".release-output/$Tag/signed/OrcaSQL-$($build.application.versionName).app"
    if (Test-Path -LiteralPath (Split-Path $output -Parent)) { throw 'The signed output directory already exists.' }
    $temporaryRelative = '.release-output/signing-temp'
    & $GitPath --no-pager -C $RepositoryRoot check-ignore --quiet -- "$temporaryRelative/"
    if ($LASTEXITCODE -ne 0) { throw 'The project signing temporary directory must be ignored by Git.' }
    $trackedTemporaryFiles = @(& $GitPath --no-pager -C $RepositoryRoot ls-files -- $temporaryRelative)
    if ($LASTEXITCODE -ne 0 -or $trackedTemporaryFiles.Count -ne 0) {
        throw 'The project signing temporary directory must contain no tracked files.'
    }
    $signingTemporaryDirectory = Join-Path $RepositoryRoot $temporaryRelative
    $null = Get-CanonicalPath $releaseRoot
    [IO.Directory]::CreateDirectory($signingTemporaryDirectory) | Out-Null
    $signingTemporaryDirectory = Get-CanonicalPath $signingTemporaryDirectory
    $policy = Get-Content -LiteralPath (Join-Path $RepositoryRoot 'release/config/release-prerequisites.json') -Raw |
        ConvertFrom-Json -Depth 30
    $store = Read-PrivateBytes $KeyStorePath
    $certificate = Read-PrivateBytes $CertificatePath
    $profile = Read-PrivateBytes $ProfilePath
    $signerDigest = Get-SignerDigest $certificate
    $names = [ordered]@{
        storeFile = 'HARMONYOS_KEYSTORE_BASE64'; storePassword = 'HARMONYOS_STORE_PASSWORD'
        keyPassword = 'HARMONYOS_KEY_PASSWORD'; certpath = 'HARMONYOS_CERT_BASE64'; profile = 'HARMONYOS_PROFILE_BASE64'
    }
    $secretValues[$names.storeFile] = [Convert]::ToBase64String($store)
    $secretValues[$names.certpath] = [Convert]::ToBase64String($certificate)
    $secretValues[$names.profile] = [Convert]::ToBase64String($profile)
    $stage = 'password input'
    foreach ($field in @('storePassword', 'keyPassword')) {
        $secure = Read-Host -Prompt "Original $field (not the IDE encrypted value)" -AsSecureString
        $passwords.Add($secure)
        $plain = [Net.NetworkCredential]::new('', $secure).Password
        if ($plain.Length -lt 1 -or $plain.Length -gt 4096 -or $plain -match '[^\x20-\x7e]') {
            throw 'The current SDK binding requires a nonempty printable-ASCII password of at most 4096 characters.'
        }
        $secretValues[$names[$field]] = $plain
        $plain = $null
    }
    $credentials = @(
        @{ secretName = $names.storeFile; fileName = 'store.p12'; encoding = 'base64'; maximumBytes = 22500 }
        @{ secretName = $names.storePassword; fileName = 'store-password.txt'; encoding = 'utf8'; maximumBytes = 4096 }
        @{ secretName = $names.keyPassword; fileName = 'key-password.txt'; encoding = 'utf8'; maximumBytes = 4096 }
        @{ secretName = $names.certpath; fileName = 'certificate.cer'; encoding = 'base64'; maximumBytes = 22500 }
        @{ secretName = $names.profile; fileName = 'profile.p7b'; encoding = 'base64'; maximumBytes = 22500 }
    )
    $signInput = [ordered]@{
        schemaVersion = 1; identity = $build.identity; artifact = $build.artifact; gitPath = $GitPath
        appRelease = @{ buildManifestPath = $build.manifestRelativePath }
        outputPath = $output; temporaryDirectory = $signingTemporaryDirectory
        binding = @{
            providerId = 'harmonyos-sdk-hap-sign-tool-v1'; mechanism = $policy.signing.primaryMechanism
            reference = $policy.signing.references[0]; expectedSignerSha256 = $signerDigest
            expectedProfileSha256 = Get-Digest $profile
        }
        sdk = @{
            toolchainVersion = '26.0.0.105'; apiLevel = 26; compatibleVersion = 24; keyAlias = $KeyAlias
            javaPath = $toolchain.java; javaByteLength = (Get-Item -LiteralPath $toolchain.java).Length
            javaSha256 = (Get-FileHash -LiteralPath $toolchain.java -Algorithm SHA256).Hash.ToLowerInvariant()
            signToolPath = $toolchain.signTool; signToolByteLength = (Get-Item -LiteralPath $toolchain.signTool).Length
            signToolSha256 = (Get-FileHash -LiteralPath $toolchain.signTool -Algorithm SHA256).Hash.ToLowerInvariant()
            credentialNames = $names
        }
        credentials = $credentials; limits = @{ processTimeoutMs = 900000; maximumOutputBytes = 1048576 }
    }
    $stage = 'signing'
    $signRequest = New-Request $signInput
    $receipt = Invoke-Node -Arguments @($cli, 'materialize-signing', '--input', $signRequest) -Secrets $secretValues -Json
    if ($receipt.status -ne 'signed' -or $receipt.artifact.role -ne 'app' -or $receipt.manifest.fileName -ne 'manifest.json') {
        throw 'The signer did not return a verified APP and manifest.'
    }
    [ordered]@{
        status = 'signed'; artifactPath = $receipt.artifact.path
        manifestPath = Join-Path (Split-Path $receipt.artifact.path -Parent) 'manifest.json'
        published = $false
    } | ConvertTo-Json -Compress
} catch {
    [Console]::Error.WriteLine("Manual APP $stage did not complete. No automatic upload was attempted; sensitive diagnostics are withheld.")
    $exitCode = 1
} finally {
    $plain = $null
    $secretValues.Clear()
    foreach ($password in $passwords) { $password.Dispose() }
    foreach ($buffer in $privateBuffers) { [Array]::Clear($buffer, 0, $buffer.Length) }
    foreach ($stream in $requestStreams) {
        try { $stream.Dispose() } catch {
            [Console]::Error.WriteLine('A local request file could not be cleaned; operator inspection is required.')
            $exitCode = 1
        }
    }
}
if ($exitCode -ne 0) { exit $exitCode }
