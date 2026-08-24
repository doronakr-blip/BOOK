@echo off
setlocal
cd /d "%~dp0"

echo Starting the children's book...
echo Keep this window open. Press Ctrl+C to stop.

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\local-server.ps1" -Port 8000

if errorlevel 1 (
  echo.
  echo The local server could not start.
  echo Check the error message above and try again.
  pause
)

endlocal
