@echo off
title Promptreel
if "%PROMPTREEL_HOME%"=="" set "PROMPTREEL_HOME=%USERPROFILE%\Promptreel"
cd /d "%~dp0agent"
start "" http://127.0.0.1:7870
"%PROMPTREEL_HOME%\apps\env\Scripts\python.exe" -m promptreel run
pause
