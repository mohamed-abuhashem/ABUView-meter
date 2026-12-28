@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
title ABUView Meter Manager - Stop

set "ABUVIEW_APP_DIR=%~dp0"
if "%ABUVIEW_APP_DIR:~-1%"=="\" set "ABUVIEW_APP_DIR=%ABUVIEW_APP_DIR:~0,-1%"
if defined PORT set "ABUVIEW_PORT=%PORT%"

set "PS_EXE=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS_EXE%" (
    echo [ERROR] Windows PowerShell was not found at:
    echo         "%PS_EXE%"
    pause
    exit /b 1
)

set "STOP_SCRIPT=%ABUVIEW_APP_DIR%\launcher\stop.ps1"
if not exist "%STOP_SCRIPT%" (
    echo [ERROR] Missing shutdown script:
    echo         "%STOP_SCRIPT%"
    echo Please make sure you extracted the entire ABUView-Portable.zip archive.
    pause
    exit /b 1
)

"%PS_EXE%" -NoProfile -ExecutionPolicy Bypass -File "%STOP_SCRIPT%"
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
    echo.
    echo [ERROR] ABUView Meter Manager failed to stop ^(exit code %EXIT_CODE%^).
    pause
    exit /b %EXIT_CODE%
)

echo.
pause
exit /b 0
