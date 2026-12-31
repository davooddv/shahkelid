@echo off
rem Starts the Shahkelid server in the background, without a window and without opening the browser.
rem The Startup shortcut made by autostart-on.cmd runs this. start.cmd is the way to start it by hand.
cd /d "%~dp0.."
node scripts/panel-service.mjs start
