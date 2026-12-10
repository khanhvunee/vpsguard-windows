param(
  [string]$NodeExePath = ""
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$distDir = Join-Path $root "dist"
$stageDir = Join-Path $distDir "stage"
$zipPath = Join-Path $distDir "VPSGuard.payload.zip"
$outExe = Join-Path $distDir "VPSGuard-Setup.exe"
$tempNodeCopy = $null

Write-Host "[1/4] Locating Node.js binary..."
if (-not $NodeExePath) {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { $NodeExePath = $cmd.Source }
  elseif (Test-Path "C:\Program Files\nodejs\node.exe") { $NodeExePath = "C:\Program Files\nodejs\node.exe" }
  elseif (Test-Path $outExe) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $asm = [System.Reflection.Assembly]::LoadFile($outExe)
    $stream = $asm.GetManifestResourceStream("VPSGuard.payload.zip")
    if ($stream) {
      $tmpZip = Join-Path $env:TEMP ("vpsg_node_src_" + [guid]::NewGuid().ToString("N") + ".zip")
      $fs = [IO.File]::Create($tmpZip)
      $stream.CopyTo($fs)
      $fs.Close()
      $arc = [System.IO.Compression.ZipFile]::OpenRead($tmpZip)
      $entry = $arc.GetEntry("node.exe")
      if ($entry) {
        $tempNodeCopy = Join-Path $env:TEMP ("node_extracted_" + [guid]::NewGuid().ToString("N") + ".exe")
        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $tempNodeCopy, $true)
        $NodeExePath = $tempNodeCopy
      }
      $arc.Dispose()
      Remove-Item $tmpZip -Force -ErrorAction SilentlyContinue
    }
  }
}

if (-not $NodeExePath -or -not (Test-Path $NodeExePath)) {
  throw "node.exe not found. Pass -NodeExePath <path-to-node.exe> or install Node.js."
}

Write-Host "[2/4] Preparing staging directory..."
if (Test-Path $stageDir) { Remove-Item $stageDir -Recurse -Force }
if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null

Copy-Item (Join-Path $root "server.js") $stageDir
Copy-Item (Join-Path $root "package.json") $stageDir
Copy-Item (Join-Path $root "README.md") $stageDir
Copy-Item (Join-Path $root "LICENSE") $stageDir
Copy-Item (Join-Path $root "src") (Join-Path $stageDir "src") -Recurse
Copy-Item (Join-Path $root "public") (Join-Path $stageDir "public") -Recurse
Copy-Item (Join-Path $root "scripts") (Join-Path $stageDir "scripts") -Recurse

$runtimeModules = @(
  "ws","qrcode","dijkstrajs","encode-utf8","pngjs","yargs","yargs-parser","camelcase",
  "cliui","decamelize","emoji-regex","find-up","get-caller-file","is-fullwidth-code-point",
  "locate-path","p-limit","p-locate","p-try","path-exists","require-directory",
  "require-main-filename","set-blocking","string-width","strip-ansi","which-module",
  "wrap-ansi","y18n","ansi-regex","ansi-styles","color-convert","color-name"
)
$nmDest = Join-Path $stageDir "node_modules"
New-Item -ItemType Directory -Force -Path $nmDest | Out-Null
foreach ($m in $runtimeModules) {
  $srcMod = Join-Path $root "node_modules\$m"
  if (Test-Path $srcMod) {
    Copy-Item $srcMod (Join-Path $nmDest $m) -Recurse
  }
}

Write-Host "[3/4] Bundling Node.js runtime & compressing archive..."
Copy-Item $NodeExePath (Join-Path $stageDir "node.exe")
if ($tempNodeCopy -and (Test-Path $tempNodeCopy)) { Remove-Item $tempNodeCopy -Force -ErrorAction SilentlyContinue }

Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stageDir, $zipPath, [System.IO.Compression.CompressionLevel]::Optimal, $false)

$zipMB = [math]::Round((Get-Item $zipPath).Length / 1MB, 2)
Write-Host "      Payload size: $zipMB MB"

Write-Host "[4/4] Compiling standalone VPSGuard-Setup.exe..."
$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$csFile = Join-Path $root "installer\SetupWizard.cs"
$manifest = Join-Path $root "installer\app.manifest"
$outExeTmp = Join-Path $distDir "VPSGuard-Setup.new.exe"

& $csc /nologo /target:winexe /optimize+ /platform:x64 `
  /win32manifest:"$manifest" `
  /out:"$outExeTmp" `
  /resource:"$zipPath",VPSGuard.payload.zip `
  /r:System.dll `
  /r:System.Drawing.dll `
  /r:System.Windows.Forms.dll `
  /r:System.IO.Compression.dll `
  /r:System.IO.Compression.FileSystem.dll `
  "$csFile"

if ($LASTEXITCODE -ne 0) {
  throw "csc.exe failed with exit code $LASTEXITCODE"
}

Move-Item $outExeTmp $outExe -Force
Remove-Item $stageDir -Recurse -Force
Remove-Item $zipPath -Force

$exeMB = [math]::Round((Get-Item $outExe).Length / 1MB, 2)
Write-Host "SUCCESS! Built $outExe ($exeMB MB)"
