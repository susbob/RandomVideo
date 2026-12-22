#!/usr/bin/env node
// RandomVideo command line: play a random video from your folders in your default video player.
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { pickVideo } from './randomvideo.mjs';
import { defaultPaths, loadLibrary, playRandom, resetHistory, UserError } from './app.mjs';

const HELP = `Usage: node src/cli.mjs [options] [folder ...]

Plays a random video from the given folders (default: config.json, else your Videos folder).
Each video plays once before any repeats. For the window with buttons, run RandomVideo.cmd.

Options:
  --list          Print how many videos were found and which one would play; open nothing.
  --dry-run       Pick a video and print it, but don't open it or record it as played.
  --no-recurse    Don't look inside subfolders.
  --reset         Forget which videos have played.
  -h, --help      Show this help.`;

export function parseArgs(argv) {
  const opts = { folders: [], list: false, dryRun: false, recursive: undefined, reset: false, help: false };
  for (const arg of argv) {
    if (arg === '--list') opts.list = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--no-recurse') opts.recursive = false;
    else if (arg === '--reset') opts.reset = true;
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg.startsWith('-')) throw new Error(`Unknown option: ${arg}`);
    else opts.folders.push(arg);
  }
  return opts;
}

// Runs the app. Paths, the opener and the output are injectable so tests use temp files and never open a player.
// Returns the exit code.
export async function run(argv, { log = console.log, error = console.error, ...given } = {}) {
  const paths = { ...defaultPaths(), ...given };
  const opts = parseArgs(argv);
  if (opts.help) {
    log(HELP);
    return 0;
  }
  const options = { folders: opts.folders, recursive: opts.recursive };

  // --list and --dry-run never write the history; with --reset they show the pick a fresh round would make.
  if (opts.list || opts.dryRun) {
    const library = await loadLibrary(paths, options);
    if (library.videos.length === 0) {
      error(`No videos found in: ${library.folders.join(', ')}`);
      return 1;
    }
    const { video } = pickVideo(library.videos, opts.reset ? [] : library.played);
    if (opts.list) log(`${library.videos.length} videos in ${library.folders.join(', ')}`);
    log(`Would play: ${video}`);
    return 0;
  }

  if (opts.reset) {
    await resetHistory(paths);
    log('Play history cleared.');
  }
  try {
    const { video } = await playRandom(paths, options);
    log(`Playing: ${video.path}`);
    return 0;
  } catch (err) {
    if (!(err instanceof UserError)) throw err;
    error(err.message);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err) => {
      console.error(err.message);
      process.exitCode = 1;
    },
  );
}
