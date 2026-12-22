// FFmpeg support: find it, probe a video, decide whether Edge can play the file as-is, and otherwise convert it
// live to fragmented MP4 (H.264 + AAC), which Edge always plays.
import { execFile, spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { PROJECT_DIR } from './paths.mjs';

const exe = (name) => (process.platform === 'win32' ? `${name}.exe` : name);

// Where to look for ffmpeg/ffprobe, in order: config.ffmpeg (the folder, or ffmpeg itself), RandomVideo/tools/ffmpeg,
// the PATH, and the copy the sibling Video Compressor project keeps in its tools folder.
export function ffmpegCandidates(config = {}, env = process.env) {
  const dirs = [];
  if (typeof config.ffmpeg === 'string' && config.ffmpeg) {
    const given = path.resolve(config.ffmpeg);
    const isDir = (() => { try { return statSync(given).isDirectory(); } catch { return false; } })();
    dirs.push(isDir ? given : path.dirname(given));
  }
  dirs.push(path.join(PROJECT_DIR, 'tools', 'ffmpeg'));
  for (const dir of String(env.PATH ?? env.Path ?? '').split(path.delimiter)) if (dir) dirs.push(dir);
  dirs.push(path.join(PROJECT_DIR, '..', 'VideoCompressor', 'tools', 'ffmpeg'));
  return dirs;
}

export function findFfmpeg(config = {}, env = process.env) {
  for (const dir of ffmpegCandidates(config, env)) {
    const ffmpeg = path.join(dir, exe('ffmpeg'));
    const ffprobe = path.join(dir, exe('ffprobe'));
    if (existsSync(ffmpeg) && existsSync(ffprobe)) return { ffmpeg, ffprobe };
  }
  return null;
}

function run(file, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) =>
      (err ? reject(err) : resolve(stdout)));
  });
}

// What's inside a file: duration and the first video and audio stream. null when ffprobe can't read it at all.
export async function probe(tools, file) {
  let data;
  try {
    data = JSON.parse(await run(tools.ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], 20000));
  } catch {
    return null;
  }
  const streams = data.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = streams.find((s) => s.codec_type === 'audio');
  const duration = Number(data.format?.duration ?? video?.duration);
  return {
    format: data.format?.format_name ?? '',
    duration: Number.isFinite(duration) && duration > 0 ? duration : null,
    video: video ? { codec: video.codec_name, pixFmt: video.pix_fmt ?? '', width: video.width, height: video.height,
      ...(Number(video.duration) > 0 && { duration: Number(video.duration) }) } : null,
    audio: audio ? { codec: audio.codec_name } : null,
  };
}

// Edge plays these natively (with seeking). Anything else is converted. HEVC is converted too: Edge plays it only
// when the Windows HEVC extension is installed, which can't be known from here.
const DIRECT_CONTAINERS = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv']);
const DIRECT_VIDEO = new Set(['h264', 'vp8', 'vp9', 'av1']);
const DIRECT_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac']);
const EIGHT_BIT = /^(yuv420p|yuvj420p|nv12)$/;

// 'direct', 'convert', or 'invalid' (no picture in it to play).
export function playMode(info, file) {
  if (!info || !info.video) return 'invalid';
  const ext = path.extname(file).toLowerCase();
  const videoOk = DIRECT_VIDEO.has(info.video.codec) && (info.video.codec !== 'h264' || EIGHT_BIT.test(info.video.pixFmt));
  const audioOk = !info.audio || DIRECT_AUDIO.has(info.audio.codec);
  return DIRECT_CONTAINERS.has(ext) && videoOk && audioOk ? 'direct' : 'convert';
}

// Arguments for a live conversion starting `start` seconds in. 8-bit H.264 is copied (fast, no quality loss);
// everything else is encoded with `encoder` ('h264_amf', 'h264_nvenc', 'h264_qsv' or 'libx264').
export function convertArgs(file, info, { start = 0, encoder = 'libx264' } = {}) {
  const copyVideo = info?.video?.codec === 'h264' && EIGHT_BIT.test(info.video.pixFmt ?? '');
  const video = copyVideo ? ['-c:v', 'copy']
    : encoder === 'libx264' ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p']
    : [`-c:v`, encoder, '-b:v', '12M', '-maxrate', '16M', '-bufsize', '24M', '-pix_fmt', 'yuv420p'];
  const audio = !info?.audio ? ['-an'] : info.audio.codec === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k', '-ac', '2'];
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    ...(start > 0 ? ['-ss', String(start)] : []),
    '-i', file,
    '-map', '0:v:0', ...(info?.audio ? ['-map', '0:a:0'] : []),
    ...video, ...audio,
    '-sn', '-dn', '-max_muxing_queue_size', '1024',
    '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', 'pipe:1',
  ];
}

// The fastest H.264 encoder that works on this PC: a GPU one (AMD, NVIDIA, Intel), else libx264 on the CPU.
export async function detectEncoder(tools) {
  for (const encoder of ['h264_amf', 'h264_nvenc', 'h264_qsv']) {
    try {
      await run(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=black:s=256x256:d=0.2',
        '-c:v', encoder, '-pix_fmt', 'yuv420p', '-f', 'null', '-'], 15000);
      return encoder;
    } catch {}
  }
  return 'libx264';
}

// Stream a conversion to an HTTP response. The conversion stops when the player disconnects (seek, next, close).
export function streamConversion(tools, res, file, info, options) {
  const child = spawn(tools.ffmpeg, convertArgs(file, info, options), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  child.stderr.on('data', (d) => { errors = (errors + d).slice(-2000); });
  res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  child.stdout.pipe(res);
  const stop = () => { if (child.exitCode === null) child.kill(); };
  res.on('close', stop);
  child.on('error', () => res.destroy());
  child.on('close', (code) => {
    if (code && !res.writableEnded && errors) console.error(`ffmpeg failed on ${file}: ${errors.trim()}`);
    res.end();
  });
  return child;
}
