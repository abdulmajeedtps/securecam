// 24/7 recording: one ffmpeg per camera, copying (not re-encoding) the stream into 5-minute MP4 files.
// Files: data/recordings/<cameraId>/<YYYY-MM-DD>/<HH-MM-SS>.mp4 (server local time).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DIRS } from './store.js';
import { ffmpegPath, probe } from './ffmpeg.js';

export const SEGMENT_SECONDS = 300;

export class Recorder {
  constructor({ cameras, log = console }) {
    this.cameras = cameras;
    this.log = log;
    this.procs = new Map(); // cameraId -> { proc, stopping }
    // ffmpeg's segment muxer can't create folders: keep today's and tomorrow's day folders ready.
    this.dirTimer = setInterval(() => { for (const id of this.procs.keys()) this.ensureDayDirs(id); }, 30 * 60 * 1000);
    this.dirTimer.unref();
  }

  ensureDayDirs(id) {
    const local = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    for (const d of [new Date(), new Date(Date.now() + 86400000)]) {
      fs.mkdirSync(path.join(DIRS.recordings, id, local(d)), { recursive: true });
    }
  }

  sync() {
    const wanted = new Set(this.cameras.list().filter((c) => c.record === 'continuous').map((c) => c.id));
    for (const id of [...this.procs.keys()]) if (!wanted.has(id)) this.stopOne(id);
    for (const id of wanted) if (!this.procs.has(id)) this.startOne(id);
  }

  status() {
    const out = {};
    for (const [id, p] of this.procs) out[id] = p.proc ? 'recording' : 'waiting';
    return out;
  }

  async startOne(id, delay = 5000) {
    const bin = ffmpegPath();
    if (!bin) {
      this.log.error('[record] ffmpeg not found; 24/7 recording is disabled');
      return;
    }
    const entry = { proc: null, stopping: false };
    this.procs.set(id, entry);
    // Read from go2rtc's local restream: one camera connection shared by all viewers + recorder.
    const input = `rtsp://127.0.0.1:8554/${id}?video&audio=aac`;
    const info = await probe(input, 15000);
    if (entry.stopping) return;
    if (!info.ok) {
      this.log.warn(`[record] ${id}: ${info.error}; retrying in ${delay / 1000}s`);
      entry.timer = setTimeout(() => { this.procs.delete(id); this.startOne(id, Math.min(delay * 2, 120000)); }, delay);
      return;
    }
    const dir = path.join(DIRS.recordings, id);
    this.ensureDayDirs(id);
    const args = [
      '-hide_banner', '-loglevel', 'error', '-nostdin',
      '-rtsp_transport', 'tcp', '-timeout', '15000000', '-i', input,
      '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy',
      ...(info.video.codec === 'hevc' ? ['-tag:v', 'hvc1'] : []), // H.265 playable on Apple devices
      '-f', 'segment', '-segment_time', String(SEGMENT_SECONDS), '-segment_atclocktime', '1',
      '-reset_timestamps', '1', '-strftime', '1',
      '-segment_format', 'mp4', '-segment_format_options', 'movflags=+faststart',
      path.join(dir, '%Y-%m-%d', '%H-%M-%S.mp4'),
    ];
    const proc = spawn(bin, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    entry.proc = proc;
    this.log.info(`[record] ${id}: recording ${info.video.label}`);
    proc.stderr.on('data', (d) => this.log.warn(`[record] ${id}: ${String(d).trim().slice(0, 300)}`));
    proc.on('exit', (code) => {
      entry.proc = null;
      if (entry.stopping) return;
      this.log.warn(`[record] ${id}: ffmpeg exited (${code}); restarting`);
      this.procs.delete(id);
      setTimeout(() => this.startOne(id), 5000);
    });
  }

  stopOne(id) {
    const entry = this.procs.get(id);
    if (!entry) return;
    entry.stopping = true;
    clearTimeout(entry.timer);
    if (entry.proc) {
      entry.proc.stdin.write('q'); // let ffmpeg finish the current file cleanly
      const p = entry.proc;
      setTimeout(() => p.kill('SIGKILL'), 5000).unref();
    }
    this.procs.delete(id);
  }

  stopAll() {
    for (const id of [...this.procs.keys()]) this.stopOne(id);
  }

  /** Days that have recordings for a camera, newest first. */
  days(cameraId) {
    const dir = path.join(DIRS.recordings, cameraId);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse();
  }

  /** Segments for one camera and day, oldest first. */
  segments(cameraId, date) {
    const dir = path.join(DIRS.recordings, cameraId, date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !fs.existsSync(dir)) return [];
    const files = fs.readdirSync(dir).filter((f) => /^\d{2}-\d{2}-\d{2}\.mp4$/.test(f)).sort();
    const writing = this.procs.get(cameraId)?.proc ? files[files.length - 1] : null;
    return files.map((f, i) => {
      const [hh, mm, ss] = f.slice(0, 8).split('-').map(Number);
      const [y, mo, d] = date.split('-').map(Number);
      const start = new Date(y, mo - 1, d, hh, mm, ss); // server local time
      const stat = fs.statSync(path.join(dir, f));
      const next = files[i + 1];
      let end;
      if (next) {
        const [h2, m2, s2] = next.slice(0, 8).split('-').map(Number);
        end = new Date(y, mo - 1, d, h2, m2, s2);
        if (end - start > SEGMENT_SECONDS * 1000 * 1.5) end = new Date(Math.min(stat.mtimeMs, start.getTime() + SEGMENT_SECONDS * 1000));
      } else {
        end = new Date(stat.mtimeMs);
      }
      return {
        start: start.toISOString(),
        end: end.toISOString(),
        size: stat.size,
        inProgress: f === writing,
        url: `/media/recordings/${cameraId}/${date}/${f}`,
      };
    });
  }

  /** Finds the recording segment covering a moment (used to play an event from 24/7 footage). */
  find(cameraId, iso) {
    const t = new Date(iso);
    const local = new Date(t.getTime() - t.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    for (const date of [local, ...this.days(cameraId).filter((d) => d < local).slice(0, 1)]) {
      const seg = this.segments(cameraId, date).find((s) => new Date(s.start) <= t && t <= new Date(s.end));
      if (seg) return { ...seg, offset: Math.max(0, (t - new Date(seg.start)) / 1000 - 5) };
    }
    return null;
  }

  /** Retention: delete days older than N days, then oldest files while over the disk budget. */
  prune(retentionDays, maxGB) {
    const cutoff = new Date(Date.now() - retentionDays * 86400000).toISOString().slice(0, 10);
    const all = [];
    for (const cam of fs.existsSync(DIRS.recordings) ? fs.readdirSync(DIRS.recordings) : []) {
      for (const d of this.days(cam)) {
        const dayDir = path.join(DIRS.recordings, cam, d);
        if (d < cutoff) {
          fs.rmSync(dayDir, { recursive: true, force: true });
          continue;
        }
        for (const f of fs.readdirSync(dayDir)) {
          const p = path.join(dayDir, f);
          const st = fs.statSync(p);
          all.push({ p, size: st.size, mtime: st.mtimeMs });
        }
      }
    }
    let total = all.reduce((s, f) => s + f.size, 0);
    const budget = maxGB * 1024 ** 3;
    all.sort((a, b) => a.mtime - b.mtime);
    for (const f of all) {
      if (total <= budget) break;
      fs.rmSync(f.p, { force: true });
      total -= f.size;
    }
    return total;
  }
}
