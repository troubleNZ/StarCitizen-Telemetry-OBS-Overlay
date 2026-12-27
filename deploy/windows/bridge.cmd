@echo off
rem Telemetry Overlay - the bridge on the game PC (Windows).
rem
rem Edit the ONE line below to where this repo actually sits on this machine, then
rem double-click this file or run it in a terminal. Nothing here is conditional:
rem the bridge either starts or says why it will not.
cd /d C:\Users\you\Work\projects\telemetry-overlay
node --env-file-if-exists=.env src\bridge-entry.ts
rem Only reached if the bridge refused to start or exited: it keeps the window open
rem so the reason is still on screen after a double-click.
pause
