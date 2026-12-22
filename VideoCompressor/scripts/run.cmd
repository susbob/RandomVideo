@echo off
setlocal
set "ROOT=%~dp0.."
call "%ROOT%\scripts\build.cmd"
if errorlevel 1 (
  echo Video Compressor could not be built.
  exit /b 1
)
set "APPDIR=%ROOT%\src\VideoCompressor.App\bin\Release\net10.0-windows"
set "APP=%APPDIR%\VideoCompressor.exe"
set "APPDLL=%APPDIR%\VideoCompressor.dll"
if not exist "%APPDLL%" (
  echo Application not found at "%APPDLL%".
  exit /b 1
)
if exist "%ROOT%\.dotnet\dotnet.exe" (
  start "Video Compressor" "%ROOT%\.dotnet\dotnet.exe" "%APPDLL%"
) else (
  start "Video Compressor" "%APP%"
)
if errorlevel 1 (
  echo Video Compressor could not be started.
  exit /b 1
)
exit /b 0
