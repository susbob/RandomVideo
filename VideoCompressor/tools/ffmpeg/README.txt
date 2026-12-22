Place ffmpeg.exe and ffprobe.exe together in this directory.

The application also searches its executable directory, the system PATH, and
the custom directory selected in the application. Binaries are not included
in this repository. Obtain FFmpeg from a source you trust and review its
license before redistributing it.

From a PowerShell prompt at the repository root, you can copy an existing PATH
installation here with:

  powershell -ExecutionPolicy Bypass -File scripts\Copy-FFmpegFromPath.ps1
