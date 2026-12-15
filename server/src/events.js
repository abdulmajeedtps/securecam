// Event pipeline: camera drivers → de-duplicate → snapshot → clip → store → push to apps + phone.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { ffmpegPath, probe } from './ffmpeg.js';
import { DATA, DIRS, readJson, writeJson } from './store.js';
import { watchEvents } from '../../core/index.js';

const MAX_EVENTS = 5000;
const day = (d) => d.toISOString().slice(0, 10);

/** RFC 2047 so camera names in any language survive HTTP headers (ntfy). */
const header = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`);

export class EventService {
  constructor({ cameras, go2rtc, settings, broadcast, log = console }) {
    Object.assign(this, { cameras, go2rtc, settings, broadcast, log });
    this.file = path.join(DATA, 'events.json');
    this.events = readJson(this.file, []);
    this.open = new Map(); // `${cameraId}|${type}` -> event
    this.watchers = new Map(); // camera id -> stop()
    this.driverStatus = {}; // camera id -> 'connected' | 'connecting' | 'error: ...'
    this.saveTimer = null;
  }

  list({ camera, type, before, limit = 100 } = {}) {
    let out = this.events;
    if (camera) out = out.filter((e) => e.cameraId === camera);
    if (type) out = out.filter((e) => e.type.startsWith(type));
    if (before) out = out.filter((e) => e.start < before);
    return out.slice(0, Math.min(Number(limit) || 100, 500));
  }

  persist() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => writeJson(this.file, this.events.slice(0, MAX_EVENTS)), 500);
  }

  // ---- drivers --------------------------------------------------------------------------

  restartDrivers() {
    for (const stop of this.watchers.values()) stop();
    this.watchers.clear();
    this.driverStatus = {};
    this.codecs?.clear();
    for (const cam of this.cameras.list()) {
      if (!cam.events || cam.events === 'none') continue;
      const stop = watchEvents(cam, {
        log: this.log,
        onStatus: (s) => {
          this.driverStatus[cam.id] = s;
          if (s === 'connected') this.log.info(`[events] ${cam.name}: connected (${cam.events})`);
        },
        onEvent: (ev) => {
          const current = this.cameras.get(cam.id);
          if (current) this.trigger(current, ev.type, ev.active, { source: cam.events, code: ev.code || ev.topic });
        },
      });
      this.watchers.set(cam.id, stop);
    }
  }

  status() {
    const out = {};
    for (const cam of this.cameras.list()) out[cam.id] = cam.events === 'none' ? 'off' : this.driverStatus[cam.id] || 'connecting';
    return out;
  }

  // ---- pipeline -------------------------------------------------------------------------

  /** Main entry: also used by the "test alert" button and tests. */
  trigger(cam, type, active, detail = {}) {
    const base = type.split(' (')[0];
    if (!this.settings.eventTypes.includes(base)) return null;
    const key = `${cam.id}|${type}`;
    const now = new Date();
    const current = this.open.get(key);

    if (!active) {
      if (current) {
        current.end = now.toISOString();
        this.open.delete(key);
        this.persist();
        this.broadcast({ type: 'event-update', event: current });
      }
      return current || null;
    }

    if (current && now - new Date(current.lastSeen) < this.settings.eventCooldownSec * 1000) {
      current.lastSeen = now.toISOString();
      return current; // same ongoing event
    }

    const event = {
      id: `${now.getTime().toString(36)}${crypto.randomBytes(2).toString('hex')}`,
      cameraId: cam.id,
      cameraName: cam.name,
      type,
      start: now.toISOString(),
      lastSeen: now.toISOString(),
      end: null,
      snapshot: null,
      clip: null,
      recording: cam.record === 'continuous',
      ...detail,
    };
    this.events.unshift(event);
    if (this.events.length > MAX_EVENTS) this.events.length = MAX_EVENTS;
    this.open.set(key, event);
    // Auto-close events whose camera never sends "stop".
    setTimeout(() => {
      if (this.open.get(key) === event && Date.now() - new Date(event.lastSeen) > 55000) {
        this.trigger(cam, type, false);
      }
    }, 60000).unref();
    this.persist();
    this.broadcast({ type: 'event', event });
    this.log.info(`[event] ${cam.name}: ${type}`);
    this.enrich(cam, event).catch((e) => this.log.warn(`[event] ${cam.name}: ${e.message}`));
    return event;
  }

  async enrich(cam, event) {
    const dir = path.join(DIRS.events, day(new Date(event.start)));
    fs.mkdirSync(dir, { recursive: true });

    // 1. Snapshot (full resolution main stream).
    try {
      const r = await this.go2rtc.snapshot(cam.id);
      if (r.ok) {
        const file = path.join(dir, `${event.id}.jpg`);
        fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
        event.snapshot = `/media/events/${day(new Date(event.start))}/${event.id}.jpg`;
        this.persist();
        this.broadcast({ type: 'event-update', event });
      }
    } catch (e) {
      this.log.warn(`[event] snapshot failed for ${cam.name}: ${e.message}`);
    }

    // 2. Phone push (doesn't wait for the clip).
    this.notify(cam, event).catch((e) => this.log.warn(`[ntfy] ${e.message}`));

    // 3. Clip (only when not recording 24/7, the continuous recording already covers it).
    if (cam.record === 'events') {
      const file = path.join(dir, `${event.id}.mp4`);
      await this.recordClip(cam, file, this.settings.clipSeconds);
      if (fs.existsSync(file) && fs.statSync(file).size > 1000) {
        event.clip = `/media/events/${day(new Date(event.start))}/${event.id}.mp4`;
        this.persist();
        this.broadcast({ type: 'event-update', event });
      } else {
        fs.rmSync(file, { force: true });
      }
    }
  }

  /** Records N seconds from go2rtc's local restream without re-encoding video (4K stays 4K). */
  async recordClip(cam, file, seconds) {
    const bin = ffmpegPath();
    if (!bin) return;
    const input = `rtsp://127.0.0.1:8554/${cam.id}?video&audio=aac`;
    this.codecs ||= new Map();
    if (!this.codecs.has(cam.id)) {
      const info = await probe(input, 15000);
      if (!info.ok) throw new Error(`clip: ${info.error}`);
      this.codecs.set(cam.id, info.video.codec);
    }
    const hevc = this.codecs.get(cam.id) === 'hevc';
    await new Promise((resolve) => {
      const p = spawn(bin, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-rtsp_transport', 'tcp', '-i', input,
        '-t', String(seconds), '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy',
        ...(hevc ? ['-tag:v', 'hvc1'] : []), // Apple devices only play H.265 tagged hvc1
        '-movflags', '+faststart', '-y', file], { stdio: ['ignore', 'ignore', 'pipe'] });
      p.stderr.on('data', (d) => this.log.warn(`[clip] ${cam.name}: ${String(d).trim().slice(0, 200)}`));
      const timer = setTimeout(() => p.kill('SIGKILL'), (seconds + 30) * 1000);
      p.on('close', () => { clearTimeout(timer); resolve(); });
    });
  }

  async notify(cam, event) {
    const { server, topic, token } = this.settings.ntfy || {};
    if (!topic) return;
    const title = `${cam.name}: ${event.type}`;
    const time = new Date(event.start).toLocaleTimeString();
    const headers = {
      Title: header(title),
      Message: header(`${event.type} at ${time}`),
      Tags: event.type.startsWith('person') ? 'bust_in_silhouette' : event.type === 'doorbell' ? 'bell' : 'rotating_light',
      Priority: event.type === 'doorbell' || event.type.startsWith('person') ? 'high' : 'default',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (this.settings.publicUrl) headers.Click = `${this.settings.publicUrl.replace(/\/$/, '')}/?event=${event.id}`;
    const snap = event.snapshot && path.join(DIRS.events, event.snapshot.replace('/media/events/', ''));
    const url = `${(server || 'https://ntfy.sh').replace(/\/$/, '')}/${encodeURIComponent(topic)}`;
    const init = snap && fs.existsSync(snap)
      ? { method: 'PUT', headers: { ...headers, Filename: 'snapshot.jpg' }, body: fs.readFileSync(snap) }
      : { method: 'POST', headers, body: `${event.type} at ${time}` };
    if (init.method === 'POST') delete headers.Message;
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`ntfy HTTP ${r.status}: ${(await r.text()).slice(0, 120)}`);
  }

  remove(id) {
    const i = this.events.findIndex((e) => e.id === id);
    if (i < 0) return false;
    const [e] = this.events.splice(i, 1);
    for (const f of [e.snapshot, e.clip]) {
      if (f) fs.rmSync(path.join(DATA, f.replace('/media/', '')), { force: true });
    }
    this.persist();
    return true;
  }

  /** Deletes events (and their files) older than the retention period. */
  prune(retentionDays) {
    const cutoff = new Date(Date.now() - retentionDays * 86400000);
    const before = this.events.length;
    this.events = this.events.filter((e) => new Date(e.start) >= cutoff);
    for (const d of fs.readdirSync(DIRS.events)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T23:59:59Z`) < cutoff) {
        fs.rmSync(path.join(DIRS.events, d), { recursive: true, force: true });
      }
    }
    if (this.events.length !== before) this.persist();
  }
}
