# Installs the packaged CosmicBG app for the current user and adds Start Menu + Desktop shortcuts.
$ErrorActionPreference = 'Stop'
$src = Join-Path $PSScriptRoot 'dist\CosmicBG-win32-x64'
if (-not (Test-Path $src)) { throw "Build the app first: npm run build" }

$dest = Join-Path $env:LOCALAPPDATA 'Programs\CosmicBG'
Get-Process CosmicBG -ErrorAction SilentlyContinue | Stop-Process -Force
if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
New-Item -ItemType Directory -Force $dest | Out-Null
Copy-Item (Join-Path $src '*') $dest -Recurse -Force

$exe = Join-Path $dest 'CosmicBG.exe'
$shell = New-Object -ComObject WScript.Shell
$startMenu = Join-Path ([Environment]::GetFolderPath('Programs')) 'CosmicBG.lnk'
$desktop = Join-Path ([Environment]::GetFolderPath('Desktop')) 'CosmicBG.lnk'
foreach ($lnkPath in @($startMenu, $desktop)) {
  $lnk = $shell.CreateShortcut($lnkPath)
  $lnk.TargetPath = $exe
  $lnk.WorkingDirectory = $dest
  $lnk.IconLocation = "$exe,0"
  $lnk.Description = 'CosmicBG - background remover'
  $lnk.Save()
}

Write-Host "CosmicBG installed to $dest"
Write-Host "Shortcuts: $startMenu"
Write-Host "           $desktop"
