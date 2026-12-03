# Builds the Windows portable zip from a finished release build.
# Usage: ./scripts/make-portable.ps1 [-Target x86_64-pc-windows-msvc]
param([string]$Target = "x86_64-pc-windows-msvc")
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$targetRoot = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $root "target" }
$release = Join-Path $targetRoot "$Target\release"
if (-not (Test-Path (Join-Path $release "grabonaut.exe"))) { $release = Join-Path $targetRoot "release" }
$version = (Get-Content (Join-Path $root "app\src-tauri\tauri.conf.json") | ConvertFrom-Json).version
$stage = Join-Path $root "packaging\out\GRABONAUT-$version-portable-$([guid]::NewGuid().ToString('N'))"
$zip = Join-Path $root "packaging\out\GRABONAUT-$version-windows-x64-portable.zip"

New-Item -ItemType Directory -Force $stage | Out-Null
Copy-Item (Join-Path $release "grabonaut.exe") $stage
Copy-Item (Join-Path $root "app\src-tauri\binaries\grabonaut-native-host-$Target.exe") (Join-Path $stage "grabonaut-native-host.exe")
# portable.txt switches the data directory to .\data next to grabonaut.exe
Set-Content -Path (Join-Path $stage "portable.txt") -Value "GRABONAUT portable mode: settings and history are stored in the data folder next to grabonaut.exe." -Encoding utf8
$ext = Join-Path $root "extension\build"
if (Test-Path $ext) {
  New-Item -ItemType Directory -Force (Join-Path $stage "extension") | Out-Null
  Copy-Item -Recurse (Join-Path $ext "chromium") (Join-Path $stage "extension\chromium")
  Copy-Item -Recurse (Join-Path $ext "firefox") (Join-Path $stage "extension\firefox")
}
Copy-Item (Join-Path $root "packaging\windows\PORTABLE-README.txt") $stage
Copy-Item (Join-Path $root "LICENSE") $stage
Copy-Item (Join-Path $root "THIRD_PARTY.md") $stage
Copy-Item (Join-Path $root "THIRD-PARTY-NOTICES.txt") $stage
Copy-Item (Join-Path $root "packaging\linux\README-extension.txt") (Join-Path $stage "extension\README.txt")
# tar.exe (Windows 10+) writes portable forward-slash paths; Compress-Archive on PS 5.1 does not.
$bsdtar = Join-Path $env:SystemRoot "System32\tar.exe"   # not Git's GNU tar, which can't write zips
& $bsdtar -a -c -f $zip -C $stage .
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $zip)) { throw "tar failed to create $zip" }
Write-Host "portable: $zip"
