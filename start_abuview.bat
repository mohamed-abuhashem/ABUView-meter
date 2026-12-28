@echo off
setlocal

set "NODE_DIR="
for %%D in ("%~dp0nodejs" "%~dp0..\nodejs") do (
  if exist "%%~fD\npm.cmd" set "NODE_DIR=%%~fD"
)

if not defined NODE_DIR (
  for /d %%D in ("%~dp0node-v*" "%~dp0..\node-v*" "%~dp0..\nodejs\node-v*" "%~dp0nodejs\node-v*") do (
    if exist "%%~fD\npm.cmd" set "NODE_DIR=%%~fD"
  )
)

if not defined NODE_DIR (
  echo Could not find npm.cmd / node.exe!
  pause
  exit /b 1
)

echo Using Node.js from: %NODE_DIR%
set "PATH=%NODE_DIR%;%PATH%"

cd /d "%~dp0"
if not exist "node_modules\.bin\tsx.cmd" (
  call "%NODE_DIR%\npm.cmd" install --legacy-peer-deps
  if errorlevel 1 (
    echo npm install failed. Check errors above.
    pause
    exit /b 1
  )
)

call "%NODE_DIR%\npm.cmd" run dev
pause
