@echo off
rem Double-click to open the RandomVideo window. For the command line, see README.md.
node "%~dp0src\server.mjs" --detach
if errorlevel 1 pause
