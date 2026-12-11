@echo off
REM Sam's Social - video worker. Keep this window open while the system is ON:
REM it prepares the autopilot edits (frames, sounds, branded cut) and renders.
REM Since 12 Dec 2026 it starts by itself when you sign in to Windows (a
REM shortcut in your Startup folder, put there by install-autostart.ps1).
REM If the worker stops (a crash, or no internet yet right after start-up),
REM this window starts it again after a minute. Close the window to stop it.
REM Only one worker runs at a time: a second window closes by itself.
cd /d "%~dp0"
title Sam's Social - video worker
:run
node render-worker.mjs --watch
if %errorlevel% equ 3 goto already
echo.
echo The video worker stopped (code %errorlevel%). It starts again in 60 seconds.
echo Close this window to stop it for good.
ping -n 61 127.0.0.1 >nul
goto run
:already
echo.
echo The video worker is already running in another window. This one closes in 10 seconds.
ping -n 11 127.0.0.1 >nul
