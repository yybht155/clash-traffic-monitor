Option Explicit
Dim shell, fso, windowsDir, baseDir, nodePath, command
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
windowsDir = fso.GetParentFolderName(WScript.ScriptFullName)
baseDir = fso.GetParentFolderName(windowsDir)
nodePath = "C:\Program Files\nodejs\node.exe"
command = Chr(34) & nodePath & Chr(34) & " " & Chr(34) & baseDir & "\monitor.js" & Chr(34)
shell.Run command, 0, False

