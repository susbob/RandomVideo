// The video index: every video under the chosen roots (all local drives, or chosen folders), found by a background
// scan and saved to .local/library.json, so picks are instant even when the whole computer is searched.
import { readdir, readFile, writeFile, mkdir, stat, open as openFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { isVideo } from './randomvideo.mjs';

// Folders never worth searching: the OS, recycle bins, program data and caches, package and git folders.
// Matched by name at any depth (case-insensitive). Folders whose names start with '.' are skipped too.
export const SKIP_FOLDERS = new Set([
  '$recycle.bin', 'system volume information', 'windows', '$windows.~bt', '$windows.~ws', '$winreagent',
  'windowsapps', 'recovery', 'config.msi', 'msocache', 'perflogs', 'programdata', 'appdata', 'node_modules',
]);

// Where games and programs are installed. Their videos are cutscenes, trailers and menu loops (measured on the
// user's PC: ~1,300 of them, mostly small), so they are skipped unless includeApps is on.
export const APP_FOLDERS = new Set(['program files', 'program files (x86)', 'steamapps', 'xboxgames']);

// .ts and .mts are also TypeScript files (thousands on a developer's PC). A real MPEG transport stream starts with
// the sync byte 0x47 every 188 bytes (or 192 for .m2ts-style packets); anything else isn't a video.
const TRANSPORT = new Set(['.ts', '.mts', '.m2ts']);
export async function isTransportStream(file) {
  let handle;
  try {
    handle = await openFile(file, 'r');
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(400), 0, 400, 0);
    if (bytesRead < 400) return false;
    return (buffer[0] === 0x47 && buffer[188] === 0x47 && buffer[376] === 0x47)
      || (buffer[4] === 0x47 && buffer[196] === 0x47 && buffer[388] === 0x47);
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}

// Smaller files are skipped: menu loops, thumbnails, and empty or failed recordings.
export const MIN_VIDEO_BYTES = 1024 * 1024;

// The computer's local fixed drives, e.g. ['C:\\', 'D:\\'].
export function localDrives() {
  if (process.platform !== 'win32') return Promise.resolve(['/']);
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command',
      "(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3').DeviceID"], { windowsHide: true, timeout: 20000 },
    (err, stdout) => {
      const drives = String(stdout ?? '').split(/\r?\n/).map((d) => d.trim()).filter((d) => /^[A-Z]:$/i.test(d));
      if (!err && drives.length) return resolve(drives.map((d) => `${d.toUpperCase()}\\`));
      // Fallback: every drive letter that exists.
      resolve([...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((l) => `${l}:\\`).filter((d) => existsSync(d)));
    });
  });
}

const sameList = (a = [], b = []) => a.length === b.length && a.every((x, i) => x.toLowerCase() === String(b[i]).toLowerCase());

export function isExcluded(dir, exclude) {
  const lower = dir.toLowerCase();
  return exclude.some((ex) => {
    const e = path.resolve(ex).toLowerCase();
    return lower === e || lower.startsWith(e.endsWith(path.sep) ? e : e + path.sep);
  });
}

// Walk roots and collect videos. onFolder and onVideo report progress. Unreadable folders are skipped.
export async function scanRoots(roots, { exclude = [], recursive = true, includeApps = false, minBytes = MIN_VIDEO_BYTES, onFolder = () => {},
  onVideo = () => {}, concurrency = 24 } = {}) {
  // An excluded root, or one inside an excluded folder, isn't scanned at all.
  const queue = roots.map((r) => path.resolve(r)).filter((dir) => !isExcluded(dir, exclude)).map((dir) => ({ dir, depth: 0 }));
  const found = [];
  let active = 0;
  return new Promise((resolve) => {
    const pump = () => {
      if (!queue.length && !active) return resolve(found.sort());
      while (active < concurrency && queue.length) {
        const { dir, depth } = queue.shift();
        active++;
        visit(dir, depth).finally(() => { active--; pump(); });
      }
    };
    const visit = async (dir, depth) => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      onFolder(dir);
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          const name = entry.name.toLowerCase();
          if (recursive && depth < 64 && !name.startsWith('.') && !SKIP_FOLDERS.has(name)
            && (includeApps || !APP_FOLDERS.has(name)) && !isExcluded(full, exclude)) {
            queue.push({ dir: full, depth: depth + 1 });
          }
        } else if (entry.isFile() && isVideo(entry.name)) {
          try {
            if ((await stat(full)).size < minBytes) continue;
          } catch {
            continue;
          }
          if (TRANSPORT.has(path.extname(entry.name).toLowerCase()) && !(await isTransportStream(full))) continue;
          found.push(full);
          onVideo(full);
        }
      }
    };
    pump();
  });
}

export class VideoIndex {
  // file: where the index is saved. roots(): the roots to scan now. minBytes: see MIN_VIDEO_BYTES.
  constructor({ file, minBytes = MIN_VIDEO_BYTES } = {}) {
    this.file = file;
    this.minBytes = minBytes;
    this.saved = { roots: [], exclude: [], recursive: true, includeApps: false, videos: [], finishedAt: null };
    this.found = null;
    this.folders = 0;
    this.scanning = null;
    this.removed = new Set();
  }

  async load() {
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8'));
      if (Array.isArray(data.videos)) this.saved = { ...this.saved, ...data };
    } catch {}
    return this;
  }

  // Whether the saved index already covers these roots and exclusions.
  matches({ roots, exclude = [], recursive = true, includeApps = false }) {
    return sameList(this.saved.roots, roots) && sameList(this.saved.exclude, exclude)
      && this.saved.recursive === recursive && Boolean(this.saved.includeApps) === includeApps;
  }

  // The videos to pick from. While a scan runs: what it found so far, plus the last saved index if it was for the
  // same roots (so a rescan never empties the pool).
  videos() {
    const list = this.found ? [...new Set([...(this.carry ?? []), ...this.found])] : this.saved.videos;
    return this.removed.size ? list.filter((v) => !this.removed.has(v)) : list;
  }

  // A video that turned out to be gone. It leaves the pool now and the saved index at the next scan.
  remove(file) {
    this.removed.add(file);
  }

  status() {
    return {
      running: Boolean(this.scanning),
      found: this.found ? this.found.length : this.saved.videos.length,
      folders: this.folders,
      finishedAt: this.scanning ? null : this.saved.finishedAt,
    };
  }

  // Start a scan (or return the one running). Resolves when it finishes and the index is saved.
  scan({ roots, exclude = [], recursive = true, includeApps = false }) {
    const target = { roots, exclude, recursive, includeApps };
    const t = this.target;
    if (this.scanning && t && sameList(t.roots, roots) && sameList(t.exclude, exclude) && t.recursive === recursive
      && t.includeApps === includeApps) return this.scanning;
    this.target = target;
    this.carry = this.matches(target) ? this.saved.videos : [];
    this.found = [];
    this.folders = 0;
    const run = scanRoots(roots, {
      exclude, recursive, includeApps, minBytes: this.minBytes,
      onFolder: () => { if (this.target === target) this.folders++; },
      onVideo: (v) => { if (this.target === target) this.found.push(v); },
    }).then(async (videos) => {
      if (this.target !== target) return;
      this.saved = { roots, exclude, recursive, includeApps, videos, finishedAt: new Date().toISOString(), folders: this.folders };
      this.found = null;
      this.carry = null;
      this.removed.clear();
      this.scanning = null;
      if (this.file) {
        await mkdir(path.dirname(this.file), { recursive: true });
        await writeFile(this.file, JSON.stringify(this.saved) + '\n');
      }
    });
    this.scanning = run;
    return run;
  }
}
