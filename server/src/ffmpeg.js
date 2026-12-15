// Finds ffmpeg and probes streams (codec + resolution).
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

function candidates() {
  const list = [];
  if (process.env.FFMPEG_PATH) list.push(process.env.FFMPEG_PATH);
  try {
    const require = createRequire(import.meta.url);
    const p = require('ffmpeg-static');
    if (p) list.push(p);
  } catch { /* optional dependency */ }
  list.push('ffmpeg');
  return list;
}

let cached;
export function ffmpegPath() {
  if (cached !== undefined) return cached;
  cached = null;
  for (const c of candidates()) {
    const r = spawnSync(c, ['-hide_banner', '-version'], { encoding: 'utf8' });
    if (r.status === 0) {
      cached = c;
      break;
    }
  }
  return cached;
}

const CODEC_NAMES = { hevc: 'H.265', h264: 'H.264', mjpeg: 'MJPEG', aac: 'AAC', pcm_alaw: 'G.711A', pcm_mulaw: 'G.711U', opus: 'Opus' };

/**
 * Opens an RTSP stream for a few seconds and reports what it carries.
 * @returns {Promise<{ok:boolean, video?:{codec,width,height,label}, audio?:{codec,label}, error?:string}>}
 */
export function probe(url, timeoutMs = 12000) {
  const bin = ffmpegPath();
  if (!bin) return Promise.resolve({ ok: false, error: 'ffmpeg is not installed on the server' });
  return new Promise((resolve) => {
    const p = spawn(bin, ['-hide_banner', '-rtsp_transport', 'tcp', '-timeout', '8000000',
      '-i', url, '-t', '0.1', '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.on('close', () => {
      clearTimeout(timer);
      const v = err.match(/Stream #\d+:\d+.*?: Video: (\w+)[^\n]*?, (\d{2,5})x(\d{2,5})/);
      const a = err.match(/Stream #\d+:\d+.*?: Audio: (\w+)/);
      if (!v) {
        const line = err.split('\n').reverse().find((l) => /error|unauthor|refused|timed out|not found|401|404/i.test(l));
        return resolve({ ok: false, error: (line || 'No video stream found').trim().slice(0, 200) });
      }
      const [, codec, w, h] = v;
      resolve({
        ok: true,
        video: { codec, width: +w, height: +h, label: `${CODEC_NAMES[codec] || codec} ${w}×${h}` },
        audio: a ? { codec: a[1], label: CODEC_NAMES[a[1]] || a[1] } : undefined,
      });
    });
  });
}
