@echo off
chcp 65001 >nul
title Dahye
cd /d "%~dp0.."
node orchestrator\start.mjs
echo.
pause
