import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp, findAppBrowser, runningInstance, parseRange, windowArgs } from '../src/server.mjs';

const content = (name) => Buffer.from(`${name}:${'0123456789'.repeat(10)}`);

// A running server over temp folders. Nothing real is opened, picked or revealed.
async function setup(t, { names = ['a.mp4', 'b.mkv', 'c.webm'], config } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'randomvideo-server-'));
  const videos = path.join(root, 'videos');
  const uiDir = path.join(root, 'ui');
  await mkdir(videos);
  await mkdir(uiDir);
  await writeFile(path.join(uiDir, 'index.html'), '<!doctype html><title>RandomVideo</title>');
  for (const name of names) await writeFile(path.join(videos, name), content(name));
  const opened = [];
  const revealed = [];
  const paths = {
    config: path.join(root, 'config.json'),
    history: path.join(root, 'history.json'),
    unplayable: path.join(root, 'unplayable.json'),
    favorites: path.join(root, 'favorites.json'),
    open: async (file) => { opened.push(file); },
    minBytes: 0,
  };
  await writeFile(paths.config, typeof config === 'string' ? config : JSON.stringify(config ?? { folders: [videos] }));
  const server = http.createServer(createApp({
    paths, uiDir, pickFolder: async () => 'D:\\Picked', reveal: (file) => revealed.push(file),
  }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.close();
    await rm(root, { recursive: true, force: true });
  });
  const post = async (route, body = {}, headers = { 'X-RandomVideo': '1', 'Content-Type': 'application/json' }) => {
    const res = await fetch(base + route, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const get = async (route, headers = {}) => {
    const res = await fetch(base + route, { headers });
    return { status: res.status, headers: res.headers, type: res.headers.get('content-type'), bytes: Buffer.from(await res.arrayBuffer()) };
  };
  const at = (name) => path.join(videos, name);
  return { root, videos, paths, opened, revealed, base, post, get, at };
}

test('state lists folders, totals, auto and an empty round', async (t) => {
  const { videos, get } = await setup(t);
  const { status, bytes } = await get('/api/state');
  assert.equal(status, 200);
  const state = JSON.parse(bytes);
  assert.deepEqual(state.folders, [{ path: videos, exists: true }]);
  assert.equal(state.total, 3);
  assert.equal(state.played, 0);
  assert.equal(state.remaining, 3);
  assert.equal(state.current, null);
  assert.equal(state.usingDefault, false);
  assert.equal(state.auto, false);
  assert.equal(state.unplayable, 0);
});

test('next plays each video once per round in the window and opens no external player', async (t) => {
  const { opened, post } = await setup(t);
  const picks = [];
  let last;
  for (let i = 0; i < 3; i++) {
    last = await post('/api/next');
    assert.equal(last.status, 200);
    assert.match(last.body.video.url, /^\/media\/[0-9a-f]{24}\//);
    picks.push(last.body.video.path);
  }
  assert.equal(new Set(picks).size, 3);
  assert.deepEqual(opened, []);
  assert.equal(last.body.state.current.path, picks[2]);
  assert.equal(last.body.state.played, 3);
  assert.equal(last.body.state.remaining, 0);
  assert.deepEqual(last.body.state.recent.map((v) => v.path), [...picks].reverse());
  // The fourth starts a new round.
  assert.equal((await post('/api/next')).body.state.played, 1);
});

test('overlapping nexts from two windows never pick the same video or lose history', async (t) => {
  const { paths, post } = await setup(t, { names: ['a.mp4', 'b.mp4', 'c.mp4', 'd.mp4', 'e.mp4', 'f.mp4'] });
  const results = await Promise.all(Array.from({ length: 6 }, () => post('/api/next')));
  const picks = results.map((r) => r.body.video.path);
  assert.equal(new Set(picks).size, 6);
  const { played } = JSON.parse(await readFile(paths.history, 'utf8'));
  assert.equal(new Set(played).size, 6);
});

test('a window session never gets a video it has shown again, unless it is a favorite', async (t) => {
  const { paths, post, at } = await setup(t);
  const session = 'window-one-0001';
  const picks = [];
  for (let i = 0; i < 3; i++) picks.push((await post('/api/next', { session })).body.video.path);
  assert.equal(new Set(picks).size, 3);
  // Everything has been shown: a new round would repeat them, so this session gets nothing.
  const done = await post('/api/next', { session });
  assert.equal(done.status, 404);
  assert.match(done.body.error, /watched all 3 videos since this window opened/);
  assert.equal(done.body.code, 'session-done');
  // Another window is a new session and starts a new round.
  assert.equal((await post('/api/next', { session: 'window-two-0002' })).status, 200);
  // A favorite may come up again in the first session.
  const fav = await post('/api/favorite', { path: at('b.mkv'), favorite: true });
  assert.equal(fav.status, 200);
  assert.deepEqual(fav.body.state.favorites.map((v) => v.path), [at('b.mkv')]);
  assert.deepEqual(JSON.parse(await readFile(paths.favorites, 'utf8')).favorites, [at('b.mkv')]);
  const again = await post('/api/next', { session });
  assert.equal(again.status, 200);
  assert.equal(again.body.video.path, at('b.mkv'));
  // Unfavorited, it is shown-and-done again.
  const off = await post('/api/favorite', { path: at('b.mkv'), favorite: false });
  assert.deepEqual(off.body.state.favorites, []);
  assert.equal((await post('/api/next', { session })).status, 404);
  // A chosen video (previous, recently played) still plays on request.
  assert.equal((await post('/api/select', { path: at('a.mp4'), session })).status, 200);
});

test('favorite only accepts library videos and a true/false value, and keeps other folders\' favorites', async (t) => {
  const { paths, post, at } = await setup(t);
  assert.equal((await post('/api/favorite', { path: 'C:\\Windows\\notepad.exe', favorite: true })).status, 400);
  assert.equal((await post('/api/favorite', { path: at('a.mp4'), favorite: 'yes' })).status, 400);
  await writeFile(paths.favorites, JSON.stringify({ favorites: ['Z:\\elsewhere\\x.mp4'] }));
  const res = await post('/api/favorite', { path: at('a.mp4'), favorite: true });
  assert.deepEqual(res.body.state.favorites.map((v) => v.path), [at('a.mp4')]);
  assert.deepEqual(JSON.parse(await readFile(paths.favorites, 'utf8')).favorites, ['Z:\\elsewhere\\x.mp4', at('a.mp4')]);
});

test('next without a session id, or with a malformed one, keeps the plain round behavior', async (t) => {
  const { post } = await setup(t);
  for (let i = 0; i < 4; i++) assert.equal((await post('/api/next', { session: i % 2 ? 'bad id!' : undefined })).status, 200);
});

test('media streams the whole file or a byte range, and only for handed-out ids', async (t) => {
  const { post, get } = await setup(t);
  const { video } = (await post('/api/select', { path: path.join((await post('/api/next')).body.video.folder, 'a.mp4') })).body;
  const whole = await get(video.url);
  assert.equal(whole.status, 200);
  assert.equal(whole.type, 'video/mp4');
  assert.equal(whole.headers.get('accept-ranges'), 'bytes');
  assert.deepEqual(whole.bytes, content('a.mp4'));

  const size = content('a.mp4').length;
  const part = await get(video.url, { Range: 'bytes=10-19' });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 10-19/${size}`);
  assert.deepEqual(part.bytes, content('a.mp4').subarray(10, 20));
  assert.deepEqual((await get(video.url, { Range: 'bytes=-5' })).bytes, content('a.mp4').subarray(size - 5));
  assert.equal((await get(video.url, { Range: `bytes=${size + 10}-` })).status, 416);

  assert.equal((await get(`/media/${'0'.repeat(24)}/a.mp4`)).status, 404);
  assert.equal((await get('/media/../config.json')).status, 404);
});

test('the same video keeps the same media URL', async (t) => {
  const { post, at } = await setup(t);
  const first = (await post('/api/select', { path: at('b.mkv') })).body.video;
  const again = (await post('/api/select', { path: at('b.mkv') })).body.video;
  assert.equal(first.url, again.url);
  assert.match(first.url, /\/b\.mkv$/);
});

test('POSTs without the app header or JSON type are refused', async (t) => {
  const { paths, post } = await setup(t);
  assert.equal((await post('/api/next', {}, { 'Content-Type': 'application/json' })).status, 403);
  assert.equal((await post('/api/next', {}, { 'X-RandomVideo': '1', 'Content-Type': 'text/plain' })).status, 415);
  await assert.rejects(readFile(paths.history));
});

test('requests addressed to another host name are refused', async (t) => {
  const { base } = await setup(t);
  const status = await new Promise((resolve, reject) => {
    const req = http.request(`${base}/api/state`, { headers: { Host: 'evil.example' } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(status, 403);
});

test('select, open-external and reveal only accept videos in the library', async (t) => {
  const { opened, revealed, post, at, paths } = await setup(t);
  const outside = path.join(os.tmpdir(), 'not-in-library.mp4');
  for (const route of ['/api/select', '/api/open-external', '/api/reveal', '/api/unplayable']) {
    assert.equal((await post(route, { path: outside })).status, 400, route);
  }
  assert.deepEqual(opened, []);
  assert.deepEqual(revealed, []);

  const selected = await post('/api/select', { path: at('b.mkv') });
  assert.equal(selected.body.state.current.path, at('b.mkv'));
  assert.deepEqual(opened, []);

  const before = await readFile(paths.history, 'utf8');
  assert.deepEqual((await post('/api/open-external', { path: at('c.webm') })).body, { ok: true });
  assert.deepEqual(opened, [at('c.webm')]);
  assert.equal(await readFile(paths.history, 'utf8'), before);

  assert.deepEqual((await post('/api/reveal', { path: at('b.mkv') })).body, { ok: true });
  assert.deepEqual(revealed, [at('b.mkv')]);
});

test('videos marked unplayable are skipped by next until cleared', async (t) => {
  const { post, at } = await setup(t);
  await post('/api/select', { path: at('a.mp4') });
  await post('/api/select', { path: at('b.mkv') });
  const marked = await post('/api/unplayable', { path: at('b.mkv') });
  assert.equal(marked.body.state.unplayable, 1);
  assert.equal(marked.body.state.total, 2);
  // A video that couldn't play isn't 'current' or 'recently played'.
  assert.equal(marked.body.state.current.path, at('a.mp4'));
  assert.deepEqual(marked.body.state.recent.map((v) => v.path), [at('a.mp4')]);
  assert.equal(marked.body.state.played, 1);
  for (let i = 0; i < 6; i++) assert.notEqual((await post('/api/next')).body.video.path, at('b.mkv'));

  await post('/api/unplayable', { path: at('a.mp4') });
  await post('/api/unplayable', { path: at('c.webm') });
  const none = await post('/api/next');
  assert.equal(none.status, 404);
  assert.match(none.body.error, /None of your videos can play/);

  const cleared = await post('/api/unplayable/clear');
  assert.equal(cleared.body.state.unplayable, 0);
  assert.equal(cleared.body.state.total, 3);
  assert.equal((await post('/api/next')).status, 200);
});

test('auto mode is saved in config.json next to the folders', async (t) => {
  const { videos, paths, post } = await setup(t);
  const { body } = await post('/api/settings', { auto: true });
  assert.equal(body.state.auto, true);
  assert.deepEqual(JSON.parse(await readFile(paths.config, 'utf8')), { folders: [videos], auto: true });
  assert.equal((await post('/api/settings', { auto: 'yes' })).status, 400);
  assert.equal((await post('/api/settings', { auto: false })).body.state.auto, false);
  const apps = await post('/api/settings', { includeApps: true });
  assert.equal(apps.body.state.includeApps, true);
  assert.equal(apps.body.state.auto, false);
  assert.equal((await post('/api/settings', {})).status, 400);
});

test('reset starts a new round', async (t) => {
  const { post } = await setup(t);
  await post('/api/next');
  const { body } = await post('/api/reset');
  assert.equal(body.state.played, 0);
  assert.equal(body.state.current, null);
});

test('folders are saved to config.json and missing ones are flagged', async (t) => {
  const { root, videos, paths, post } = await setup(t);
  const missing = path.join(root, 'missing');
  const { status, body } = await post('/api/folders', { folders: [videos, missing, videos, '  '], recursive: false });
  assert.equal(status, 200);
  assert.deepEqual(body.state.folders, [{ path: videos, exists: true }, { path: missing, exists: false }]);
  assert.equal(body.state.recursive, false);
  const saved = JSON.parse(await readFile(paths.config, 'utf8'));
  assert.deepEqual(saved, { folders: [videos, missing], recursive: false });
  assert.equal((await post('/api/folders', { folders: 'C:\\' })).status, 400);
});

test('no videos: next returns 404', async (t) => {
  const { post } = await setup(t, { names: [] });
  const { status, body } = await post('/api/next');
  assert.equal(status, 404);
  assert.match(body.error, /No videos found/);
});

test('pick-folder, heartbeat, the page, removed and unknown routes', async (t) => {
  const { post, get } = await setup(t);
  assert.deepEqual((await post('/api/pick-folder')).body, { path: 'D:\\Picked' });
  assert.deepEqual((await post('/api/heartbeat')).body, { ok: true });
  const page = await get('/');
  assert.equal(page.status, 200);
  assert.match(page.type, /text\/html/);
  assert.match(page.bytes.toString(), /RandomVideo/);
  assert.equal((await get('/nope')).status, 404);
  assert.equal((await get('/../config.json')).status, 404);
  assert.equal((await post('/api/play')).status, 404);
  assert.equal((await post('/api/play-file')).status, 404);
});

test('health answers without reading the library, and runningInstance uses it', async (t) => {
  const { root, base, get } = await setup(t, { config: '{ not json' });
  assert.equal((await get('/api/state')).status, 500);
  const health = await get('/api/health');
  assert.equal(health.status, 200);
  assert.equal(JSON.parse(health.bytes).app, 'RandomVideo');

  const instance = path.join(root, 'ui.json');
  assert.equal(await runningInstance(instance), null);
  await writeFile(instance, JSON.stringify({ port: Number(new URL(base).port) }));
  assert.equal(await runningInstance(instance), `${base}/`);

  // Another program now on that port isn't mistaken for RandomVideo.
  const other = http.createServer((req, res) => res.end('{}'));
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  t.after(() => other.close());
  await writeFile(instance, JSON.stringify({ port: other.address().port }));
  assert.equal(await runningInstance(instance), null);
});

test('parseRange handles open, suffix, clamped, invalid and unsupported ranges', () => {
  assert.deepEqual(parseRange('bytes=0-', 100), [0, 99]);
  assert.deepEqual(parseRange('bytes=10-19', 100), [10, 19]);
  assert.deepEqual(parseRange('bytes=90-500', 100), [90, 99]);
  assert.deepEqual(parseRange('bytes=-10', 100), [90, 99]);
  assert.deepEqual(parseRange('bytes=-500', 100), [0, 99]);
  assert.equal(parseRange('bytes=100-', 100), 'invalid');
  assert.equal(parseRange('bytes=20-10', 100), 'invalid');
  assert.equal(parseRange(undefined, 100), null);
  assert.equal(parseRange('bytes=0-1,5-6', 100), null);
  assert.equal(parseRange('items=0-1', 100), null);
});

test('the window gets its own profile and may autoplay with sound', () => {
  const args = windowArgs('http://127.0.0.1:1/', 'C:\\profile');
  assert.ok(args.includes('--app=http://127.0.0.1:1/'));
  assert.ok(args.includes('--user-data-dir=C:\\profile'));
  assert.ok(args.includes('--autoplay-policy=no-user-gesture-required'));
});

test('findAppBrowser returns null when no browser is installed', () => {
  assert.equal(findAppBrowser({ ProgramFiles: path.join(os.tmpdir(), 'no-such-dir') }), null);
});

// --- conversion, damaged files, whole-computer index, stale servers ---

async function convertSetup(t, { names = ['good.mp4', 'old.avi', 'broken.mp4'] } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'randomvideo-conv-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const videos = path.join(root, 'videos');
  await mkdir(videos);
  for (const name of names) await writeFile(path.join(videos, name), content(name));
  const conversions = [];
  const paths = {
    config: path.join(root, 'config.json'), history: path.join(root, 'h.json'), unplayable: path.join(root, 'u.json'),
    open: async () => {}, tools: { ffmpeg: 'fake', ffprobe: 'fake' }, minBytes: 0,
  };
  await writeFile(paths.config, JSON.stringify({ folders: [videos] }));
  const probeFile = async (file) => (file.includes('broken') ? null
    : { duration: 60, video: { codec: file.endsWith('.avi') ? 'mpeg4' : 'h264', pixFmt: 'yuv420p' }, audio: { codec: 'aac' } });
  const convert = (tools, res, file, info, options) => {
    conversions.push({ file: path.basename(file), ...options });
    res.writeHead(200, { 'Content-Type': 'video/mp4' });
    res.end(`converted ${options.start}`);
  };
  const server = http.createServer(createApp({ paths, probeFile, convert, encoder: async () => 'h264_amf' }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (route, body = {}) => {
    const res = await fetch(base + route, { method: 'POST', headers: { 'X-RandomVideo': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { root, videos, paths, base, post, conversions, at: (n) => path.join(videos, n) };
}

test('next gives direct or convert mode with duration, and skips damaged files for good', async (t) => {
  const { post, at, paths } = await convertSetup(t);
  const seen = new Map();
  for (let i = 0; i < 6; i++) {
    const { status, body } = await post('/api/next');
    assert.equal(status, 200);
    seen.set(body.video.name, body.video);
  }
  assert.ok(!seen.has('broken.mp4'));
  assert.equal(seen.get('good.mp4').mode, 'direct');
  assert.match(seen.get('good.mp4').url, /^\/media\//);
  assert.match(seen.get('good.mp4').convertUrl, /^\/convert\//);
  assert.equal(seen.get('old.avi').mode, 'convert');
  assert.equal(seen.get('old.avi').url, seen.get('old.avi').convertUrl);
  assert.equal(seen.get('old.avi').duration, 60);
  const { played } = JSON.parse(await readFile(paths.unplayable, 'utf8'));
  assert.deepEqual(played, [at('broken.mp4')]);
});

test('select of a damaged file is refused and remembered', async (t) => {
  const { post, at } = await convertSetup(t);
  const { status, body } = await post('/api/select', { path: at('broken.mp4') });
  assert.equal(status, 422);
  assert.match(body.error, /damaged or empty/);
  assert.equal((await post('/api/next')).body.state.unplayable, 1);
});

test('the convert route starts the conversion at ?start, clamped, with the detected encoder', async (t) => {
  const { post, base, at, conversions } = await convertSetup(t);
  const { video } = (await post('/api/select', { path: at('old.avi') })).body;
  assert.equal(await (await fetch(`${base}${video.convertUrl}?start=12.5`)).text(), 'converted 12.5');
  assert.equal(await (await fetch(`${base}${video.convertUrl}?start=999`)).text(), 'converted 59.5');
  assert.equal(await (await fetch(`${base}${video.convertUrl}?start=-4`)).text(), 'converted 0');
  assert.deepEqual(conversions.map((c) => [c.file, c.encoder]), [['old.avi', 'h264_amf'], ['old.avi', 'h264_amf'], ['old.avi', 'h264_amf']]);
  assert.equal((await fetch(`${base}/convert/${'0'.repeat(24)}/x.avi`)).status, 404);
});

test('without FFmpeg every video is direct and there is no convert URL', async (t) => {
  const { post } = await setup(t);
  const { body } = await post('/api/next');
  assert.equal(body.video.mode, 'direct');
  assert.equal(body.video.convertUrl, null);
  assert.equal(body.state.converter, false);
});

test('whole-computer scope scans every drive into the index, with exclusions and rescan', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'randomvideo-pc-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const big = Buffer.alloc(1024 * 1024 + 1);
  for (const name of ['C/Users/me/Videos/a.mp4', 'C/Games/intro.mp4', 'D/Movies/b.mkv', 'D/Movies/tiny.mp4']) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), name.includes('tiny') ? 'x' : big);
  }
  const { VideoIndex } = await import('../src/scan.mjs');
  const paths = {
    config: path.join(root, 'config.json'), history: path.join(root, 'h.json'), unplayable: path.join(root, 'u.json'),
    open: async () => {}, index: new VideoIndex({ file: path.join(root, 'library.json') }),
  };
  await writeFile(paths.config, '{}');
  const drives = async () => [path.join(root, 'C'), path.join(root, 'D')];
  const app = createApp({ paths, drives });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (route, body = {}) => (await fetch(base + route, {
    method: 'POST', headers: { 'X-RandomVideo': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();

  await app.refreshIndex();
  await paths.index.scanning;
  let state = await (await fetch(`${base}/api/state`)).json();
  assert.equal(state.scope, 'computer');
  assert.deepEqual(state.folders.map((f) => path.basename(f.path)), ['C', 'D']);
  assert.equal(state.total, 3);
  assert.equal(state.scan.running, false);
  assert.ok(state.scan.finishedAt);

  state = (await post('/api/exclude', { exclude: [path.join(root, 'C', 'Games')] })).state;
  await paths.index.scanning;
  state = await (await fetch(`${base}/api/state`)).json();
  assert.equal(state.total, 2);
  assert.deepEqual(state.exclude, [path.join(root, 'C', 'Games')]);

  await post('/api/folders', { folders: [path.join(root, 'D')] });
  await post('/api/scope', { scope: 'folders' });
  await paths.index.scanning;
  state = await (await fetch(`${base}/api/state`)).json();
  assert.equal(state.scope, 'folders');
  assert.equal(state.total, 1);
  assert.equal((await post('/api/scope', { scope: 'everything' })).error, "scope must be 'computer' or 'folders'");

  await post('/api/scope', { scope: 'computer' });
  const scanning = (await post('/api/rescan')).state.scan;
  assert.equal(typeof scanning.running, 'boolean');
  await paths.index.scanning;
  assert.equal((await (await fetch(`${base}/api/state`)).json()).total, 2);
});

test('health reports the code version; shutdown asks the server to quit', async (t) => {
  const { CODE_VERSION } = await import('../src/server.mjs');
  let quit = false;
  const server = http.createServer(createApp({ onShutdown: () => { quit = true; } }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await (await fetch(`${base}/api/health`)).json()).version, CODE_VERSION);
  await fetch(`${base}/api/shutdown`, { method: 'POST', headers: { 'X-RandomVideo': '1', 'Content-Type': 'application/json' }, body: '{}' });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(quit, true);
});

test('runningInstance only reuses a server running the same code', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'randomvideo-ver-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const old = http.createServer((req, res) => res.end(JSON.stringify({ app: 'RandomVideo', pid: 1 })));
  await new Promise((resolve) => old.listen(0, '127.0.0.1', resolve));
  t.after(() => old.close());
  const file = path.join(root, 'ui.json');
  await writeFile(file, JSON.stringify({ port: old.address().port }));
  const { findInstance } = await import('../src/server.mjs');
  assert.deepEqual(await findInstance(file), { url: `http://127.0.0.1:${old.address().port}/`, pid: 1, version: null });
  assert.equal(await runningInstance(file), null);
});

test('stopInstance ends an old server that has no shutdown route', async (t) => {
  const { spawn } = await import('node:child_process');
  const { stopInstance, findInstance } = await import('../src/server.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'randomvideo-stale-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'ui.json');
  // Like the servers from before /api/shutdown existed: health without a version, every POST a 404.
  const child = spawn(process.execPath, ['-e', `
    const http = require('http');
    const s = http.createServer((q, r) => { if (q.url === '/api/health') return r.end(JSON.stringify({ app: 'RandomVideo', pid: process.pid })); r.statusCode = 404; r.end('{}'); });
    s.listen(0, '127.0.0.1', () => require('fs').writeFileSync(${JSON.stringify(file)}, JSON.stringify({ port: s.address().port, pid: process.pid })));
  `], { stdio: 'ignore' });
  t.after(() => { try { child.kill(); } catch {} });
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (await findInstance(file)) break;
  }
  const stale = await findInstance(file);
  assert.equal(stale.version, null);
  const exited = new Promise((resolve) => child.on('exit', resolve));
  await stopInstance(stale, file);
  await exited;
  assert.equal(await findInstance(file), null);
});
