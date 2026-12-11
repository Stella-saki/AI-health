@echo off
cd /d "%~dp0"
start "web-8123" /min "C:\Users\asus\AppData\Local\Programs\Python\Python311\python.exe" -m http.server 8123
start "edge-3100" /min "E:\node.exe" edge/index.js
start "care-3200" /min "E:\node.exe" care/index.js
