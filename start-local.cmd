@echo off
setlocal
cd /d "%~dp0"
if not exist "node_modules" call npm install
if errorlevel 1 goto startup_failed
call npm run build
if errorlevel 1 goto startup_failed
rem This copy is isolated from the original instance on port 4310.
set "APP_PORT=4312"
set "FUND_RESEARCH_DB=%~dp0server\data\fund-research.sqlite"
set "PORT=%APP_PORT%"
set "APP_URL=http://127.0.0.1:%APP_PORT%"

rem Reuse a healthy instance when the port is already serving this app.
node scripts\waitForHealth.mjs "%APP_URL%/api/health" 3000
if not errorlevel 1 goto open_app
start "Fund Research Web Next" /min cmd /c "set PORT=%APP_PORT%&& npm start"

node scripts\waitForHealth.mjs "%APP_URL%/api/health" 45000
if errorlevel 1 goto startup_failed
:open_app
if not defined NO_OPEN start "" "%APP_URL%"
echo Fund Research Web is running at %APP_URL%
endlocal
exit /b 0
:startup_failed
echo.
echo The local service did not start. Check Node.js, PORT, and the server log above.
if not defined NO_OPEN pause
endlocal
exit /b 1