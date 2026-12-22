import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run } from '../src/cli.mjs';

// A temp folder with videos, plus a separate history and (absent) config file. Never opens a real player.
async function setup(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'randomvideo-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const videos = path.join(root, 'videos');
  await mkdir(videos);
  for (const name of ['a.mp4', 'b.mkv', 'c.webm']) await writeFile(path.join(videos, name), '');
  const opened = [];
  const env = {
    config: path.join(root, 'config.json'),
    history: path.join(root, 'history.json'),
    open: async (file) => { opened.push(file); },
    log: () => {},
    error: () => {},
  };
  return { root, videos, opened, env };
}

for (const flag of ['--list', '--dry-run']) {
  test(`--reset with ${flag} leaves the history file untouched`, async (t) => {
    const { videos, opened, env } = await setup(t);
    const before = JSON.stringify({ played: [path.join(videos, 'a.mp4')] }) + '\n';
    await writeFile(env.history, before);
    assert.equal(await run(['--reset', flag, videos], env), 0);
    assert.equal(await readFile(env.history, 'utf8'), before);
    assert.deepEqual(opened, []);
  });
}

test('--reset alone clears the history before playing', async (t) => {
  const { videos, opened, env } = await setup(t);
  const all = ['a.mp4', 'b.mkv', 'c.webm'].map((n) => path.resolve(videos, n));
  await writeFile(env.history, JSON.stringify({ played: all.slice(0, 2) }));
  assert.equal(await run(['--reset', videos], env), 0);
  const { played } = JSON.parse(await readFile(env.history, 'utf8'));
  assert.deepEqual(played, opened);
  assert.equal(played.length, 1);
});

test('plays every video once before repeating and records each play', async (t) => {
  const { videos, opened, env } = await setup(t);
  for (let i = 0; i < 3; i++) assert.equal(await run([videos], env), 0);
  assert.equal(new Set(opened).size, 3);
  const { played } = JSON.parse(await readFile(env.history, 'utf8'));
  assert.deepEqual(played, opened);
});

test('no videos found returns 1 and opens nothing', async (t) => {
  const { root, opened, env } = await setup(t);
  assert.equal(await run([path.join(root, 'missing')], env), 1);
  assert.deepEqual(opened, []);
});

test('configured folder scope applies exclusions and the games-and-programs rule', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'randomvideo-cli-scope-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const big = Buffer.alloc(1024 * 1024 + 1);
  for (const name of ['keep/a.mp4', 'skip/b.mp4', 'Program Files/c.mp4']) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), big);
  }
  const config = path.join(root, 'config.json');
  await writeFile(config, JSON.stringify({ scope: 'folders', folders: [root], exclude: [path.join(root, 'skip')] }));
  const lines = [];
  const env = { config, history: path.join(root, 'h.json'), open: async () => {}, log: (l) => lines.push(l), error: () => {} };
  assert.equal(await run(['--list'], env), 0);
  assert.match(lines[0], /^1 videos/);
  assert.match(lines[1], /keep[\\/]a\.mp4$/);

  // Folders named on the command line still honor the configured exclusions.
  lines.length = 0;
  assert.equal(await run(['--list', root], env), 0);
  assert.match(lines[0], /^2 videos/);
});

test('--no-recurse limits a configured folder scope to the folder itself', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'randomvideo-cli-norec-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const big = Buffer.alloc(1024 * 1024 + 1);
  await mkdir(path.join(root, 'nested'), { recursive: true });
  await writeFile(path.join(root, 'top.mp4'), big);
  await writeFile(path.join(root, 'nested', 'deep.mp4'), big);
  const config = path.join(root, 'config.json');
  await writeFile(config, JSON.stringify({ scope: 'folders', folders: [root] }));
  const lines = [];
  const env = { config, history: path.join(root, 'h.json'), open: async () => {}, log: (l) => lines.push(l), error: () => {} };
  assert.equal(await run(['--list'], env), 0);
  assert.match(lines[0], /^2 videos/);
  lines.length = 0;
  assert.equal(await run(['--list', '--no-recurse'], env), 0);
  assert.match(lines[0], /^1 videos/);
  assert.match(lines[1], /top\.mp4$/);
});
