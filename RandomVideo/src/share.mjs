// Share to Discord: a copy that fits a Discord upload limit, made by the Video Compressor project's command line
// (its planner, two-pass encode and validation), kept in the exports folder and put on the clipboard so the user
// can paste it into any Discord chat with Ctrl+V.
import { spawn, execFile } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PROJECT_DIR } from './paths.mjs';
import { probe } from './convert.mjs';

// Discord's upload limits in MB: Free, Nitro Basic, Nitro.
export const SHARE_LIMITS = [10, 50, 500];

// Where exports go: config.exportDir, else Videos\Discord exports. The scan leaves this folder out.
export function exportDir(config = {}) {
  if (typeof config.exportDir === 'string' && config.exportDir.trim()) return path.resolve(config.exportDir.trim());
  return path.join(os.homedir(), 'Videos', 'Discord exports');
}

// VideoCompressor.Cli.exe: config.videoCompressor (the exe), else the sibling project's Release build (the newest
// target framework folder that has it). null when it isn't built.
export function findCompressor(config = {}, projectDir = PROJECT_DIR) {
  if (typeof config.videoCompressor === 'string' && existsSync(config.videoCompressor)) return path.resolve(config.videoCompressor);
  const release = path.join(projectDir, '..', 'VideoCompressor', 'src', 'VideoCompressor.Cli', 'bin', 'Release');
  let found = null;
  let newest = -1;
  try {
    for (const tfm of readdirSync(release)) {
      const exe = path.join(release, tfm, 'VideoCompressor.Cli.exe');
      if (!existsSync(exe)) continue;
      const time = statSync(exe).mtimeMs;
      if (time > newest) { newest = time; found = exe; }
    }
  } catch {
    return null;
  }
  return found;
}

// The .NET the compressor runs on. Video Compressor keeps its own SDK in VideoCompressor/.dotnet (.NET isn't
// installed for the whole PC), so a build of it needs DOTNET_ROOT pointed there: the nearest .dotnet folder above
// the exe that has dotnet.exe. null when there is none (a machine-wide .NET is used then).
export function dotnetRootFor(exe) {
  let dir = path.dirname(path.resolve(exe));
  for (let i = 0; i < 8; i++) {
    const candidate = path.join(dir, '.dotnet');
    if (existsSync(path.join(candidate, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet'))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function compressorArgs({ input, limitMb, outputDir, ffmpegDir }) {
  const args = ['--input', input, '--limit-mb', String(limitMb), '--output-dir', outputDir];
  if (ffmpegDir) args.push('--ffmpeg', ffmpegDir);
  return args;
}

// One line of the command line's output: an event object, or null for anything else.
export function parseLine(line) {
  try {
    const event = JSON.parse(line);
    return event && typeof event === 'object' && typeof event.event === 'string' ? event : null;
  } catch {
    return null;
  }
}

function killTree(pid) {
  if (process.platform === 'win32') {
    execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
  } else {
    try { process.kill(pid, 'SIGKILL'); } catch {}
  }
}

// Run the compressor. onEvent gets every stage/progress event; resolves with the final 'done' event (a missing one
// becomes Failed). Aborting the signal closes its stdin, which cancels it cleanly; a stuck one is killed after 15 s.
export function runCompressor(exe, args, { onEvent = () => {}, signal } = {}) {
  return new Promise((resolve) => {
    const dotnetRoot = dotnetRootFor(exe);
    const env = dotnetRoot ? { ...process.env, DOTNET_ROOT: dotnetRoot, DOTNET_ROOT_X64: dotnetRoot } : process.env;
    const child = spawn(exe, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env });
    let done = null;
    let buffer = '';
    let stderr = '';
    let killTimer;
    const cancel = () => {
      child.stdin.end();
      killTimer = setTimeout(() => killTree(child.pid), 15000);
    };
    if (signal?.aborted) cancel();
    else signal?.addEventListener('abort', cancel, { once: true });
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const event = parseLine(buffer.slice(0, newline).trim());
        buffer = buffer.slice(newline + 1);
        if (!event) continue;
        if (event.event === 'done') done = event;
        else onEvent(event);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-2000); });
    const finish = (code, error) => {
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', cancel);
      if (!done) {
        const tail = stderr.trim().split(/\r?\n/).at(-1);
        done = signal?.aborted
          ? { event: 'done', status: 'Canceled', message: 'Canceled.' }
          : { event: 'done', status: 'Failed', message: error?.message || tail || `Video Compressor stopped (exit code ${code}).` };
      }
      resolve(done);
    };
    child.on('error', (error) => finish(null, error));
    child.on('close', (code) => finish(code));
  });
}

// PowerShell that puts a file on the clipboard the way Explorer's Copy does, so Discord's Ctrl+V attaches it.
// The path goes in as a single-quoted literal inside an encoded command: no shell parsing, no $ expansion.
export function clipboardCommand(file) {
  const literal = "'" + file.replaceAll("'", "''") + "'";
  const script = `Set-Clipboard -LiteralPath ${literal}`;
  return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]];
}

export function copyFileToClipboard(file) {
  const [cmd, args] = clipboardCommand(file);
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, timeout: 20000 }, (err) => (err ? reject(err) : resolve()));
  });
}

// A part of a video, for sharing just that: { start, end } in seconds. Its label goes in the export's name.
export function rangeLabel({ start, end }) {
  const part = (s) => {
    const whole = Math.round(s);
    const h = Math.floor(whole / 3600);
    const m = Math.floor(whole / 60) % 60;
    const sec = String(whole % 60).padStart(2, '0');
    return (h ? `${h}h${String(m).padStart(2, '0')}m` : `${m}m`) + `${sec}s`;
  };
  return `${part(start)}-${part(end)}`;
}

// FFmpeg arguments that cut [start, end) out of a video at high quality (accurate to the frame: re-encoded, not
// copied), with progress on stdout. Video Compressor then fits this clip under the limit.
export function clipArgs({ input, start, end, output, audio = true }) {
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-ss', start.toFixed(3), '-i', input, '-t', (end - start).toFixed(3),
    '-map', '0:v:0', ...(audio ? ['-map', '0:a:0?'] : []),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-pix_fmt', 'yuv420p',
    ...(audio ? ['-c:a', 'aac', '-b:a', '256k', '-ac', '2'] : ['-an']),
    '-sn', '-dn', '-movflags', '+faststart', '-max_muxing_queue_size', '1024',
    '-progress', 'pipe:1', '-nostats', output,
  ];
}

// Original from an H.264 + AAC video: the part copied straight out, not re-encoded (no quality lost). It can only
// start at a keyframe, so it starts at the keyframe at or before `start`.
export function copyClipArgs({ input, start, end, output, audio = true }) {
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-ss', start.toFixed(3), '-i', input, '-t', (end - start).toFixed(3),
    '-map', '0:v:0', ...(audio ? ['-map', '0:a:0?'] : ['-an']),
    '-c', 'copy', '-sn', '-dn', '-avoid_negative_ts', 'make_zero', '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats', output,
  ];
}

// Run the cut. onEvent gets { event: 'progress', percent }; resolves true when the clip was made, false when
// canceled; rejects with FFmpeg's error otherwise.
export function cutClip(ffmpeg, args, { duration, onEvent = () => {}, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let buffer = '';
    const cancel = () => killTree(child.pid);
    if (signal?.aborted) cancel();
    else signal?.addEventListener('abort', cancel, { once: true });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const match = /^out_time_us=(\d+)/.exec(line.trim());
        if (match && duration > 0) onEvent({ event: 'progress', percent: Math.min(100, Number(match[1]) / 1e6 / duration * 100) });
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-2000); });
    child.on('error', reject);
    child.on('close', (code) => {
      signal?.removeEventListener('abort', cancel);
      if (signal?.aborted) resolve(false);
      else if (code === 0) resolve(true);
      else reject(new Error(`Couldn't cut that part: ${stderr.trim().split(/\r?\n/).at(-1) || `FFmpeg exit code ${code}`}`));
    });
  });
}

// Rewrap a video that already fits (H.264 + AAC in a .mov / .m4v / .3gp) as .mp4 without re-encoding.
// -n: never overwrite.
export function remuxArgs(input, output) {
  return ['-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-i', input, '-map', '0:v:0', '-map', '0:a?',
    '-c', 'copy', '-sn', '-dn', '-movflags', '+faststart', output];
}
export function remuxToMp4(ffmpeg, input, output) {
  return new Promise((resolve, reject) => {
    execFile(ffmpeg, remuxArgs(input, output), { windowsHide: true, timeout: 600000 }, (err, _out, stderr) =>
      (err ? reject(new Error(`Couldn't make an MP4: ${String(stderr).trim().split(/\r?\n/).at(-1) || err.message}`)) : resolve()));
  });
}

// What Discord plays in the chat: H.264 video in 8-bit 4:2:0, and AAC sound (or none).
export function isDiscordReady(info) {
  return Boolean(info?.video && info.video.codec === 'h264' && /^yuvj?420p$/.test(info.video.pixFmt ?? '') &&
    (!info.audio || info.audio.codec === 'aac'));
}

const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// <name>-discord.mp4 (or another suffix), -2, -3 ... in dir: never overwrites.
export function uniqueName(dir, source, ext = '.mp4', suffix = '-discord') {
  const base = path.basename(source, path.extname(source)) + suffix;
  for (let n = 1; ; n++) {
    const candidate = path.join(dir, base + (n === 1 ? '' : `-${n}`) + ext);
    if (!existsSync(candidate)) return candidate;
  }
}

// The exports made so far (.local/exports.json): a video shared again at the same limit, unchanged since, reuses
// its export instead of encoding it again.
export class ExportCache {
  constructor(file) {
    this.file = file;
  }

  async load() {
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8'));
      return Array.isArray(data.exports) ? data.exports : [];
    } catch {
      return [];
    }
  }

  // range: null for the whole video, else { start, end } (the same part, to the millisecond).
  static key(range) {
    return range ? rangeLabel(range) + `@${range.start.toFixed(3)}-${range.end.toFixed(3)}` : null;
  }

  async find(source, limitMb, range = null) {
    let info;
    try { info = await stat(source); } catch { return null; }
    const key = ExportCache.key(range);
    const entry = (await this.load()).find((e) => e.source === source && e.limitMb === limitMb && (e.range ?? null) === key &&
      e.size === info.size && e.mtimeMs === info.mtimeMs);
    return entry && existsSync(entry.output) ? entry : null;
  }

  // extra: what to remember with it (Original: { method, starts }).
  async add(source, limitMb, output, range = null, extra = {}) {
    const info = await stat(source);
    const outputSize = (await stat(output)).size;
    const key = ExportCache.key(range);
    const exports = (await this.load()).filter((e) => !(e.source === source && e.limitMb === limitMb && (e.range ?? null) === key));
    exports.push({ source, limitMb, range: key, size: info.size, mtimeMs: info.mtimeMs, output, bytes: outputSize, ...extra });
    await mkdir(path.dirname(this.file), { recursive: true });
    await writeFile(this.file, JSON.stringify({ exports: exports.slice(-500) }, null, 2) + '\n');
    return outputSize;
  }
}

// Make (or reuse) the Discord copy of one video, or of a part of it (range { start, end }: cut first, into a temp
// folder, with tools.ffmpeg). Returns { status, output, bytes, message, reused }.
// Every export is an .mp4 (H.264 + AAC) in the exports folder; the original is only ever read, never written.
// AlreadyFits: the original (or the cut part) is copied there as is, or rewrapped as .mp4 when it is a .mov etc.
// limitMb 0 (Original, a part only): no compressor; the part is the export, named <name> <part>-original.mp4. From an
// H.264 + AAC video it is copied straight out (method 'copy': not re-encoded, from the keyframe at or before the
// start; `starts` is where it really starts); from anything else it is re-encoded at high quality ('encode').
export async function exportForDiscord({
  source, limitMb, outputDir, cache, compressor, ffmpegDir, run = runCompressor, onEvent = () => {}, signal,
  range = null, tools = null, audio = true, cut = cutClip, remux = remuxToMp4, probeFile = probe,
}) {
  // Reuse an earlier export only if a probe shows it is still a Discord-ready .mp4 (an export from older code may
  // not be). Without FFmpeg nothing is reused.
  // An Original made before copies existed has no `method`: it was a re-encode, so it is made again.
  const cached = await cache.find(source, limitMb, range);
  if (cached && (limitMb !== 0 || cached.method) && tools && path.extname(cached.output).toLowerCase() === '.mp4' &&
      isDiscordReady(await probeFile(tools, cached.output))) {
    return { status: 'Completed', output: cached.output, bytes: cached.bytes, reused: true,
      ...(cached.method && { method: cached.method, starts: cached.starts }) };
  }
  await mkdir(outputDir, { recursive: true });
  let input = source;
  let temp = null;
  try {
    if (range) {
      temp = await mkdtemp(path.join(os.tmpdir(), 'randomvideo-clip-'));
      input = path.join(temp, `${path.basename(source, path.extname(source))} ${rangeLabel(range)}.mp4`);
      onEvent({ event: 'stage', stage: 'Cutting' });
      const part = { input: source, start: range.start, end: range.end, output: input, audio };
      const options = { duration: range.end - range.start, onEvent, signal };
      // Original from a video Discord already plays: copy the part straight out, no re-encoding.
      let method = limitMb === 0 && isDiscordReady(await probeFile(tools, source)) ? 'copy' : 'encode';
      if (!(await cut(tools.ffmpeg, method === 'copy' ? copyClipArgs(part) : clipArgs(part), options))) {
        return { status: 'Canceled', message: 'Canceled.' };
      }
      let starts = range.start;
      if (method === 'copy') {
        const made = await probeFile(tools, input);
        if (isDiscordReady(made)) {
          // It runs to the chosen end, from the keyframe at or before the chosen start (the picture's own length is
          // exact to a frame; the file's can run on with a little sound). To 0.1 s.
          const length = made.video.duration ?? made.duration;
          if (length > 0) starts = Math.max(0, Math.min(range.start, Math.round((range.end - length) * 10) / 10));
        } else {
          method = 'encode';
          if (!(await cut(tools.ffmpeg, clipArgs(part), options))) return { status: 'Canceled', message: 'Canceled.' };
        }
      }
      if (limitMb === 0) {
        const output = uniqueName(outputDir, input, '.mp4', '-original');
        if (samePath(output, source)) throw new Error('The export would replace the original video.');
        await copyFile(input, output);
        const extra = { method, starts: Math.round(starts * 1000) / 1000 };
        const bytes = await cache.add(source, limitMb, output, range, extra);
        return { status: 'Completed', output, bytes, reused: false, ...extra };
      }
    } else if (limitMb === 0) {
      return { status: 'Failed', message: 'Original quality is for a part of a video.' };
    }
    const done = await run(compressor, compressorArgs({ input, limitMb, outputDir, ffmpegDir }), { onEvent, signal });
    let output = typeof done.output === 'string' ? done.output : null;
    if (done.status === 'AlreadyFits') {
      // Video Compressor only says this for H.264 (8-bit 4:2:0) + AAC; check anyway, so nothing else is called ready.
      const info = tools ? await probeFile(tools, input) : null;
      if (!tools || !isDiscordReady(info)) {
        return { status: 'Failed', message: info || !tools
          ? "That video isn't H.264 with AAC sound, so it can't be shared as it is."
          : "Couldn't check the video's format." };
      }
      output = uniqueName(outputDir, input, '.mp4');
      if (samePath(output, source)) throw new Error('The export would replace the original video.');
      if (path.extname(input).toLowerCase() === '.mp4') await copyFile(input, output);
      else if (tools?.ffmpeg) await remux(tools.ffmpeg, input, output);
      else return { status: 'Failed', message: "This video needs FFmpeg to become an MP4, and FFmpeg wasn't found." };
    } else if (done.status !== 'Completed' || !output || !existsSync(output)) {
      return { status: done.status === 'Completed' ? 'Failed' : done.status, message: done.message || 'The export failed.' };
    } else if (samePath(output, source) || path.extname(output).toLowerCase() !== '.mp4') {
      return { status: 'Failed', message: 'Video Compressor returned an unexpected file; nothing was shared.' };
    }
    const bytes = await cache.add(source, limitMb, output, range);
    return { status: 'Completed', output, bytes, reused: false };
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true });
  }
}
