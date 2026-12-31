@echo off
rem Stops the panel. Work that agents are doing at this moment is interrupted.
cd /d "%~dp0"
node scripts/panel-service.mjs stop
pause
