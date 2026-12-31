@echo off
setlocal
rem Start with Windows: ON.
rem Adds one shortcut, "Agency OS", to this Windows user's Startup folder. At sign-in it starts the panel's server
rem in the background, without opening the browser. Nothing else on the computer is changed. Undo with autostart-off.cmd.
rem The "Start with Windows" switch in Settings runs this file; you can also double-click it.
if not defined AGENCY_STARTUP_DIR set "AGENCY_STARTUP_DIR=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "AGENCY_LNK=%AGENCY_STARTUP_DIR%\Agency OS.lnk"
set "AGENCY_TARGET=%~dp0start-background.cmd"
powershell -NoProfile -NonInteractive -Command "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:AGENCY_LNK); $s.TargetPath = $env:AGENCY_TARGET; $s.WorkingDirectory = (Split-Path -Parent $env:AGENCY_TARGET); $s.WindowStyle = 7; $s.Description = 'Starts the Agency OS panel server when you sign in'; $s.Save()"
if exist "%AGENCY_LNK%" (
  echo Start with Windows is ON.
) else (
  echo The shortcut could not be created.
  exit /b 1
)
