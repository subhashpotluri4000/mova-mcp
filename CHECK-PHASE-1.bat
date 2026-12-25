@echo off
title MOVA MCP - Phase 1 check
cd /d "%~dp0"
call npm run check
echo.
pause
