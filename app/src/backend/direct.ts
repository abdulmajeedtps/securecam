// Direct mode: the app talks to cameras/NVRs itself. No server needed.
// Videos are only streamed, never stored. Alerts keep a short text list (no images).
import { Platform } from 'react-native';
// Shared drivers (pure JS) from ../core.
import { normalizeCamera, rtspUrl, driverFor, watchEvents, dayRange } from '../../../core/index.js';
import './sockets';
import { serialOf, findSerials, hasDvrip } from '../../../core/dvrip.js';
import { compareSerials, newAddresses } from '../../../core/identity.js';
import { load, save } from '../storage';
import { openTalk, resample } from '../../../core/talk.js';
import { Mic } from '../../modules/homecam-mic';
import { requestRecordingPermissionsAsync } from 'expo-audio';
import type { Backend, Camera, CamEvent, Detection, PtzCommand, Recording, Source } from '../types';

const MAX_EVENTS = 200;
const COOLDOWN_MS = 30_000;

export class DirectBackend implements Backend {
  mode = 'direct' as const;
  caps = { talk: Mic !== null, serverRecording: false, testCamera: false, snapshots: false, discover: false };
  private cameras: Camera[] | null = null;
  private events: CamEvent[] | null = null;
  private listeners = new Set<(e: CamEvent, isNew: boolean) => void>();
  private camListeners = new Set<() => void>();
  private watchers = new Map<string, () => void>();
  private lastSeen = new Map<string, { at: number; ev: CamEvent }>();
  private ptzTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Seconds a person must stay before a "loitering" alert (0 = off). Set by the app. */
  loiterSeconds = 60;
  private loiter = new Map<string, { timer?: ReturnType<typeof setTimeout>; grace?: ReturnType<typeof setTimeout> }>();

  /** Tracks how long a person stays; cameras end and restart a detection every ~30 s, so short gaps are bridged. */
  private trackPresence(cam: Camera, active: boolean) {
    const st = this.loiter.get(cam.id) ?? {};
    this.loiter.set(cam.id, st);
    if (active) {
      clearTimeout(st.grace);
      st.grace = undefined;
      if (!st.timer && this.loiterSeconds > 0) {
        st.timer = setTimeout(() => { st.timer = undefined; this.onEvent(cam, 'loitering'); }, this.loiterSeconds * 1000);
      }
    } else if (st.timer && !st.grace) {
      st.grace = setTimeout(() => { clearTimeout(st.timer); st.timer = undefined; st.grace = undefined; }, 15_000);
    }
  }

  async listCameras(): Promise<Camera[]> {
    this.cameras ??= await load<Camera[]>('cameras', []);
    return this.cameras;
  }

  private async store(list: Camera[]) {
    this.cameras = list;
    await save('cameras', list);
    this.restartWatchers();
    this.camListeners.forEach((fn) => fn());
  }

  async saveCamera(input: Partial<Camera>, id?: string): Promise<Camera> {
    const list = [...(await this.listCameras())];
    const i = id ? list.findIndex((c) => c.id === id) : -1;
    const cam = normalizeCamera(input, i >= 0 ? list[i] : {}, list.length) as Camera;
    if (i >= 0) list[i] = cam;
    else list.push(cam);
    await this.store(list);
    return cam;
  }

  async deleteCamera(id: string) {
    await this.store((await this.listCameras()).filter((c) => c.id !== id));
  }

  async reorder(ids: string[]) {
    const list = await this.listCameras();
    const byId = new Map(list.map((c) => [c.id, c]));
    await this.store([...ids.map((x) => byId.get(x)!).filter(Boolean), ...list.filter((c) => !ids.includes(c.id))]);
  }

  async testCamera() {
    return {};
  }

  async discover() {
    return [];
  }

  async liveSource(cam: Camera, hd: boolean): Promise<Source> {
    const path = hd || cam.gridUsesMain || !cam.subPath ? cam.mainPath : cam.subPath;
    return { kind: 'rtsp', uri: rtspUrl(cam, path) };
  }

  async ptz(cam: Camera, cmd: PtzCommand) {
    const d = driverFor(cam, 'ptz');
    if (!d) throw new Error('PTZ is turned off for this camera');
    clearTimeout(this.ptzTimers.get(cam.id));
    if (cmd.action === 'move') {
      await d.ptzMove(cmd.direction, cmd.speed ?? 4);
      // Always stop, even if the press is never released (TV remotes).
      this.ptzTimers.set(cam.id, setTimeout(() => d.ptzStop().catch(() => {}), Math.min(cmd.durationMs ?? 10000, 10000)));
    } else if (cmd.action === 'stop') {
      await d.ptzStop();
    } else {
      await d.ptzGoto(cmd.token);
    }
  }

  async ptzPresets(cam: Camera) {
    const d = driverFor(cam, 'ptz');
    return d ? d.ptzPresets() : [];
  }

  async recordings(cam: Camera, date: string) {
    const d = driverFor(cam, 'playback');
    if (!d) return { list: [], errors: ['Playback from this camera is not supported (Dahua and Hikvision only).'] };
    try {
      const { start, end } = dayRange(date);
      const found = await d.findRecordings(start, end);
      const list: Recording[] = found.map((r: { start: Date; end: Date; event: boolean; events: string[] }) => ({
        start: r.start.toISOString(), end: r.end.toISOString(), event: r.event, events: r.events, source: 'device' as const,
      }));
      return { list, errors: [] };
    } catch (e) {
      return { list: [], errors: [(e as Error).message] };
    }
  }

  async playbackSource(cam: Camera, _rec: Recording, at: Date): Promise<Source> {
    const d = driverFor(cam, 'playback');
    if (!d) throw new Error('Playback not supported for this camera');
    return { kind: 'rtsp', uri: d.playbackUrl(at) };
  }

  async listEvents(cameraId?: string, days = 1) {
    this.events ??= await load<CamEvent[]>('events', []);
    const since = Date.now() - days * 24 * 3600_000;
    const live = this.events.filter((e) => (!cameraId || e.cameraId === cameraId) && Date.parse(e.start) >= since);
    // Add what the cameras recorded on their SD cards while the app wasn't watching.
    const cams = (await this.listCameras()).filter((c) => !cameraId || c.id === cameraId);
    const sd = (await Promise.all(cams.map((c) => this.sdEvents(c, days)))).flat();
    if (!sd.length) return live;
    const near = (a: CamEvent, b: CamEvent) => a.cameraId === b.cameraId && Math.abs(Date.parse(a.start) - Date.parse(b.start)) < 90_000;
    const merged = [...live, ...sd.filter((e) => !live.some((l) => near(l, e)))];
    return merged.sort((a, b) => Date.parse(b.start) - Date.parse(a.start));
  }

  private sdCache = new Map<string, { at: number; list: CamEvent[] }>();

  /** Event clips (motion / person …) from the camera's SD card in the last 24 hours. */
  private async sdEvents(cam: Camera, days = 1): Promise<CamEvent[]> {
    if (Platform.OS === 'web' || cam.playback !== 'dahua') return [];
    const cacheKey = `${cam.id}|${days}`;
    const cached = this.sdCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 120_000) return cached.list;
    let list = cached?.list ?? [];
    try {
      const d = driverFor(cam, 'playback');
      const end = new Date();
      const found = await d.findRecordings(new Date(end.getTime() - days * 24 * 3600_000), end, { eventsOnly: true });
      const rank = ['person', 'vehicle', 'animal', 'face', 'line crossing', 'intrusion', 'motion'];
      list = found.filter((r: { event: boolean }) => r.event).map((r: { start: Date; events: string[] }) => ({
        id: `sd-${cam.id}-${r.start.getTime()}`,
        cameraId: cam.id, cameraName: cam.name,
        type: rank.find((t) => r.events.includes(t)) || r.events[0] || 'motion',
        start: r.start.toISOString(),
      }));
    } catch { /* camera offline: keep what we had */ }
    this.sdCache.set(cacheKey, { at: Date.now(), list });
    return list;
  }

  subscribe(onEvent: (e: CamEvent, isNew: boolean) => void, onCamerasChanged?: () => void) {
    this.listeners.add(onEvent);
    if (onCamerasChanged) this.camListeners.add(onCamerasChanged);
    if (this.watchers.size === 0) this.restartWatchers();
    return () => {
      this.listeners.delete(onEvent);
      if (onCamerasChanged) this.camListeners.delete(onCamerasChanged);
    };
  }

  // ---- health watch: camera offline (power / cable cut, tampering) and SD-card problems ----
  private healthTimer?: ReturnType<typeof setInterval>;
  private health = new Map<string, { misses: number; offlineSent: boolean; sdWarnedDay?: string }>();

  private startHealthWatch() {
    clearInterval(this.healthTimer);
    if (Platform.OS === 'web') return;
    const check = async () => {
      for (const cam of await this.listCameras()) {
        if (cam.events !== 'dahua') continue;
        const h = this.health.get(cam.id) ?? { misses: 0, offlineSent: false };
        this.health.set(cam.id, h);
        try {
          const info = await driverFor(cam, 'events').storageInfo();
          h.misses = 0;
          h.offlineSent = false;
          const full = info.totalGB > 0 && info.usedGB / info.totalGB > 0.97;
          const day = new Date().toDateString();
          if ((info.problem || full) && h.sdWarnedDay !== day) {
            h.sdWarnedDay = day;
            this.onEvent(cam, 'storage problem');
          }
        } catch {
          h.misses += 1;
          // Two missed checks in a row (~2 minutes): the camera lost power or network.
          if (h.misses >= 2 && !h.offlineSent) {
            h.offlineSent = true;
            this.onEvent(cam, 'camera offline');
          }
        }
      }
    };
    this.healthTimer = setInterval(() => {
      check().catch(() => {});
      this.checkIdentity().catch(() => {});
    }, 60_000);
    setTimeout(() => { this.checkIdentity().catch(() => {}); }, 8_000);
  }

  // ---- identity: find cameras by serial number when the router hands out new IP addresses ----
  private identityBusy = false;
  private lastScan = 0;
  /** Time between network searches: grows while a camera stays missing, so the cameras aren't loaded. */
  private scanGap = 180_000;

  private async checkIdentity() {
    if (this.identityBusy || !hasDvrip()) return;
    this.identityBusy = true;
    try {
      const cams = (await this.listCameras()).filter((c) => c.events === 'dahua' || c.playback === 'dahua');
      const seen = new Map<string, string>();
      for (const cam of cams) seen.set(cam.id, await serialOf(cam).catch(() => ''));
      const { learned, lost } = compareSerials(cams, seen);
      console.log(`HomeCam identity: seen ${JSON.stringify([...seen])} lost ${lost.map((c) => c.name).join(',') || '-'}`);
      let moved = new Map<string, string>();
      // Scan at most every 3 minutes, less often while nothing is found (a camera that is really unplugged).
      if (!lost.length) this.scanGap = 180_000;
      if (lost.length && Date.now() - this.lastScan > this.scanGap) {
        this.lastScan = Date.now();
        const found = await findSerials(cams.map((c) => c.host), lost[0], { log: (m: string) => console.log(`HomeCam identity scan: ${m}`) });
        moved = newAddresses(lost, found);
        this.scanGap = moved.size ? 180_000 : Math.min(this.scanGap * 2, 30 * 60_000);
        console.log(`HomeCam identity: found ${JSON.stringify([...found])} moved ${JSON.stringify([...moved])}`);
      }
      if (!learned.size && !moved.size) return;
      const list = (await this.listCameras()).map((c) => {
        const host = moved.get(c.id);
        const sn = learned.get(c.id);
        return host ? { ...c, host } : sn ? { ...c, serial: sn } : c;
      });
      await this.store(list);
      if (moved.size) this.health.clear();
      console.log('HomeCam identity: saved');
    } catch (e) {
      console.warn(`HomeCam identity failed: ${(e as Error)?.message ?? e}`);
    } finally {
      this.identityBusy = false;
    }
  }

  private async restartWatchers() {
    this.watchers.forEach((stop) => stop());
    this.watchers.clear();
    this.startHealthWatch();
    if (Platform.OS === 'web') return; // browsers can't reach cameras directly
    for (const cam of await this.listCameras()) {
      if (cam.events === 'none') continue;
      const stop = watchEvents(cam, {
        log: { warn: () => {} },
        onEvent: (ev: { type: string; active: boolean }) => {
          if (ev.type === 'person') this.trackPresence(cam, ev.active);
          if (ev.active) this.onEvent(cam, ev.type);
        },
      });
      this.watchers.set(cam.id, stop);
    }
  }

  private async onEvent(cam: Camera, type: string) {
    const key = `${cam.id}|${type}`;
    const now = Date.now();
    const last = this.lastSeen.get(key);
    if (last && now - last.at < COOLDOWN_MS) {
      last.at = now; // same ongoing event
      return;
    }
    const ev: CamEvent = {
      id: `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      cameraId: cam.id, cameraName: cam.name, type, start: new Date(now).toISOString(),
    };
    this.lastSeen.set(key, { at: now, ev });
    this.events ??= await load<CamEvent[]>('events', []);
    const list = this.events; // only live alerts are stored; SD-card history is fetched on demand
    list.unshift(ev);
    if (list.length > MAX_EVENTS) list.length = MAX_EVENTS;
    save('events', list).catch(() => {});
    this.listeners.forEach((fn) => fn(ev, true));
  }

  async talk() {
    throw new Error('Talk-back needs the HomeCam server');
  }

  async getDetection(cam: Camera) {
    const d = driverFor(cam, 'events');
    if (!d?.getDetection) throw new Error('Detection zones are available for Dahua cameras');
    return d.getDetection();
  }

  async setDetection(cam: Camera, det: Partial<Detection>) {
    const d = driverFor(cam, 'events');
    if (!d?.setDetection) throw new Error('Detection zones are available for Dahua cameras');
    await d.setDetection(det);
    this.sdCache.clear();
  }

  /** Streams the microphone live to the camera speaker (RTSP backchannel, G.711). */
  async startTalk(cam: Camera, onEnd: (error?: string) => void, onLevel?: (level: number) => void) {
    const mic = Mic;
    if (!mic) throw new Error('Talking needs a microphone (Android only)');
    const p = await requestRecordingPermissionsAsync();
    if (!p.granted) throw new Error('Microphone permission is needed to talk');
    let stopped = false;
    let sub: { remove(): void } | null = null;
    let errSub: { remove(): void } | null = null;
    const end = (error?: string) => {
      if (stopped) return;
      stopped = true;
      sub?.remove();
      errSub?.remove();
      try { mic.stop(); } catch { /* already stopped */ }
      session.close();
      onEnd(error);
    };
    const session = await openTalk(cam, { onClose: (e?: Error) => { if (!stopped) end(e ? e.message : 'Camera ended the talk session'); } });
    let gain = 4;
    sub = mic.addListener('onAudio', ({ data, rate }) => {
      if (stopped) return;
      const bin = atob(data);
      const pcm = new Int16Array(bin.length >> 1);
      for (let i = 0; i < pcm.length; i++) {
        const v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
        pcm[i] = v > 32767 ? v - 65536 : v;
      }
      // Automatic gain: the TV's far-field mic is quiet from across the room. Lift speech to a clear
      // level (up to 16×) but leave near-silence alone so room hiss isn't blown up.
      let sum = 0;
      for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
      const rms = Math.sqrt(sum / Math.max(1, pcm.length));
      const want = rms > 60 ? Math.min(16, Math.max(1, 6000 / rms)) : Math.min(gain, 4);
      gain += (want - gain) * (want < gain ? 0.5 : 0.15);
      for (let i = 0; i < pcm.length; i++) pcm[i] = Math.max(-32767, Math.min(32767, Math.round(pcm[i] * gain)));
      onLevel?.(Math.min(1, (rms * gain) / 8000));
      try { session.send(resample(pcm, rate, session.sampleRate)); } catch (e) { end((e as Error).message); }
    });
    errSub = mic.addListener('onMicError', ({ message }) => end(message));
    try {
      mic.start(session.sampleRate);
    } catch (e) {
      end();
      throw e;
    }
    return { stop: () => end() };
  }

  close() {
    clearInterval(this.healthTimer);
    this.loiter.forEach((s) => { clearTimeout(s.timer); clearTimeout(s.grace); });
    this.loiter.clear();
    this.watchers.forEach((stop) => stop());
    this.watchers.clear();
  }
}
