Option Explicit
Dim shell, fso, baseDir, nodePath, command
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
nodePath = "C:\Program Files\nodejs\node.exe"
command = Chr(34) & nodePath & Chr(34) & " " & Chr(34) & baseDir & "\monitor.js" & Chr(34)
shell.Run command, 0, False

