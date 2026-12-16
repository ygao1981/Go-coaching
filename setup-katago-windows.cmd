@echo off
setlocal
chcp 65001 >nul
set "PYTHONUTF8=1"
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 (
  python "scripts\setup_katago.py" %*
) else (
  py -3 "scripts\setup_katago.py" %*
)
set "GOCOACH_SETUP_EXIT=%ERRORLEVEL%"
if "%~1"=="" pause
exit /b %GOCOACH_SETUP_EXIT%
