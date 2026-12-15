@echo off
rem One command for everything: checks, tests, web app, server package and (when possible) the APK.
rem   build.bat                 everything this computer can build into .\release
rem   build.bat android --cloud any single target from build.mjs
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 20+ is required: https://nodejs.org & exit /b 1)
if "%~1"=="" (node build.mjs all) else (node build.mjs %*)
