$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root "native\mursid-native.c"
$outDir = Join-Path $root "native\bin"
$outExe = Join-Path $outDir "mursid-native.exe"
$tmpExe = Join-Path $outDir "mursid-native.tmp.exe"
$oldExe = Join-Path $outDir "mursid-native.old.exe"

if (-not (Test-Path $outDir)) {
  New-Item -ItemType Directory -Path $outDir -Force | Out-Null
}

$zig = "C:\Users\salih\AppData\Local\Programs\zig\zig.exe"
if (-not (Test-Path $zig)) {
  $found = Get-Command zig -ErrorAction SilentlyContinue
  if ($found) { $zig = $found.Source } else { throw "zig compiler not found." }
}

if (Test-Path $tmpExe) { Remove-Item $tmpExe -Force -ErrorAction SilentlyContinue }
& $zig cc -O3 -Wall -Wextra $src -o $tmpExe -lole32 -loleaut32 -luuid -luser32 -lgdi32 -lshcore -lwindowscodecs -lpsapi -ld3d11 -ldxgi -ldxguid
if ($LASTEXITCODE -ne 0) {
  throw "Native build failed with exit code $LASTEXITCODE"
}
if (Test-Path $oldExe) { Remove-Item $oldExe -Force -ErrorAction SilentlyContinue }
if (Test-Path $outExe) {
  try {
    Remove-Item $outExe -Force -ErrorAction Stop
  } catch {
    Move-Item $outExe $oldExe -Force
  }
}
Move-Item $tmpExe $outExe -Force
$sizeKb = [math]::Round((Get-Item $outExe).Length / 1024, 1)
Write-Output "Built $outExe ($sizeKb KB)"
