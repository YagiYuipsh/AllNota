@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo [AllNota] Node.js not found. Please install Node.js 20+. & pause & exit /b 1)
node src\launcher-cli.js %*
if errorlevel 1 pause
