import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isVideo, findVideos, pickVideo, loadHistory, saveHistory, openCommand } from '../src/randomvideo.mjs';
import { parseArgs } from '../src/cli.mjs';

async function tempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'randomvideo-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('isVideo recognizes extensions without regard to case', () => {
  assert.equal(isVideo('movie.MP4'), true);
  assert.equal(isVideo('movie.mKv'), true);
  assert.equal(isVideo('notes.txt'), false);
  assert.equal(isVideo('captions.srt'), false);
});

test('findVideos sorts absolute paths, deduplicates and skips hidden and missing folders', async (t) => {
  const dir = await tempDir(t);
  await mkdir(path.join(dir, 'sub'));
  await mkdir(path.join(dir, '.hidden'));
  for (const name of ['z.MP4', 'a.mkv', 'notes.txt', 'captions.srt', 'sub/nested.webm', '.hidden/secret.mp4']) {
    await writeFile(path.join(dir, name), '');
  }
  const top = ['a.mkv', 'z.MP4'].map((name) => path.join(dir, name)).sort();
  const all = [...top, path.join(dir, 'sub', 'nested.webm')].sort();
  assert.deepEqual(await findVideos([dir, dir, path.join(dir, 'missing')]), all);
  assert.deepEqual(await findVideos([dir], { recursive: false }), top);
  assert.deepEqual(await findVideos([path.join(dir, 'missing')]), []);
});

test('pickVideo never picks avoided videos, starting a new round without them when needed', () => {
  const avoid = new Set(['a', 'b']);
  // c is the only allowed one; it has played this round, so a new round starts with it.
  assert.deepEqual(pickVideo(['a', 'b', 'c'], ['c'], () => 0, avoid), { video: 'c', played: ['c'] });
  assert.deepEqual(pickVideo(['a', 'b', 'c', 'd'], ['c'], () => 0, avoid), { video: 'd', played: ['c', 'd'] });
  // Everything avoided: nothing to pick, history unchanged.
  assert.deepEqual(pickVideo(['a', 'b'], ['a'], () => 0, avoid), { video: null, played: ['a'] });
});

test('pickVideo completes rounds and avoids an immediate repeat at the boundary', () => {
  const videos = ['a', 'b', 'c'];
  let played = [];
  const picks = [];
  for (let i = 0; i < videos.length * 2; i++) {
    const result = pickVideo(videos, played, () => 0);
    picks.push(result.video);
    played = result.played;
  }
  assert.deepEqual(new Set(picks.slice(0, 3)), new Set(videos));
  assert.deepEqual(new Set(picks.slice(3, 6)), new Set(videos));
  assert.notEqual(picks[2], picks[3]);
  assert.deepEqual(pickVideo(videos, ['gone', 'a'], () => 0), { video: 'b', played: ['a', 'b'] });
  assert.equal(pickVideo(videos, [], () => 0.9999).video, 'c');
  assert.equal(pickVideo([], [], () => 0).video, null);
});

test('history round trips and missing or corrupt history is empty', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'nested', 'history.json');
  assert.deepEqual(await loadHistory(file), []);
  await saveHistory(file, ['one', 'two']);
  assert.deepEqual(await loadHistory(file), ['one', 'two']);
  await writeFile(file, '{broken');
  assert.deepEqual(await loadHistory(file), []);
});

test('openCommand passes the path unchanged to the platform launcher', () => {
  const file = 'C:\\Videos\\a space & 100%, clip.mp4';
  assert.deepEqual(openCommand(file, 'win32'), ['rundll32.exe', ['shell32.dll,ShellExec_RunDLL', file]]);
  assert.deepEqual(openCommand(file, 'darwin'), ['open', [file]]);
  assert.deepEqual(openCommand(file, 'linux'), ['xdg-open', [file]]);
});

test('parseArgs handles flags and folders and rejects unknown options', () => {
  assert.deepEqual(parseArgs(['--list', '--dry-run', '--no-recurse', '--reset', '-h', 'one', 'two']), {
    folders: ['one', 'two'], list: true, dryRun: true, recursive: false, reset: true, help: true,
  });
  assert.equal(parseArgs(['--help']).help, true);
  assert.deepEqual(parseArgs([]), { folders: [], list: false, dryRun: false, recursive: undefined, reset: false, help: false });
  assert.throws(() => parseArgs(['--unknown']), /Unknown option/);
});
