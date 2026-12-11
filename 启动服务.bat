@echo off
title 暖阳伴 · 服务启动器
cd /d "%~dp0"

echo ============================================
echo   暖阳伴 · 养老院健康陪伴系统 - 服务启动
echo ============================================
echo.

echo [1/3] 网页服务 (8123)...
netstat -ano | findstr ":8123 " | findstr "LISTENING" >nul 2>nul
if errorlevel 1 (
    start "网页服务-8123" /min python -m http.server 8123
    echo    - 已启动
) else (
    echo    - 已在运行，跳过
)

echo [2/3] 安全网关 (3100)...
netstat -ano | findstr ":3100 " | findstr "LISTENING" >nul 2>nul
if errorlevel 1 (
    start "安全网关-3100" /min node edge/index.js
    echo    - 已启动
) else (
    echo    - 已在运行，跳过
)

echo [3/3] 照护服务 (3200)...
netstat -ano | findstr ":3200 " | findstr "LISTENING" >nul 2>nul
if errorlevel 1 (
    start "照护服务-3200" /min node care/index.js
    echo    - 已启动
) else (
    echo    - 已在运行，跳过
)

echo.
echo 等待服务就绪...
timeout /t 3 >nul

echo ============================================
echo   当前状态
echo ============================================
netstat -ano | findstr ":8123 " | findstr "LISTENING" >nul 2>nul && echo   网页入口  http://localhost:8123  [OK]
netstat -ano | findstr ":3100 " | findstr "LISTENING" >nul 2>nul && echo   安全网关  http://localhost:3100  [OK]
netstat -ano | findstr ":3200 " | findstr "LISTENING" >nul 2>nul && echo   照护服务  http://localhost:3200  [OK]
echo.

start http://localhost:8123/admin.html
echo 提示：每个最小化窗口对应一个服务，关闭窗口即停止该服务。
echo.
pause
