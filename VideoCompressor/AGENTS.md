# Video Compressor Agent Guide

## Scope and purpose

This directory is a self-contained Windows WPF application that compresses video to fit Discord upload limits. It uses .NET 10, FFprobe analysis, two-pass FFmpeg H.264/AAC encoding, strict output-size planning, and post-encode validation.

Changes prompted with “Video Compressor,” “Discord compression,” “FFmpeg,” “FFprobe,” “WPF,” “encoding,” “queue,” or “media validation” belong here unless the user names another project.

Do not modify `../ColabTest/` while working on this project.

## Start here

Before editing, read `README.md` for product behavior, safety rules, build requirements, and known limitations. Run all commands from this directory unless a command explicitly says otherwise.

## Architecture

- `src/VideoCompressor.App/`: WPF UI, view models, selection, commands, and presentation.
- `src/VideoCompressor.Cli/`: headless single-file console entry point, argument parsing, JSON-line protocol, and cancellation.
- `src/VideoCompressor.Core/`: media models, Discord planning, queue state, validation rules, and interfaces.
- `src/VideoCompressor.Infrastructure/`: FFmpeg/FFprobe processes, parsing, command construction, settings, logging, and output validation.
- `tests/VideoCompressor.Core.Tests/`: deterministic unit tests that do not require FFmpeg.
- `tests/VideoCompressor.IntegrationTests/`: real synthetic-media encode, probe, decode, and size-limit regression test.
- `scripts/`: build, test, run, and FFmpeg discovery helpers.
- `tools/ffmpeg/`: local FFmpeg location; binaries are ignored and must not be committed.

Keep dependency direction clean: App and Cli may use Core and Infrastructure; Infrastructure may use Core; Core must remain independent of App, Cli, and Infrastructure. Cli must not depend on WPF/App.

## Product invariants

Preserve these unless the user explicitly requests a product change and the tests/documentation are updated with it:

- Never overwrite the input file or an existing finalized output.
- Do not publish a temporary MP4 until probing, stream checks, size checks, and decode validation pass.
- Final output must be strictly below the selected hard upload limit.
- Preserve explicit primary-video mapping and optional primary-audio mapping; do not copy attachments, cover art, subtitles, data, or secondary streams accidentally.
- Audio-only inputs must not reach `Completed`.
- Cancellation must stop active process trees and clean incomplete application-owned artifacts.
- Queue operations must preserve active jobs and must not delete source or completed output files.
- Keep input identity and output collision checks case-insensitive on Windows.
- Do not commit FFmpeg binaries, local SDKs, NuGet caches, build outputs, logs, or user settings.

## Commands

From `VideoCompressor/`:

```bat
build.cmd
test.cmd
run.cmd
```

Use `test.cmd` as the default full validation. It restores, builds Release, runs unit tests, and runs the FFmpeg integration test when a compatible local FFmpeg/FFprobe pair is available.

The solution also builds `src\VideoCompressor.Cli\bin\Release\net10.0-windows\VideoCompressor.Cli.exe`:

```bat
src\VideoCompressor.Cli\bin\Release\net10.0-windows\VideoCompressor.Cli.exe --input <file> --limit-mb <decimal> --output-dir <dir> [--ffmpeg <dir>]
```

Preserve its caller contract: stdout is flushed UTF-8 JSON objects, one per line, with `stage` events (`Analyzing|Planning|PassOne|PassTwo|Validating`), `progress` events (`percent`, overall 0–100, at most four per second), and exactly one final `done` event. `Completed` returns `output` and `bytes`; `AlreadyFits` returns null `output` and input `bytes`; `SplitRecommended|Failed|Canceled` return a user-facing `message`. Exit codes are 0 for Completed/AlreadyFits, 2 for SplitRecommended, 1 for Failed, 3 for Canceled, and 64 for bad arguments (usage on stderr). Keep stdin open while work runs; EOF and Ctrl+C cancel and clean application-owned artifacts through the existing pipeline. Logs belong in `%LOCALAPPDATA%\VideoCompressor\logs`, never stdout. See README.md for examples and limit parsing rules.

## Change-specific validation

- Planner, sizing, state, naming, or validation change: add/update focused Core tests and run `test.cmd`.
- FFmpeg/FFprobe command, parsing, or process change: add/update command/parser tests and run the integration test through `test.cmd`.
- Queue or view-model change: add/update queue/view-model tests and run `test.cmd`.
- CLI change: cover argument/protocol behavior in Core.Tests and exercise the real CLI in IntegrationTests; run `test.cmd`. Tests must redirect `LOCALAPPDATA` to their temporary profile, keep redirected stdin open until completion, and verify EOF cancellation cleans temporary outputs and pass logs.
- WPF-only visual change: build, run relevant tests, and manually exercise the affected UI when a desktop session is available.
- Documentation-only change: verify commands, paths, and stated behavior against the code; a full test run is optional when no executable behavior changed.

If a required tool or desktop session is unavailable, run every feasible automated check and state exactly what remains unverified.

## Completion criteria

A change is complete when:

1. it stays inside `VideoCompressor/` unless a root index/instruction update is intentionally required;
2. relevant tests cover behavior changes;
3. `test.cmd` passes, or any environmental limitation is explicitly reported;
4. safety invariants remain intact; and
5. documentation is updated when behavior, setup, commands, or limitations change.
