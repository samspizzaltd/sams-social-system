# Sam's Social - start the video worker when you sign in to Windows.
# Owner 12 Dec 2026: "make the worker start automatically" (the PC restarted on
# 10 Dec and the worker stayed off for two days until someone started it).
#
# It puts a shortcut to START_WORKER.bat (minimized) in your Startup folder.
#   powershell -NoProfile -ExecutionPolicy Bypass -File install-autostart.ps1           put it there
#   powershell -NoProfile -ExecutionPolicy Bypass -File install-autostart.ps1 -Start    ...and start it now
#   powershell -NoProfile -ExecutionPolicy Bypass -File install-autostart.ps1 -Remove   take it out again
# Run it from a normal PowerShell window: a program's own copy of the Startup
# folder is not always the one Windows reads at sign-in.
# -Start only when no worker is running yet: a second one would stop by itself anyway.
param([switch]$Remove, [switch]$Start)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$bat = Join-Path $here 'START_WORKER.bat'
$startup = [Environment]::GetFolderPath('Startup')
$lnk = Join-Path $startup 'Sams Social video worker.lnk'

if ($Remove) {
  if (Test-Path -LiteralPath $lnk) {
    Remove-Item -LiteralPath $lnk
    "Removed: $lnk"
  } else {
    "Nothing to remove: $lnk"
  }
  return
}

if (-not (Test-Path -LiteralPath $bat)) { throw "START_WORKER.bat not found next to this script: $bat" }
$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($lnk)
$s.TargetPath = $bat
$s.WorkingDirectory = $here
$s.WindowStyle = 7 # minimized
$s.Description = "Sam's Social - video worker (starts when you sign in)"
$s.Save()

$check = $shell.CreateShortcut($lnk)
"Installed: $lnk"
"  starts: $($check.TargetPath)"
"  in:     $($check.WorkingDirectory)"
if ($Start) {
  Start-Process -FilePath $lnk
  "Started it now."
}
