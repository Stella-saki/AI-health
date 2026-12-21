@echo off
chcp 65001 >nul 2>&1
cd /d "%~dp0"
title Nuanyangban - All Services

echo ============================================================
echo  Nuanyangban (Warm-Sun) Elderly Care System
echo  Starting 4 local services (ports 3000 3100 3200 8123)
echo ============================================================
echo.

echo [1/4] server:3000  (Socket.IO + LLM proxy) ...
start "server:3000" cmd /k "cd /d %~dp0server && node index.js"

echo [2/4] edge:3100    (edge safety gateway) ...
start "edge:3100"   cmd /k "cd /d %~dp0edge && node index.js"

echo [3/4] care:3200    (care workflow service) ...
start "care:3200"   cmd /k "cd /d %~dp0care && node index.js"

echo [4/4] static:8123  (static file server) ...
start "static:8123" cmd /k "cd /d %~dp0 && node _static.js"

echo.
echo Waiting 5s for ports to listen ...
timeout /t 5 /nobreak >nul

echo.
echo ============================================================
echo  PORT CHECK
echo ============================================================
call :check 3000 "server  Socket.IO + LLM"
call :check 3100 "edge    safety gateway"
call :check 3200 "care    workflow service"
call :check 8123 "static  file server"
echo ============================================================
echo.
echo Open in browser:
echo   http://localhost:8123/index.html
echo   http://localhost:8123/admin.html
echo   http://localhost:8123/nurse.html
echo   http://localhost:8123/family.html
echo   http://localhost:8123/elder.html
echo   http://localhost:8123/staff.html
echo.
echo Demo invite codes : 2026121 / 2026122
echo Admin login       : 623314061@qq.com + Supabase Auth password
echo.
echo To stop: close each of the 4 cmd windows.
echo ============================================================
echo.
pause
goto :eof

:check
netstat -ano | find /c ":%~1 " >nul 2>&1
if errorlevel 1 (
    echo   [FAIL]  port %~1 NOT listening - %~2
) else (
    echo   [ OK ]  port %~1 listening   - %~2
)
goto :eof
