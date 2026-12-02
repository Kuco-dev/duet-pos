@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Duet POS

where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo   [오류] Node.js가 설치되어 있지 않습니다. install.bat 안내에 따라 설치하세요.
  pause
  exit /b 1
)
node scripts\check-node.mjs
if errorlevel 1 (
  pause
  exit /b 1
)
if not exist "node_modules\fastify\package.json" (
  echo.
  echo   [오류] 프로그램 패키지가 없습니다. install.bat 을 먼저 실행하세요.
  pause
  exit /b 1
)
if not exist "dist\index.html" (
  echo.
  echo   [오류] 화면 파일이 없습니다. install.bat 을 먼저 실행하세요.
  pause
  exit /b 1
)

node --disable-warning=ExperimentalWarning server\main.ts --env=production --open %*
if errorlevel 1 pause
