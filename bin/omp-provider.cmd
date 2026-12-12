@echo off
setlocal
set "SCRIPT=%~dp0omp-provider.js"
where omp >nul 2>nul
if %ERRORLEVEL%==0 (
  set "BUN_BE_BUN=1"
  omp "%SCRIPT%" %*
) else (
  bun "%SCRIPT%" %*
)
