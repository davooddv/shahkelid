@echo off
setlocal
rem Start with Windows: OFF.
rem Removes the "Agency OS" shortcut that autostart-on.cmd added to this Windows user's Startup folder. Nothing else is changed.
if not defined AGENCY_STARTUP_DIR set "AGENCY_STARTUP_DIR=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "AGENCY_LNK=%AGENCY_STARTUP_DIR%\Agency OS.lnk"
if exist "%AGENCY_LNK%" del "%AGENCY_LNK%"
if exist "%AGENCY_LNK%" (
  echo The shortcut could not be removed.
  exit /b 1
) else (
  echo Start with Windows is OFF.
)
