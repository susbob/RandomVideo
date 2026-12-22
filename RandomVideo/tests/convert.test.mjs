import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { playMode, convertArgs, findFfmpeg, ffmpegCandidates, probe } from '../src/convert.mjs';

const info = (codec, audio = 'aac', pixFmt = 'yuv420p') => ({
  format: '', duration: 10, video: { codec, pixFmt, width: 640, height: 360 }, audio: audio ? { codec: audio } : null,
});

test('playMode sends only what Edge plays to the direct path', () => {
  assert.equal(playMode(info('h264'), 'a.mp4'), 'direct');
  assert.equal(playMode(info('h264'), 'a.mkv'), 'direct');
  assert.equal(playMode(info('vp9', 'opus'), 'a.webm'), 'direct');
  assert.equal(playMode(info('h264', null), 'a.mov'), 'direct');
  assert.equal(playMode(info('h264'), 'a.avi'), 'convert');
  assert.equal(playMode(info('hevc'), 'a.mp4'), 'convert');
  assert.equal(playMode(info('h264', 'ac3'), 'a.mkv'), 'convert');
  assert.equal(playMode(info('h264', 'aac', 'yuv420p10le'), 'a.mp4'), 'convert');
  assert.equal(playMode(info('mpeg2video', 'mp2'), 'a.vob'), 'convert');
  assert.equal(playMode(null, 'a.mp4'), 'invalid');
  assert.equal(playMode({ video: null, audio: { codec: 'aac' } }, 'a.mp4'), 'invalid');
});

test('convertArgs copies 8-bit H.264, encodes the rest, seeks, and writes fragmented MP4', () => {
  const copy = convertArgs('in.avi', info('h264', 'mp3'), { start: 12.5 });
  assert.deepEqual(copy.slice(copy.indexOf('-ss'), copy.indexOf('-ss') + 4), ['-ss', '12.5', '-i', 'in.avi']);
  assert.ok(copy.join(' ').includes('-c:v copy'));
  assert.ok(copy.join(' ').includes('-c:a aac'));
  assert.ok(copy.join(' ').includes('frag_keyframe+empty_moov'));
  assert.equal(copy.at(-1), 'pipe:1');

  const gpu = convertArgs('in.mkv', info('hevc', 'aac'), { encoder: 'h264_amf' });
  assert.ok(gpu.join(' ').includes('-c:v h264_amf'));
  assert.ok(gpu.join(' ').includes('-c:a copy'));
  assert.ok(!gpu.includes('-ss'));
  const cpu = convertArgs('in.wmv', info('wmv2', 'wmav2'));
  assert.ok(cpu.join(' ').includes('-c:v libx264'));
  const silent = convertArgs('in.flv', info('flv1', null));
  assert.ok(silent.includes('-an'));
  assert.ok(!silent.join(' ').includes('0:a:0'));
});

test('ffmpegCandidates checks config, the project, PATH, then the Video Compressor copy', () => {
  const dirs = ffmpegCandidates({ ffmpeg: 'D:\\Tools\\ffmpeg\\bin\\ffmpeg.exe' }, { PATH: ['X:\\a', 'Y:\\b'].join(path.delimiter) });
  assert.equal(dirs[0], path.resolve('D:\\Tools\\ffmpeg\\bin'));
  assert.ok(dirs[1].endsWith(path.join('RandomVideo', 'tools', 'ffmpeg')));
  assert.deepEqual(dirs.slice(2, 4), ['X:\\a', 'Y:\\b']);
  assert.ok(dirs.at(-1).endsWith(path.join('VideoCompressor', 'tools', 'ffmpeg')));
  assert.equal(findFfmpeg({}, { PATH: '' }) === null || typeof findFfmpeg({}, { PATH: '' }).ffmpeg === 'string', true);
});

// With FFmpeg on this PC: make small files in formats Edge can't play, and check each converts to playable MP4.
const tools = findFfmpeg();
test('real conversion of AVI (MPEG-4 + MP3), WMV, MPEG-2 and HEVC produces fragmented MP4', { skip: !tools && 'FFmpeg not found' }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'randomvideo-convert-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const samples = {
    'clip.avi': ['-c:v', 'mpeg4', '-c:a', 'libmp3lame'],
    'clip.wmv': ['-c:v', 'wmv2', '-c:a', 'wmav2'],
    'clip.mpg': ['-c:v', 'mpeg2video', '-c:a', 'mp2'],
    'clip.mkv': ['-c:v', 'libx265', '-c:a', 'ac3'],
  };
  for (const [name, codecs] of Object.entries(samples)) {
    const file = path.join(dir, name);
    try {
      execFileSync(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=3',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', ...codecs, '-shortest', file], { stdio: 'ignore' });
    } catch {
      continue; // this FFmpeg build can't make that sample
    }
    const probed = await probe(tools, file);
    assert.equal(playMode(probed, file), 'convert', name);
    assert.ok(probed.duration > 2, name);
    const out = await new Promise((resolve, reject) => {
      const child = spawn(tools.ffmpeg, convertArgs(file, probed, { start: 1 }), { stdio: ['ignore', 'pipe', 'ignore'] });
      const chunks = [];
      child.stdout.on('data', (c) => chunks.push(c));
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`${name}: ffmpeg ${code}`))));
    });
    assert.equal(out.subarray(4, 8).toString(), 'ftyp', name);
    assert.ok(out.includes(Buffer.from('moof')), `${name} is fragmented`);
  }
});
