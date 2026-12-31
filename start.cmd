@echo off
rem Starts the panel in the background and opens it in the browser. This window can be closed. Stop the panel with stop.cmd.
cd /d "%~dp0"
node scripts/panel-service.mjs start --open
if errorlevel 1 pause
