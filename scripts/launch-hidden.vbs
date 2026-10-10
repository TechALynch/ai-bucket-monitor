' AI Bucket Monitor: starts the dashboard with no console window (used by the desktop icon).
' Arguments: [browser: default|chrome] [Chrome profile folder, e.g. Default or "Profile 1"]
Option Explicit
Dim fso, shell, scriptDir, ps1, browser, profile, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
ps1 = scriptDir & "\Start-AIBucketMonitor.ps1"

browser = "default"
profile = ""
If WScript.Arguments.Count > 0 Then browser = WScript.Arguments(0)
If WScript.Arguments.Count > 1 Then profile = WScript.Arguments(1)
If browser <> "chrome" Then browser = "default"

cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & ps1 & """ -Quiet -Browser " & browser
If Len(profile) > 0 Then cmd = cmd & " -ChromeProfile """ & Replace(profile, """", "") & """"

' 0 = hidden window, False = do not wait.
shell.Run cmd, 0, False
