@echo off
rem Double-click to stop the AI Bucket Monitor server.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\Stop-AIBucketMonitor.ps1"
