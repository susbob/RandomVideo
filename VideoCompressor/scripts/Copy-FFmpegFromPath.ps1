[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$repositoryRoot = Split-Path -Parent $PSScriptRoot
$destination = Join-Path $repositoryRoot 'tools\ffmpeg'

try {
    $ffmpeg = Get-Command ffmpeg.exe -CommandType Application -ErrorAction Stop
    $ffprobe = Get-Command ffprobe.exe -CommandType Application -ErrorAction Stop

    if ((Split-Path -Parent $ffmpeg.Source) -ne (Split-Path -Parent $ffprobe.Source)) {
        throw 'ffmpeg.exe and ffprobe.exe were found in different directories. Put a matching pair on PATH and try again.'
    }

    New-Item -ItemType Directory -Force -Path $destination | Out-Null
    Copy-Item -LiteralPath $ffmpeg.Source -Destination (Join-Path $destination 'ffmpeg.exe') -Force
    Copy-Item -LiteralPath $ffprobe.Source -Destination (Join-Path $destination 'ffprobe.exe') -Force
    Write-Host "Copied ffmpeg.exe and ffprobe.exe to '$destination'."
    exit 0
}
catch {
    Write-Error "Could not copy FFmpeg from PATH: $($_.Exception.Message)"
    Write-Host 'Install both ffmpeg.exe and ffprobe.exe on PATH, or copy them manually into tools\ffmpeg.'
    exit 1
}
