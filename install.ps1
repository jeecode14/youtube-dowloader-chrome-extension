<#
Installs the YT Downloader helper for the current Windows user.
No administrator rights are needed, and it is safe to run again at any time.

  -UpdateTools   Download yt-dlp, FFmpeg and Deno again, even if they are present.

The remaining options exist for testing. Normal use does not need them.
#>
[CmdletBinding()]
param(
    [switch]$UpdateTools,
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'YTDownloader'),
    [string]$DownloadDir,
    [string]$RegistryRoot = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # the progress bar makes downloads very slow
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$HostName = 'com.ytdownloader.host'
$Source = $PSScriptRoot
$Bin = Join-Path $InstallDir 'bin'
$HostDir = Join-Path $InstallDir 'host'
$Utf8 = New-Object System.Text.UTF8Encoding $false   # no byte-order mark

function Get-VerifiedFile($Url, $ChecksumUrl, $FileName, $OutFile) {
    # Releases can be replaced between fetching the checksum and the file, so
    # one mismatch is retried before giving up.
    foreach ($attempt in 1, 2) {
        $sums = "$OutFile.sums"
        Invoke-WebRequest -UseBasicParsing -Uri $ChecksumUrl -OutFile $sums
        $lines = @(Get-Content -LiteralPath $sums)
        $named = @($lines | Where-Object { $_ -match ('^[0-9a-fA-F]{64}\s+\*?' + [regex]::Escape($FileName) + '\s*$') })
        # Deno publishes one checksum per file, without the usual layout.
        if ($named.Count -eq 0 -and $ChecksumUrl.EndsWith("$FileName.sha256sum")) { $named = $lines }
        $match = [regex]::Match(($named -join "`n"), '\b[0-9a-fA-F]{64}\b')
        if (-not $match.Success) { throw "No published checksum was found for $FileName." }

        Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $OutFile
        if ((Get-FileHash -LiteralPath $OutFile -Algorithm SHA256).Hash -eq $match.Value) { return }
        Remove-Item -LiteralPath $OutFile -Force
    }
    throw "$FileName does not match its published checksum, so it was not installed. Try again later."
}

function Test-Tool($Name, $VersionArg) {
    $exe = Join-Path $Bin $Name
    if (-not (Test-Path -LiteralPath $exe)) { return $false }
    try { $null = & $exe $VersionArg; return ($LASTEXITCODE -eq 0) } catch { return $false }
}

function Install-Exe($From, $Name) {
    $to = Join-Path $Bin $Name
    try { Move-Item -LiteralPath $From -Destination $to -Force }
    catch { throw "$Name is in use. Finish any download, close Chrome, then run install.ps1 again." }
}

if (-not [Environment]::Is64BitOperatingSystem) { throw 'A 64-bit version of Windows is required.' }

# Chrome works out an extension's ID from the public key in its manifest.
$manifest = Get-Content -LiteralPath (Join-Path $Source 'extension\manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$sha = [Security.Cryptography.SHA256]::Create()
$digest = $sha.ComputeHash([Convert]::FromBase64String($manifest.key))
$extensionId = -join ($digest[0..15] | ForEach-Object { [char](97 + ($_ -shr 4)); [char](97 + ($_ -band 15)) })

Write-Host "Installing to $InstallDir"
$null = New-Item -ItemType Directory -Force -Path $Bin, $HostDir
$work = Join-Path $InstallDir ('setup-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$null = New-Item -ItemType Directory -Path $work

try {
    if ($UpdateTools -or -not (Test-Tool 'yt-dlp.exe' '--version')) {
        Write-Host 'Downloading yt-dlp (about 24 MB)...'
        $base = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download'
        $file = Join-Path $work 'yt-dlp.exe'
        Get-VerifiedFile "$base/yt-dlp.exe" "$base/SHA2-256SUMS" 'yt-dlp.exe' $file
        Install-Exe $file 'yt-dlp.exe'
    }
    if ($UpdateTools -or -not (Test-Tool 'deno.exe' '--version')) {
        Write-Host 'Downloading Deno (about 45 MB)...'
        $base = 'https://github.com/denoland/deno/releases/latest/download'
        $name = 'deno-x86_64-pc-windows-msvc.zip'
        $file = Join-Path $work $name
        Get-VerifiedFile "$base/$name" "$base/$name.sha256sum" $name $file
        Expand-Archive -LiteralPath $file -DestinationPath (Join-Path $work 'deno')
        Install-Exe (Join-Path $work 'deno\deno.exe') 'deno.exe'
    }
    if ($UpdateTools -or -not ((Test-Tool 'ffmpeg.exe' '-version') -and (Test-Tool 'ffprobe.exe' '-version'))) {
        Write-Host 'Downloading FFmpeg (about 208 MB, this is the slow one)...'
        $base = 'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest'
        $name = 'ffmpeg-master-latest-win64-gpl.zip'
        $file = Join-Path $work $name
        Get-VerifiedFile "$base/$name" "$base/checksums.sha256" $name $file
        Expand-Archive -LiteralPath $file -DestinationPath (Join-Path $work 'ffmpeg')
        foreach ($exe in 'ffmpeg.exe', 'ffprobe.exe') {
            $found = Get-ChildItem -LiteralPath (Join-Path $work 'ffmpeg') -Recurse -Filter $exe | Select-Object -First 1
            if (-not $found) { throw "$exe was not found in the FFmpeg download." }
            Install-Exe $found.FullName $exe
        }
    }
    foreach ($check in @('yt-dlp.exe', '--version'), @('deno.exe', '--version'), @('ffmpeg.exe', '-version'), @('ffprobe.exe', '-version')) {
        if (-not (Test-Tool $check[0] $check[1])) {
            throw "$($check[0]) does not start. Your antivirus may have blocked it."
        }
    }
}
finally {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}

Copy-Item -LiteralPath (Join-Path $Source 'host\host.ts'), (Join-Path $Source 'host\run-host.bat') -Destination $HostDir -Force

if (-not $DownloadDir) {
    # Ask Windows, because the Downloads folder may have been moved.
    $downloads = (New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path
    $DownloadDir = Join-Path $downloads 'YouTube'
}
$null = New-Item -ItemType Directory -Force -Path $DownloadDir
[IO.File]::WriteAllText((Join-Path $HostDir 'config.json'), (@{ downloadDir = $DownloadDir } | ConvertTo-Json), $Utf8)

$template = [IO.File]::ReadAllText((Join-Path $Source "host\$HostName.template.json"))
$hostManifest = Join-Path $HostDir "$HostName.json"
[IO.File]::WriteAllText($hostManifest, $template.Replace('__EXTENSION_ID__', $extensionId), $Utf8)

$key = Join-Path $RegistryRoot $HostName
$null = New-Item -Path $key -Force
Set-Item -LiteralPath $key -Value $hostManifest

Write-Host ''
Write-Host 'The helper is installed.' -ForegroundColor Green
Write-Host "Videos will be saved to: $DownloadDir"
Write-Host "Extension ID:            $extensionId"
Write-Host ''
Write-Host 'Next, load the extension in Chrome (you only do this once):'
Write-Host '  1. Open chrome://extensions'
Write-Host '  2. Turn on "Developer mode" (top right)'
Write-Host '  3. Click "Load unpacked" and choose this folder:'
Write-Host "     $(Join-Path $Source 'extension')"
