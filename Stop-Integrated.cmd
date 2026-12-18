@echo off
cd /d "%~dp0" || exit /b 1
node integration/run.mjs stop
if errorlevel 1 (pause & exit /b 1)
pause
