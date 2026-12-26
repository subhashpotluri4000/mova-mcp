@echo off
title MOVA MCP - check
cd /d "%~dp0"
call npm run check
echo.
pause
