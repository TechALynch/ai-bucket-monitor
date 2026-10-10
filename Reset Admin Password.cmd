@echo off
rem Double-click to set a new admin password (signs out every browser).
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\Reset-AdminPassword.ps1" %*
