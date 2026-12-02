@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
echo.
echo   판매 데이터를 백업합니다. POS가 실행 중이어도 안전하게 백업할 수 있습니다.
echo   USB에 저장하려면:  backup.bat --to=E:\DuetPOS-backup
echo.
node --disable-warning=ExperimentalWarning scripts\backup.ts %*
echo.
pause
