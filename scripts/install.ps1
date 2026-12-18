# Downloads the VLESS Chromium native host and unpacked extension from the
# latest GitHub release and registers the host for Chrome, Edge, Brave, Yandex,
# Vivaldi, and Opera (current user, no admin rights required).
#
#   irm https://raw.githubusercontent.com/ztpk/vless_chromium/main/scripts/install.ps1 | iex
#
# For most Windows users, downloading VLESS-Chromium-Setup.exe is even simpler.
# For a non-default extension ID set $env:VLESS_EXTENSION_ID first.
$ErrorActionPreference = 'Stop'
$repo = 'ztpk/vless_chromium'
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'amd64' }
$name = "vless-chromium-host-windows-$arch.exe"
$base = "https://github.com/$repo/releases/latest/download"
$tmp = Join-Path $env:TEMP $name
$extZip = Join-Path $env:TEMP 'vless-chromium-extension.zip'
$dataDir = if ($env:VLESS_CHROMIUM_HOME) { $env:VLESS_CHROMIUM_HOME } else { Join-Path $env:LOCALAPPDATA 'vless-chromium' }
$extDir = Join-Path $dataDir 'extension'

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

Write-Host "Downloading $base/$name"
Invoke-WebRequest -Uri "$base/$name" -OutFile $tmp -UseBasicParsing

$hostArgs = @('install')
if ($env:VLESS_EXTENSION_ID) { $hostArgs += @('--extension-id', $env:VLESS_EXTENSION_ID) }
& $tmp @hostArgs
Remove-Item $tmp -ErrorAction SilentlyContinue

try {
  Write-Host "Downloading extension to $extDir"
  Invoke-WebRequest -Uri "$base/vless-chromium-extension.zip" -OutFile $extZip -UseBasicParsing
  if (Test-Path $extDir) { Remove-Item $extDir -Recurse -Force }
  Expand-Archive -Path $extZip -DestinationPath $extDir -Force
  Remove-Item $extZip -ErrorAction SilentlyContinue
  Set-Clipboard -Value $extDir
  Write-Host ""
  Write-Host "Extension folder: $extDir (copied to clipboard)"
  Write-Host "Open chrome://extensions (or browser://extensions in Yandex), enable Developer mode, and drag the folder into the browser."
} catch {
  Remove-Item $extZip -ErrorAction SilentlyContinue
  Write-Warning "Could not download extension zip automatically: $($_.Exception.Message)"
}
