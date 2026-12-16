@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 (
  echo 请先安装 Python 3.12，并启用 Python Launcher。
  pause
  exit /b 1
)
if not exist ".venv\Scripts\python.exe" (
  py -3.12 -m venv .venv
  if errorlevel 1 goto failed
)
if not exist ".venv\.go-coach-installed" (
  ".venv\Scripts\python.exe" -m pip install -r backend\requirements.txt
  if errorlevel 1 goto failed
  type nul > ".venv\.go-coach-installed"
)
if not exist ".env" copy .env.example .env >nul
echo 浏览器地址：http://127.0.0.1:8000
".venv\Scripts\python.exe" scripts\run.py
if errorlevel 1 goto failed
exit /b 0
:failed
echo 启动失败。请保留上方错误信息，并查看 docs\DEPLOYMENT.md。
pause
exit /b 1
