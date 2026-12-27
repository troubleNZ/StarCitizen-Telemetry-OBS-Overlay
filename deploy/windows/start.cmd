@echo off
setlocal
rem Telemetry Overlay - the app, on the machine running OBS (Windows).
rem
rem Edit the ONE line below to where this repo actually sits on this machine, then
rem double-click this file or run it in a terminal. It checks that this is the
rem repo and that this box's Node is new enough, installs the app's own
rem dependencies the first time only, and then starts the server:
rem
rem   npm run dev
rem
rem The server prints the overlay and console addresses once it is up; that is
rem what OBS's browser source points at. From a terminal you may name a different
rem start instead - "run" for one pass without watching, "test" for the suite,
rem which needs neither network nor MariaDB.
rem
rem This file starts the app, never the bridge agent. The agent is the other
rem machine's half and lives beside this file as bridge.cmd, whose one line is
rem
rem   node --env-file-if-exists=.env src\bridge-entry.ts
rem
rem The app reads .env in the folder it is started from, so have .env beside
rem src\index.ts before you double-click this: a copy of .env.example saved with
rem LF endings, never CRLF, with the keys of one Installation option filled in.

cd /d C:\Users\you\Work\projects\telemetry-overlay

rem A wrong cd line is named, not followed into some other folder.
if not exist src\index.ts goto :notrepo

rem Node must be 24 or newer. The app is plain Node - no GPU, no Rust - and a
rem second node on the PATH is the usual reason a version looks right and the
rem app still refuses, so this box's own node is checked, not assumed.
for /f "delims=" %%v in ('node --version 2^>nul') do set NODEV=%%v
if not defined NODEV goto :norange
set NODEV=%NODEV:v=%
for /f "tokens=1 delims=." %%m in ("%NODEV%") do set MAJOR=%%m
if not defined MAJOR goto :nodeunknown
if %MAJOR% LSS 24 goto :nodeold
echo This machine's Node answers %NODEV%, which is 24 or newer.

rem Dependencies once: npm install is the slowest thing a double-click would do
rem every time, so a second run of this file goes straight to the server.
if exist node_modules goto :servedeps
echo Installing the app's own dependencies - the two packages that read the
echo game's protocol, express and ws for the pages, mysql2 for the DB. Once.
call npm install
if errorlevel 1 goto :installfailed
:servedeps

rem No .env is not a refusal: the app has defaults for every key it does not
rem have - the layout, the port, blank tokens - and boots. It reaches no game,
rem so the wall stays at no data; the launcher only names that.
if exist .env goto :choose
echo There is no .env in this folder, so the app starts on its defaults: no
echo game is reached and no token is set. Copy .env.example to .env in this
echo folder, save it with LF endings, then start this file again.
:choose

if "%~1"=="" goto :dev
if /i "%~1"=="dev" goto :dev
if /i "%~1"=="run" goto :run
if /i "%~1"=="test" goto :test
echo I do not know what to start: "%~1". The words are dev - the default,
echo watching the source and re-starting it - run for one pass, and test.
goto :ended

:dev
echo Starting the server with npm run dev. It prints the addresses once it is up.
npm run dev
goto :ended

:run
echo Starting the same server for one pass with npm start.
npm start
goto :ended

:test
echo Running the suite. It opens no network and no MariaDB.
call npm test
goto :ended

:notrepo
echo There is no src\index.ts in the folder this file just cd-ed into, so the
echo repo is somewhere else. Edit the cd line near the top of this file to the
echo folder that holds src, public, vendor and .env.example.
goto :ended

:norange
echo Nothing named node was found on this machine's PATH. The app needs Node
echo 24 or newer from https://nodejs.org - install it, then start this again.
goto :ended

:nodeunknown
echo node answered something that is not a version number, so it is not judged
echo here; the app's own boot names the reason if Node is too old to run it.
goto :ended

:nodeold
echo The app needs Node 24 or newer and this box reports %NODEV%. Install a
echo newer node.exe and make sure it is the one PATH finds.
goto :ended

:installfailed
echo npm install failed - its own reason is above this line. Nothing was
echo started; fix that, then start this file again.
goto :ended

:ended
rem Only reached once the command above refused or exited: the pause keeps the
rem reason on the screen after a double-click.
pause
