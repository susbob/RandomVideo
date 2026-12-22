#!/usr/bin/env node
// RandomVideo window: a small local web server for the player in src/ui/, opened as an Edge (or Chrome) app window.
// It listens on 127.0.0.1 only and quits by itself once no window has been open for a short while.
import http from 'node:http';
import { readFile, writeFile, rm, mkdir, stat, open as openFd } from 'node:fs/promises';
import { existsSync, createReadStream, readdirSync, readFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { randomBytes, createHash } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  PROJECT_DIR, defaultPaths, getState, nextVideo, playFile, openExternal, markUnplayable, clearUnplayable, setFavorite,
  resetHistory, saveConfig, saveSettings, saveScope, saveExclude, scanTarget, loadConfig, loadLibrary, UserError,
} from './app.mjs';
import { probe, playMode, detectEncoder, streamConversion, findFfmpeg } from './convert.mjs';
import { VideoIndex, localDrives } from './scan.mjs';
import { openWithDefaultApp } from './randomvideo.mjs';
import { SHARE_LIMITS, exportDir, findCompressor, runCompressor, copyFileToClipboard, ExportCache, exportForDiscord } from './share.mjs';

const UI_DIR = path.join(PROJECT_DIR, 'src', 'ui');
const INSTANCE_FILE = path.join(PROJECT_DIR, '.local', 'ui.json');
const LOG_FILE = path.join(PROJECT_DIR, '.local', 'ui.log');
const APP_ID = 'RandomVideo';

// A fingerprint of the server code. A launch that finds a running server with a different one (started before the
// code changed) replaces it instead of reusing it: an old server can't answer a newer page.
export const CODE_VERSION = (() => {
  const dir = path.join(PROJECT_DIR, 'src');
  const hash = createHash('sha1');
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.mjs')).sort()) {
    hash.update(name).update(readFileSync(path.join(dir, name)));
  }
  return hash.digest('hex').slice(0, 12);
})();

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};

const MEDIA_TYPES = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.wmv': 'video/x-ms-wmv', '.flv': 'video/x-flv',
  '.mpg': 'video/mpeg', '.mpeg': 'video/mpeg', '.ts': 'video/mp2t', '.m2ts': 'video/mp2t', '.3gp': 'video/3gpp',
};

// Parse a single-range "bytes=a-b" header against a file size. Returns [start, end] (inclusive), null for no or
// an unsupported Range (send the whole file), or 'invalid' when the range can't be satisfied.
export function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? '').trim());
  if (!match || (match[1] === '' && match[2] === '')) return null;
  let start;
  let end;
  if (match[1] === '') {
    start = Math.max(0, size - Number(match[2]));
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  return start > end || start >= size ? 'invalid' : [start, end];
}

// Stream a video with Range support, which the player needs for seeking.
async function sendMedia(req, res, file) {
  let info;
  try {
    info = await stat(file);
  } catch {
    return send(res, 404, { error: 'That video is gone' });
  }
  const type = MEDIA_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  const range = parseRange(req.headers.range, info.size);
  if (range === 'invalid') {
    res.writeHead(416, { ...headers, 'Content-Range': `bytes */${info.size}` });
    return res.end();
  }
  const [start, end] = range ?? [0, info.size - 1];
  res.writeHead(range ? 206 : 200, {
    ...headers,
    'Content-Length': info.size === 0 ? 0 : end - start + 1,
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${info.size}` } : {}),
  });
  if (req.method === 'HEAD' || info.size === 0) return res.end();
  // The player drops connections whenever it seeks; that isn't an error.
  await pipeline(createReadStream(file, { start, end }), res).catch(() => {});
}

// Native "choose a folder" dialog. Resolves to the chosen path, or null when cancelled.
export function pickFolderWindows() {
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }',
    '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
    "$d.Description = 'Choose a folder with videos'",
    '$d.ShowNewFolderButton = $false',
    "if ($d.ShowDialog($owner) -eq 'OK') { $d.SelectedPath }",
  ].join('; ');
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { windowsHide: true },
      (err, stdout) => (err ? reject(err) : resolve(stdout.trim() || null)));
  });
}

// Open Explorer with the file selected. A Windows path can't contain ", so quoting it is safe.
export function revealWindows(file) {
  const child = spawn('explorer.exe', [`/select,"${file}"`], {
    detached: true, stdio: 'ignore', windowsVerbatimArguments: true,
  });
  child.on('error', () => {});
  child.unref();
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new UserError('Request too large', 413);
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new UserError('Request body is not valid JSON');
  }
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'",
  });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

// The HTTP app. Everything with side effects is injectable for tests.
export function createApp({
  paths = defaultPaths(),
  pickFolder = pickFolderWindows,
  reveal = revealWindows,
  onActivity = () => {},
  onShutdown = () => {},
  uiDir = UI_DIR,
  drives = localDrives,
  probeFile = (file) => probe(paths.tools, file),
  convert = streamConversion,
  encoder = () => detectEncoder(paths.tools),
  indexMaxAgeHours = 1,
  share = {},
} = {}) {
  const tools = paths.tools ?? null;
  let encoderChoice;
  const probes = new Map();
  const probeCached = async (file) => {
    if (!probes.has(file)) probes.set(file, probeFile(file));
    return probes.get(file);
  };

  // Keep the index scanning what config.json asks for. A scan runs in the background; picks never wait for it.
  const refreshIndex = async (force = false) => {
    if (!paths.index) return;
    const target = await scanTarget(await loadConfig(paths.config), drives);
    const age = Date.now() - Date.parse(paths.index.saved.finishedAt ?? 0);
    if (force || !paths.index.matches(target) || !(age < indexMaxAgeHours * 3600_000)) {
      paths.index.scan(target).catch((err) => console.error(`Scan failed: ${err.message}`));
    }
  };

  // The player reaches a video through /media/<id>/<name> (the file as-is, seekable) or /convert/<id>/<name>
  // (converted live by FFmpeg). Ids are random and handed out only by next/select, so no other page can guess a
  // URL for the user's files.
  const mediaIds = new Map();
  const mediaFiles = new Map();
  const GONE = Symbol('gone');
  const INVALID = Symbol('invalid');
  // Add the URLs and the play mode to a picked video, or throw GONE / INVALID.
  const prepare = async (result) => {
    const file = result.video.path;
    if (!existsSync(file)) {
      paths.index?.remove(file);
      throw GONE;
    }
    const info = tools ? await probeCached(file) : null;
    const mode = tools ? playMode(info, file) : 'direct';
    if (mode === 'invalid') throw INVALID;
    if (!mediaIds.has(file)) {
      const id = randomBytes(12).toString('hex');
      mediaIds.set(file, id);
      mediaFiles.set(id, file);
    }
    const tail = `${mediaIds.get(file)}/${encodeURIComponent(result.video.name)}`;
    return {
      ...result,
      video: {
        ...result.video,
        url: mode === 'direct' ? `/media/${tail}` : `/convert/${tail}`,
        convertUrl: tools ? `/convert/${tail}` : null,
        mode,
        duration: info?.duration ?? null,
      },
    };
  };

  // What each open window has shown since it opened (its session id, made by the page, to the videos). Random picks
  // for that window skip them unless they are favorites. Kept in memory only: a new window starts a new session.
  const sessions = new Map();
  const MAX_SESSIONS = 50;
  const sessionOf = (id) => {
    if (typeof id !== 'string' || !/^[\w-]{8,64}$/.test(id)) return null;
    let shown = sessions.get(id);
    if (!shown) {
      shown = new Set();
      sessions.set(id, shown);
      if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
    }
    return shown;
  };

  // The next random video that exists and has a picture. Damaged ones (ffprobe finds nothing to play) are marked
  // can't-play and skipped here, so the window never has to try them.
  const next = async (sessionId) => {
    const shown = sessionOf(sessionId);
    for (let tries = 0; tries < 25; tries++) {
      const result = await nextVideo(paths, Math.random, { avoid: shown ?? [] });
      try {
        const prepared = await prepare(result);
        shown?.add(result.video.path);
        return prepared;
      } catch (err) {
        if (err === INVALID) await markUnplayable(paths, result.video.path);
        else if (err !== GONE) throw err;
      }
    }
    throw new UserError("Couldn't find a video that plays. Try 'Rescan' in the library.", 404);
  };
  const select = async (file, sessionId) => {
    const result = await playFile(paths, file, { external: false });
    try {
      const prepared = await prepare(result);
      sessionOf(sessionId)?.add(result.video.path);
      return prepared;
    } catch (err) {
      if (err === GONE) throw new UserError('That video is not on this computer any more', 404);
      if (err === INVALID) {
        await markUnplayable(paths, result.video.path);
        throw new UserError(`Can't play ${result.video.name}: the file is damaged or empty`, 422);
      }
      throw err;
    }
  };

  // Share to Discord: jobs run one at a time, in the background; the page polls GET /api/share for progress.
  const shareTools = {
    compressor: (config) => findCompressor(config),
    run: runCompressor,
    copy: copyFileToClipboard,
    ...share,
  };
  const exportCache = new ExportCache(paths.exports ?? path.join(PROJECT_DIR, '.local', 'exports.json'));
  const shareJobs = new Map();
  let shareQueue = Promise.resolve();
  let shareId = 0;
  const shareView = ({ controller, ...job }) => job;
  const runShare = async (job, compressor, config) => {
    if (job.state !== 'queued') return;
    job.state = 'running';
    job.stage = 'Analyzing';
    // A long encode keeps the app alive even if the window is closed meanwhile.
    const alive = setInterval(onActivity, 5000);
    try {
      const result = await exportForDiscord({
        source: job.path, limitMb: job.limitMb, outputDir: exportDir(config), cache: exportCache, compressor,
        ffmpegDir: tools ? path.dirname(tools.ffmpeg) : null, run: shareTools.run, signal: job.controller.signal,
        range: job.range, tools, audio: job.audio, ...(shareTools.cut && { cut: shareTools.cut }),
        ...(shareTools.probe && { probeFile: shareTools.probe }),
        onEvent: (event) => {
          if (event.event === 'stage' && typeof event.stage === 'string') job.stage = event.stage;
          if (event.event === 'progress' && Number.isFinite(event.percent)) job.percent = Math.max(0, Math.min(100, event.percent));
        },
      });
      if (result.status === 'Completed') {
        Object.assign(job, { state: 'done', output: result.output, bytes: result.bytes, reused: result.reused, percent: 100,
          ...(result.method && { method: result.method, starts: result.starts }) });
        try {
          await shareTools.copy(result.output);
          job.copied = true;
        } catch {
          job.message = "Couldn't put it on the clipboard. Use Show in folder and drag it into Discord.";
        }
      } else if (result.status === 'Canceled' || job.controller.signal.aborted) {
        job.state = 'canceled';
      } else {
        job.state = 'failed';
        job.message = result.status === 'SplitRecommended'
          ? `${result.message || 'It is too long to fit with watchable quality.'} Try a bigger size.`
          : result.message || 'The export failed.';
      }
    } catch (err) {
      job.state = 'failed';
      job.message = err.message || 'The export failed.';
    } finally {
      clearInterval(alive);
    }
  };
  const shareJob = (id) => {
    const job = shareJobs.get(Number(id));
    if (!job) throw new UserError('That export is gone', 404);
    return job;
  };
  const startShare = async (body) => {
    const { videos } = await loadLibrary(paths);
    const file = typeof body.path === 'string' ? path.resolve(body.path) : '';
    if (!videos.includes(file)) throw new UserError('That video is not in your folders any more');
    // limitMb 0: Original, a part cut at full quality and not compressed to a size (Video Compressor isn't used).
    const limitMb = Number(body.limitMb);
    const original = limitMb === 0;
    if (!SHARE_LIMITS.includes(limitMb) && !original) {
      throw new UserError(`limitMb must be one of ${SHARE_LIMITS.join(', ')}, or 0 (original) for a part`);
    }
    if (original && body.start === undefined && body.end === undefined) {
      throw new UserError('Original quality is for a part of a video: choose a part first.');
    }
    const config = await loadConfig(paths.config);
    const compressor = original ? null : shareTools.compressor(config);
    if (!compressor && !original) {
      throw new UserError("Video Compressor's command line isn't built yet: run build.cmd in the VideoCompressor folder.", 503);
    }
    // A part of the video: { start, end } in seconds, at least 1 s long, inside the video. Cutting needs FFmpeg.
    let range = null;
    let audio = true;
    if (body.start !== undefined || body.end !== undefined) {
      const start = Number(body.start);
      const end = Number(body.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end - start < 1) {
        throw new UserError('Choose a part at least 1 second long: its start must come before its end.');
      }
      if (!tools) throw new UserError('Sharing a part of a video needs FFmpeg, which was not found.', 503);
      const info = await probeCached(file);
      if (info?.duration && end > info.duration + 0.5) throw new UserError('That part ends after the video does.');
      range = { start: Math.round(start * 1000) / 1000, end: Math.round(Math.min(end, info?.duration ?? end) * 1000) / 1000 };
      audio = info ? Boolean(info.audio) : true;
    }
    const sameRange = (j) => (j.range === null && range === null) || (j.range && range && j.range.start === range.start && j.range.end === range.end);
    const same = [...shareJobs.values()].find((j) => j.path === file && j.limitMb === limitMb && sameRange(j) &&
      ['queued', 'running'].includes(j.state));
    if (same) return { job: shareView(same) };
    const job = {
      id: ++shareId, path: file, name: path.basename(file), limitMb, range, audio, state: 'queued', stage: null, percent: 0,
      output: null, bytes: null, reused: false, copied: false, message: null, controller: new AbortController(),
    };
    shareJobs.set(job.id, job);
    for (const old of shareJobs.values()) {
      if (shareJobs.size <= 20) break;
      if (!['queued', 'running'].includes(old.state)) shareJobs.delete(old.id);
    }
    shareQueue = shareQueue.then(() => runShare(job, compressor, config)).catch(() => {});
    return { job: shareView(job) };
  };

  // Requests that read and then write the history or config run one at a time, so two windows playing at
  // once can't pick the same video or overwrite each other's history.
  let queue = Promise.resolve();
  const exclusive = (fn) => (body) => {
    const result = queue.then(() => fn(body));
    queue = result.catch(() => {});
    return result;
  };

  const routes = {
    'GET /api/health': () => ({ app: APP_ID, pid: process.pid, version: CODE_VERSION }),
    'POST /api/shutdown': () => {
      setTimeout(onShutdown, 50);
      return { ok: true };
    },
    'GET /api/state': () => getState(paths),
    'POST /api/next': exclusive((body) => next(body.session)),
    'POST /api/select': exclusive((body) => select(body.path, body.session)),
    'POST /api/favorite': exclusive(async (body) => ({ state: await setFavorite(paths, body.path, body.favorite) })),
    'POST /api/scope': exclusive(async (body) => {
      await saveScope(paths.config, { scope: body.scope });
      await refreshIndex(true);
      return { state: await getState(paths) };
    }),
    'POST /api/exclude': exclusive(async (body) => {
      await saveExclude(paths.config, { exclude: body.exclude });
      await refreshIndex(true);
      return { state: await getState(paths) };
    }),
    'POST /api/rescan': exclusive(async () => {
      await refreshIndex(true);
      return { state: await getState(paths) };
    }),
    'POST /api/open-external': async (body) => {
      await openExternal(paths, body.path);
      return { ok: true };
    },
    'POST /api/unplayable': exclusive(async (body) => {
      return { state: await markUnplayable(paths, body.path) };
    }),
    'POST /api/unplayable/clear': exclusive(async () => ({ state: await clearUnplayable(paths) })),
    'POST /api/settings': exclusive(async (body) => {
      await saveSettings(paths.config, { auto: body.auto, includeApps: body.includeApps });
      if (body.includeApps !== undefined) await refreshIndex(true);
      return { state: await getState(paths) };
    }),
    'POST /api/reset': exclusive(async () => {
      await resetHistory(paths);
      return { state: await getState(paths) };
    }),
    'POST /api/folders': exclusive(async (body) => {
      await saveConfig(paths.config, { folders: body.folders, recursive: body.recursive });
      await refreshIndex(true);
      return { state: await getState(paths) };
    }),
    'POST /api/pick-folder': async () => ({ path: await pickFolder() }),
    'POST /api/reveal': async (body) => {
      const { videos } = await loadLibrary(paths);
      const file = typeof body.path === 'string' ? path.resolve(body.path) : '';
      if (!videos.includes(file)) throw new UserError('That video is not in your folders any more');
      reveal(file);
      return { ok: true };
    },
    'POST /api/heartbeat': () => ({ ok: true }),
    'GET /api/share': async () => {
      const config = await loadConfig(paths.config);
      // The exports made so far that are still there, newest first: the library lists them.
      const exports = (await exportCache.load()).filter((e) => existsSync(e.output)).slice(-30).reverse()
        .map((e) => ({ output: e.output, name: path.basename(e.output), source: path.basename(e.source), bytes: e.bytes,
          limitMb: e.limitMb, clip: Boolean(e.range), ...(e.method && { method: e.method }) }));
      return { available: Boolean(shareTools.compressor(config)), ffmpeg: Boolean(tools), exportDir: exportDir(config), limits: SHARE_LIMITS,
        jobs: [...shareJobs.values()].map(shareView), exports };
    },
    'POST /api/share': (body) => startShare(body),
    'POST /api/share/cancel': (body) => {
      const job = shareJob(body.id);
      if (job.state === 'queued') job.state = 'canceled';
      if (job.state === 'running') job.controller.abort();
      return { job: shareView(job) };
    },
    'POST /api/share/copy': async (body) => {
      const job = shareJob(body.id);
      if (job.state !== 'done' || !existsSync(job.output)) throw new UserError('That export is not on this computer any more', 404);
      await shareTools.copy(job.output);
      job.copied = true;
      job.message = null;
      return { job: shareView(job) };
    },
    // An export, by its path (only ones RandomVideo made): open it, put it on the clipboard, or show it in its folder.
    'POST /api/share/file': async (body) => {
      const file = typeof body.output === 'string' ? path.resolve(body.output) : '';
      if (!(await exportCache.load()).some((e) => e.output === file) || !existsSync(file)) {
        throw new UserError('That export is not on this computer any more', 404);
      }
      if (body.action === 'open') await paths.open(file);
      else if (body.action === 'copy') await shareTools.copy(file);
      else if (body.action === 'reveal') reveal(file);
      else throw new UserError("action must be 'open', 'copy' or 'reveal'");
      return { ok: true };
    },
    'POST /api/share/folder': async () => {
      const dir = exportDir(await loadConfig(paths.config));
      await mkdir(dir, { recursive: true });
      await paths.open(dir);
      return { ok: true };
    },
    'POST /api/share/reveal': (body) => {
      const job = shareJob(body.id);
      if (job.state !== 'done' || !existsSync(job.output)) throw new UserError('That export is not on this computer any more', 404);
      reveal(job.output);
      return { ok: true };
    },
  };

  const handle = async (req, res) => {
    try {
      // Only this machine, by the address the window uses: blocks DNS-rebinding pages.
      const port = req.socket.localPort;
      if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) {
        return send(res, 403, { error: 'Forbidden' });
      }
      const url = new URL(req.url, `http://${req.headers.host}`);
      onActivity();

      if (req.method === 'GET' && STATIC[url.pathname]) {
        const [file, type] = STATIC[url.pathname];
        return send(res, 200, await readFile(path.join(uiDir, file)), type);
      }
      const media = /^\/media\/([0-9a-f]{24})(?:\/[^/]*)?$/.exec(url.pathname);
      if (media && (req.method === 'GET' || req.method === 'HEAD')) {
        const file = mediaFiles.get(media[1]);
        return file ? sendMedia(req, res, file) : send(res, 404, { error: 'Not found' });
      }
      const converted = /^\/convert\/([0-9a-f]{24})(?:\/[^/]*)?$/.exec(url.pathname);
      if (converted && req.method === 'GET') {
        const file = mediaFiles.get(converted[1]);
        if (!file || !tools) return send(res, 404, { error: 'Not found' });
        const info = await probeCached(file);
        const start = Math.max(0, Math.min(Number(url.searchParams.get('start')) || 0, (info?.duration ?? Infinity) - 0.5));
        encoderChoice ??= encoder();
        return convert(tools, res, file, info, { start, encoder: await encoderChoice });
      }

      const route = routes[`${req.method} ${url.pathname}`];
      if (!route) return send(res, 404, { error: 'Not found' });
      if (req.method === 'POST') {
        // A custom header can't be sent cross-origin without a CORS preflight, which this server never allows.
        if (req.headers['x-randomvideo'] !== '1') return send(res, 403, { error: 'Forbidden' });
        if (!String(req.headers['content-type'] || '').startsWith('application/json')) {
          return send(res, 415, { error: 'Send JSON' });
        }
      }
      const body = req.method === 'POST' ? await readJson(req) : {};
      return send(res, 200, await route(body && typeof body === 'object' ? body : {}));
    } catch (err) {
      if (err instanceof UserError) return send(res, err.status, { error: err.message, ...(err.code && { code: err.code }) });
      console.error(err);
      return send(res, 500, { error: err.message || 'Something went wrong' });
    }
  };
  handle.refreshIndex = refreshIndex;
  return handle;
}

// Edge or Chrome in app mode gives a plain window with no tabs or address bar; else the default browser.
export function findAppBrowser(env = process.env) {
  const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
  const candidates = roots.flatMap((root) => [
    path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ]);
  return candidates.find((file) => existsSync(file)) ?? null;
}

// The window runs in its own browser profile (.local/browser), so it is a separate browser process whose flags
// apply even when Edge is already open: autoplay with sound, which auto mode needs, and no first-run pages.
export function windowArgs(url, profileDir = path.join(PROJECT_DIR, '.local', 'browser')) {
  return [
    `--app=${url}`,
    `--user-data-dir=${profileDir}`,
    '--window-size=1280,780',
    '--autoplay-policy=no-user-gesture-required',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=msEdgeSidebarV2,msHubApps,EdgeCollections',
  ];
}

export function openWindow(url) {
  const browser = process.platform === 'win32' ? findAppBrowser() : null;
  if (!browser) return openWithDefaultApp(url);
  const child = spawn(browser, windowArgs(url), { detached: true, stdio: 'ignore' });
  child.on('error', () => openWithDefaultApp(url).catch(() => {}));
  child.unref();
}

// The RandomVideo server already running on the port in `file` ({ url, pid, version }), or null. It asks
// /api/health, which doesn't scan the library, and checks the answer is ours (another program may have the port).
export async function findInstance(file = INSTANCE_FILE) {
  try {
    const { port } = JSON.parse(await readFile(file, 'utf8'));
    const url = `http://127.0.0.1:${port}/`;
    const res = await fetch(`${url}api/health`, { signal: AbortSignal.timeout(1500) });
    const health = res.ok ? await res.json() : null;
    return health?.app === APP_ID ? { url, pid: health.pid, version: health.version ?? null } : null;
  } catch {
    return null;
  }
}

// The URL of a running server with this code, or null.
export async function runningInstance(file = INSTANCE_FILE, version = CODE_VERSION) {
  const instance = await findInstance(file);
  return instance && instance.version === version ? instance.url : null;
}

// Ask an out-of-date server to quit; if it can't (servers from before /api/shutdown), end its process.
export async function stopInstance(instance, file = INSTANCE_FILE) {
  await fetch(`${instance.url}api/shutdown`, {
    method: 'POST', headers: { 'X-RandomVideo': '1', 'Content-Type': 'application/json' }, body: '{}',
    signal: AbortSignal.timeout(1500),
  }).catch(() => {});
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 150));
    if (!(await findInstance(file))) return;
  }
  try { process.kill(instance.pid); } catch {}
  await rm(file, { force: true });
}

// idleSeconds outlasts the ~1 minute timer throttling browsers apply to a minimized window's heartbeat.
async function serve({ window = true, idleSeconds = 180, startupSeconds = 90 } = {}) {
  let lastSeen = Date.now();
  let windowSeen = false;
  let stop;
  const paths = defaultPaths();
  paths.tools = findFfmpeg(await loadConfig(paths.config));
  paths.index = await new VideoIndex({ file: paths.library }).load();
  console.log(paths.tools ? `FFmpeg: ${paths.tools.ffmpeg}` : 'FFmpeg not found: only formats Edge plays will work');
  const app = createApp({
    paths,
    onActivity: () => {
      lastSeen = Date.now();
      windowSeen = true;
    },
    onShutdown: () => stop(),
  });
  await app.refreshIndex();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  await mkdir(path.dirname(INSTANCE_FILE), { recursive: true });
  await writeFile(INSTANCE_FILE, JSON.stringify({ port: server.address().port, pid: process.pid }) + '\n');
  console.log(`RandomVideo is running at ${url}`);
  if (window) openWindow(url);

  stop = async () => {
    server.close();
    await rm(INSTANCE_FILE, { force: true });
    process.exit(0);
  };
  setInterval(() => {
    const limit = (windowSeen ? idleSeconds : startupSeconds) * 1000;
    if (Date.now() - lastSeen > limit) stop();
  }, 5000).unref?.();
  process.on('SIGINT', stop);
}

// --detach: start the server as a hidden background process, open its window, and return at once,
// so the launcher's console window closes.
async function detach(argv) {
  await mkdir(path.dirname(LOG_FILE), { recursive: true });
  const log = await openFd(LOG_FILE, 'a');
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...argv.filter((a) => a !== '--detach')], {
    detached: true, windowsHide: true, stdio: ['ignore', log.fd, log.fd],
  });
  child.unref();
  await log.close();
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (await runningInstance()) return 0;
  }
  console.error(`RandomVideo didn't start. See ${LOG_FILE}`);
  return 1;
}

async function main(argv) {
  const existing = await findInstance();
  if (existing && existing.version === CODE_VERSION) {
    if (!argv.includes('--no-window')) openWindow(existing.url);
    console.log(`RandomVideo is already running at ${existing.url}`);
    return 0;
  }
  if (existing) {
    console.log(`Replacing an out-of-date RandomVideo (pid ${existing.pid})`);
    await stopInstance(existing);
  }
  if (argv.includes('--detach')) return detach(argv);
  await serve({ window: !argv.includes('--no-window') });
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => { if (code) process.exitCode = code; },
    (err) => {
      console.error(err.message);
      process.exitCode = 1;
    },
  );
}
