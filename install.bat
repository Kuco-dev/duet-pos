@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Duet POS 설치

echo.
echo   Duet POS 설치를 시작합니다. 인터넷 연결이 필요한 단계는 이 설치뿐입니다.
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo   [오류] Node.js가 설치되어 있지 않습니다.
  echo   https://nodejs.org 에서 Node.js 22.18 이상 LTS 버전을 설치한 뒤 다시 실행하세요.
  echo.
  pause
  exit /b 1
)
node scripts\check-node.mjs
if errorlevel 1 (
  pause
  exit /b 1
)

echo   [1/2] 필요한 패키지를 설치합니다...
call npm ci --no-audit --no-fund
if errorlevel 1 (
  echo.
  echo   [오류] 패키지 설치에 실패했습니다. 인터넷 연결을 확인하고 다시 실행하세요.
  echo   POS 창이 열려 있다면 stop.bat 으로 먼저 종료하세요.
  pause
  exit /b 1
)

rem OneDrive 폴더에 있을 때 파일이 클라우드 전용으로 바뀌지 않도록 이 기기에 고정합니다.
attrib +P /S /D * >nul 2>&1

echo.
echo   [2/2] 화면 파일을 만듭니다...
call npm run build
if errorlevel 1 (
  echo.
  echo   [오류] 화면 파일을 만들지 못했습니다. 위 메시지를 확인하세요.
  pause
  exit /b 1
)

echo.
echo   설치를 완료했습니다. 이제 start.bat 을 실행하세요.
echo.
pause
