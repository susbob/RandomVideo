# RandomVideo

A video player that plays the videos on your computer in random order. It finds them on every drive by itself.
Turn on **Auto** and it keeps playing random videos forever: when one ends, the next starts. Every video plays once
before any of them repeats; after all have played, a new round starts, and it won't play the same video twice in a
row. While a window stays open, a video it has shown never comes up again at random unless you **favorite** it. It plays any format (with FFmpeg, see below), so no VLC or other player is needed.

## Requirements

- Windows with Microsoft Edge (or Google Chrome). They are used only as the window; nothing is installed.
- Node.js 20 or newer. There are no npm dependencies.
- FFmpeg, for formats Edge can't play by itself (AVI, WMV, FLV, MPEG, HEVC/iPhone video, AC-3 sound, ...). RandomVideo
  uses the first `ffmpeg.exe` + `ffprobe.exe` it finds in: `config.json`'s `"ffmpeg"` (a folder or the exe),
  `RandomVideo/tools/ffmpeg/`, the `PATH`, then the copy the Video Compressor project keeps in
  `VideoCompressor/tools/ffmpeg/` (which is the one used on this PC). Without FFmpeg, only what Edge plays works.
- For **Share to Discord**: the Video Compressor project's command line, built once with `build.cmd` in
  `VideoCompressor/` (RandomVideo finds `VideoCompressor/src/VideoCompressor.Cli/bin/Release/<version>/VideoCompressor.Cli.exe`,
  or `config.json`'s `"videoCompressor"`). Without it, everything else works and the share panel says how to build it.

## Use

Double-click **`RandomVideo.cmd`**. The player window opens and starts looking for videos. Click
**Play random video**.

- **Auto** on: when a video ends, the next random video starts by itself, forever. The setting is remembered, and
  the next time you open the window it starts playing straight away.
- **Auto** off: when a video ends, the window offers **Play another**.
- The control bar (it hides 1 second after the mouse stops while a video plays; move the mouse to bring it back): play/pause, previous, next, the
  seek bar, volume, Auto, the **favorite** star, **Open in default player**, **Show in folder**, the library, and full
  screen. Under it, how many videos there are and how many different ones this window has played since it opened
  (for example `877 VIDEOS · 12 PLAYED THIS SESSION`); every window starts at 0. The library's **No-repeat round** is
  something else: it remembers, across sessions, which videos have come up, so none repeats until all have.
- **Back and forward:** Previous goes back through what this window has shown; Next then goes forward again through
  them before it picks a new random video (Auto does the same). A video you left part-way picks up where you left it,
  with **Start from the beginning** in the corner. The library's **Watched in this window** lists them all, newest
  first; click one to go back to it.
- **One window, no repeats:** from the moment a window opens, a new random pick never brings back a video that window
  has already shown. Favorites are the exception: they can come up again. When every video has been shown, the
  window offers **Start over** (a new random order; Previous still reaches the old ones).
- **Share to Discord** (the share button, or D): pick your upload limit (10 MB Free, 50 MB Nitro Basic, 500 MB
  Nitro; your last choice is remembered). The Video Compressor project makes a copy that fits, with its planner,
  two-pass encode and checks, saves it in `Videos\Discord exports` and puts it on the clipboard: paste it into any
  Discord chat with Ctrl+V. The export stays in that folder (**Show in folder**, **Copy again**); sharing the same
  video at the same size again reuses it at once. A video that already fits is copied there as it is. One that is
  too long to look good at that size says so; try a bigger size. Exports run one after another in the background
  and keep going while you watch; the share button pulses until they finish. Needs Video Compressor's command line
  built once (see Requirements).
- **Clip** (the scissors, or C): share just a part, which looks much better at the same size. Two handles appear on
  the seek bar around the current moment (30 seconds); drag them to where the clip should start and end, and the
  video shows that frame as you drag (arrow keys move a focused handle by 1 s, Shift by 0.1 s; I and O set them where
  the video is now). The clip plays on a loop while you trim it: when you let go of a handle it plays again from the
  start (or, for the end handle, from 3 s before the end), and Space pauses it. Scrubbing elsewhere plays freely
  there, so you can set a new start with I. The bar above shows the clip's times and length, **↺ Replay**,
  the 10 / 50 / 500 MB / **Original** choice and **Copy clip for Discord**. The clip is cut out at high quality first
  (FFmpeg), then fitted, and named after its times (`clip 0m12s-0m45s-discord.mp4`). **Original** is a straight
  cut with no compression, named `clip 0m12s-0m45s-original.mp4`: from an H.264 + AAC video (most videos) the part
  is copied out as it is, not re-encoded, so nothing is lost; a copy can only start at a keyframe, so it may start a
  little (sometimes a few seconds) before the chosen start, and the result says where it starts. A video Discord
  can't play as it is (HEVC/iPhone, AVI, ...) is re-encoded at high quality instead, accurate to the frame, and the
  result says so. Original needs only FFmpeg, not Video Compressor, and has no size limit; when it is done it says
  whether it fits Discord Free (10 MB), needs Nitro Basic or Nitro, or is too big.
  The whole-video panel has no Original (that would be the file itself). Esc or × closes clip mode.
- **Exports are always MP4** (H.264 video, AAC sound), which Discord plays in the chat. A video that already fits is
  copied, or rewrapped as .mp4 without re-encoding when it is a .mov / .m4v. **The original video is never changed**:
  it is only read; clips are cut into a temporary file and every export is a new file in the exports folder.
- **When an export is done** it shows a link to the file (click it to open it), **Copy again**, **Show in folder**
  and **Copy file path**. The library's **Discord exports** lists every export, newest first, each with **Copy for
  Discord** and **Show in folder**, plus **Open exports folder**.
- **Favorites** (the star, or S): saved in `.local/favorites.json` and listed in the library, where you can play
  them or take them off.
- **Library**: where to look, this round's progress and **Start a new round**, favorites, and recently played videos
  (click one to play it again).

Keys: Space or K play/pause, Left/Right seek 5 seconds, Up/Down volume, M mute, F full screen (or double-click the
video), N next, P previous, S favorite, D share to Discord, C clip, I / O clip start / end at the playhead, A Auto on/off, L library, Esc closes the library or leaves full screen.

Opening `RandomVideo.cmd` again while the window is open opens another window on the same app. If the app running
is an older version (the code changed since it started), the launcher replaces it. The app quits by itself about 3
minutes after its last window closes.

### Where it looks

By default, **the whole computer**: every local drive, in the background. You can play as soon as the first videos
turn up; the list is saved (`.local/library.json`), so later launches start instantly and rescan in the background
when the list is over an hour old. **Rescan** in the library starts one now.

The scan leaves out:
- Windows, recycle bins, `ProgramData`, `AppData`, `node_modules`, and folders whose names start with `.`;
- game and program installs (`Program Files`, `Program Files (x86)`, Steam's `steamapps`, `XboxGames`): their videos
  are cutscenes, trailers and menu loops. **Include videos inside games and programs** in the library turns them on;
- files under 1 MB (thumbnails, loops, empty recordings), and `.ts`/`.mts` files that aren't real video (TypeScript
  code uses the same extensions);
- folders you add to **Skip these folders**.

Or choose **Only these folders** in the library, and add folders with **Add folder...** or by pasting a path.

Measured on one PC with four drives (2026-12-22): the scan covers about 68,000 folders and finds 878 videos (screen
recordings, editing footage, phone clips, ...). With nothing left out it would be 608,000 folders and over 11,000
"videos", most of them game files and TypeScript code.

### What plays

- Edge plays most videos as they are, with instant seeking: MP4, MKV, MOV and WebM with H.264, VP8/VP9 or AV1 video.
  On this PC that is 836 of the 878.
- Everything else is converted live by FFmpeg as it plays (H.264 + AAC), using the graphics card's encoder when there
  is one (AMD, NVIDIA or Intel), else the CPU: AVI, WMV, FLV, MPEG-1/2, VOB, HEVC (iPhone video), 10-bit video, AC-3
  or DTS sound, and so on. Seeking works; a seek restarts the conversion at that point. Measured here: 4K HEVC
  converts at 1.9x real time on the Radeon RX 6950 XT.
- If Edge fails on a video it thought it could play, the window retries it converted.
- Damaged files with nothing to play (an unfinished recording, an empty file, audio with no picture) are skipped and
  remembered; the library shows how many, with **Try them again**. On this PC that is 5 files, among them 2
  SteelSeries Rocket League recordings that were never finished.

**Open in default player** still opens any video in VLC or whatever you normally use.

## Command line

Without a window (each video opens in your default player):

```text
node src/cli.mjs                    play a random video (uses the window's saved list for the whole computer)
node src/cli.mjs D:\Movies E:\Clips play from these folders instead
node src/cli.mjs --list             show how many videos were found and which would play
node src/cli.mjs --dry-run          pick one and print it without opening it
node src/cli.mjs --no-recurse       skip subfolders
node src/cli.mjs --reset            forget what has played and start a fresh round
```

With the whole computer chosen and no saved list yet, the command line scans the computer first, which can take
minutes. To make a desktop shortcut, right-click `RandomVideo.cmd` and choose **Send to > Desktop (create shortcut)**.

## Configuration

The library edits `config.json` for you. By hand, copy `config.example.json` to `config.json`:

```json
{
  "scope": "computer",
  "exclude": ["D:\\Work"],
  "includeApps": false,
  "folders": ["C:\\Users\\you\\Videos"],
  "recursive": true,
  "auto": true,
  "ffmpeg": "C:\\Tools\\ffmpeg\\bin",
  "exportDir": "D:\\Discord exports",
  "videoCompressor": "C:\\Tools\\VideoCompressor.Cli.exe"
}
```

`scope` is `"computer"` or `"folders"` (then `folders` is used; with no folders, your `Videos` folder). Every key is
optional. `config.json` is gitignored because its paths are specific to your computer.

## Files

| Path | What it is |
| --- | --- |
| `RandomVideo.cmd` | Double-click launcher for the window |
| `src/server.mjs` | Local web server for the window (127.0.0.1 only): the page, the API, video streaming |
| `src/scan.mjs` | The background scan and the saved video list |
| `src/convert.mjs` | Finding FFmpeg, probing files, live conversion |
| `src/share.mjs` | Share to Discord: running Video Compressor's command line, the exports folder, the clipboard |
| `src/ui/` | The player page: `index.html`, `style.css`, `app.js` |
| `src/app.mjs` | Shared by the window and the command line: config, history, the can't-play list, picking |
| `src/cli.mjs` | Command line options |
| `src/randomvideo.mjs` | The no-repeat pick, history file, opening the default player |
| `tests/` | Automated tests (`node:test`) |
| `.local/` | Gitignored: `library.json` (the video list), `history.json`, `unplayable.json`, `favorites.json`, `exports.json` (what has been shared), `browser/` (the window's own Edge profile), `ui.json`/`ui.log` (the running server) |

## Test

```text
node --test
```

The conversion test makes small AVI, WMV, MPEG-2 and HEVC files with FFmpeg and converts them; it is skipped when
FFmpeg isn't found.

## Limitations

- A live conversion seeks by restarting at the new point, so a seek in a converted video takes a moment.
- HDR video (some iPhone clips) is converted to standard range and can look flatter than on the phone.
- A file that is damaged inside (no index, no picture) can't be played by anything; it is skipped.
- If the PC sleeps with the window open, the app may have quit by the time it wakes; the window then says so, and
  opening `RandomVideo.cmd` again fixes it.
- **Add folder...** uses the Windows folder picker.
