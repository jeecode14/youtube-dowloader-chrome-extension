<#
Removes everything install.ps1 added. Your downloaded videos are kept.
The options exist for testing. Normal use does not need them.
#>
[CmdletBinding()]
param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'YTDownloader'),
    [string]$RegistryRoot = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts'
)

$ErrorActionPreference = 'Stop'

$key = Join-Path $RegistryRoot 'com.ytdownloader.host'
if (Test-Path -LiteralPath $key) { Remove-Item -LiteralPath $key -Recurse -Force }

if (Test-Path -LiteralPath $InstallDir) {
    # Stop only programs running from the install folder, or they can't be deleted.
    $prefix = (Join-Path $InstallDir 'bin') + '\'
    Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) } |
        Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500

    # Only folders the installer and helper create are removed.
    $ours = 'bin', 'host', 'logs', 'temp', 'cache', 'deno-cache'
    Get-ChildItem -LiteralPath $InstallDir -Directory -Force |
        Where-Object { $ours -contains $_.Name -or $_.Name -match '^setup-[0-9a-f]{8}$' } |
        ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force }
    if (-not (Get-ChildItem -LiteralPath $InstallDir -Force)) { Remove-Item -LiteralPath $InstallDir -Force }
    else { Write-Warning "$InstallDir contains files this tool did not create, so it was left in place." }
}

Write-Host 'The helper has been removed. Your downloaded videos were kept.' -ForegroundColor Green
Write-Host 'To finish, open chrome://extensions and click Remove on "YT Downloader (Personal)".'
