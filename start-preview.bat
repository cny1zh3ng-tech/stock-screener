@echo off
rem Double-click this file to start the local preview server.
rem Then open http://localhost:5173/ in a browser.
cd /d "%~dp0"
rem Node.js bundled with WorkBuddy under the current user profile; falls back to Node.js on PATH.
set "NODE_DIR=%USERPROFILE%\.workbuddy\binaries\node\versions\22.23.4-6"
if not exist "%NODE_DIR%\npm.cmd" (
  rem Bundled Node.js not found: use Node.js installed on PATH, or show a hint.
  where npm.cmd >nul 2>nul
  if errorlevel 1 (
    echo Node.js was not found. Install Node.js LTS from https://nodejs.org/ and run "npm run dev" instead.
    pause
    exit /b 1
  )
  call npm.cmd run dev
  pause
  exit /b 0
)
set "PATH=%NODE_DIR%;%PATH%"
call "%NODE_DIR%\npm.cmd" run dev
pause
