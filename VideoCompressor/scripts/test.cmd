@echo off
setlocal
set "ROOT=%~dp0.."
set "DOTNET=%ROOT%\.dotnet\dotnet.exe"
if not exist "%DOTNET%" set "DOTNET=dotnet"
set "APPDATA=%ROOT%\.appdata"
set "NUGET_PACKAGES=%ROOT%\.nuget\packages"
set "DOTNET_CLI_TELEMETRY_OPTOUT=1"
"%DOTNET%" restore "%ROOT%\VideoCompressor.sln" --configfile "%ROOT%\NuGet.Config"
if errorlevel 1 (
  echo Restore failed. Install the .NET 10 SDK and check your NuGet connection.
  exit /b 1
)
"%DOTNET%" build "%ROOT%\VideoCompressor.sln" --no-restore -c Release
if errorlevel 1 exit /b 1
"%DOTNET%" test "%ROOT%\VideoCompressor.sln" --no-build --no-restore -c Release
if errorlevel 1 exit /b 1
echo All tests passed.
exit /b 0
