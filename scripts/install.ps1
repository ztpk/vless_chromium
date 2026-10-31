# Downloads the VLESS Chromium native host from the latest GitHub release and
# registers it for Chrome, Edge, Brave, Yandex, Vivaldi, Opera (current user).
#
#   irm https://raw.githubusercontent.com/ztpk/vless_chromium/main/scripts/install.ps1 | iex
#
# For a non-default extension ID set $env:VLESS_EXTENSION_ID first.
$ErrorActionPreference = 'Stop'
$repo = 'ztpk/vless_chromium'
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'amd64' }
$name = "vless-chromium-host-windows-$arch.exe"
$url = "https://github.com/$repo/releases/latest/download/$name"
$tmp = Join-Path $env:TEMP $name

Write-Host "Downloading $url"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing

$hostArgs = @('install')
if ($env:VLESS_EXTENSION_ID) { $hostArgs += @('--extension-id', $env:VLESS_EXTENSION_ID) }
& $tmp @hostArgs
Remove-Item $tmp -ErrorAction SilentlyContinue
