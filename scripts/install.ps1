$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$BinDir = Join-Path $env:USERPROFILE ".local\bin"
$CmdPath = Join-Path $BinDir "omp-provider.cmd"
$JsPath = Join-Path $Root "bin\omp-provider.js"

$ompExe = (Get-Command omp -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source

Write-Host "正在安装 omp-provider..."
Push-Location $Root
try {
    $pnpm = Get-Command pnpm -CommandType Application -ErrorAction SilentlyContinue
    $bun = Get-Command bun -CommandType Application -ErrorAction SilentlyContinue
    if ($pnpm) {
        & $pnpm.Source install --reporter=silent
    } elseif ($bun) {
        & $bun.Source install
    } elseif ($ompExe) {
        $env:BUN_BE_BUN = "1"
        & $ompExe install
    } else {
        throw "需要 pnpm、bun 或 omp 安装依赖。"
    }
} finally {
    Pop-Location
}

New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

$cmdContent = @'
@echo off
setlocal
set "SCRIPT=__JS__"
where omp >nul 2>nul
if %ERRORLEVEL%==0 (
  set "BUN_BE_BUN=1"
  omp "%SCRIPT%" %*
) else (
  bun "%SCRIPT%" %*
)
'@
$cmdContent = $cmdContent.Replace("__JS__", $JsPath)
Set-Content -Path $CmdPath -Value $cmdContent -Encoding ASCII

$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($null -eq $userPath) { $userPath = "" }
$parts = @($userPath -split ";" | Where-Object { $_ })
if ($parts -notcontains $BinDir) {
    $newPath = (@($BinDir) + $parts) -join ";"
    [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
}
$env:Path = "$BinDir;$env:Path"

$profilePath = $PROFILE.CurrentUserAllHosts
$profileDir = Split-Path -Parent $profilePath
if ($profileDir) { New-Item -ItemType Directory -Force -Path $profileDir | Out-Null }

$markBegin = "# >>> omp provider configuration >>>"
$block = @'
# >>> omp provider configuration >>>
function omp {
  $exe = (Get-Command omp -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
  if ($args.Count -gt 0 -and $args[0] -eq 'provider') {
    $rest = @($args | Select-Object -Skip 1)
    & "__CMD__" @rest
  } elseif ($exe) {
    & $exe @args
  } else {
    Write-Error "omp not found"
  }
}
# <<< omp provider configuration <<<
'@
$block = $block.Replace("__CMD__", $CmdPath)

$profileContent = if (Test-Path $profilePath) { Get-Content -Path $profilePath -Raw } else { "" }
if ($profileContent -notmatch [regex]::Escape($markBegin)) {
    Add-Content -Path $profilePath -Value "`n$block" -Encoding UTF8
}

$startMenu = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"
New-Item -ItemType Directory -Force -Path $startMenu | Out-Null
$shortcutPath = Join-Path $startMenu "OMP Provider.lnk"
$ws = New-Object -ComObject WScript.Shell
$shortcut = $ws.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $CmdPath
$shortcut.WorkingDirectory = $Root
$shortcut.Description = "IBM Carbon 风格的 omp 提供商配置页"
$shortcut.Save()

if ($ompExe) {
    & $ompExe plugin link $Root
}

Write-Host "omp-provider 已安装。"
Write-Host "  可执行文件：$CmdPath"
Write-Host "  开始菜单：OMP Provider"
Write-Host "  用法：omp-provider   （前台运行，Ctrl+C 停止；后台运行加 --detach）"
Write-Host "  也可在已加载 profile 的 PowerShell 中运行：omp provider"
