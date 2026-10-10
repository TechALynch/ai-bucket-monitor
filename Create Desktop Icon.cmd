@echo off
rem Double-click to create the desktop icon (opens the dashboard in Chrome).
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\Create-DesktopShortcut.ps1" %*
pause
