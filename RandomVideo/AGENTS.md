# RandomVideo: agent guide

## Scope

A Node.js (no npm dependencies) app that finds every video on the user's computer and plays them in random order in
its own player window (an Edge/Chrome app window), with an Auto mode that plays random videos forever. Any format
plays: what Edge can't play is converted live by FFmpeg. A CLI opens videos in the default player instead.
Everything for it lives in `RandomVideo/`. It only reads the sibling `VideoCompressor/tools/ffmpeg/` (to find
FFmpeg) and runs `VideoCompressor.Cli.exe` (Share to Discord); changes to that project are made there, under its
own rules.

## Architecture

- `src/paths.mjs`: `PROJECT_DIR`, for modules that must not import each other.
- `src/scan.mjs`: `scanRoots` (bounded-parallel walk; skips `SKIP_FOLDERS`, dot folders, `APP_FOLDERS` unless
  `includeApps`, user `exclude`, files under `MIN_VIDEO_BYTES`, and `.ts/.mts/.m2ts` without MPEG-TS sync bytes),
  `VideoIndex` (background scan, saved to `.local/library.json`; `videos()` during a rescan of the same target keeps
  the old list; `remove()` for gone files), `localDrives`.
- `src/convert.mjs`: `findFfmpeg` (config.ffmpeg, `tools/ffmpeg`, PATH, `../VideoCompressor/tools/ffmpeg`), `probe`
  (ffprobe JSON; `video.duration` when the stream has one), `playMode` -> `direct` | `convert` | `invalid`, `convertArgs` (copy 8-bit H.264, else encode; AAC
  audio; fragmented MP4 to stdout; `-ss` before `-i` for seeks), `detectEncoder` (h264_amf, h264_nvenc, h264_qsv,
  else libx264), `streamConversion`.
- `src/app.mjs`: shared by CLI and server: config (`scopeOf`, `saveScope`, `saveExclude`, `saveSettings` for
  `auto`/`includeApps`, `saveConfig` for folders), `scanTarget`, `loadLibrary` (from `paths.index` when the server
  has one, else scans), `stateOf`/`getState`, `playRandom` (external player), `nextVideo` (skips unplayable),
  `playFile(paths, file, { external })`, `openExternal`, `markUnplayable`/`clearUnplayable`, `resetHistory`.
  `setFavorite` (`.local/favorites.json`; writes keep favorites outside the current library), `nextVideo(paths,
  random, { avoid })` (avoid minus favorites -> `pickVideo`; 404 when the session has shown everything).
  `UserError` carries an HTTP status. Functions take `paths = { config, history, unplayable, favorites, library,
  open, index?, tools? }` (`defaultPaths()` for the real ones; the server adds `index` and `tools`).
- `src/server.mjs`: `createApp({ paths, pickFolder, reveal, onActivity, onShutdown, uiDir, drives, probeFile, convert,
  encoder, indexMaxAgeHours })` is the request handler; `handle.refreshIndex(force)` starts a scan when the target
  changed or the list is old. Window sessions: the page sends a random `session` id with next/select; the server
  keeps each session's shown videos in memory (last 50 sessions) and passes them to `nextVideo` as `avoid`.
  `POST /api/favorite { path, favorite }`. The bottom-left counter is per window session only (the page's `session`
  history, distinct paths; the user, 2026-12-22: it must reset every session, and the app outlives a closed window
  by ~3 min, so a server-side count is wrong). `next` probes each pick: damaged ones are marked unplayable and skipped server-side.
  Videos stream from `/media/<id>/<name>` (Range) or `/convert/<id>/<name>?start=<s>` (live FFmpeg); ids are random
  and issued only by next/select. `CODE_VERSION` (hash of `src/*.mjs`) is in `/api/health`; `main` replaces a
  running server with a different version (`stopInstance`: `/api/shutdown`, else kill its pid) instead of reusing
  it. `--detach` (what `RandomVideo.cmd` uses), `--no-window`. `windowArgs`: own profile `.local/browser`,
  autoplay allowed. Quits ~3 min after the last request; the page heartbeats every 5 s.
- `src/ui/` (GPT's lane): the player page, plain HTML/CSS/JS. The seek bar updates every animation frame while
  playing (`tick`), not only on `timeupdate`; `step="any"`. Controls hide after 1 s idle. `session` is the window's
  history (`{ path, name, folder }`): `previous`/`next` walk it via `go(index)` (next picks a new random one only at
  the end); `positions` resumes a video left part-way; `startOver` makes a new `sessionId` when the server answers
  `code: 'session-done'`; `renderSession` lists it in the library. Clip mode: `clipRange` (null = off; C, the scissors, the panel's "Share
  just a part") is set by dragging `#clip-start-handle`/`#clip-end-handle` (pointer capture; seeks to the frame) over
  `.seek-track`; `timeToX`/`xToTime` line up with the 14 px seek thumb (`THUMB`, styled in style.css, `--played`
  fills the track); clip mode loops (`playClipFrom`, `checkClipLoop` restarts only when playback runs off the end from
  inside, `clipInside`; `resumeClipAfter` plays again after a handle moves; ended in clip mode loops if the clip ends
  at the video's end, never advances); `#clip-bar` has Replay, the size toggle and
  `startShare(limit, range)`; it resets when another video loads and keeps the controls from hiding.
  `renderStatus('share'|'clip', job)` draws an export's progress and its link; `renderExports` lists
  `GET /api/share`'s `exports` in the library. `POST /api/share/file { output, action: open|copy|reveal }` accepts
  only outputs in the export cache; `POST /api/share/folder` opens the exports folder. Direct play failure -> retries `convertUrl` -> only then
  `/api/unplayable`. Convert mode seeks by reloading `convertUrl?start=`, shows offset + currentTime, uses the
  server's `duration`.
- `src/share.mjs`: Share to Discord. `findCompressor` (config.videoCompressor, else the newest
  `../VideoCompressor/src/VideoCompressor.Cli/bin/Release/*/VideoCompressor.Cli.exe`), `runCompressor` (JSON-lines
  contract below; cancel = close stdin, kill tree after 15 s), `exportForDiscord` (`ExportCache` in
  `.local/exports.json` reuses an unchanged source at the same limit and part;
  `range { start, end }`: `clipArgs` + `cutClip` cut it first (libx264 crf 14, AAC 256k, `-ss` before `-i`, into a
  temp dir that is always removed) and Video Compressor fits that clip; `limitMb` 0 = Original, a part only, Video
  Compressor isn't run, saved as `<name> <part>-original.mp4` (the user, 2026-12-22: "no compression, just straight
  cutting"): a Discord-ready source (`isDiscordReady`) is stream-copied (`copyClipArgs`, method `copy`; it starts at
  a keyframe at or before the start, `starts` is measured from the copied picture's length; a copy that probes as not
  ready is re-cut with `clipArgs`), anything else is the crf-14 re-encode (method `encode`); the page says which and
  never calls a re-encode "not re-encoded"; AlreadyFits copies the original as
  `<name>-discord.<ext>`), `clipboardCommand` (PowerShell `Set-Clipboard -LiteralPath` with the path as an escaped
  literal in `-EncodedCommand`: Explorer-style file copy, so Discord's Ctrl+V attaches it), `exportDir` (config.exportDir,
  else `Videos\Discord exports`; `loadLibrary` leaves its videos out; not the scan target, so the saved index stays valid). Server: `share` option injects
  `{ compressor, run, copy, cut }` for tests; jobs run one at a time; `GET /api/share`, `POST /api/share { path, limitMb,
  start?, end? }` (a part: >= 1 s, inside the probed duration, needs FFmpeg)
  (10/50/500, or 0 with a part: needs no compressor; `GET` has `ffmpeg`; the page's `shareLimit(true)` allows 0, the
  whole-video panel never shows it; `discordFit` says which tier an Original fits), `/api/share/cancel|copy|reveal { id }`; a running job calls `onActivity` so the app doesn't quit.
  VideoCompressor contract: `VideoCompressor.Cli.exe --input <f> --limit-mb <n> --output-dir <d> [--ffmpeg <dir>]`,
  stdout JSON lines `{event:'stage',stage}`, `{event:'progress',percent}`, then one `{event:'done',status:
  Completed|AlreadyFits|SplitRecommended|Failed|Canceled, output?, bytes?, message?}`. RandomVideo never edits
  VideoCompressor; it only runs that exe.
- `src/randomvideo.mjs`: `isVideo`, `findVideos`, `pickVideo(videos, played, random, avoid)` (shuffle-bag; never
  picks `avoid`, returns `video: null` when only avoided ones remain), history files, `openCommand`,
  `openWithDefaultApp`.
- `src/cli.mjs`: `parseArgs`, `run(argv, { config, history, open, log, error })` returning the exit code.

## Invariants

- No npm dependencies. Node built-ins only. Don't copy or commit FFmpeg; find it.
- On Windows, files open through `rundll32.exe shell32.dll,ShellExec_RunDLL <path>` with no shell. Do not switch to
  `cmd /c start` or `explorer.exe` (shell expansion, comma parsing).
- A pick never repeats a video until every playable video has played; a new round never starts with the last one.
- A random pick for a window session never repeats a video that session has shown, unless it is a favorite.
  Going back to watched videos must always work (the user, 2026-12-22): Previous, Next-through-history and the
  library lists use select, which the session never blocks.
- `--list` and `--dry-run` never open a player or change the history.
- Sharing never writes the original video: every export is a new `.mp4` (H.264 + AAC) in the exports folder
  (`exportForDiscord` refuses an output equal to the source or not .mp4; AlreadyFits is probed and must pass
  `isDiscordReady` (H.264 8-bit 4:2:0 + AAC or no audio), then non-.mp4 is remuxed, `-n`; a cached export is reused only after
  a probe (FFmpeg required) shows an .mp4 that passes `isDiscordReady`; server `share.probe` is injectable).
- The server binds 127.0.0.1 only, rejects other Host headers, and every POST needs `X-RandomVideo: 1` and JSON.
  Path-taking routes accept only library paths; `/media/` and `/convert/` serve only issued ids.
- History- and config-changing routes run one at a time (`exclusive`).
- Picks never wait for a scan. A rescan never empties the pool.
- A launch never reuses a server running different code.

## Commands

```text
node --test                       required check (the conversion test needs FFmpeg; it skips without it)
node src/cli.mjs --list           smoke test (opens nothing; scans the whole computer if there is no saved list)
node src/server.mjs --no-window   serve without opening a window (port in .local/ui.json)
```

Tests must never call `openWithDefaultApp`, or call `run`/`createApp` without a fake `open` (and `pickFolder`,
`reveal`, and for share routes a fake `share.copy`: the real one replaces the user's clipboard) and temp `config`/`history`/`unplayable`: that opens a player or dialog on the user's screen or changes
their real settings and history. Real-browser checks are headless Edge driven over the DevTools protocol
(`--headless=new --remote-debugging-port=N --user-data-dir=<temp> --autoplay-policy=no-user-gesture-required`)
against `createApp` with temp paths; keep those harnesses in the session scratchpad.

Measured 2026-12-22 on the user's PC: the scan finds 878 videos in ~68k folders; 836 play direct, 37 convert (mostly
iPhone HEVC; 4K converts at 1.9x real time with h264_amf), 5 are damaged. All of AVI/MPEG-4, WMV, MPEG-2, FLV and
HEVC+AC-3 played and seeked in the real page.

## Completion checks

1. `node --test` passes.
2. `node src/cli.mjs --list` finds videos.
3. The changed-path list stays inside `RandomVideo/` (plus the root index files when registering).

## Files not to commit

`.local/` (video list, history, browser profile, PairRelay state) and `config.json` (the user's own paths) are
gitignored. Never commit FFmpeg binaries.
