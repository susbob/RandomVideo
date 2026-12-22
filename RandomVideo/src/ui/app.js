const $ = (selector) => document.querySelector(selector);
const video = $('#video');
const icons = {
  play: 'm8 5 11 7-11 7Z', pause: 'M8 5v14M16 5v14',
  previous: 'm19 5-10 7 10 7ZM5 5v14', next: 'm5 5 10 7-10 7ZM19 5v14',
  volume: 'm11 5-6 4H2v6h3l6 4ZM15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14',
  muted: 'm11 5-6 4H2v6h3l6 4ZM16 9l6 6m0-6-6 6',
  folder: 'M3 7V4h6l3 3h9v13H3ZM3 7h9',
  external: 'M14 3h7v7m0-7L10 14M10 4H4v16h16v-6',
  library: 'M4 5h16M4 12h16M4 19h16',
  share: 'M12 15V3m-4 4 4-4 4 4M5 12v8h14v-8',
  clip: 'M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM8.6 7.6 20 19M8.6 16.4 20 5',
  star: 'm12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9Z',
  fullscreen: 'M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6'
};
function setIcon(element, name) {
  // These paths are static application assets, never filenames or other user input.
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', icons[name]);
  svg.append(path);
  element.replaceChildren(svg);
}
document.querySelectorAll('[data-icon]').forEach((element) => setIcon(element, element.dataset.icon));

let state = null;
let current = null;
let playbackBusy = false;
let libraryBusy = false;
let settingsBusy = false;
let generation = 0;
let failedGeneration = -1;
let mediaEvents = null;
let loadTimer;
let skipTimer;
let idleTimer;
let toastTimer;
let toastAction = null;
let toastKind = null;
let screenMode = 'start';
// What this window has shown, in order ({ path, name, folder }); Previous and Next walk it like a browser history.
let session = [];
let sessionIndex = -1;
// Where the current server session starts in `session` (Start over begins a new one).
let sessionStart = 0;
// Where you left a video part-way, so going back to it picks up there.
const positions = new Map();
let seeking = false;
let keyboardFocus = false;
let streamOffset = 0;
let seekTimer;
let pendingSeek = null;
let scanTimer;
let scanPolling = false;
let stateRevision = 0;
let favoriteBusy = false;
let frame = 0;
// This window's session: the server doesn't pick a video it has shown again, unless it is a favorite.
function newSessionId() {
  return crypto.randomUUID ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}
let sessionId = newSessionId();

async function request(url, data) {
  let response;
  try {
    response = await fetch(url, data === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RandomVideo': '1' },
      body: JSON.stringify(data)
    });
  } catch {
    throw new Error('RandomVideo has stopped. Close this window and open RandomVideo.cmd again.');
  }
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || 'Something went wrong.'), { code: result.code });
  return result;
}

function showError(message) {
  $('#error').textContent = message;
  $('#error').hidden = !message;
  if (message) wakeControls();
}

function showScreen(mode, title, detail, label) {
  screenMode = mode;
  $('#screen').hidden = false;
  $('#screen-title').textContent = title;
  $('#screen-detail').textContent = detail;
  $('#screen-play span').textContent = label || 'Play random video';
  $('#screen-play').hidden = mode === 'loading';
  $('#start-auto').hidden = mode !== 'start' && mode !== 'ended';
  $('.screen-hint').hidden = $('#start-auto').hidden;
  $('#screen-kicker').textContent = mode === 'start' ? 'YOUR PERSONAL CINEMA' : 'RANDOMVIDEO';
  wakeControls();
  updateButtons();
}

function updateButtons() {
  $('#previous').disabled = playbackBusy || sessionIndex < 1;
  $('#next').disabled = !state || playbackBusy || state.total === 0;
  $('#play-pause').disabled = playbackBusy || !state || (!current && !state.total) || failedGeneration === generation;
  $('#screen-play').disabled = playbackBusy || !state || (screenMode !== 'resume' && !state.total);
  $('#auto').disabled = $('#start-auto').disabled = !state || settingsBusy;
  $('#open-external').disabled = $('#reveal').disabled = !current;
  $('#favorite').disabled = !current || !state || favoriteBusy;
  $('#share').disabled = $('#clip').disabled = !current || !state;
  $('#reset').disabled = $('#pick-folder').disabled = $('#retry-unplayable').disabled = !state || libraryBusy;
  $('#recursive').disabled = !state || libraryBusy;
  $('#folder-form button').disabled = !state || libraryBusy;
  for (const selector of ['#scope', '#include-apps', '#rescan', '#pick-exclude', '#exclude-form button']) {
    $(selector).disabled = !state || libraryBusy;
  }
}

function render(next) {
  state = next;
  stateRevision++;
  const computer = next.scope === 'computer';
  for (const element of [$('#auto'), $('#start-auto')]) {
    element.setAttribute('aria-pressed', String(next.auto));
    element.querySelector('.auto-value').textContent = next.auto ? 'on' : 'off';
  }
  // How many different videos this window has played since it opened: every new window starts at 0.
  const thisSession = new Set(session.map((entry) => entry.path)).size;
  $('#collection-label').textContent = next.total.toLocaleString() + ' VIDEOS · ' + thisSession.toLocaleString() + ' PLAYED THIS SESSION';
  $('#collection-label').title = thisSession + ' different videos played since this window opened';
  // The round carries over between sessions on purpose: it is what keeps videos from repeating.
  $('#progress-label').textContent = next.played.toLocaleString() + ' of ' + next.total.toLocaleString() +
    ' have come up so far (kept between sessions), so none repeats until all have.';
  const percent = next.total ? Math.min(100, Math.max(0, next.played / next.total * 100)) : 0;
  $('#progress-fill').style.width = percent + '%';
  $('.progress').setAttribute('aria-valuenow', String(Math.round(percent)));
  $('#unplayable').hidden = !next.unplayable;
  $('#unplayable-label').textContent = next.unplayable + (next.unplayable === 1 ? " video can't play here" : " videos can't play here");
  const favorites = new Set(next.favorites.map((entry) => entry.path));
  renderSession(favorites);
  renderVideoList($('#recent'), next.recent, favorites);
  $('#no-recent').hidden = next.recent.length > 0;
  renderVideoList($('#favorites'), next.favorites, favorites);
  $('#no-favorites').hidden = next.favorites.length > 0;
  updateFavorite();
  $('#scope').value = computer ? 'computer' : 'folders';
  $('#include-apps').checked = Boolean(next.includeApps);
  $('#folder-controls').hidden = computer;
  $('#default-note').hidden = computer || !next.usingDefault;
  $('#converter-note').hidden = next.converter !== false;
  const scan = next.scan;
  const count = (number) => Number(number || 0).toLocaleString();
  $('#scan-status').textContent = scan?.running
    ? 'Scanning… ' + count(scan.folders) + ' folders, ' + count(scan.found) + ' videos'
    : scan?.finishedAt
      ? 'Found ' + count(scan.found) + ' videos, finished ' + new Date(scan.finishedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      : count(next.total) + ' videos found';
  const excludes = $('#excludes');
  excludes.replaceChildren();
  for (const path of next.exclude || []) {
    const item = document.createElement('li');
    const name = document.createElement('p');
    name.className = 'item-name';
    name.textContent = path;
    item.append(name, makeButton('Remove', () => libraryAction(() =>
      update('/api/exclude', { exclude: state.exclude.filter((entry) => entry !== path) }))));
    excludes.append(item);
  }
  $('#recursive').checked = next.recursive;
  const folders = $('#folders');
  folders.replaceChildren();
  for (const entry of next.folders) {
    const item = document.createElement('li');
    const name = document.createElement('p');
    name.className = 'item-name';
    name.textContent = entry.path;
    item.append(name);
    if (!entry.exists) {
      const missing = document.createElement('p');
      missing.className = 'path';
      missing.textContent = 'Not found';
      item.append(missing);
    }
    if (!computer && !next.usingDefault) {
      const actions = document.createElement('div');
      actions.className = 'item-actions';
      actions.append(makeButton('Remove', () => libraryAction(() =>
        saveFolders(state.folders.filter((folder) => folder.path !== entry.path).map((folder) => folder.path), state.recursive))));
      item.append(actions);
    }
    folders.append(item);
  }
  if (screenMode === 'start') {
    $('#screen-title').textContent = !next.total && scan?.running ? 'Scanning your computer…' : 'Leave the picking to chance.';
    $('#screen-detail').textContent = next.total
      ? next.total + ' videos ready to discover. Press play and see what comes up.'
      : scan?.running ? count(scan.found) + ' videos found so far'
        : 'No videos found yet. Open the library to choose where to look.';
  }
  updateButtons();
  scheduleScanPoll();
  if (screenMode === 'start' && next.auto && next.total && !playbackBusy) choose();
}

// A list of videos in the library panel: click a name to play it; favorite it, or show it in its folder.
function renderVideoList(list, entries, favorites, play = (entry) => choose('/api/select', { path: entry.path })) {
  list.replaceChildren();
  for (const entry of entries) {
    const item = document.createElement('li');
    if (entry.current) {
      item.className = 'current';
      item.setAttribute('aria-current', 'true');
    }
    const name = makeButton(entry.name, () => play(entry));
    name.className = 'item-name';
    name.title = entry.current ? entry.name + ' (playing now)' : 'Play ' + entry.name;
    const folder = document.createElement('p');
    folder.className = 'path';
    folder.textContent = entry.folder;
    const actions = document.createElement('div');
    actions.className = 'item-actions';
    const favorite = favorites.has(entry.path);
    actions.append(
      makeButton(favorite ? '★ Unfavorite' : '☆ Favorite', () => setFavorite(entry.path, !favorite)),
      makeButton('Show in folder', () => request('/api/reveal', { path: entry.path })));
    item.append(name, folder, actions);
    list.append(item);
  }
}

// Every video this window has shown, newest first, each once; click one to go back to it.
function renderSession(favorites) {
  const latest = new Map();
  session.forEach((entry, index) => latest.set(entry.path, index));
  const entries = [...latest.values()].sort((a, b) => b - a)
    .map((index) => ({ ...session[index], index, current: index === sessionIndex }));
  renderVideoList($('#session-list'), entries, favorites, (entry) => go(entry.index));
  $('#no-session').hidden = entries.length > 0;
  const shown = new Set(session.slice(sessionStart).map((entry) => entry.path)).size;
  $('#session-label').hidden = !shown;
  $('#session-label').textContent = 'Videos shown here won’t come up again at random unless you favorite them. ' +
    'Previous, Next and this list still play them.';
}

function showToast(text, kind, actionLabel = null, action = null, ms = 12000) {
  $('#toast-text').textContent = text;
  $('#toast-open').textContent = actionLabel || '';
  $('#toast-open').hidden = !action;
  toastAction = action;
  toastKind = kind;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, ms);
}

function hideToast() {
  $('#toast').hidden = true;
  toastAction = toastKind = null;
}

function isFavorite(file) {
  return Boolean(state?.favorites.some((entry) => entry.path === file));
}

function updateFavorite() {
  const on = Boolean(current) && isFavorite(current.path);
  $('#favorite').setAttribute('aria-pressed', String(on));
  $('#favorite').setAttribute('aria-label', on ? 'Remove from favorites' : 'Add to favorites');
  $('#favorite').title = (on ? 'Remove from favorites' : 'Favorite: it can come up again this session') + ' (S)';
}

async function setFavorite(file, favorite) {
  if (!state || favoriteBusy) return;
  favoriteBusy = true;
  updateButtons();
  try { await update('/api/favorite', { path: file, favorite }); }
  finally { favoriteBusy = false; updateButtons(); }
}

function toggleFavorite() {
  if (current) return setFavorite(current.path, !isFavorite(current.path));
}

function scheduleScanPoll() {
  if (!state?.scan?.running) { clearTimeout(scanTimer); scanTimer = null; return; }
  if (scanTimer || scanPolling) return;
  scanTimer = setTimeout(async () => {
    scanTimer = null;
    scanPolling = true;
    const revision = stateRevision;
    try {
      const next = await request('/api/state');
      // An action completed while polling: keep its newer state.
      if (revision === stateRevision) render(next);
    } catch (error) { showError(error.message); }
    finally { scanPolling = false; scheduleScanPoll(); }
  }, 2000);
}

function makeButton(label, callback) {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = 'text-button';
  element.textContent = label;
  element.addEventListener('click', () => safely(callback));
  return element;
}

async function safely(operation) {
  try { await operation(); }
  catch (error) { showError(error.message || 'Something went wrong.'); }
}

async function update(url, data) {
  const result = await request(url, data);
  if (result.state) render(result.state);
  return result;
}

async function libraryAction(operation) {
  if (!state || libraryBusy) return;
  libraryBusy = true;
  updateButtons();
  showError('');
  try { await operation(); }
  finally { libraryBusy = false; updateButtons(); }
}

function saveFolders(folders, recursive) {
  return update('/api/folders', { folders, recursive });
}
function addFolder(path) {
  return saveFolders([...state.folders.map((folder) => folder.path), path], state.recursive);
}

function clearMediaTimers() {
  clearTimeout(loadTimer);
  clearTimeout(skipTimer);
  clearTimeout(seekTimer);
  pendingSeek = null;
}

// Share to Discord. The server runs Video Compressor in the background; this polls its jobs while one runs.
let shareInfo = null;
let shareTimer = null;
let shareBusy = false;
// Clip mode: the part of the current video to share ({ start, end } in seconds), set by dragging the two handles on
// the seek bar. null when clip mode is off.
let clipRange = null;
let clipResume;
// Whether playback was inside the clip at the last check: the loop restarts only when it runs off the clip's end,
// so scrubbing elsewhere (to set a new start with I) plays freely.
let clipInside = false;
let clipDrag = null;
let clipDuration = 0;
const CLIP_DEFAULT = 30;
const CLIP_MIN = 1;
const THUMB = 14; // the seek bar thumb's width in px (style.css): positions line up with its centre
const SHARE_STAGES = {
  Cutting: 'Cutting out the clip…', Analyzing: 'Checking the video…', Planning: 'Planning the size…',
  PassOne: 'Compressing, pass 1 of 2…', PassTwo: 'Compressing, pass 2 of 2…', Validating: 'Checking the result…',
};
// The size chosen last. 0 is Original (no compression), which only the clip bar offers: the panel shows 10 then.
function shareLimit(clip = false) {
  const saved = localStorage.getItem('randomvideo-share-limit');
  const limit = saved === null ? NaN : Number(saved);
  return [10, 50, 500].includes(limit) || (clip && limit === 0) ? limit : 10;
}
function setShareLimit(limitMb) {
  localStorage.setItem('randomvideo-share-limit', String(limitMb));
  renderShare();
}
function megabytes(bytes) {
  return (bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0) + ' MB';
}
const shareActive = (job) => job && (job.state === 'queued' || job.state === 'running');
// The panel shows the newest export; the clip bar the newest clip of this video.
function latestShare() {
  return shareInfo?.jobs.at(-1) ?? null;
}
function latestClip() {
  return shareInfo?.jobs.filter((job) => job.range && job.path === current?.path).at(-1) ?? null;
}

// Where a time sits on the seek bar, in px from its left edge (the thumb's centre), and back.
function timeToX(seconds) {
  const duration = mediaDuration();
  return THUMB / 2 + (duration > 0 ? Math.max(0, Math.min(1, seconds / duration)) : 0) * (seekBar.clientWidth - THUMB);
}
function xToTime(x) {
  const duration = mediaDuration();
  const usable = seekBar.clientWidth - THUMB;
  return duration > 0 && usable > 0 ? Math.max(0, Math.min(1, (x - THUMB / 2) / usable)) * duration : 0;
}

function renderClip() {
  const duration = mediaDuration();
  const usable = Number.isFinite(duration) && duration > 0;
  clipDuration = usable ? duration : 0;
  const on = Boolean(clipRange);
  $('#clip-bar').hidden = !on;
  $('#clip').setAttribute('aria-pressed', String(on));
  for (const element of [$('#seek-range'), $('#clip-start-handle'), $('#clip-end-handle')]) element.hidden = !on || !usable;
  if (!on) return;
  const { start, end } = clipRange;
  if (usable) {
    const a = timeToX(start);
    const b = timeToX(end);
    $('#seek-range').style.left = a + 'px';
    $('#seek-range').style.width = (b - a) + 'px';
    for (const [element, time, label] of [[$('#clip-start-handle'), start, 'Clip start'], [$('#clip-end-handle'), end, 'Clip end']]) {
      element.style.left = (label === 'Clip start' ? a : b) + 'px';
      element.querySelector('span').textContent = timeLabel(time);
      element.setAttribute('aria-valuemin', '0');
      element.setAttribute('aria-valuemax', String(Math.round(duration)));
      element.setAttribute('aria-valuenow', String(Math.round(time)));
      element.setAttribute('aria-valuetext', label + ' ' + timeLabel(time));
    }
  }
  $('#clip-text').textContent = timeLabel(start) + ' – ' + timeLabel(end);
  $('#clip-length').textContent = timeLabel(end - start) + ' long';
  renderShare();
}

// Clip mode on: a 30-second part with the current moment in the middle.
function enterClip() {
  const duration = mediaDuration();
  if (!current || !Number.isFinite(duration) || duration < CLIP_MIN) return;
  const length = Math.min(CLIP_DEFAULT, duration);
  let start = Math.max(0, mediaTime() - length / 2);
  const end = Math.min(duration, start + length);
  start = Math.max(0, end - length);
  clipRange = { start, end };
  toggleShare(false);
  renderClip();
  wakeControls();
  // Trimming plays the clip on a loop straight away.
  playClipFrom(start);
}
function exitClip() {
  clipRange = null;
  clearTimeout(clipResume);
  renderClip();
  wakeControls();
}
function toggleClip() {
  return clipRange ? exitClip() : enterClip();
}

// Move one end of the clip, keeping it at least CLIP_MIN long and inside the video.
function setClipPoint(which, seconds) {
  const duration = mediaDuration();
  if (!clipRange || !Number.isFinite(duration)) return;
  if (which === 'start') clipRange.start = Math.max(0, Math.min(seconds, clipRange.end - CLIP_MIN));
  else clipRange.end = Math.min(duration, Math.max(seconds, clipRange.start + CLIP_MIN));
  renderClip();
}

// I / O: the clip starts or ends where the video is now (clip mode turns on if it is off).
function clipAtPlayhead(which) {
  if (!clipRange) enterClip();
  if (!clipRange) return;
  const at = mediaTime();
  if (which === 'start' && at > clipRange.end - CLIP_MIN) clipRange.end = Math.min(mediaDuration(), at + CLIP_DEFAULT);
  if (which === 'end' && at < clipRange.start + CLIP_MIN) clipRange.start = Math.max(0, at - CLIP_DEFAULT);
  setClipPoint(which, at);
}

// In clip mode the clip plays on a loop: from `seconds`, and back to its start whenever it reaches its end.
function playClipFrom(seconds) {
  if (!clipRange || !current || failedGeneration === generation) return;
  const at = Math.max(clipRange.start, Math.min(seconds, clipRange.end - 0.05));
  clipInside = true;
  if (current.mode === 'convert') loadVideo(current, ++generation, at, true);
  else {
    video.currentTime = at;
    attemptPlay();
  }
}
function replayClip() {
  if (clipRange) playClipFrom(clipRange.start);
}
function checkClipLoop() {
  if (!clipRange || clipDrag || pendingSeek !== null) return;
  const at = mediaTime();
  const inside = at >= clipRange.start - 0.05 && at < clipRange.end - 0.03;
  // Ran off the end (not a jump far past it): back to the start.
  if (clipInside && !inside && !video.paused && at >= clipRange.end - 0.03 && at < clipRange.end + 1) {
    playClipFrom(clipRange.start);
    return;
  }
  clipInside = inside;
}
// After a handle is moved, play again from where its change shows: the start, or just before the end.
function resumeClipAfter(which) {
  clearTimeout(clipResume);
  if (!clipRange) return;
  playClipFrom(which === 'start' ? clipRange.start : Math.max(clipRange.start, clipRange.end - 3));
}

function jobText(job) {
  const part = job.range ? timeLabel(job.range.start) + '–' + timeLabel(job.range.end) : '';
  const name = job.path === current?.path ? (part ? 'Clip ' + part + ': ' : '') : job.name + (part ? ' ' + part : '') + ': ';
  if (shareActive(job)) {
    return name + (job.state === 'queued' ? 'Waiting for the export before it…' : SHARE_STAGES[job.stage] || 'Working…') +
      (job.percent ? ' ' + Math.floor(job.percent) + '%' : '');
  }
  if (job.state === 'done') {
    return name + (job.copied ? (job.reused ? 'Already made, copied again. ' : 'Copied. ') + 'Paste it into Discord with Ctrl+V.' : job.message) +
      ' (' + megabytes(job.bytes) + ', ' + (job.limitMb === 0 ? originalNote(job) + '; ' + discordFit(job.bytes) : 'under ' + job.limitMb + ' MB') + ')';
  }
  return name + (job.state === 'canceled' ? 'Canceled.' : job.message);
}

// How an Original clip was made: copied straight out (from the keyframe at or before the start), or re-encoded.
function originalNote(job) {
  if (job.method !== 'copy') return "re-encoded at high quality: this video isn't H.264 + AAC, which Discord needs";
  // `starts` is measured from the clip (to about 0.1 s): say it only when it is clearly early.
  const early = job.range && Number.isFinite(job.starts) && job.starts < job.range.start - 0.3;
  return 'not re-encoded' + (early ? ', starts about ' + timeLabel(Math.round(job.starts)) + ', at the keyframe before the start' : '');
}

// Which Discord upload limit a file fits, for Original exports (not compressed to a size).
function discordFit(bytes) {
  if (bytes <= 10e6) return 'fits Discord Free (10 MB)';
  if (bytes <= 50e6) return 'needs Nitro Basic (50 MB)';
  if (bytes <= 500e6) return 'needs Nitro (500 MB)';
  return 'too big for Discord (over 500 MB): pick a size or a shorter clip';
}

// One export's status in the panel ('share') or the clip bar ('clip').
function renderStatus(prefix, job) {
  const box = $('#' + prefix + '-status');
  box.hidden = !job;
  box.dataset.job = job ? String(job.id) : '';
  if (!job) return;
  $(prefix === 'share' ? '#share-text' : '#clip-status-text').textContent = jobText(job);
  $('#' + prefix + '-fill').style.width = (job.state === 'done' ? 100 : job.percent || 0) + '%';
  $('#' + prefix + '-cancel').hidden = !shareActive(job);
  const done = job.state === 'done';
  $('#' + prefix + '-copy').hidden = $('#' + prefix + '-reveal').hidden = $('#' + prefix + '-path').hidden = !done;
  // The link to the export: click to open it.
  const link = $('#' + prefix + '-link');
  link.hidden = !done;
  link.textContent = done ? fileName(job.output) : '';
  link.dataset.output = done ? job.output : '';
}

function fileName(file) {
  return String(file).split(/[\\/]/).pop();
}

function exportFile(output, action) {
  return request('/api/share/file', { output, action });
}

// The library's list of exports: every one stays reachable here.
function renderExports() {
  const exports = shareInfo?.exports ?? [];
  const list = $('#exports');
  list.replaceChildren();
  for (const entry of exports) {
    const item = document.createElement('li');
    const name = makeButton(entry.name, () => exportFile(entry.output, 'open'));
    name.className = 'item-name';
    name.title = 'Open ' + entry.name;
    const meta = document.createElement('p');
    meta.className = 'path';
    meta.textContent = megabytes(entry.bytes) + (entry.limitMb === 0 ? (entry.method === 'copy' ? ' · not re-encoded' : ' · re-encoded at high quality') : '') + ' · ' +
      (entry.clip ? 'clip of ' : 'from ') + entry.source;
    const actions = document.createElement('div');
    actions.className = 'item-actions';
    actions.append(
      makeButton('Copy for Discord', async () => {
        await exportFile(entry.output, 'copy');
        showToast(entry.name + ' copied: paste it into Discord with Ctrl+V.', 'share', null, null, 5000);
      }),
      makeButton('Show in folder', () => exportFile(entry.output, 'reveal')));
    item.append(name, meta, actions);
    list.append(item);
  }
  $('#no-exports').hidden = exports.length > 0;
}

function renderShare() {
  $('#share').classList.toggle('busy', Boolean(shareInfo?.jobs.some(shareActive)));
  renderExports();
  const unavailable = shareInfo?.available === false;
  for (const [selector, limit] of [['.share-sizes button', shareLimit()], ['.size-toggle button', shareLimit(true)]]) {
    for (const button of document.querySelectorAll(selector)) button.setAttribute('aria-pressed', String(Number(button.dataset.limit) === limit));
  }
  if (clipRange) {
    const clip = latestClip();
    // Original needs only FFmpeg; a size needs Video Compressor too.
    const original = shareLimit(true) === 0;
    const blocked = shareInfo?.ffmpeg === false ? "Cutting a clip needs FFmpeg, which wasn't found."
      : unavailable && !original ? "Video Compressor's command line isn't built yet: run build.cmd in the VideoCompressor folder, or pick Original." : '';
    $('#clip-share').disabled = !current || shareBusy || Boolean(blocked);
    $('#clip-share').title = blocked;
    renderStatus('clip', clip);
    $('#clip-hint').hidden = Boolean(clip);
  }
  if ($('#share-panel').hidden) return;
  $('#share-name').textContent = current ? current.name : '';
  for (const button of document.querySelectorAll('.share-sizes button')) button.disabled = !current || shareBusy || unavailable;
  $('#share-unavailable').hidden = !unavailable;
  $('#share-unavailable').textContent = "Video Compressor's command line isn't built yet: run build.cmd in the VideoCompressor folder, then try again.";
  renderStatus('share', latestShare());
}

async function refreshShare() {
  const before = new Map((shareInfo?.jobs ?? []).map((job) => [job.id, job.state]));
  shareInfo = await request('/api/share');
  for (const job of shareInfo.jobs) {
    // Finished while neither the panel nor this clip's bar shows it: say so in the corner.
    const visible = !$('#share-panel').hidden || (clipRange && job.range && job.path === current?.path);
    if (shareActive({ state: before.get(job.id) }) && !shareActive(job) && !visible) {
      if (job.state === 'done') {
        showToast(job.name + (job.range ? ' (clip)' : '') + ' is ready for Discord (' + megabytes(job.bytes) +
          (job.limitMb === 0 ? ', ' + originalNote(job) + '; ' + discordFit(job.bytes) : '') + ').' +
          (job.copied ? ' Copied: paste it with Ctrl+V.' : ''),
          'share', 'Show in folder', () => request('/api/share/reveal', { id: job.id }));
      } else if (job.state === 'failed') {
        showToast("Couldn't share " + job.name + ': ' + job.message, 'share');
      }
    }
  }
  renderShare();
  clearTimeout(shareTimer);
  shareTimer = shareInfo.jobs.some(shareActive) ? setTimeout(() => safely(refreshShare), 700) : null;
}

function toggleShare(open = $('#share-panel').hidden) {
  if (open && !current) return;
  $('#share-panel').hidden = !open;
  $('#share').setAttribute('aria-expanded', String(open));
  wakeControls();
  if (open) {
    renderShare();
    safely(refreshShare);
    (document.querySelector('.share-sizes button[aria-pressed="true"]') || $('#share-close')).focus({ preventScroll: true });
  }
}

// Export the whole video (range null) or a clip, at limitMb.
async function startShare(limitMb, range = null) {
  if (!current || shareBusy) return;
  localStorage.setItem('randomvideo-share-limit', String(limitMb));
  shareBusy = true;
  renderShare();
  try {
    await request('/api/share', { path: current.path, limitMb, ...(range && { start: range.start, end: range.end }) });
  } finally {
    shareBusy = false;
  }
  await refreshShare();
}

// Remember where the current video was left, if part-way, so going back to it picks up there.
function rememberPosition() {
  if (!current || failedGeneration === generation) return;
  const at = mediaTime();
  const duration = mediaDuration();
  const finished = video.ended || (Number.isFinite(duration) && at > duration - 5);
  if (at > 5 && !finished) positions.set(current.path, at);
  else positions.delete(current.path);
}

// Play a video: the next random one (/api/next) or a chosen one (/api/select). `index`: its place in this window's
// history, when going back or forward to it.
async function choose(url = '/api/next', data = {}, index = null) {
  if (playbackBusy || !state) return;
  playbackBusy = true;
  rememberPosition();
  if (toastKind === 'resume') hideToast();
  const token = ++generation;
  clearMediaTimers();
  mediaEvents?.abort();
  video.pause();
  showError('');
  showScreen('loading', 'Finding your next video…', 'A little chance. A little discovery.');
  try {
    const result = await request(url, { ...data, session: sessionId });
    if (token !== generation) return;
    const { path: file, name, folder } = result.video;
    const chosen = url === '/api/select';
    const known = chosen ? session.findLastIndex((entry) => entry.path === file) : -1;
    if (index !== null) sessionIndex = index;
    else if (known >= 0) sessionIndex = known;
    else {
      session.push({ path: file, name, folder });
      sessionIndex = session.length - 1;
    }
    render(result.state);
    const resume = chosen ? positions.get(file) ?? 0 : 0;
    loadVideo(result.video, token, resume);
    if (resume) {
      showToast('Picked up at ' + timeLabel(resume), 'resume', 'Start from the beginning', () => {
        hideToast();
        positions.delete(file);
        seekTo(0);
      }, 6000);
    }
  } catch (error) {
    if (token !== generation) return;
    if (error.code === 'session-done') {
      showScreen('done', 'You have seen them all.', error.message, 'Start over');
      return;
    }
    showError(error.message);
    showScreen('stopped', 'Playback stopped', error.message, 'Try another video');
  } finally {
    playbackBusy = false;
    updateButtons();
  }
}

function loadVideo(entry, token, offset = 0, shouldPlay = true) {
  clearMediaTimers();
  mediaEvents?.abort();
  video.pause();
  if (current?.path !== entry.path) {
    clipRange = null;
    clearTimeout(clipResume);
  }
  current = entry;
  updateFavorite();
  renderClip();
  renderShare();
  streamOffset = entry.mode === 'convert' ? offset : 0;
  $('#video-name').textContent = entry.name;
  $('#video-name').title = entry.name;
  $('#video-folder').textContent = entry.folder;
  $('#video-folder').title = entry.folder;
  document.title = entry.name;
  video.setAttribute('aria-label', entry.name);
  $('#screen').hidden = true;
  screenMode = 'playing';
  $('#seek').value = 0;
  $('#elapsed').textContent = $('#duration').textContent = '0:00';
  $('#seek').disabled = true;
  $('#conversion-status').hidden = entry.mode !== 'convert';
  mediaEvents = new AbortController();
  const options = { signal: mediaEvents.signal };
  video.addEventListener('error', () => failVideo(token), options);
  video.addEventListener('loadedmetadata', () => {
    if (token !== generation) return;
    if (!video.videoWidth) { failVideo(token); return; }
    // A converted stream already starts at the offset; a direct one seeks there.
    if (entry.mode !== 'convert' && offset > 0 && offset < video.duration) video.currentTime = offset;
    updateTime();
  }, options);
  video.addEventListener('canplay', () => {
    if (token === generation) {
      clearTimeout(loadTimer);
      $('#conversion-status').hidden = true;
    }
  }, options);
  video.addEventListener('ended', () => {
    if (token !== generation || failedGeneration === token) return;
    wakeControls();
    // In clip mode the video stays here (no next video, no end screen, so the clip isn't lost) and the loop goes on:
    // a clip that ends where the video does starts over.
    if (clipRange) {
      if (clipRange.end >= mediaDuration() - 0.5) playClipFrom(clipRange.start);
      return;
    }
    if (state.auto) next();
    else showScreen('ended', 'What will you watch next?', 'That one is finished. There is more in your collection.', 'Play another');
  }, options);
  loadTimer = setTimeout(() => failVideo(token), 20000);
  video.src = entry.mode === 'convert' ? conversionSource(entry.convertUrl, offset) : entry.url;
  video.load();
  updateTime();
  if (shouldPlay) attemptPlay(token);
}

function conversionSource(url, offset) {
  return url + (url.includes('?') ? '&' : '?') + 'start=' + offset;
}

function attemptPlay(token = generation) {
  if (!current || failedGeneration === token || token !== generation) return;
  if (video.ended && current.mode === 'convert') {
    loadVideo(current, ++generation);
    return;
  }
  if (video.ended) video.currentTime = 0;
  $('#screen').hidden = true;
  screenMode = 'playing';
  video.play().catch((error) => {
    if (token !== generation || failedGeneration === token) return;
    if (error.name === 'NotAllowedError') {
      showScreen('resume', 'Ready when you are.', 'Your browser needs a click to start playback.', 'Click to start');
    } else if (error.name !== 'AbortError') {
      failVideo(token);
    }
  });
}

async function failVideo(token) {
  if (token !== generation || failedGeneration === token || !current) return;
  if (current.mode !== 'convert' && current.convertUrl && state.converter !== false) {
    loadVideo({ ...current, mode: 'convert' }, ++generation);
    return;
  }
  failedGeneration = token;
  $('#conversion-status').hidden = true;
  clearMediaTimers();
  video.pause();
  const failed = current;
  // Remove every visit to a now-unplayable file, including the current one.
  // Keep the cursor on the last surviving entry before it for the next pick.
  const before = session.slice(0, sessionIndex + 1).filter((entry) => entry.path === failed.path).length;
  sessionIndex -= before;
  sessionStart -= session.slice(0, sessionStart).filter((entry) => entry.path === failed.path).length;
  session = session.filter((entry) => entry.path !== failed.path);
  positions.delete(failed.path);
  updateButtons();
  showToast("Can't play " + failed.name + ' here, skipped', 'failed', 'Open in default player',
    () => request('/api/open-external', { path: failed.path }));
  showScreen('loading', 'Trying the next video…', 'This recording cannot be played in this window.');
  try {
    const result = await request('/api/unplayable', { path: failed.path });
    if (token !== generation) return;
    render(result.state);
    skipTimer = setTimeout(() => { if (token === generation) next(); }, 1500);
  } catch (error) {
    if (token !== generation) return;
    showError(error.message);
    showScreen('stopped', 'Playback stopped', error.message, 'Try another video');
  }
}

// Go to a video in this window's history.
function go(index) {
  if (index < 0 || index >= session.length) return;
  return choose('/api/select', { path: session[index].path }, index);
}

function previous() {
  return go(sessionIndex - 1);
}

// Forward through what this window has already shown (after going back), then a new random video.
function next() {
  if (sessionIndex < session.length - 1) return go(sessionIndex + 1);
  return choose();
}

// Every video has been shown in this session: begin a new one, keeping the history for Previous.
function startOver() {
  sessionId = newSessionId();
  sessionStart = session.length;
  return choose();
}

// The big button on the start, ended, stopped and done screens.
function screenAction() {
  if (screenMode === 'resume') return attemptPlay();
  if (screenMode === 'done') return startOver();
  return next();
}

function togglePlay() {
  if (playbackBusy || !state) return;
  if (!current || ['ended', 'stopped', 'done'].includes(screenMode)) return screenAction();
  if (failedGeneration === generation) return;
  if (video.paused) attemptPlay();
  else video.pause();
}

async function toggleAuto() {
  if (!state || settingsBusy) return;
  settingsBusy = true;
  updateButtons();
  showError('');
  try {
    await update('/api/settings', { auto: !state.auto });
    if (state.auto && video.ended && !playbackBusy) next();
  } finally { settingsBusy = false; updateButtons(); }
}

function timeLabel(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const tail = String(whole % 60).padStart(2, '0');
  return hours ? hours + ':' + String(minutes).padStart(2, '0') + ':' + tail : minutes + ':' + tail;
}

function mediaDuration() {
  return current?.mode === 'convert' ? current.duration : video.duration;
}

function mediaTime() {
  return pendingSeek ?? streamOffset + (Number.isFinite(video.currentTime) ? video.currentTime : 0);
}

const seekBar = $('#seek');
const elapsedLabel = $('#elapsed');
const durationLabel = $('#duration');
function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function updateTime() {
  const duration = mediaDuration();
  const usable = Number.isFinite(duration) && duration > 0;
  const elapsed = mediaTime();
  const elapsedText = timeLabel(elapsed);
  setText(elapsedLabel, elapsedText);
  setText(durationLabel, timeLabel(duration));
  durationLabel.hidden = current?.mode === 'convert' && !usable;
  seekBar.disabled = !usable;
  const max = String(usable ? duration : 1);
  if (seekBar.max !== max) seekBar.max = max;
  if (!seeking) seekBar.value = usable ? Math.min(duration, elapsed) : 0;
  seekBar.style.setProperty('--played', (usable ? timeToX(Number(seekBar.value)) : 0) + 'px');
  if (clipRange && clipDuration !== (usable ? duration : 0)) renderClip();
  checkClipLoop();
  const valueText = elapsedText + (usable ? ' of ' + timeLabel(duration) : ' elapsed');
  if (seekBar.getAttribute('aria-valuetext') !== valueText) seekBar.setAttribute('aria-valuetext', valueText);
}

// While a video plays, move the seek bar every frame: timeupdate alone fires about 4 times a second, which makes
// the thumb jump. The loop stops when the video pauses or ends, and skips the work while the controls are hidden.
function tick() {
  frame = 0;
  if (video.paused || video.ended) return;
  if (!$('#player').classList.contains('idle')) updateTime();
  frame = requestAnimationFrame(tick);
}
function startTicking() {
  if (!frame) frame = requestAnimationFrame(tick);
}

function seekTo(seconds) {
  const duration = mediaDuration();
  if (!current || failedGeneration === generation || !Number.isFinite(seconds) || !Number.isFinite(duration) || duration <= 0) return;
  const target = Math.max(0, Math.min(current.mode === 'convert' ? Math.max(0, duration - 0.1) : duration, seconds));
  if (current.mode === 'convert') {
    pendingSeek = target;
    clearTimeout(seekTimer);
    const token = generation;
    seekTimer = setTimeout(() => {
      if (token !== generation) return;
      const offset = pendingSeek;
      const shouldPlay = !video.paused || video.ended;
      loadVideo(current, ++generation, offset, shouldPlay);
    }, 300);
  } else {
    video.currentTime = target;
  }
  updateTime();
}

function seekBy(seconds) {
  seekTo(mediaTime() + seconds);
}

function updateVolume() {
  $('#volume').value = video.volume;
  const muted = video.muted || !video.volume;
  setIcon($('#mute'), muted ? 'muted' : 'volume');
  $('#mute').setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
  $('#mute').setAttribute('aria-pressed', String(muted));
  try { localStorage.setItem('randomvideo-volume', JSON.stringify({ volume: video.volume, muted: video.muted })); } catch {}
}

try {
  const saved = JSON.parse(localStorage.getItem('randomvideo-volume') || 'null');
  if (saved && typeof saved.volume === 'number' && Number.isFinite(saved.volume)) video.volume = Math.max(0, Math.min(1, saved.volume));
  if (saved && typeof saved.muted === 'boolean') video.muted = saved.muted;
} catch {}
updateVolume();

function wakeControls() {
  $('#player').classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (!video.paused && $('#screen').hidden && $('#library').hidden && $('#share-panel').hidden && !clipRange &&
        !$('#controls').matches(':hover') &&
        !(keyboardFocus && $('#controls').contains(document.activeElement))) {
      $('#player').classList.add('idle');
    }
  }, 1000);
}

function toggleLibrary(open = $('#library').hidden) {
  $('#library').hidden = !open;
  $('#panel-shade').hidden = !open;
  $('#library-toggle').setAttribute('aria-expanded', String(open));
  $('#library-toggle').setAttribute('aria-label', open ? 'Close library' : 'Open library');
  wakeControls();
  if (open) {
    $('#library-close').focus({ preventScroll: true });
    safely(refreshShare);
  }
  else $('#library-toggle').focus({ preventScroll: true });
}

async function toggleFullscreen() {
  if (document.fullscreenElement) await document.exitFullscreen();
  else await $('#player').requestFullscreen();
}

$('#screen-play').addEventListener('click', () => safely(screenAction));
$('#play-pause').addEventListener('click', togglePlay);
$('#next').addEventListener('click', () => next());
$('#previous').addEventListener('click', previous);
$('#auto').addEventListener('click', () => safely(toggleAuto));
$('#start-auto').addEventListener('click', () => safely(toggleAuto));
$('#open-external').addEventListener('click', () => current && safely(() => request('/api/open-external', { path: current.path })));
$('#reveal').addEventListener('click', () => current && safely(() => request('/api/reveal', { path: current.path })));
$('#favorite').addEventListener('click', () => safely(toggleFavorite));
$('#share').addEventListener('click', () => toggleShare());
$('#share-close').addEventListener('click', () => toggleShare(false));
$('#share-clip').addEventListener('click', () => { toggleShare(false); enterClip(); });
$('#clip').addEventListener('click', toggleClip);
$('#clip-close').addEventListener('click', exitClip);
$('#clip-preview').addEventListener('click', replayClip);
$('#clip-text').addEventListener('click', () => { if (clipRange) seekTo(clipRange.start); });
$('#clip-share').addEventListener('click', () => clipRange && safely(() => startShare(shareLimit(true), { ...clipRange })));
for (const button of document.querySelectorAll('.size-toggle button')) {
  button.addEventListener('click', () => setShareLimit(Number(button.dataset.limit)));
}
// The clip's handles: drag along the seek bar (the video shows that frame), or arrows (1 s; Shift: 0.1 s).
for (const [handle, which] of [[$('#clip-start-handle'), 'start'], [$('#clip-end-handle'), 'end']]) {
  handle.addEventListener('pointerdown', (event) => {
    if (!clipRange || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    handle.setPointerCapture(event.pointerId);
    handle.classList.add('dragging');
    clipDrag = which;
    clearTimeout(clipResume);
    video.pause();
  });
  handle.addEventListener('pointermove', (event) => {
    if (clipDrag !== which) return;
    setClipPoint(which, xToTime(event.clientX - seekBar.getBoundingClientRect().left));
    seekTo(clipRange[which]);
  });
  const release = () => {
    if (clipDrag !== which) return;
    clipDrag = null;
    handle.classList.remove('dragging');
    resumeClipAfter(which);
  };
  handle.addEventListener('pointerup', release);
  handle.addEventListener('pointercancel', release);
  handle.addEventListener('keydown', (event) => {
    if (!clipRange || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    event.stopPropagation();
    const step = (event.shiftKey ? 0.1 : 1) * (event.key === 'ArrowLeft' ? -1 : 1);
    setClipPoint(which, clipRange[which] + step);
    video.pause();
    seekTo(clipRange[which]);
    // Keys held or tapped: show that frame, and loop again once they stop.
    clearTimeout(clipResume);
    clipResume = setTimeout(() => resumeClipAfter(which), 700);
  });
}
window.addEventListener('resize', () => { if (clipRange) renderClip(); updateTime(); });
for (const button of document.querySelectorAll('.share-sizes button')) {
  button.addEventListener('click', () => safely(() => startShare(Number(button.dataset.limit))));
}
// Cancel, Copy again and Show in folder act on the export their box shows.
for (const prefix of ['share', 'clip']) {
  const id = () => Number($('#' + prefix + '-status').dataset.job);
  $('#' + prefix + '-cancel').addEventListener('click', () => id() && safely(async () => {
    await request('/api/share/cancel', { id: id() });
    await refreshShare();
  }));
  $('#' + prefix + '-copy').addEventListener('click', () => id() && safely(async () => {
    await request('/api/share/copy', { id: id() });
    await refreshShare();
  }));
  $('#' + prefix + '-reveal').addEventListener('click', () => id() && safely(() => request('/api/share/reveal', { id: id() })));
  $('#' + prefix + '-link').addEventListener('click', (event) => {
    event.preventDefault();
    const output = $('#' + prefix + '-link').dataset.output;
    if (output) safely(() => exportFile(output, 'open'));
  });
  $('#' + prefix + '-path').addEventListener('click', () => safely(async () => {
    const output = $('#' + prefix + '-link').dataset.output;
    if (!output) return;
    await navigator.clipboard.writeText(output);
    showToast('File path copied.', 'share', null, null, 3000);
  }));
}
$('#open-exports').addEventListener('click', () => safely(() => request('/api/share/folder', {})));
$('#toast-open').addEventListener('click', () => toastAction && safely(toastAction));
$('#toast-close').addEventListener('click', hideToast);
$('#library-toggle').addEventListener('click', () => toggleLibrary());
$('#library-close').addEventListener('click', () => toggleLibrary(false));
$('#panel-shade').addEventListener('click', () => toggleLibrary(false));
$('#fullscreen').addEventListener('click', () => safely(toggleFullscreen));
video.addEventListener('dblclick', () => safely(toggleFullscreen));
let videoClick;
video.addEventListener('click', (event) => {
  clearTimeout(videoClick);
  if (event.detail === 1) videoClick = setTimeout(togglePlay, 220);
});
video.addEventListener('playing', startTicking);
video.addEventListener('play', () => {
  startTicking();
  setIcon($('#play-pause'), 'pause');
  $('#play-pause').setAttribute('aria-label', 'Pause');
  wakeControls();
});
video.addEventListener('pause', () => {
  setIcon($('#play-pause'), 'play');
  $('#play-pause').setAttribute('aria-label', 'Play');
  wakeControls();
});
video.addEventListener('timeupdate', updateTime);
video.addEventListener('durationchange', updateTime);
video.addEventListener('volumechange', updateVolume);
$('#seek').addEventListener('pointerdown', () => { seeking = true; });
$('#seek').addEventListener('input', () => {
  seekTo(Number($('#seek').value));
});
document.addEventListener('pointerup', () => { seeking = false; updateTime(); });
document.addEventListener('pointercancel', () => { seeking = false; });
$('#volume').addEventListener('input', () => { video.volume = Number($('#volume').value); video.muted = false; });
function toggleMute() {
  const wasSilent = video.muted || !video.volume;
  if (!video.volume) video.volume = 0.5;
  video.muted = !wasSilent;
}
$('#mute').addEventListener('click', toggleMute);
document.addEventListener('fullscreenchange', () => {
  $('#fullscreen').setAttribute('aria-label', document.fullscreenElement ? 'Exit fullscreen' : 'Enter fullscreen');
  wakeControls();
});
$('#reset').addEventListener('click', () => safely(() => libraryAction(() => update('/api/reset', {}))));
$('#retry-unplayable').addEventListener('click', () => safely(() => libraryAction(() => update('/api/unplayable/clear', {}))));
$('#pick-folder').addEventListener('click', () => safely(() => libraryAction(async () => {
  const result = await request('/api/pick-folder', {});
  if (result.path) await addFolder(result.path);
})));
$('#folder-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = $('#folder-path');
  const path = input.value.trim();
  if (path) safely(() => libraryAction(async () => { await addFolder(path); input.value = ''; }));
});
$('#recursive').addEventListener('change', () => {
  const recursive = $('#recursive').checked;
  safely(() => libraryAction(async () => {
    try { await saveFolders(state.folders.map((folder) => folder.path), recursive); }
    catch (error) { $('#recursive').checked = state.recursive; throw error; }
  }));
});
$('#scope').addEventListener('change', () => {
  const scope = $('#scope').value;
  safely(() => libraryAction(async () => {
    try { await update('/api/scope', { scope }); }
    catch (error) { $('#scope').value = state.scope || 'folders'; throw error; }
  }));
});
$('#include-apps').addEventListener('change', () => {
  const includeApps = $('#include-apps').checked;
  safely(() => libraryAction(async () => {
    try { await update('/api/settings', { includeApps }); }
    catch (error) { $('#include-apps').checked = Boolean(state.includeApps); throw error; }
  }));
});
$('#rescan').addEventListener('click', () => safely(() => libraryAction(() => update('/api/rescan', {}))));
function addExclude(path) {
  return update('/api/exclude', { exclude: [...(state.exclude || []), path] });
}
$('#pick-exclude').addEventListener('click', () => safely(() => libraryAction(async () => {
  const result = await request('/api/pick-folder', {});
  if (result.path) await addExclude(result.path);
})));
$('#exclude-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = $('#exclude-path');
  const path = input.value.trim();
  if (path) safely(() => libraryAction(async () => { await addExclude(path); input.value = ''; }));
});

document.addEventListener('pointermove', wakeControls);
document.addEventListener('pointerdown', () => { keyboardFocus = false; wakeControls(); });
document.addEventListener('focusin', wakeControls);
document.addEventListener('keydown', (event) => {
  keyboardFocus = true;
  wakeControls();
  if (event.key === 'Escape') {
    if (!$('#share-panel').hidden) toggleShare(false);
    else if (!$('#library').hidden) toggleLibrary(false);
    else if (clipRange) exitClip();
    return; // The browser handles exiting fullscreen.
  }
  const key = event.key.toLowerCase();
  const onSeekBar = event.target === seekBar && (key === 'arrowleft' || key === 'arrowright');
  if (event.ctrlKey || event.altKey || event.metaKey ||
      (!onSeekBar && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'))) return;
  if (key === 'enter' && event.target.closest('button, a')) return;
  const actions = {
    ' ': togglePlay, k: togglePlay, arrowleft: () => seekBy(-5), arrowright: () => seekBy(5),
    arrowup: () => { video.volume = Math.min(1, video.volume + 0.05); video.muted = false; },
    arrowdown: () => { video.volume = Math.max(0, video.volume - 0.05); },
    m: toggleMute,
    f: toggleFullscreen, n: next, p: previous, a: toggleAuto, l: () => toggleLibrary(), s: toggleFavorite, d: () => toggleShare(),
    c: toggleClip, i: () => clipAtPlayhead('start'), o: () => clipAtPlayhead('end')
  };
  if (!actions[key]) return;
  event.preventDefault();
  if (event.repeat && !key.startsWith('arrow')) return;
  safely(actions[key]);
});

safely(async () => {
  render(await request('/api/state'));
  // An export still running from before this window opened shows up on the Share button.
  await refreshShare();
});
setInterval(() => {
  request('/api/heartbeat', {}).catch((error) => showError(error.message));
}, 5000);

