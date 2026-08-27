Option Explicit
Dim shell, fso, windowsDir, scriptPath, command
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
windowsDir = fso.GetParentFolderName(WScript.ScriptFullName)
scriptPath = windowsDir & "\watchdog-windows.ps1"
command = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File " & Chr(34) & scriptPath & Chr(34)
shell.Run command, 0, True
