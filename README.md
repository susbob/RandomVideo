# RandomVideo

A Windows video player that finds every video on your computer and plays them in random order, in its own window.
Turn on **Auto** and it keeps playing random videos forever. It plays any format, lets you favorite videos, go back
to ones you just watched, and trim a clip and copy it straight into Discord.

This repository holds two folders that work together:

| Folder | What it is |
| --- | --- |
| [`RandomVideo/`](RandomVideo/README.md) | The player (Node.js, no npm packages). |
| [`VideoCompressor/`](VideoCompressor/README.md) | Shrinks a video to fit Discord's upload limit. The player uses it for **Share to Discord**. Optional. |

## Setup

1. Install [Node.js](https://nodejs.org/) 20 or newer. Microsoft Edge (already on Windows) is used for the window.
2. Install FFmpeg, so every format plays and clips can be cut: `winget install Gyan.FFmpeg`, then open a new
   terminal. (Or put `ffmpeg.exe` and `ffprobe.exe` in `VideoCompressor/tools/ffmpeg/`.)
3. Optional, for sharing to Discord at 10 / 50 / 500 MB: install the [.NET 10 SDK](https://dotnet.microsoft.com/download)
   and run `VideoCompressor\build.cmd` once. Without it, everything else works, including clips at **Original**
   (no compression).
4. Double-click `RandomVideo\RandomVideo.cmd`.

The first start scans your drives for videos, which can take a minute; it plays as soon as some are found. The video
list, history and settings stay in `RandomVideo/.local/` and `RandomVideo/config.json` on your PC.

See [`RandomVideo/README.md`](RandomVideo/README.md) for everything it does, its keyboard shortcuts, and settings.
