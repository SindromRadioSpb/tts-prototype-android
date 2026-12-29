@echo off
setlocal
cd /d "%~dp0" || exit /b 1
set "PYTHONDONTWRITEBYTECODE=1"
python.exe -B -X utf8 -c "import sys,tkinter; sys.exit(0 if sys.version_info >= (3,11) else 1)" >nul 2>&1
if errorlevel 1 (
  echo LinguistPro needs Python 3.11 or newer with tkinter on PATH.
  echo See https://linguistpro.kolosei.com/knowledge-setup.html
  pause
  exit /b 1
)
where pythonw.exe >nul 2>&1
if errorlevel 1 (
  python.exe -B -X utf8 "%~dp0launch.py" %*
) else (
  start "" pythonw.exe -B -X utf8 "%~dp0launch.py" %*
)
