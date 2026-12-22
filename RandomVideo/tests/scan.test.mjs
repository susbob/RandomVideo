import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { scanRoots, VideoIndex, isExcluded } from '../src/scan.mjs';

const MB = Buffer.alloc(1024 * 1024 + 1);

async function tree(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'randomvideo-scan-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = {
    'a.mp4': MB, 'Movies/b.mkv': MB, 'Movies/deep/c.avi': MB, 'tiny.mp4': Buffer.alloc(48), 'notes.txt': MB,
    'AppData/cache.webm': MB, 'Windows/x.wmv': MB, '.hidden/d.mp4': MB, 'node_modules/e.mp4': MB,
    'Skipped/f.mp4': MB, '$Recycle.Bin/g.mp4': MB,
  };
  for (const [name, data] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), data);
  }
  return root;
}

test('scanRoots finds videos and skips system, hidden, excluded and tiny files', async (t) => {
  const root = await tree(t);
  const folders = [];
  const found = await scanRoots([root], { exclude: [path.join(root, 'skipped')], onFolder: (d) => folders.push(d) });
  assert.deepEqual(found.map((f) => path.relative(root, f)).sort(),
    ['Movies/b.mkv', 'Movies/deep/c.avi', 'a.mp4'].map((p) => p.split('/').join(path.sep)).sort());
  assert.ok(folders.length >= 3);
  const shallow = await scanRoots([root], { recursive: false });
  assert.deepEqual(shallow.map((f) => path.basename(f)), ['a.mp4']);
  assert.deepEqual(await scanRoots([path.join(root, 'missing')]), []);
});

test('isExcluded matches the folder and what is inside it, not look-alike names', () => {
  const ex = [path.resolve('C:/Games')];
  assert.ok(isExcluded(path.resolve('C:/Games'), ex));
  assert.ok(isExcluded(path.resolve('C:/games/Steam'), ex));
  assert.ok(!isExcluded(path.resolve('C:/Games2'), ex));
});

test('VideoIndex scans in the background, saves, reloads, and keeps the old list during a rescan', async (t) => {
  const root = await tree(t);
  const file = path.join(root, 'index', 'library.json');
  const index = new VideoIndex({ file });
  const target = { roots: [root], exclude: [], recursive: true };
  assert.equal(index.matches(target), false);
  const scanning = index.scan(target);
  assert.equal(index.status().running, true);
  await scanning;
  assert.equal(index.status().running, false);
  // a.mp4, Movies/b.mkv, Movies/deep/c.avi, Skipped/f.mp4 (nothing excluded here).
  assert.equal(index.videos().length, 4);
  assert.ok(index.status().finishedAt);

  const reloaded = await new VideoIndex({ file }).load();
  assert.ok(reloaded.matches(target));
  assert.deepEqual(reloaded.videos(), index.videos());

  // A rescan of the same roots never empties the pool, even before it finds anything.
  const again = reloaded.scan(target);
  assert.equal(reloaded.videos().length, 4);
  await again;

  // remove() takes a gone file out of the pool right away.
  reloaded.remove(reloaded.videos()[0]);
  assert.equal(reloaded.videos().length, 3);

  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(saved.roots, [root]);
  assert.equal(saved.videos.length, 4);
});

test('a scan for different roots replaces the pool', async (t) => {
  const root = await tree(t);
  const index = new VideoIndex();
  await index.scan({ roots: [root] });
  await index.scan({ roots: [path.join(root, 'Movies')] });
  assert.deepEqual(index.videos().map((f) => path.basename(f)).sort(), ['b.mkv', 'c.avi']);
});

test('game and program folders are skipped unless includeApps, and .ts files must be real transport streams', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'randomvideo-apps-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const packet = Buffer.alloc(188);
  packet[0] = 0x47;
  const transport = Buffer.concat(Array.from({ length: 6000 }, () => packet));
  const typescript = Buffer.concat([Buffer.from('export const x: number = 1;\n'), MB]);
  const files = {
    'Program Files/Game/intro.mp4': MB, 'SteamLibrary/steamapps/common/G/cut.webm': MB, 'XboxGames/x.mp4': MB,
    'Clips/match.mp4': MB, 'Clips/broadcast.ts': transport, 'Code/huge.d.ts': typescript, 'Code/mod.mts': typescript,
  };
  for (const [name, data] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), data);
  }
  const rel = (list) => list.map((f) => path.relative(root, f).split(path.sep).join('/')).sort();
  assert.deepEqual(rel(await scanRoots([root])), ['Clips/broadcast.ts', 'Clips/match.mp4']);
  assert.deepEqual(rel(await scanRoots([root], { includeApps: true })), [
    'Clips/broadcast.ts', 'Clips/match.mp4', 'Program Files/Game/intro.mp4', 'SteamLibrary/steamapps/common/G/cut.webm', 'XboxGames/x.mp4']);
  const index = new VideoIndex();
  await index.scan({ roots: [root] });
  assert.equal(index.matches({ roots: [root] }), true);
  assert.equal(index.matches({ roots: [root], includeApps: true }), false);
});

test('an excluded root, or a root inside an excluded folder, is not scanned', async (t) => {
  const root = await tree(t);
  assert.deepEqual(await scanRoots([root], { exclude: [root] }), []);
  assert.deepEqual(await scanRoots([path.join(root, 'Movies', 'deep')], { exclude: [path.join(root, 'Movies')] }), []);
  assert.equal((await scanRoots([root, path.join(root, 'Movies')], { exclude: [path.join(root, 'Movies')] })).length, 2);
});
