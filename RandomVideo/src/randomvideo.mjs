// Core of RandomVideo: find video files, pick one at random without repeats, open it.
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';

export const VIDEO_EXTENSIONS = new Set([
  '.mp4', '.mkv', '.avi', '.mov', '.wmv', '.webm', '.m4v', '.flv', '.mpg', '.mpeg', '.ts', '.m2ts', '.3gp',
]);

export function isVideo(file, extensions = VIDEO_EXTENSIONS) {
  return extensions.has(path.extname(file).toLowerCase());
}

// Every video under the given folders. Missing or unreadable folders are skipped, not fatal.
export async function findVideos(folders, { recursive = true, extensions = VIDEO_EXTENSIONS } = {}) {
  const found = new Set();
  async function walk(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (recursive && !entry.name.startsWith('.')) await walk(full);
      } else if (entry.isFile() && isVideo(entry.name, extensions)) {
        found.add(path.resolve(full));
      }
    }
  }
  for (const folder of folders) await walk(path.resolve(folder));
  return [...found].sort();
}

// Shuffle-bag pick: choose among videos not yet played; once all are played, start a new round.
// Returns { video, played } where played is the updated history to save. Videos in `avoid` (the window's session
// has already shown them) are never picked; when only they are left in the round, a new round starts without them.
// video is null when nothing can be picked.
export function pickVideo(videos, played = [], random = Math.random, avoid = new Set()) {
  if (videos.length === 0) return { video: null, played };
  const seen = new Set(played);
  const allowed = avoid.size ? videos.filter((v) => !avoid.has(v)) : videos;
  if (allowed.length === 0) return { video: null, played };
  let pool = allowed.filter((v) => !seen.has(v));
  let history = played.filter((v) => videos.includes(v));
  if (pool.length === 0) {
    // New round; avoid playing the last video twice in a row when there is a choice.
    const last = history.at(-1);
    pool = allowed.length > 1 ? allowed.filter((v) => v !== last) : allowed;
    history = [];
  }
  const video = pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
  return { video, played: [...history, video] };
}

export async function loadHistory(file) {
  try {
    const data = JSON.parse(await readFile(file, 'utf8'));
    return Array.isArray(data.played) ? data.played.filter((v) => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export async function saveHistory(file, played) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ played }, null, 2) + '\n');
}

// The command that opens a file in its default app. On Windows this is ShellExecute through rundll32,
// which takes the path as-is: no cmd.exe, so names with &, %, ^ or commas are safe.
export function openCommand(file, platform = process.platform) {
  if (platform === 'win32') return ['rundll32.exe', ['shell32.dll,ShellExec_RunDLL', file]];
  if (platform === 'darwin') return ['open', [file]];
  return ['xdg-open', [file]];
}

export function openWithDefaultApp(file, platform = process.platform) {
  const [cmd, args] = openCommand(file, platform);
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
  child.unref();
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
}
