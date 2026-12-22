// What the CLI and the UI server share: config, play history, the library state, and playing a video.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findVideos, pickVideo, loadHistory, saveHistory, openWithDefaultApp } from './randomvideo.mjs';
import { VideoIndex, scanRoots, localDrives, isExcluded, MIN_VIDEO_BYTES } from './scan.mjs';
import { PROJECT_DIR } from './paths.mjs';
import { exportDir } from './share.mjs';

export { PROJECT_DIR };

// Where config, history and the can't-play list live. Tests pass their own temp paths and a fake `open`.
export function defaultPaths() {
  return {
    config: path.join(PROJECT_DIR, 'config.json'),
    history: path.join(PROJECT_DIR, '.local', 'history.json'),
    unplayable: path.join(PROJECT_DIR, '.local', 'unplayable.json'),
    library: path.join(PROJECT_DIR, '.local', 'library.json'),
    favorites: path.join(PROJECT_DIR, '.local', 'favorites.json'),
    exports: path.join(PROJECT_DIR, '.local', 'exports.json'),
    open: openWithDefaultApp,
  };
}

export class UserError extends Error {
  constructor(message, status = 400, code = undefined) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function loadConfig(file) {
  try {
    const data = JSON.parse(await readFile(file, 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new UserError(`config.json is not valid JSON: ${err.message}`, 500);
  }
}

async function updateConfig(file, patch) {
  const config = { ...(await loadConfig(file)), ...patch };
  await writeFile(file, JSON.stringify(config, null, 2) + '\n');
  return config;
}

export async function saveConfig(file, { folders, recursive }) {
  if (!Array.isArray(folders) || folders.some((f) => typeof f !== 'string')) {
    throw new UserError('folders must be a list of paths');
  }
  const clean = [...new Set(folders.map((f) => f.trim()).filter(Boolean).map((f) => path.resolve(f)))];
  return updateConfig(file, { folders: clean, recursive: recursive !== false });
}

// Window settings. auto: play the next random video whenever one ends. includeApps: also search the folders where
// games and programs are installed (cutscenes, trailers). Either or both may be given.
export async function saveSettings(file, settings) {
  const patch = {};
  for (const key of ['auto', 'includeApps']) {
    if (settings[key] === undefined) continue;
    if (typeof settings[key] !== 'boolean') throw new UserError(`${key} must be true or false`);
    patch[key] = settings[key];
  }
  if (!Object.keys(patch).length) throw new UserError('Nothing to change');
  return updateConfig(file, patch);
}

// Where to look: the whole computer, or only the chosen folders. Whole computer is the default; a config.json from
// before scopes existed that lists folders keeps using them.
export function scopeOf(config) {
  if (config.scope === 'computer' || config.scope === 'folders') return config.scope;
  return Array.isArray(config.folders) && config.folders.length ? 'folders' : 'computer';
}

export async function saveScope(file, { scope }) {
  if (scope !== 'computer' && scope !== 'folders') throw new UserError("scope must be 'computer' or 'folders'");
  return updateConfig(file, { scope });
}

// Folders the whole-computer scan leaves out.
export async function saveExclude(file, { exclude }) {
  if (!Array.isArray(exclude) || exclude.some((f) => typeof f !== 'string')) {
    throw new UserError('exclude must be a list of paths');
  }
  const clean = [...new Set(exclude.map((f) => f.trim()).filter(Boolean).map((f) => path.resolve(f)))];
  return updateConfig(file, { exclude: clean });
}

// What a scan covers for this config: { roots, exclude, recursive }.
export async function scanTarget(config, drives = localDrives) {
  const exclude = Array.isArray(config.exclude) ? config.exclude : [];
  const includeApps = config.includeApps === true;
  if (scopeOf(config) === 'computer') return { roots: await drives(), exclude, recursive: true, includeApps };
  return { roots: resolveFolders(config).folders, exclude, recursive: config.recursive ?? true, includeApps };
}

// The folders to search: given ones, else config.json's, else the user's Videos folder.
export function resolveFolders(config, given = []) {
  if (given.length) return { folders: given, usingDefault: false };
  if (Array.isArray(config.folders) && config.folders.length) return { folders: config.folders, usingDefault: false };
  return { folders: [path.join(os.homedir(), 'Videos')], usingDefault: true };
}

export function videoInfo(file) {
  return { path: file, name: path.basename(file), folder: path.dirname(file) };
}

function isFolder(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// Videos the window's player couldn't play (a broken file, or a format the browser lacks). Same file format as
// the history; the CLI's default player ignores this list.
async function loadUnplayable(paths) {
  return paths.unplayable ? loadHistory(paths.unplayable) : [];
}

// Favorite videos: they may come up again in a window session that has already shown them.
async function loadFavorites(paths) {
  if (!paths.favorites) return [];
  try {
    const data = JSON.parse(await readFile(paths.favorites, 'utf8'));
    return Array.isArray(data.favorites) ? data.favorites.filter((v) => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

// The videos to pick from, and the folders they come from.
// - folders given (the CLI's arguments): scan them now.
// - paths.index (the window's server keeps one): its current list, without waiting for a scan.
// - otherwise (the CLI): the chosen folders scanned now, or for the whole computer the index the window saved,
//   scanning the computer only if there is none yet.
async function collect(paths, config, given, givenRecursive) {
  const scope = given.length ? 'folders' : scopeOf(config);
  const recursive = givenRecursive ?? config.recursive ?? true;
  if (paths.index) {
    const roots = paths.index.target?.roots ?? paths.index.saved.roots;
    return { scope, recursive, folders: roots, videos: paths.index.videos(), scan: paths.index.status() };
  }
  const exclude = Array.isArray(config.exclude) ? config.exclude : [];
  if (given.length) {
    // Folders named on the command line: every video in them, minus the configured exclusions.
    const videos = (await findVideos(given, { recursive })).filter((v) => !isExcluded(path.dirname(v), exclude));
    return { scope, recursive, folders: given, videos, scan: null };
  }
  const minBytes = paths.minBytes ?? MIN_VIDEO_BYTES;
  if (scope === 'folders') {
    // The same rules as the window's index: exclusions, games and programs, the size floor.
    const target = await scanTarget(config);
    return { scope, recursive, folders: target.roots, videos: await scanRoots(target.roots, { ...target, recursive, minBytes }), scan: null };
  }
  const target = await scanTarget(config);
  const saved = paths.library ? await new VideoIndex({ file: paths.library }).load() : null;
  const videos = saved?.matches(target) && saved.saved.videos.length ? saved.saved.videos
    : await scanRoots(target.roots, { ...target, minBytes });
  return { scope, recursive: true, folders: target.roots, videos, scan: null };
}

// Everything a screen needs: the folders, the videos found and where the current round stands.
export async function loadLibrary(paths, { folders: given = [], recursive: givenRecursive } = {}) {
  const config = await loadConfig(paths.config);
  const collected = await collect(paths, config, given, givenRecursive);
  const { scope, recursive, folders, scan } = collected;
  // Discord exports are copies of videos already in the library: never pick them. (Filtered here rather than in the
  // scan, so the saved list stays valid for the scan target.)
  const exports = [exportDir(config)];
  const videos = collected.videos.filter((v) => !isExcluded(path.dirname(v), exports));
  const usingDefault = scope === 'folders' && !given.length && !(Array.isArray(config.folders) && config.folders.length);
  const inLibrary = new Set(videos);
  const played = (await loadHistory(paths.history)).filter((v) => inLibrary.has(v));
  const unplayable = (await loadUnplayable(paths)).filter((v) => inLibrary.has(v));
  const favorites = (await loadFavorites(paths)).filter((v) => inLibrary.has(v));
  return {
    config, scope, folders, usingDefault, recursive, videos, played, unplayable, favorites, scan,
    exclude: Array.isArray(config.exclude) ? config.exclude : [], converter: Boolean(paths.tools),
  };
}

// The window's state. Its counts leave out videos it can't play; `unplayable` says how many those are.
export function stateOf(library) {
  const { config = {}, scope = 'folders', folders, usingDefault, recursive, videos, played, unplayable = [], scan = null,
    exclude = [], converter = false, favorites = [] } = library;
  const skip = new Set(unplayable);
  const playable = videos.filter((v) => !skip.has(v));
  const playedHere = played.filter((v) => !skip.has(v));
  const recent = playedHere.slice(-10).reverse().map(videoInfo);
  return {
    folders: folders.map((p) => ({ path: p, exists: isFolder(p) })),
    recursive,
    usingDefault,
    total: playable.length,
    played: playedHere.length,
    remaining: playable.length - playedHere.length,
    current: recent[0] ?? null,
    recent,
    favorites: favorites.filter((v) => !skip.has(v)).map(videoInfo),
    auto: config.auto === true,
    includeApps: config.includeApps === true,
    unplayable: unplayable.length,
    scope,
    exclude,
    converter,
    scan: scan ?? { running: false, found: videos.length, folders: 0, finishedAt: null },
  };
}

export async function getState(paths) {
  return stateOf(await loadLibrary(paths));
}

function libraryFile(library, file) {
  const resolved = typeof file === 'string' ? path.resolve(file) : '';
  if (!library.videos.includes(resolved)) throw new UserError('That video is not in your folders any more');
  return resolved;
}

// Pick and open a random video in the default player, then record it. Opening comes first, so a failed open
// isn't counted as played.
export async function playRandom(paths, options = {}, random = Math.random) {
  const library = await loadLibrary(paths, options);
  if (library.videos.length === 0) {
    throw new UserError(`No videos found in: ${library.folders.join(', ')}`, 404);
  }
  const { video, played } = pickVideo(library.videos, library.played, random);
  await paths.open(video);
  await saveHistory(paths.history, played);
  return { video: videoInfo(video), state: stateOf({ ...library, played }) };
}

// The window's next random video: like playRandom, but it skips videos the window can't play and opens nothing.
// `avoid`: videos this window session has already shown; they don't come up again unless they are favorites.
export async function nextVideo(paths, random = Math.random, { avoid = [] } = {}) {
  const library = await loadLibrary(paths);
  if (library.videos.length === 0) {
    throw new UserError(`No videos found in: ${library.folders.join(', ')}`, 404);
  }
  const skip = new Set(library.unplayable);
  const playable = library.videos.filter((v) => !skip.has(v));
  if (playable.length === 0) {
    throw new UserError("None of your videos can play in this window. Open them in your default player, or choose 'Try them again'.", 404);
  }
  const favorites = new Set(library.favorites);
  const shown = new Set([...avoid].filter((v) => !favorites.has(v)));
  const { video, played } = pickVideo(playable, library.played.filter((v) => !skip.has(v)), random, shown);
  if (!video) {
    throw new UserError(`You have watched all ${playable.length} videos since this window opened. Start over to see `
      + 'them again in a new random order, or favorite the ones you want to keep coming back.', 404, 'session-done');
  }
  await saveHistory(paths.history, played);
  return { video: videoInfo(video), state: stateOf({ ...library, played }) };
}

// Play a chosen library video again: in the default player (external) or in the window. It moves to the end of
// this round's history and becomes the current one.
export async function playFile(paths, file, { external = true } = {}) {
  const library = await loadLibrary(paths);
  const resolved = libraryFile(library, file);
  if (external) await paths.open(resolved);
  const played = [...library.played.filter((v) => v !== resolved), resolved];
  await saveHistory(paths.history, played);
  return { video: videoInfo(resolved), state: stateOf({ ...library, played }) };
}

// Open a library video in the default player without touching the history.
export async function openExternal(paths, file) {
  const resolved = libraryFile(await loadLibrary(paths), file);
  await paths.open(resolved);
}

// Add a library video to the favorites, or take it off.
export async function setFavorite(paths, file, favorite) {
  if (typeof favorite !== 'boolean') throw new UserError('favorite must be true or false');
  if (!paths.favorites) throw new UserError('Favorites are not available here', 500);
  const library = await loadLibrary(paths);
  const resolved = libraryFile(library, file);
  // Favorites outside the current library (another scope's folders) are kept.
  const saved = (await loadFavorites(paths)).filter((v) => v !== resolved);
  const all = favorite ? [...saved, resolved] : saved;
  await mkdir(path.dirname(paths.favorites), { recursive: true });
  await writeFile(paths.favorites, JSON.stringify({ favorites: all }, null, 2) + '\n');
  const inLibrary = new Set(library.videos);
  return stateOf({ ...library, favorites: all.filter((v) => inLibrary.has(v)) });
}

export async function markUnplayable(paths, file) {
  const library = await loadLibrary(paths);
  const resolved = libraryFile(library, file);
  const unplayable = [...new Set([...library.unplayable, resolved])];
  await saveHistory(paths.unplayable, unplayable);
  return stateOf({ ...library, unplayable });
}

export async function clearUnplayable(paths) {
  await saveHistory(paths.unplayable, []);
  return getState(paths);
}

export async function resetHistory(paths) {
  await saveHistory(paths.history, []);
}
