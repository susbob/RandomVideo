import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, rm, utimes } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  compressorArgs, parseLine, clipboardCommand, uniqueName, findCompressor, runCompressor, ExportCache, exportForDiscord,
  exportDir, dotnetRootFor, rangeLabel, clipArgs, copyClipArgs, remuxArgs, isDiscordReady,
} from '../src/share.mjs';
const READY = async () => ({ video: { codec: 'h264', pixFmt: 'yuv420p' }, audio: { codec: 'aac' } });
import { createHash } from 'node:crypto';
import { createApp } from '../src/server.mjs';
import { scanTarget, loadLibrary } from '../src/app.mjs';

async function tempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'randomvideo-share-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// A stand-in for VideoCompressor.Cli.exe that follows its contract: JSON lines, then one 'done' line.
// Inputs named *fits* already fit; *slow* waits until stdin closes (a cancel); *split* is too long.
const FAKE = `
const args = process.argv.slice(2);
const get = (name) => args[args.indexOf(name) + 1];
const input = get('--input');
const out = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
const fs = require('node:fs'); const path = require('node:path');
out({ event: 'stage', stage: 'Analyzing' });
if (input.includes('slow')) {
  out({ event: 'stage', stage: 'PassOne' }); out({ event: 'progress', percent: 12.5 });
  process.stdin.on('end', () => { out({ event: 'done', status: 'Canceled', message: 'Canceled.' }); process.exit(3); });
  process.stdin.resume();
} else if (input.includes('fits')) {
  out({ event: 'done', status: 'AlreadyFits', output: null, bytes: fs.statSync(input).size });
} else if (input.includes('split')) {
  out({ event: 'done', status: 'SplitRecommended', message: 'This video is too long for 10 MB.' }); process.exit(2);
} else {
  out({ event: 'stage', stage: 'PassTwo' }); out({ event: 'progress', percent: 75 });
  const dir = get('--output-dir'); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, path.basename(input, path.extname(input)) + '-discord.mp4');
  fs.writeFileSync(file, 'small:' + get('--limit-mb') + ':' + (args.includes('--ffmpeg') ? get('--ffmpeg') : ''));
  out({ event: 'done', status: 'Completed', output: file, bytes: fs.statSync(file).size });
}
`;

async function fakeCompressor(dir) {
  const script = path.join(dir, 'fake-cli.cjs');
  await writeFile(script, FAKE);
  return { script, run: (exe, args, options) => runCompressor(process.execPath, [script, ...args], options) };
}

test('compressorArgs, parseLine and uniqueName', async (t) => {
  assert.deepEqual(compressorArgs({ input: 'C:\\v\\a b.mkv', limitMb: 10, outputDir: 'D:\\out' }),
    ['--input', 'C:\\v\\a b.mkv', '--limit-mb', '10', '--output-dir', 'D:\\out']);
  assert.deepEqual(compressorArgs({ input: 'a', limitMb: 50, outputDir: 'o', ffmpegDir: 'f' }).slice(-2), ['--ffmpeg', 'f']);
  assert.deepEqual(parseLine('{"event":"progress","percent":5}'), { event: 'progress', percent: 5 });
  assert.equal(parseLine('not json'), null);
  assert.equal(parseLine('{"percent":5}'), null);
  const dir = await tempDir(t);
  assert.equal(uniqueName(dir, 'C:\\x\\clip.mkv'), path.join(dir, 'clip-discord.mp4'));
  await writeFile(path.join(dir, 'clip-discord.mp4'), '');
  assert.equal(uniqueName(dir, 'C:\\x\\clip.mkv'), path.join(dir, 'clip-discord-2.mp4'));
});

test('clipboardCommand passes the path as an escaped literal in an encoded command', () => {
  const [cmd, args] = clipboardCommand("C:\\v\\it's $HOME & `x`.mp4");
  assert.equal(cmd, 'powershell.exe');
  assert.deepEqual(args.slice(0, 4), ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand']);
  const script = Buffer.from(args[4], 'base64').toString('utf16le');
  assert.equal(script, "Set-Clipboard -LiteralPath 'C:\\v\\it''s $HOME & `x`.mp4'");
});

test('findCompressor uses config, else the newest Release build of the sibling project, else null', async (t) => {
  const dir = await tempDir(t);
  const project = path.join(dir, 'RandomVideo');
  assert.equal(findCompressor({}, project), null);
  const release = path.join(dir, 'VideoCompressor', 'src', 'VideoCompressor.Cli', 'bin', 'Release');
  for (const tfm of ['net9.0', 'net10.0-windows']) {
    await mkdir(path.join(release, tfm), { recursive: true });
    await writeFile(path.join(release, tfm, 'VideoCompressor.Cli.exe'), '');
  }
  await utimes(path.join(release, 'net9.0', 'VideoCompressor.Cli.exe'), new Date(2020, 1, 1), new Date(2020, 1, 1));
  assert.equal(findCompressor({}, project), path.join(release, 'net10.0-windows', 'VideoCompressor.Cli.exe'));
  const own = path.join(dir, 'own.exe');
  await writeFile(own, '');
  assert.equal(findCompressor({ videoCompressor: own }, project), own);
});

test('dotnetRootFor finds the nearest .dotnet with dotnet.exe above the exe', async (t) => {
  const dir = await tempDir(t);
  const exe = path.join(dir, 'VideoCompressor', 'src', 'Cli', 'bin', 'Release', 'net10.0', 'VideoCompressor.Cli.exe');
  await mkdir(path.dirname(exe), { recursive: true });
  assert.equal(dotnetRootFor(exe), null);
  await mkdir(path.join(dir, 'VideoCompressor', '.dotnet'));
  await writeFile(path.join(dir, 'VideoCompressor', '.dotnet', process.platform === 'win32' ? 'dotnet.exe' : 'dotnet'), '');
  assert.equal(dotnetRootFor(exe), path.join(dir, 'VideoCompressor', '.dotnet'));
});

test('the exports folder defaults to Videos\\Discord exports and its videos are never picked', async (t) => {
  assert.equal(exportDir({}), path.join(os.homedir(), 'Videos', 'Discord exports'));
  assert.equal(exportDir({ exportDir: 'D:\\Shares' }), path.resolve('D:\\Shares'));
  // The scan target is unchanged (a saved list stays valid); the library leaves the exports out.
  const target = await scanTarget({ scope: 'computer', exclude: ['D:\\Work'], exportDir: 'D:\\Shares' }, async () => ['D:\\']);
  assert.deepEqual(target.exclude, ['D:\\Work']);
  const dir = await tempDir(t);
  const out = path.join(dir, 'Discord exports');
  await mkdir(out);
  await writeFile(path.join(dir, 'a.mp4'), 'a');
  await writeFile(path.join(out, 'a-discord.mp4'), 'a');
  const config = path.join(dir, 'config.json');
  await writeFile(config, JSON.stringify({ scope: 'folders', folders: [dir], exportDir: out }));
  const library = await loadLibrary({ config, history: path.join(dir, 'h.json'), minBytes: 0 });
  assert.deepEqual(library.videos, [path.join(dir, 'a.mp4')]);
});

test('exportForDiscord encodes, reuses an unchanged export, copies one that already fits, and reports failures', async (t) => {
  const dir = await tempDir(t);
  const { run } = await fakeCompressor(dir);
  const cache = new ExportCache(path.join(dir, 'exports.json'));
  const outputDir = path.join(dir, 'out');
  const source = path.join(dir, 'clip.mkv');
  await writeFile(source, 'x'.repeat(100));
  const events = [];
  const tools = { ffmpeg: 'ff.exe' };
  const first = await exportForDiscord({ source, limitMb: 10, outputDir, cache, compressor: 'cli', ffmpegDir: 'F:\\ff', run, tools, probeFile: READY, onEvent: (e) => events.push(e) });
  assert.equal(first.status, 'Completed');
  assert.equal(first.reused, false);
  assert.equal(first.output, path.join(outputDir, 'clip-discord.mp4'));
  assert.equal(await readFile(first.output, 'utf8'), 'small:10:F:\\ff');
  assert.deepEqual(events.map((e) => e.stage ?? e.percent), ['Analyzing', 'PassTwo', 75]);
  // Same video, same limit: instant.
  const again = await exportForDiscord({ source, limitMb: 10, outputDir, cache, compressor: 'cli', run: () => assert.fail('re-encoded'), tools, probeFile: READY });
  // Without FFmpeg the export can't be checked, so it is not reused.
  assert.equal((await exportForDiscord({ source, limitMb: 10, outputDir, cache, compressor: 'cli', run })).reused, false);
  assert.deepEqual([again.reused, again.output], [true, first.output]);
  // Another limit, or a changed source, encodes again.
  assert.equal((await exportForDiscord({ source, limitMb: 50, outputDir, cache, compressor: 'cli', run })).reused, false);
  await writeFile(source, 'changed');
  assert.equal((await exportForDiscord({ source, limitMb: 10, outputDir, cache, compressor: 'cli', run })).reused, false);
  // Already fits: the original is copied into the exports folder.
  const fits = path.join(dir, 'fits.mp4');
  await writeFile(fits, 'tiny');
  const copied = await exportForDiscord({ source: fits, limitMb: 10, outputDir, cache, compressor: 'cli', run, tools: { ffmpeg: 'ff.exe' }, probeFile: READY });
  assert.equal(copied.output, path.join(outputDir, 'fits-discord.mp4'));
  assert.equal(await readFile(copied.output, 'utf8'), 'tiny');
  // Already fits but a .mov: rewrapped as .mp4 (needs FFmpeg), never left as .mov.
  const mov = path.join(dir, 'fits phone.mov');
  await writeFile(mov, 'mov');
  const remuxed = [];
  const asMp4 = await exportForDiscord({ source: mov, limitMb: 10, outputDir, cache, compressor: 'cli', run, tools: { ffmpeg: 'ff.exe' },
    probeFile: READY, remux: async (ffmpeg, input, output) => { remuxed.push([ffmpeg, input, output]); await writeFile(output, 'mp4'); } });
  assert.equal(asMp4.output, path.join(outputDir, 'fits phone-discord.mp4'));
  assert.deepEqual(remuxed, [['ff.exe', mov, asMp4.output]]);
  const noFfmpeg = await exportForDiscord({ source: mov, limitMb: 50, outputDir, cache, compressor: 'cli', run });
  assert.equal(noFfmpeg.status, 'Failed');
  const split = await exportForDiscord({ source: path.join(dir, 'split.mp4'), limitMb: 10, outputDir, cache, compressor: 'cli', run });
  assert.deepEqual(split, { status: 'SplitRecommended', message: 'This video is too long for 10 MB.' });
  const missing = await exportForDiscord({ source, limitMb: 500, outputDir, cache, compressor: path.join(dir, 'nope.exe') });
  assert.equal(missing.status, 'Failed');
});

test('runCompressor cancels by closing stdin', async (t) => {
  const dir = await tempDir(t);
  const { run } = await fakeCompressor(dir);
  const controller = new AbortController();
  const events = [];
  const pending = run('cli', ['--input', 'slow.mp4', '--limit-mb', '10', '--output-dir', dir], {
    signal: controller.signal, onEvent: (e) => { events.push(e); if (e.event === 'progress') controller.abort(); },
  });
  const done = await pending;
  assert.equal(done.status, 'Canceled');
  assert.equal(events.at(-1).percent, 12.5);
});

// The server's share routes over temp folders with the fake compressor and a fake clipboard.
async function shareServer(t, { compressor = 'cli', tools = null, probe = READY } = {}) {
  const opened = [];
  const root = await tempDir(t);
  const videos = path.join(root, 'videos');
  await mkdir(videos);
  for (const name of ['clip.mkv', 'slow.mp4', 'split.mp4']) await writeFile(path.join(videos, name), name.repeat(20));
  const { run } = await fakeCompressor(root);
  const copied = [];
  const revealed = [];
  const paths = {
    config: path.join(root, 'config.json'), history: path.join(root, 'h.json'), unplayable: path.join(root, 'u.json'),
    favorites: path.join(root, 'f.json'), exports: path.join(root, 'exports.json'), open: async (file) => { opened.push(file); }, minBytes: 0,
  };
  const outDir = path.join(root, 'Discord exports');
  await writeFile(paths.config, JSON.stringify({ scope: 'folders', folders: [videos], exportDir: outDir }));
  if (tools) paths.tools = tools;
  const cuts = [];
  const server = http.createServer(createApp({
    paths, pickFolder: async () => null, reveal: (file) => revealed.push(file),
    probeFile: async () => ({ duration: 60, video: { codec: 'h264', pixFmt: 'yuv420p' }, audio: null }),
    share: {
      compressor: () => compressor, run, copy: async (file) => { copied.push(file); }, probe,
      cut: async (ffmpeg, args) => { cuts.push(args); await writeFile(args.at(-1), 'cut'); return true; },
    },
  }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (route, body = {}) => {
    const res = await fetch(base + route, { method: 'POST', headers: { 'X-RandomVideo': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const status = async () => (await fetch(base + '/api/share')).json();
  const settle = async (id) => {
    for (let i = 0; i < 200; i++) {
      const job = (await status()).jobs.find((j) => j.id === id);
      if (!['queued', 'running'].includes(job.state)) return job;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('job never finished');
  };
  return { videos, outDir, post, status, settle, copied, revealed, cuts, opened, at: (name) => path.join(videos, name) };
}

test('share exports a library video, puts it on the clipboard, and can copy and reveal it again', async (t) => {
  const { outDir, post, status, settle, copied, revealed, at } = await shareServer(t, { tools: { ffmpeg: 'ff.exe', ffprobe: 'fp.exe' } });
  assert.deepEqual((await status()).limits, [10, 50, 500]);
  assert.equal((await status()).available, true);
  const started = await post('/api/share', { path: at('clip.mkv'), limitMb: 10 });
  assert.equal(started.status, 200);
  const job = await settle(started.body.job.id);
  assert.equal(job.state, 'done');
  assert.equal(job.output, path.join(outDir, 'clip-discord.mp4'));
  assert.equal(job.copied, true);
  assert.equal(job.percent, 100);
  assert.deepEqual(copied, [job.output]);
  assert.equal((await post('/api/share/copy', { id: job.id })).status, 200);
  assert.equal(copied.length, 2);
  assert.equal((await post('/api/share/reveal', { id: job.id })).status, 200);
  assert.deepEqual(revealed, [job.output]);
  // Sharing it again at the same size reuses the export.
  const again = await settle((await post('/api/share', { path: at('clip.mkv'), limitMb: 10 })).body.job.id);
  assert.deepEqual([again.state, again.reused, again.output], ['done', true, job.output]);
});

test('share refuses paths outside the library, other sizes, unknown jobs, and a missing compressor', async (t) => {
  const { post, at } = await shareServer(t);
  assert.equal((await post('/api/share', { path: 'C:\\Windows\\notepad.exe', limitMb: 10 })).status, 400);
  assert.equal((await post('/api/share', { path: at('clip.mkv'), limitMb: 25 })).status, 400);
  assert.equal((await post('/api/share/copy', { id: 999 })).status, 404);
  const none = await shareServer(t, { compressor: null });
  const res = await none.post('/api/share', { path: none.at('clip.mkv'), limitMb: 10 });
  assert.equal(res.status, 503);
  assert.match(res.body.error, /build\.cmd/);
  assert.equal((await none.status()).available, false);
});

test('share can be canceled, and a too-long video says to try a bigger size', async (t) => {
  const { post, status, settle, at } = await shareServer(t);
  const slow = (await post('/api/share', { path: at('slow.mp4'), limitMb: 10 })).body.job;
  // Queued behind it, then canceled before it starts.
  const queued = (await post('/api/share', { path: at('clip.mkv'), limitMb: 50 })).body.job;
  assert.equal((await post('/api/share/cancel', { id: queued.id })).body.job.state, 'canceled');
  for (let i = 0; i < 200 && (await status()).jobs.find((j) => j.id === slow.id).state !== 'running'; i++) await new Promise((r) => setTimeout(r, 25));
  await post('/api/share/cancel', { id: slow.id });
  assert.equal((await settle(slow.id)).state, 'canceled');
  assert.equal((await settle(queued.id)).state, 'canceled');
  const split = await settle((await post('/api/share', { path: at('split.mp4'), limitMb: 10 })).body.job.id);
  assert.equal(split.state, 'failed');
  assert.equal(split.message, 'This video is too long for 10 MB. Try a bigger size.');
});

test('rangeLabel and clipArgs: a frame-accurate high-quality cut of the part', () => {
  assert.equal(rangeLabel({ start: 12.4, end: 45.6 }), '0m12s-0m46s');
  assert.equal(rangeLabel({ start: 0, end: 3725 }), '0m00s-1h02m05s');
  const args = clipArgs({ input: 'C:\\v\\a.mkv', start: 12.25, end: 45.5, output: 'T:\\a 0m12s-0m46s.mp4' });
  assert.deepEqual(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 6), ['-ss', '12.250', '-i', 'C:\\v\\a.mkv', '-t', '33.250']);
  assert.ok(args.includes('libx264') && args.includes('0:a:0?') && args.at(-1) === 'T:\\a 0m12s-0m46s.mp4');
  const silent = clipArgs({ input: 'a', start: 0, end: 5, output: 'o', audio: false });
  assert.ok(silent.includes('-an') && !silent.includes('0:a:0?'));
});

test('exportForDiscord cuts a part first, names it after the part, and caches each part on its own', async (t) => {
  const dir = await tempDir(t);
  const { run } = await fakeCompressor(dir);
  const cache = new ExportCache(path.join(dir, 'exports.json'));
  const outputDir = path.join(dir, 'out');
  const source = path.join(dir, 'clip.mkv');
  await writeFile(source, 'x'.repeat(100));
  const cuts = [];
  const cut = async (ffmpeg, args, { duration, onEvent }) => {
    cuts.push({ ffmpeg, args, duration });
    onEvent({ event: 'progress', percent: 50 });
    await writeFile(args.at(-1), 'part');
    return true;
  };
  const events = [];
  const range = { start: 10, end: 40 };
  const part = await exportForDiscord({ source, limitMb: 10, outputDir, cache, compressor: 'cli', run, range, tools: { ffmpeg: 'ff.exe' }, cut, onEvent: (e) => events.push(e) });
  assert.equal(part.status, 'Completed');
  assert.equal(part.output, path.join(outputDir, 'clip 0m10s-0m40s-discord.mp4'));
  assert.equal(cuts[0].ffmpeg, 'ff.exe');
  assert.equal(cuts[0].duration, 30);
  assert.equal(events[0].stage, 'Cutting');
  // The temp clip is gone; the export stays.
  assert.equal(existsSync(cuts[0].args.at(-1)), false);
  assert.ok(existsSync(part.output));
  // The same part again is reused; another part, or the whole video, is not.
  assert.equal((await exportForDiscord({ source, limitMb: 10, outputDir, cache, compressor: 'cli', run, range: { start: 10, end: 40 }, tools: {}, cut, probeFile: READY })).reused, true);
  assert.equal((await exportForDiscord({ source, limitMb: 10, outputDir, cache, compressor: 'cli', run, range: { start: 10, end: 41 }, tools: {}, cut, probeFile: READY })).reused, false);
  assert.equal((await exportForDiscord({ source, limitMb: 10, outputDir, cache, compressor: 'cli', run })).reused, false);
  // A canceled cut stops before compressing.
  const canceled = await exportForDiscord({ source, limitMb: 50, outputDir, cache, compressor: 'cli', run: () => assert.fail('compressed'), range, tools: {}, cut: async () => false });
  assert.equal(canceled.status, 'Canceled');
});

test('share of a part: checked against the video, needs FFmpeg, and cuts before compressing', async (t) => {
  const noTools = await shareServer(t);
  const refused = await noTools.post('/api/share', { path: noTools.at('clip.mkv'), limitMb: 10, start: 5, end: 20 });
  assert.equal(refused.status, 503);
  const { post, settle, cuts, at, outDir } = await shareServer(t, { tools: { ffmpeg: 'ff.exe', ffprobe: 'fp.exe' } });
  for (const [start, end] of [[20, 5], [5, 5.5], [-1, 5], [5, 'x'], [10, 90]]) {
    assert.equal((await post('/api/share', { path: at('clip.mkv'), limitMb: 10, start, end })).status, 400, `${start}-${end}`);
  }
  const job = await settle((await post('/api/share', { path: at('clip.mkv'), limitMb: 10, start: 5, end: 20.0004 })).body.job.id);
  assert.equal(job.state, 'done');
  assert.deepEqual(job.range, { start: 5, end: 20 });
  assert.equal(job.output, path.join(outDir, 'clip 0m05s-0m20s-discord.mp4'));
  // The probe says there is no sound: the cut leaves audio out.
  assert.ok(cuts[0].includes('-an'));
});

test('exports are listed newest first and can be opened, copied and revealed by path; nothing else can', async (t) => {
  const { post, status, settle, at, outDir, opened, copied, revealed } = await shareServer(t, { tools: { ffmpeg: 'ff.exe', ffprobe: 'fp.exe' } });
  const whole = await settle((await post('/api/share', { path: at('clip.mkv'), limitMb: 10 })).body.job.id);
  const part = await settle((await post('/api/share', { path: at('clip.mkv'), limitMb: 10, start: 2, end: 9 })).body.job.id);
  const { exports } = await status();
  assert.deepEqual(exports.map((e) => [e.name, e.source, e.clip]), [
    [path.basename(part.output), 'clip.mkv', true], [path.basename(whole.output), 'clip.mkv', false]]);
  assert.equal((await post('/api/share/file', { output: whole.output, action: 'open' })).status, 200);
  assert.equal((await post('/api/share/file', { output: whole.output, action: 'copy' })).status, 200);
  assert.equal((await post('/api/share/file', { output: whole.output, action: 'reveal' })).status, 200);
  assert.deepEqual([opened, copied.at(-1), revealed], [[whole.output], whole.output, [whole.output]]);
  assert.equal((await post('/api/share/file', { output: whole.output, action: 'delete' })).status, 400);
  assert.equal((await post('/api/share/file', { output: at('clip.mkv'), action: 'open' })).status, 404);
  assert.equal((await post('/api/share/file', { output: 'C:\\Windows\\notepad.exe', action: 'open' })).status, 404);
  assert.equal((await post('/api/share/folder')).status, 200);
  assert.equal(opened.at(-1), outDir);
});

test('remuxArgs rewraps without re-encoding and never overwrites', () => {
  const args = remuxArgs('C:\\v\\a.mov', 'D:\\out\\a-discord.mp4');
  assert.ok(args.includes('-n') && !args.includes('-y'));
  assert.deepEqual(args.slice(args.indexOf('-c'), args.indexOf('-c') + 2), ['-c', 'copy']);
  assert.equal(args.at(-1), 'D:\\out\\a-discord.mp4');
});

test('exporting never changes the original video: whole, a part, or one that already fits', async (t) => {
  const dir = await tempDir(t);
  const { run } = await fakeCompressor(dir);
  const cache = new ExportCache(path.join(dir, 'exports.json'));
  const outputDir = path.join(dir, 'out');
  const hash = async (file) => createHash('sha256').update(await readFile(file)).digest('hex');
  const cut = async (ffmpeg, args) => { await writeFile(args.at(-1), 'part'); return true; };
  for (const name of ['whole.mkv', 'part.mkv', 'fits.mp4']) {
    const source = path.join(dir, name);
    await writeFile(source, name.repeat(50));
    const before = [await hash(source), (await import('node:fs')).statSync(source).mtimeMs];
    const result = await exportForDiscord({ source, limitMb: 10, outputDir, cache, compressor: 'cli', run, cut, tools: { ffmpeg: 'ff' }, probeFile: READY,
      range: name === 'part.mkv' ? { start: 1, end: 4 } : null });
    assert.equal(result.status, 'Completed', name);
    assert.notEqual(result.output, source);
    assert.equal(path.extname(result.output), '.mp4');
    assert.deepEqual([await hash(source), (await import('node:fs')).statSync(source).mtimeMs], before, name);
  }
});

test('a video that "already fits" is only shared when it really is H.264 + AAC', async (t) => {
  assert.equal(isDiscordReady({ video: { codec: 'h264', pixFmt: 'yuv420p' }, audio: { codec: 'aac' } }), true);
  assert.equal(isDiscordReady({ video: { codec: 'h264', pixFmt: 'yuvj420p' }, audio: null }), true);
  for (const info of [null, { video: { codec: 'hevc', pixFmt: 'yuv420p' }, audio: { codec: 'aac' } },
    { video: { codec: 'h264', pixFmt: 'yuv420p10le' }, audio: null }, { video: { codec: 'h264', pixFmt: 'yuv420p' }, audio: { codec: 'ac3' } }]) {
    assert.equal(isDiscordReady(info), false, JSON.stringify(info));
  }
  const dir = await tempDir(t);
  const { run } = await fakeCompressor(dir);
  const cache = new ExportCache(path.join(dir, 'exports.json'));
  const outputDir = path.join(dir, 'out');
  const source = path.join(dir, 'fits hevc.mp4');
  await writeFile(source, 'small hevc');
  const refused = await exportForDiscord({ source, limitMb: 10, outputDir, cache, compressor: 'cli', run, tools: { ffmpeg: 'ff' },
    probeFile: async () => ({ video: { codec: 'hevc', pixFmt: 'yuv420p10le' }, audio: { codec: 'ac3' } }) });
  assert.equal(refused.status, 'Failed');
  assert.match(refused.message, /H\.264 with AAC/);
  assert.equal(existsSync(path.join(outputDir, 'fits hevc-discord.mp4')), false);
  assert.equal((await cache.load()).length, 0);
});

test('an earlier export is reused only while it is a Discord-ready .mp4', async (t) => {
  const dir = await tempDir(t);
  const { run } = await fakeCompressor(dir);
  const cache = new ExportCache(path.join(dir, 'exports.json'));
  const outputDir = path.join(dir, 'out');
  await mkdir(outputDir);
  const source = path.join(dir, 'clip.mkv');
  await writeFile(source, 'x'.repeat(100));
  // Left by older code: a .mkv copy, and an .mp4 that is really HEVC.
  const oldMkv = path.join(outputDir, 'clip-discord.mkv');
  await writeFile(oldMkv, 'old');
  await cache.add(source, 10, oldMkv);
  const fresh = await exportForDiscord({ source, limitMb: 10, outputDir, cache, compressor: 'cli', run, tools: { ffmpeg: 'ff' }, probeFile: READY });
  assert.deepEqual([fresh.reused, path.extname(fresh.output)], [false, '.mp4']);
  const hevc = path.join(outputDir, 'clip-hevc-discord.mp4');
  await writeFile(hevc, 'hevc');
  await cache.add(source, 50, hevc);
  const probeHevc = async (tools, file) => (file === hevc ? { video: { codec: 'hevc', pixFmt: 'yuv420p' }, audio: null } : READY());
  const redone = await exportForDiscord({ source, limitMb: 50, outputDir, cache, compressor: 'cli', run, tools: { ffmpeg: 'ff' }, probeFile: probeHevc });
  assert.equal(redone.reused, false);
  assert.notEqual(redone.output, hevc);
  // A good one is reused.
  const again = await exportForDiscord({ source, limitMb: 50, outputDir, cache, compressor: 'cli', run: () => assert.fail('re-encoded'), tools: { ffmpeg: 'ff' }, probeFile: probeHevc });
  assert.deepEqual([again.reused, again.output], [true, redone.output]);
});

test('without FFmpeg a cached .mp4 (even an HEVC one from older code) is never reused as Discord-ready', async (t) => {
  const dir = await tempDir(t);
  const { run } = await fakeCompressor(dir);
  const cache = new ExportCache(path.join(dir, 'exports.json'));
  const outputDir = path.join(dir, 'out');
  await mkdir(outputDir);
  const source = path.join(dir, 'clip.mkv');
  await writeFile(source, 'x'.repeat(100));
  const hevc = path.join(outputDir, 'clip-old-discord.mp4');
  await writeFile(hevc, 'hevc');
  await cache.add(source, 10, hevc);
  const result = await exportForDiscord({ source, limitMb: 10, outputDir, cache, compressor: 'cli', run, tools: null,
    probeFile: () => assert.fail('probed without FFmpeg') });
  assert.equal(result.reused, false);
  assert.notEqual(result.output, hevc);
});

test('exportForDiscord at Original (0): an H.264 + AAC part is copied straight out, anything else re-encoded; no compressor', async (t) => {
  const dir = await tempDir(t);
  const cache = new ExportCache(path.join(dir, 'exports.json'));
  const outputDir = path.join(dir, 'out');
  const source = path.join(dir, 'clip.mkv');
  await writeFile(source, 'x'.repeat(100));
  const before = await readFile(source);
  const cuts = [];
  const cut = async (ffmpeg, args) => { cuts.push(args); await writeFile(args.at(-1), 'the cut part'); return true; };
  const noCompressor = () => assert.fail('Video Compressor ran');
  // The copied part runs from the keyframe before the start: 33 s long for 10-40.
  const h264 = async (tools, file) => ({ ...(await READY()), duration: file === source ? 60 : 33 });
  const range = { start: 10, end: 40 };
  const done = await exportForDiscord({ source, limitMb: 0, outputDir, cache, compressor: null, run: noCompressor, range, tools: { ffmpeg: 'ff.exe' }, cut, probeFile: h264 });
  assert.equal(done.status, 'Completed');
  assert.equal(done.output, path.join(outputDir, 'clip 0m10s-0m40s-original.mp4'));
  assert.deepEqual([done.method, done.starts, done.bytes], ['copy', 7, 12]);
  assert.equal(await readFile(done.output, 'utf8'), 'the cut part');
  assert.equal(cuts.length, 1);
  assert.ok(cuts[0].includes('copy') && !cuts[0].includes('libx264'));
  assert.equal(existsSync(cuts[0].at(-1)), false);
  assert.deepEqual(await readFile(source), before);
  // Reused with how it was made; at 10 MB it is a separate export.
  const reused = await exportForDiscord({ source, limitMb: 0, outputDir, cache, run: noCompressor, range, tools: {}, cut, probeFile: h264 });
  assert.deepEqual([reused.reused, reused.method, reused.starts], [true, 'copy', 7]);
  const { run } = await fakeCompressor(dir);
  const sized = await exportForDiscord({ source, limitMb: 10, outputDir, cache, compressor: 'cli', run, range, tools: {}, cut, probeFile: READY });
  assert.deepEqual([sized.reused, sized.output], [false, path.join(outputDir, 'clip 0m10s-0m40s-discord.mp4')]);
  assert.ok(cuts.at(-1).includes('libx264'));
  // HEVC can't be copied into a Discord clip: it is re-encoded (and never overwrites the first export).
  const hevc = async () => ({ duration: 60, video: { codec: 'hevc', pixFmt: 'yuv420p10le' }, audio: { codec: 'aac' } });
  const encoded = await exportForDiscord({ source, limitMb: 0, outputDir, cache: new ExportCache(path.join(dir, 'other.json')), run: noCompressor, range, tools: {}, cut, probeFile: hevc });
  assert.deepEqual([encoded.method, encoded.starts, encoded.output], ['encode', 10, path.join(outputDir, 'clip 0m10s-0m40s-original-2.mp4')]);
  assert.ok(cuts.at(-1).includes('libx264'));
  // A copy that doesn't come out Discord-ready is cut again, re-encoded.
  let probes = 0;
  const odd = async () => (++probes === 1 ? READY() : { video: { codec: 'h264', pixFmt: 'yuv422p' }, audio: null });
  const n = cuts.length;
  const fixed = await exportForDiscord({ source, limitMb: 0, outputDir, cache, run: noCompressor, range: { start: 2, end: 6 }, tools: {}, cut, probeFile: odd });
  assert.equal(fixed.method, 'encode');
  assert.deepEqual([cuts[n].includes('copy'), cuts[n + 1].includes('libx264')], [true, true]);
  // Where it starts comes from the picture's own length (to 0.1 s), not the file's, which runs on with sound.
  const measured = async (tools, file) => (file === source ? READY() : { ...(await READY()), duration: 31.2, video: { codec: 'h264', pixFmt: 'yuv420p', duration: 30.97 } });
  const atKeyframe = await exportForDiscord({ source, limitMb: 0, outputDir, cache, run: noCompressor, range: { start: 10, end: 40 }, tools: {}, cut, probeFile: measured,
    ...{ cache: new ExportCache(path.join(dir, 'third.json')) } });
  assert.deepEqual([atKeyframe.method, atKeyframe.starts], ['copy', 9]);
  // An Original cached before copies existed (no method: a re-encode) is made again, as a copy.
  const legacyCache = new ExportCache(path.join(dir, 'legacy.json'));
  const legacyOut = path.join(outputDir, 'legacy.mp4');
  await writeFile(legacyOut, 'old re-encode');
  await legacyCache.add(source, 0, legacyOut, range);
  const remade = await exportForDiscord({ source, limitMb: 0, outputDir, cache: legacyCache, run: noCompressor, range, tools: {}, cut, probeFile: h264 });
  assert.deepEqual([remade.reused, remade.method], [false, 'copy']);
  assert.notEqual(remade.output, legacyOut);
  assert.equal((await legacyCache.find(source, 0, range)).method, 'copy');
  // Canceled while cutting: nothing is made. The whole video has no Original.
  assert.equal((await exportForDiscord({ source, limitMb: 0, outputDir, cache, run: noCompressor, range: { start: 1, end: 5 }, tools: {}, cut: async () => false, probeFile: h264 })).status, 'Canceled');
  assert.equal((await exportForDiscord({ source, limitMb: 0, outputDir, cache, run: noCompressor })).status, 'Failed');
});

test('copyClipArgs copies the streams without re-encoding, from the keyframe before the start', () => {
  const args = copyClipArgs({ input: 'C:\\v\\a.mp4', start: 5.3, end: 15.3, output: 'T:\\o.mp4' });
  assert.deepEqual(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 6), ['-ss', '5.300', '-i', 'C:\\v\\a.mp4', '-t', '10.000']);
  assert.deepEqual(args.slice(args.indexOf('-c'), args.indexOf('-c') + 2), ['-c', 'copy']);
  assert.ok(args.includes('make_zero') && args.includes('0:a:0?') && !args.includes('libx264') && args.at(-1) === 'T:\\o.mp4');
  assert.ok(copyClipArgs({ input: 'a', start: 0, end: 5, output: 'o', audio: false }).includes('-an'));
});

test('share at Original: only for a part, needs FFmpeg but not Video Compressor', async (t) => {
  const { post, settle, at, outDir, status } = await shareServer(t, { compressor: null, tools: { ffmpeg: 'ff.exe', ffprobe: 'fp.exe' } });
  assert.equal((await status()).ffmpeg, true);
  const whole = await post('/api/share', { path: at('clip.mkv'), limitMb: 0 });
  assert.equal(whole.status, 400);
  assert.match(whole.body.error, /part/);
  // Without the compressor a size is refused, Original is not.
  assert.equal((await post('/api/share', { path: at('clip.mkv'), limitMb: 10, start: 5, end: 20 })).status, 503);
  const job = await settle((await post('/api/share', { path: at('clip.mkv'), limitMb: 0, start: 5, end: 20 })).body.job.id);
  assert.deepEqual([job.state, job.limitMb, job.output, job.copied, job.method], ['done', 0, path.join(outDir, 'clip 0m05s-0m20s-original.mp4'), true, 'copy']);
  const listed = (await status()).exports[0];
  assert.deepEqual([listed.limitMb, listed.clip, listed.method], [0, true, 'copy']);
  const noTools = await shareServer(t, { compressor: null });
  assert.equal((await noTools.post('/api/share', { path: noTools.at('clip.mkv'), limitMb: 0, start: 5, end: 20 })).status, 503);
  assert.equal((await noTools.status()).ffmpeg, false);
});
