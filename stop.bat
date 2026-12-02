@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
echo.
node --disable-warning=ExperimentalWarning scripts\stop.ts %*
echo.
timeout /t 3 >nul
