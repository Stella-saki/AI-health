@echo off
chcp 65001 >nul 2>&1
cd /d "%~dp0"
title Nuanyangban - Static Only

echo ============================================================
echo  Nuanyangban - STATIC ONLY (minimal mode)
echo  Port 8123 only. Admin pages work out of the box.
echo  Supabase connects directly from the browser.
echo ============================================================
echo.

echo [1/1] Starting static file server on port 8123 ...
start "static:8123" cmd /k "cd /d %~dp0 && node _static.js"

echo.
echo Waiting 3s ...
timeout /t 3 /nobreak >nul

echo.
echo ============================================================
netstat -ano | find ":8123 " >nul 2>&1
if errorlevel 1 (
    echo   [FAIL] port 8123 NOT listening
) else (
    echo   [ OK ] port 8123 listening
)
echo ============================================================
echo.
echo Open in browser:
echo   http://localhost:8123/index.html
echo   http://localhost:8123/admin.html
echo   http://localhost:8123/nurse.html
echo.
echo Demo invite codes : 2026121 / 2026122
echo Admin login       : 623314061@qq.com + Supabase Auth password
echo.
echo To stop: close the static cmd window.
echo ============================================================
echo.
pause
