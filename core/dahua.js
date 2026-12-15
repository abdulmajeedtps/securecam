// Dahua (and Amcrest / Lorex / other Dahua OEM) HTTP API:
// live events, PTZ, and playback of recordings stored on the camera's SD card or the NVR's disk.
import { authText, openTextStream, MultipartSplitter, boundaryOf } from './http.js';
import { pad2, deviceTime } from './time.js';
import { hasDvrip, dvripFor } from './dvrip.js';

/** Dahua event codes → HomeCam event types. Unlisted codes are ignored. */
export const DAHUA_CODES = {
  VideoMotion: 'motion',
  SmartMotionHuman: 'person',
  SmartMotionVehicle: 'vehicle',
  SmartMotionAnimal: 'animal',
  CrossLineDetection: 'line crossing',
  CrossRegionDetection: 'intrusion',
  FaceDetection: 'face',
  WanderDetection: 'loitering',
  LeftDetection: 'object left',
  TakenAwayDetection: 'object removed',
  AlarmLocal: 'alarm input',
  VideoBlind: 'tamper',
  VideoLoss: 'video loss',
  AudioMutation: 'sound',
  AudioAnomaly: 'sound',
  CallNoAnswered: 'doorbell',
  PhoneCallDetect: 'doorbell',
};

/** Extra codes seen in SD-card file info on Dahua Wi-Fi cams. */
const DAHUA_EXTRA = { SmartMotionAnimal: 'animal', smdTypeHuman: 'person', smdTypeVehicle: 'vehicle', smdTypeAnimal: 'animal' };

/** Parses one multipart chunk of eventManager.cgi output. */
export function parseDahuaPart(part) {
  const m = part.match(/Code=([^;\r\n]+);action=([^;\r\n]+);index=(\d+)(?:;data=([\s\S]*))?/);
  if (!m) return null;
  let data;
  if (m[4]) {
    try { data = JSON.parse(m[4].trim()); } catch { data = undefined; }
  }
  return { code: m[1], action: m[2], index: Number(m[3]), data };
}

/** For IVS rules Dahua reports the object type in data.Object.ObjectType ("Human", "Vehicle"). */
export function dahuaType(ev) {
  const base = DAHUA_CODES[ev.code];
  if (!base) return null;
  const obj = ev.data?.Object?.ObjectType || ev.data?.Objects?.[0]?.ObjectType;
  if ((base === 'line crossing' || base === 'intrusion') && obj) {
    if (/human|person/i.test(obj)) return `${base} (person)`;
    if (/vehicle|car|motor/i.test(obj)) return `${base} (vehicle)`;
  }
  return base;
}

/** Parses Dahua "key=value" text responses (items[0].StartTime=...). */
export function parseKV(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

const PTZ_CODES = {
  up: 'Up', down: 'Down', left: 'Left', right: 'Right',
  upleft: 'LeftUp', upright: 'RightUp', downleft: 'LeftDown', downright: 'RightDown',
  zoomin: 'ZoomTele', zoomout: 'ZoomWide',
};

export class DahuaClient {
  /** cam: { host, httpPort, port (RTSP), channel, username, password } */
  constructor(cam) {
    this.cam = cam;
    this.base = `http://${cam.host}:${cam.httpPort || 80}`;
    this.activePtz = null;
  }

  get auth() {
    return { username: this.cam.username, password: this.cam.password };
  }

  cgi(path, timeoutMs = 10000) {
    return authText(`${this.base}${path}`, { ...this.auth, timeoutMs });
  }

  /**
   * Logged-in DVRIP (port 37777) session, or null to use HTTP CGI instead
   * (no TCP sockets here, or the port isn't reachable). Login refusals are thrown.
   */
  async dvrip() {
    if (!hasDvrip() || this.cam.dvrip === false) return null;
    try {
      return await dvripFor(this.cam);
    } catch (e) {
      if (e.connect) return null;
      throw e;
    }
  }

  get ch0() { return Math.max(0, (Number(this.cam.channel) || 1) - 1); }

  // ---- events ---------------------------------------------------------------------------

  /**
   * Streams events until the signal aborts. onEvent({ code, action, index, data, type, channel }).
   * One connection to an NVR delivers events for every channel.
   */
  async streamEvents({ onEvent, onOpen, signal }) {
    const dv = await this.dvrip();
    if (dv) return this.streamEventsDvrip(dv, { onEvent, onOpen, signal });
    const splitter = new MultipartSplitter('myboundary');
    await openTextStream(`${this.base}/cgi-bin/eventManager.cgi?action=attach&codes=[All]&heartbeat=20`, {
      ...this.auth,
      signal,
      onOpen: (headers) => {
        const b = boundaryOf(headers.get('content-type'));
        if (b) splitter.setBoundary(b);
        onOpen?.();
      },
      onText: (text) => {
        for (const part of splitter.push(text)) {
          const ev = parseDahuaPart(part);
          const type = ev && dahuaType(ev);
          if (type) onEvent({ ...ev, type, channel: ev.index + 1, active: ev.action !== 'Stop' });
        }
      },
    });
  }

  async streamEventsDvrip(dv, { onEvent, onOpen, signal }) {
    const emit = (e) => {
      if (!e || !e.Code) return;
      const ev = { code: e.Code, action: e.Action || 'Pulse', index: Number(e.Index || 0), data: e.Data };
      const type = dahuaType(ev);
      if (type) onEvent({ ...ev, type, channel: ev.index + 1, active: ev.action !== 'Stop' });
    };
    await new Promise((resolve, reject) => {
      const offPush = dv.onPush((msg) => {
        const p = msg.params || {};
        const list = p.eventList || p.EventList || (p.Code ? [p] : []);
        list.forEach(emit);
      });
      const done = (err) => { offPush(); offClose(); signal?.removeEventListener?.('abort', onAbort); err ? reject(err) : resolve(); };
      const offClose = dv.onClose((e) => done(e));
      const onAbort = () => {
        dv.rpc('eventManager.detach', { codes: ['All'] }).catch(() => {});
        done();
      };
      if (signal?.aborted) return done();
      signal?.addEventListener?.('abort', onAbort);
      dv.call('eventManager.attach', { codes: ['All'] }).then(() => onOpen?.(), (e) => { done(e); });
    });
  }

  // ---- PTZ --------------------------------------------------------------------------------

  async ptzMove(direction, speed = 4) {
    const code = PTZ_CODES[direction];
    if (!code) throw new Error(`Unknown direction ${direction}`);
    if (this.activePtz && this.activePtz !== code) await this.ptzStop();
    this.activePtz = code;
    const s = Math.max(1, Math.min(8, Math.round(speed)));
    const diagonal = /^(Left|Right)(Up|Down)$/.test(code);
    const dv = await this.dvrip();
    if (dv) {
      dv.cache.activePtz = code;
      // Over DVRIP these cameras ignore moves whose arg1 is 0, so always send both speeds.
      await dv.call('ptz.start', { channel: this.ch0, code, arg1: s, arg2: s, arg3: 0 }, await this.ptzObject(dv));
      return;
    }
    await this.cgi(`/cgi-bin/ptz.cgi?action=start&channel=${this.cam.channel}&code=${code}&arg1=${diagonal ? s : 0}&arg2=${s}&arg3=0`);
  }

  async ptzObject(dv) {
    dv.cache.ptz ??= dv.call('ptz.factory.instance', { channel: this.ch0 }).then((r) => r.result)
      .catch((e) => { dv.cache.ptz = undefined; throw e; });
    return dv.cache.ptz;
  }

  async ptzStop() {
    const dv = await this.dvrip();
    if (dv) {
      const code = dv.cache.activePtz || this.activePtz || 'Up';
      dv.cache.activePtz = null;
      this.activePtz = null;
      await dv.call('ptz.stop', { channel: this.ch0, code, arg1: 0, arg2: 0, arg3: 0 }, await this.ptzObject(dv));
      return;
    }
    const code = this.activePtz || 'Up';
    this.activePtz = null;
    await this.cgi(`/cgi-bin/ptz.cgi?action=stop&channel=${this.cam.channel}&code=${code}&arg1=0&arg2=0&arg3=0`);
  }

  async ptzPresets() {
    const dv = await this.dvrip();
    if (dv) {
      const r = await dv.call('ptz.getPresets', null, await this.ptzObject(dv));
      return (r.params?.presets || []).map((p) => ({ token: String(p.Index), name: p.Name || `Preset ${p.Index}` }));
    }
    const kv = parseKV(await this.cgi(`/cgi-bin/ptz.cgi?action=getPresets&channel=${this.cam.channel}`));
    const list = [];
    for (let i = 0; kv[`presets[${i}].Index`] !== undefined; i++) {
      list.push({ token: kv[`presets[${i}].Index`], name: kv[`presets[${i}].Name`] || `Preset ${kv[`presets[${i}].Index`]}` });
    }
    return list;
  }

  async ptzGoto(token) {
    const dv = await this.dvrip();
    if (dv) {
      await dv.call('ptz.start', { channel: this.ch0, code: 'GotoPreset', arg1: 0, arg2: Number(token), arg3: 0 }, await this.ptzObject(dv));
      return;
    }
    await this.cgi(`/cgi-bin/ptz.cgi?action=start&channel=${this.cam.channel}&code=GotoPreset&arg1=0&arg2=${encodeURIComponent(token)}&arg3=0`);
  }

  // ---- health ---------------------------------------------------------------------------

  /** SD card / disk state. Throws if the camera can't be reached. */
  async storageInfo() {
    const dv = await this.dvrip();
    if (!dv) throw new Error('Camera not reachable');
    const r = await dv.call('storage.getDeviceAllInfo');
    const disks = (r.params?.info || []).flatMap((d) => (d.Detail || []).map((x) => ({ ...x, State: d.State })));
    if (!disks.length) return { ok: false, problem: 'No SD card found', totalGB: 0, usedGB: 0 };
    const total = disks.reduce((a, d) => a + (d.TotalBytes || 0), 0);
    const used = disks.reduce((a, d) => a + (d.UsedBytes || 0), 0);
    const bad = disks.find((d) => d.IsError || d.IsNeedFormat || (d.State && d.State !== 'Success'));
    const problem = bad ? (bad.IsNeedFormat ? 'SD card needs formatting' : 'SD card error') : null;
    return { ok: !problem, problem, totalGB: total / 1e9, usedGB: used / 1e9 };
  }

  // ---- smart detection (people / vehicles / animals) and its zones -----------------------

  /**
   * Camera-side AI detection settings. Points are [x, y] in 0..8191 across the picture.
   * @returns {Promise<{ enabled: boolean, sensitivity: string, people: boolean, vehicles: boolean, animals: boolean, track: boolean, regions: number[][][] }>}
   */
  async getDetection() {
    const dv = await this.dvrip();
    if (!dv) throw new Error('Detection zones need a direct connection to the camera (port 37777)');
    const r = await dv.call('configManager.getConfig', { name: 'SmartMotionDetect' });
    const c = r.params?.table?.[this.ch0] ?? r.params?.table;
    if (!c || typeof c !== 'object') throw new Error('This camera has no smart detection settings');
    return {
      enabled: c.Enable !== false,
      sensitivity: c.Sensitivity || 'Middle',
      people: Boolean(c.ObjectTypes?.Human),
      vehicles: Boolean(c.ObjectTypes?.Vehicle),
      animals: Boolean(c.ObjectTypes?.Animal),
      track: Boolean(c.SmartTrack),
      regions: (c.DetectRegions || []).map((d) => d.Region || []),
    };
  }

  /** Saves detection settings; fields left out keep their current value. */
  async setDetection(next) {
    const dv = await this.dvrip();
    if (!dv) throw new Error('Detection zones need a direct connection to the camera (port 37777)');
    const r = await dv.call('configManager.getConfig', { name: 'SmartMotionDetect' });
    const table = r.params?.table;
    const isList = Array.isArray(table);
    const c = { ...(isList ? table[this.ch0] : table) };
    if (next.enabled !== undefined) c.Enable = next.enabled;
    if (next.sensitivity) c.Sensitivity = next.sensitivity;
    if (next.track !== undefined && 'SmartTrack' in c) c.SmartTrack = next.track;
    c.ObjectTypes = { ...c.ObjectTypes };
    if (next.people !== undefined) c.ObjectTypes.Human = next.people;
    if (next.vehicles !== undefined) c.ObjectTypes.Vehicle = next.vehicles;
    if (next.animals !== undefined) c.ObjectTypes.Animal = next.animals;
    if (next.regions) {
      const clamp = (v) => Math.max(0, Math.min(8191, Math.round(v)));
      c.DetectRegions = next.regions.filter((p) => p.length >= 3)
        .map((p, i) => ({ Name: `region${i + 1}`, Region: p.map(([x, y]) => [clamp(x), clamp(y)]) }));
    }
    const out = isList ? table.map((t, i) => (i === this.ch0 ? c : t)) : c;
    await dv.call('configManager.setConfig', { name: 'SmartMotionDetect', table: out, options: [] });
  }

  // ---- playback from SD card / NVR disk -------------------------------------------------

  /**
   * Lists recordings stored on the device between two Dates.
   * Returns [{ start: Date, end: Date, event: boolean, events: string[], size }], oldest first.
   */
  async findRecordings(start, end, { eventsOnly = false } = {}) {
    const dv = await this.dvrip();
    if (dv) return this.findRecordingsDvrip(dv, start, end, { eventsOnly });
    const create = parseKV(await this.cgi('/cgi-bin/mediaFileFind.cgi?action=factory.create'));
    const object = create.result;
    if (!object) throw new Error('This device does not support recording search');
    const fmt = (d) => encodeURIComponent(deviceTime(d, '-', ' ', ':'));
    const results = [];
    try {
      let q = `/cgi-bin/mediaFileFind.cgi?action=findFile&object=${object}&condition.Channel=${this.cam.channel}`
        + `&condition.StartTime=${fmt(start)}&condition.EndTime=${fmt(end)}&condition.Types[0]=dav`;
      if (eventsOnly) q += '&condition.Flags[0]=Event';
      const ok = await this.cgi(q);
      if (!/OK/i.test(ok)) return results;
      for (let page = 0; page < 50; page++) {
        const kv = parseKV(await this.cgi(`/cgi-bin/mediaFileFind.cgi?action=findNextFile&object=${object}&count=100`));
        const found = Number(kv.found || 0);
        for (let i = 0; i < found; i++) {
          const p = `items[${i}]`;
          const events = [];
          for (let j = 0; kv[`${p}.Events[${j}]`] !== undefined; j++) events.push(DAHUA_CODES[kv[`${p}.Events[${j}]`]] || kv[`${p}.Events[${j}]`]);
          const flags = [];
          for (let j = 0; kv[`${p}.Flags[${j}]`] !== undefined; j++) flags.push(kv[`${p}.Flags[${j}]`]);
          results.push({
            start: parseDeviceTime(kv[`${p}.StartTime`]),
            end: parseDeviceTime(kv[`${p}.EndTime`]),
            event: flags.includes('Event') || events.length > 0,
            events: [...new Set(events)],
            size: Number(kv[`${p}.Length`] || 0),
          });
        }
        if (found < 100) break;
      }
    } finally {
      await this.cgi(`/cgi-bin/mediaFileFind.cgi?action=close&object=${object}`).catch(() => {});
      await this.cgi(`/cgi-bin/mediaFileFind.cgi?action=destroy&object=${object}`).catch(() => {});
    }
    return results.filter((r) => r.start && r.end).sort((a, b) => a.start - b.start);
  }

  async findRecordingsDvrip(dv, start, end, { eventsOnly }) {
    const { result: object } = await dv.call('mediaFileFind.factory.create');
    const fmt = (d) => deviceTime(d, '-', ' ', ':');
    const results = [];
    try {
      const condition = { Channel: this.ch0, StartTime: fmt(start), EndTime: fmt(end), Types: ['dav'], VideoStream: 'Main' };
      if (eventsOnly) condition.Flags = ['Event'];
      const ok = await dv.rpc('mediaFileFind.findFile', { condition }, object);
      if (!ok.result) return results;
      for (let page = 0; page < 50; page++) {
        const r = await dv.rpc('mediaFileFind.findNextFile', { count: 100 }, object);
        const infos = r.params?.infos || [];
        for (const f of infos) {
          const events = (f.Events || []).map((c) => DAHUA_CODES[c] || DAHUA_EXTRA[c]).filter(Boolean);
          results.push({
            start: parseDeviceTime(f.StartTime),
            end: parseDeviceTime(f.EndTime),
            event: (f.Flags || []).includes('Event') || events.length > 0,
            events: [...new Set(events)],
            size: Number(f.Length || 0),
          });
        }
        if (infos.length < 100) break;
      }
    } finally {
      await dv.rpc('mediaFileFind.close', null, object).catch(() => {});
      await dv.rpc('mediaFileFind.destroy', null, object).catch(() => {});
    }
    return results.filter((r) => r.start && r.end).sort((a, b) => a.start - b.start);
  }

  /** RTSP URL that plays the device's recording from `start` (works with VLC, ffmpeg, go2rtc). */
  playbackUrl(start, end, { sub = false } = {}) {
    const { host, port = 554, channel, username, password } = this.cam;
    const creds = username ? `${encodeURIComponent(username)}:${encodeURIComponent(password || '')}@` : '';
    const t = (d) => deviceTime(d, '_', '_', '_');
    const stop = end || new Date(start.getTime() + 6 * 3600 * 1000);
    return `rtsp://${creds}${host}:${port}/cam/playback?channel=${channel}&starttime=${t(start)}&endtime=${t(stop)}${sub ? '&subtype=1' : ''}`;
  }
}

/** "2026-12-11 10:05:00" (device local time) → Date */
export function parseDeviceTime(s) {
  const m = String(s || '').match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}

export { pad2 };
