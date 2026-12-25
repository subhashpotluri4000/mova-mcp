@echo off
title MOVA MCP - server (leave this window open)
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install the LTS version from https://nodejs.org and try again.
  pause
  exit /b 1
)
if not exist ".env.local" (
  copy ".env.example" ".env.local" >nul
  echo A new file called .env.local will open in Notepad.
  echo Type the demo emails and passwords between the quote marks, save, and close Notepad.
  start /wait notepad ".env.local"
)
if not exist "node_modules" (
  echo First-time setup, about 1 to 2 minutes...
  call npm ci
  if errorlevel 1 (
    echo Setup failed. Send Claude a screenshot of this window.
    pause
    exit /b 1
  )
)
echo.
echo Starting. When you see "Ready", leave this window open and double-click CHECK-PHASE-1.bat
call npm run dev
pause
