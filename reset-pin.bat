@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
node --disable-warning=ExperimentalWarning scripts\reset-pin.ts %*
echo.
pause
