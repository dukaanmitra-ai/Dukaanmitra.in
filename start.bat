@echo off
title DukaanMitra-OS Local Developer Launcher
cd /d "%~dp0"
if /I "%NODE_ENV%"=="production" (
  echo [BLOCKED] start.bat is a LOCAL DEVELOPER launcher and cannot run in production mode.
  echo Use the DukaanMitra Desktop Shell instead: npm run desktop:shell
  exit /b 1
)
if /I "%DUKAANMITRA_CLIENT_MODE%"=="desktop" (
  echo [BLOCKED] start.bat spawns local dev microservices and is not for end-user desktop machines.
  echo Use the DukaanMitra Desktop Shell instead: npm run desktop:shell
  exit /b 1
)
echo [LOCAL DEV ONLY] Starting DukaanMitra-OS local development microservices...
node scripts\start-dev.js %*
pause
