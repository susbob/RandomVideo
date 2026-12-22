# Video Compressor — Fit to Discord

Video Compressor is a Windows WPF application that fits real video under a selected Discord upload limit. It inspects sources with FFprobe, creates a bitrate/resolution plan before encoding, performs two-pass H.264 encoding, and does not publish the temporary MP4 until video validation and a decode smoke test succeed.

## Discord targets

- Discord Free: 10 MB
- Discord Nitro Basic: 50 MB
- Discord Nitro: 500 MB
- Custom: any positive decimal number of MB

The UI and planner use decimal megabytes: `1 MB = 1,000,000 bytes`. Encoding normally budgets only 94% of the selected limit. The single documented setting for this margin is `DiscordEncodingDefaults.TargetSafetyFactor`.

After a file is selected, the application displays the hard upload limit, effective target, compression category, output dimensions/frame rate, video and audio bitrates, estimated size, and an explanation. A compatible H.264/AAC MP4 already below the hard limit is shown as **Already Fits** and is left unchanged unless **Recompress files that already fit** is selected.

## Sizing and quality planning

For a source duration `d`, the planner calculates:

```text
hardLimitBytes       = floor(limitMb × 1,000,000)
effectiveTargetBytes = floor(hardLimitBytes × 0.94)
totalBudgetBps       = floor(effectiveTargetBytes × 8 / d)
overheadBps          = max(16,000, floor(totalBudgetBps × 0.02))
videoBps             = totalBudgetBps - selectedAacBps - overheadBps
```

AAC uses a 48/64/80/96/128 kbps stereo ladder based on total budget, with lower rates for mono. Sources without audio reserve zero audio bitrate.

`DiscordEncodingPlanner` evaluates aspect-correct, even-numbered dimensions from a 2160/1440/1080/720/480/360/240 short-edge ladder without upscaling. It uses a named 0.055 bits-per-pixel-per-frame H.264 threshold, reduces high-frame-rate sources to 30 fps when their budget cannot reasonably retain the higher rate, and assigns one of these categories:

- Already Fits
- Preserve Resolution
- Balanced Downscale
- Aggressive Downscale
- Split Recommended

If even the lowest allowed candidate cannot reach the quality threshold, the plan estimates a segment count and duration instead of launching a misleading encode. Automatic splitting is not implemented yet.

## Encoding and stream safety

Discord output is always:

```text
Container: MP4
Video: libx264 (H.264), two pass, medium preset, yuv420p
Audio: AAC when source audio exists
Fast start: enabled
```

For ordinary files, both passes explicitly map `-map 0:v:0`; the final pass then maps `-map 0:a:0?`. The video map always comes first. If FFprobe reports an attached picture before the primary moving stream, the planner maps the corresponding later video type index (for example `0:v:1`) instead. Subtitles, attachments, data, cover art, and secondary audio/video streams are not copied.

The first pass writes to the platform null device (`NUL` on Windows), uses `-an`, and creates a unique pass-log prefix. The second pass writes a temporary MP4. Every process is launched directly with `ProcessStartInfo.ArgumentList`; no shell command string is constructed. Pass logs are deleted after success, failure, or cancellation.

If the first completed MP4 exceeds the 94% effective target, one retry reduces the video bitrate using the actual size ratio and an additional 0.97 factor. The final file must be strictly below the selected hard upload limit.

## Mandatory validation

Before the temporary output is renamed, validation requires:

- a nonempty file readable by FFprobe;
- a non-attached video stream with positive dimensions;
- duration close to the source;
- actual video frames/packets when FFprobe can report them;
- AAC audio when the selected input audio existed;
- H.264 video in an MP4-compatible container;
- the planned dimensions and a size below the hard limit;
- a successful FFmpeg decode of the first video frame.

An audio-only file can never reach `Completed`. Its temporary file is deleted and the job enters `Failed`. The encode state flow is `Analyzing → Planning → PassOne → PassTwo → Validating → Completed`; a retry loops from validation back to pass one once.

Technical logs include argument lists, stream mappings, recent FFmpeg diagnostics, the validation result, FFprobe JSON, and decode-smoke-test status. Logs are written under `%LOCALAPPDATA%\VideoCompressor\logs`.

## Queue management and recovery

The queue uses stable job IDs and updates each job object in place, so selection remains intact when progress reaches 100% or a status becomes terminal. The grid uses full-row, keyboard-capable multi-selection. **Remove Selected** and the Delete key remove selected Pending, Completed, Failed, Canceled, Skipped, and Already Fits entries. An active analyzing/encoding/validating job is retained and must be canceled first. If active and removable rows are selected together, only the removable rows are removed.

Removing or clearing a queue entry never deletes its source or a successfully finalized output. **Clear Finished** removes only terminal entries; **Clear Queue** removes every non-active entry. Failed, canceled, and applicable skipped jobs can be retried after their progress, messages, paths, validation, and execution-attempt state are reset. **Open Output** selects a completed file in Windows Explorer and reports a friendly error if it was moved.

Input paths are normalized and compared case-insensitively, so the same full path cannot be queued twice while different files with the same name remain valid. Output naming is collision-safe (`video-discord.mp4`, `video-discord-2.mp4`, and so on), is checked again at finalization, and never overwrites the input. Each job independently rechecks input readability and output writability; a missing source or unavailable destination fails that job without stopping later jobs.

Cancellation stops the active FFprobe/FFmpeg process tree and removes incomplete MP4 and two-pass artifacts. FFmpeg also has a ten-minute inactivity watchdog based on both progress and diagnostic output, rather than a short total timeout. On startup, the selected output folder is scanned for application-owned temporary names older than 24 hours; unrelated files and finalized outputs are never touched.

## Requirements and FFmpeg discovery

- Windows 10 or later
- .NET 10 SDK (the repository pins 10.0.302)
- Matching `ffmpeg.exe` and `ffprobe.exe` with `libx264` and AAC support

The locator checks `tools\ffmpeg`, the application directory, PATH, and the custom folder selected in the UI. Binaries are not intended to be committed. To copy a matching PATH installation:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\Copy-FFmpegFromPath.ps1
```

## Build, test, and run

From the repository root:

```bat
build.cmd
test.cmd
run.cmd
```

Direct commands using the repository-local SDK are:

```powershell
.\.dotnet\dotnet.exe restore VideoCompressor.sln --configfile NuGet.Config
.\.dotnet\dotnet.exe build VideoCompressor.sln -c Release
.\.dotnet\dotnet.exe test VideoCompressor.sln -c Release
.\.dotnet\dotnet.exe run --project src\VideoCompressor.App\VideoCompressor.App.csproj -c Release
```

The unit suite does not require FFmpeg. The integration suite creates a deterministic moving test pattern plus sine-wave audio, runs the complete queue/pipeline, probes and decodes the result, checks the hard size limit, and cleans all media and pass logs. It dynamically skips with a stated reason only if an FFmpeg/FFprobe pair cannot be found.

## Headless CLI

`build.cmd` and `test.cmd` also build the console executable at
`src\VideoCompressor.Cli\bin\Release\net10.0-windows\VideoCompressor.Cli.exe`.
It uses the same planner, queue, two-pass encoder, retry, and output validation as the WPF application.

```bat
src\VideoCompressor.Cli\bin\Release\net10.0-windows\VideoCompressor.Cli.exe --input "C:\Videos\clip.mp4" --limit-mb 10 --output-dir "C:\Videos\Discord" --ffmpeg "C:\Tools\ffmpeg"
```

`--input`, `--limit-mb`, and `--output-dir` are required. `--ffmpeg` is optional and adds a folder containing both `ffmpeg.exe` and `ffprobe.exe` to the usual discovery locations. Limits use decimal MB, a dot as the decimal separator, and the planner's supported range of 0.000001 through 10000 MB. Unknown, duplicate, missing, or malformed arguments exit with code 64 and usage on stderr.

Stdout contains only UTF-8 JSON, one object per line, flushed immediately. Stage names are `Analyzing`, `Planning`, `PassOne`, `PassTwo`, and `Validating`; a size-correction retry can repeat encoding stages. Progress is an overall percentage across both passes and validation, clamped to 0–100 and emitted at most four times per second. One final `done` object ends the stream:

```json
{"event":"stage","stage":"Analyzing"}
{"event":"progress","percent":42.5}
{"event":"done","status":"Completed","output":"C:\\Videos\\Discord\\clip-discord.mp4","bytes":9300000}
```

| Final status | Final properties besides `event` and `status` | Exit code |
| --- | --- | --- |
| `Completed` | `output`: finalized path, `bytes`: output size | 0 |
| `AlreadyFits` | `output`: null, `bytes`: input size | 0 |
| `SplitRecommended` | `message`: user-facing explanation | 2 |
| `Failed` | `message`: user-facing explanation | 1 |
| `Canceled` | `message`: user-facing explanation | 3 |

A compatible H.264/AAC MP4 strictly below the limit returns `AlreadyFits` without writing an output. Otherwise the output directory is created as needed and the validated result uses collision-safe `clip-discord.mp4`, `clip-discord-2.mp4`, etc. Existing files and inputs are preserved.

Parent applications must keep the child's stdin open while work runs. Closing stdin (EOF) or pressing Ctrl+C requests cancellation, stops active FFprobe/FFmpeg process trees, and removes incomplete media and pass logs before the `Canceled` result. No commands are read from stdin. Technical logs go to `%LOCALAPPDATA%\VideoCompressor\logs`, never stdout; the CLI honors the `LOCALAPPDATA` environment variable, allowing callers and tests to isolate the log directory. The CLI integration test exercises a real encode, AlreadyFits, collision safety, split recommendations, and stdin cancellation.

## Architecture

- `VideoCompressor.Core`: media/stream models, Discord planner, job state machine, queue, validation rules, and interfaces.
- `VideoCompressor.Infrastructure`: FFprobe parsing, FFmpeg command construction, two-pass runner, retry, decode validation, executable discovery, settings, and logging.
- `VideoCompressor.App`: WPF Fit-to-Discord workflow and plan presentation.
- `VideoCompressor.Cli`: headless single-file compression with JSON-line events and stdin/Ctrl+C cancellation.
- `VideoCompressor.Core.Tests`: deterministic planner, parser, command, validation, and state tests without FFmpeg.
- `VideoCompressor.IntegrationTests`: synthetic real encode regression test.

## Remaining limitations

- Jobs run sequentially; folder scanning is nonrecursive.
- Splitting is recommended and estimated but not automatically encoded.
- The first moving video and first audio streams are selected; there is no manual stream picker.
- Encoding currently uses software `libx264` only; hardware encoding and AV1 are outside this repair.
- Stale-artifact startup cleanup is limited to the configured output folder and application-specific names; it does not search every previously used folder.
- The application does not download FFmpeg or manage its licensing. Review the license of the exact FFmpeg build you distribute.
