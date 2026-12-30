@echo off
rem Delivery Forge launcher. Usage: start.cmd [-Port 4850]
rem Runs start.ps1, which checks Node 22.6+, installs and builds on first run, then starts the server.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1" %*
exit /b %ERRORLEVEL%
