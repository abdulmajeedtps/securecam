// Hikvision (and HiLook / Annke / other Hikvision OEM) ISAPI:
// live events, PTZ, and playback of recordings on the camera's SD card or the NVR's disk.
import { authText, openTextStream, MultipartSplitter, boundaryOf } from './http.js';
import { pad2 } from './time.js';
import { text, all } from './xml.js';
import { randomHex } from './hash.js';

const HIK_TYPES = {
  vmd: 'motion', videomotion: 'motion', motiondetection: 'motion',
  linedetection: 'line crossing', fielddetection: 'intrusion',
  regionentrance: 'intrusion', regionexiting: 'intrusion',
  facedetection: 'face', facesnap: 'face',
  shelteralarm: 'tamper', scenechangedetection: 'tamper', videotampering: 'tamper',
  videoloss: 'video loss', io: 'alarm input',
  audioexception: 'sound', loitering: 'loitering',
  unattendedbaggage: 'object left', attendedbaggage: 'object removed',
  pir: 'motion', doorbell: 'doorbell', calling: 'doorbell',
};

/** Parses one alertStream XML part. Exported for tests. */
export function parseHikAlert(part) {
  if (!/EventNotificationAlert/.test(part)) return null;
  const eventType = (text(part, 'eventType') || '').toLowerCase();
  const state = (text(part, 'eventState') || 'active').toLowerCase();
  const channel = Number(text(part, 'channelID') || text(part, 'dynChannelID') || 1);
  const target = (text(part, 'targetType') || '').toLowerCase();
  let type = HIK_TYPES[eventType];
  if (!type) return null;
  // Video loss "inactive" arrives every few seconds as a heartbeat; not an event.
  if (eventType === 'videoloss' && state === 'inactive') return { heartbeat: true };
  if (target === 'human') type = type === 'motion' ? 'person' : `${type} (person)`;
  else if (target === 'vehicle') type = type === 'motion' ? 'vehicle' : `${type} (vehicle)`;
  return { type, channel, active: state === 'active', code: eventType };
}

/** Hikvision devices treat "Z" times as their own local time. */
const isapiTime = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}Z`;
const rtspTime = (d) => `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}T${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}Z`;
const parseIsapiTime = (s) => {
  const m = String(s || '').match(/(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
};

const VEC = {
  up: [0, 1, 0], down: [0, -1, 0], left: [-1, 0, 0], right: [1, 0, 0],
  upleft: [-1, 1, 0], upright: [1, 1, 0], downleft: [-1, -1, 0], downright: [1, -1, 0],
  zoomin: [0, 0, 1], zoomout: [0, 0, -1],
};

export class HikvisionClient {
  constructor(cam) {
    this.cam = cam;
    this.base = `http://${cam.host}:${cam.httpPort || 80}`;
  }

  get auth() {
    return { username: this.cam.username, password: this.cam.password };
  }

  isapi(path, { method = 'GET', body, timeoutMs = 10000 } = {}) {
    return authText(`${this.base}${path}`, {
      ...this.auth, method, body, timeoutMs,
      headers: body ? { 'Content-Type': 'application/xml' } : {},
    });
  }

  async streamEvents({ onEvent, onOpen, signal }) {
    const splitter = new MultipartSplitter('boundary');
    await openTextStream(`${this.base}/ISAPI/Event/notification/alertStream`, {
      ...this.auth,
      signal,
      onOpen: (headers) => {
        const b = boundaryOf(headers.get('content-type'));
        if (b) splitter.setBoundary(b);
        onOpen?.();
      },
      onText: (t) => {
        for (const part of splitter.push(t)) {
          const ev = parseHikAlert(part);
          if (ev && !ev.heartbeat) onEvent(ev);
        }
      },
    });
  }

  async ptzMove(direction, speed = 4) {
    const v = VEC[direction];
    if (!v) throw new Error(`Unknown direction ${direction}`);
    const s = Math.round((Math.max(1, Math.min(8, speed)) / 8) * 100);
    await this.isapi(`/ISAPI/PTZCtrl/channels/${this.cam.channel}/continuous`, {
      method: 'PUT',
      body: `<?xml version="1.0" encoding="UTF-8"?><PTZData><pan>${v[0] * s}</pan><tilt>${v[1] * s}</tilt><zoom>${v[2] * s}</zoom></PTZData>`,
    });
  }

  async ptzStop() {
    await this.isapi(`/ISAPI/PTZCtrl/channels/${this.cam.channel}/continuous`, {
      method: 'PUT', body: '<?xml version="1.0" encoding="UTF-8"?><PTZData><pan>0</pan><tilt>0</tilt><zoom>0</zoom></PTZData>',
    });
  }

  async ptzPresets() {
    const xml = await this.isapi(`/ISAPI/PTZCtrl/channels/${this.cam.channel}/presets`);
    return all(xml, 'PTZPreset')
      .map((p) => ({ token: text(p, 'id'), name: text(p, 'presetName') || `Preset ${text(p, 'id')}`, enabled: text(p, 'enabled') }))
      .filter((p) => p.token && p.enabled !== 'false')
      .map(({ token, name }) => ({ token, name }));
  }

  async ptzGoto(token) {
    await this.isapi(`/ISAPI/PTZCtrl/channels/${this.cam.channel}/presets/${encodeURIComponent(token)}/goto`, { method: 'PUT' });
  }

  async findRecordings(start, end) {
    const track = `${this.cam.channel}01`;
    const results = [];
    const searchID = `${randomHex(4)}-${randomHex(2)}-${randomHex(2)}-${randomHex(2)}-${randomHex(6)}`.toUpperCase();
    for (let pos = 0; pos < 5000; pos += 100) {
      const xml = await this.isapi('/ISAPI/ContentMgmt/search', {
        method: 'POST',
        body: `<?xml version="1.0" encoding="UTF-8"?><CMSearchDescription><searchID>${searchID}</searchID>`
          + `<trackList><trackID>${track}</trackID></trackList>`
          + `<timeSpanList><timeSpan><startTime>${isapiTime(start)}</startTime><endTime>${isapiTime(end)}</endTime></timeSpan></timeSpanList>`
          + `<maxResults>100</maxResults><searchResultPostion>${pos}</searchResultPostion>`
          + '<metadataList><metadataDescriptor>//recordType.meta.std-cgi.com</metadataDescriptor></metadataList></CMSearchDescription>',
      });
      for (const item of all(xml, 'searchMatchItem')) {
        const meta = (text(item, 'metadataDescriptor') || '').toLowerCase();
        const kind = meta.split('/').pop();
        const event = kind && !/cmr|timing|continuous|allevent/.test(kind) ? kind : null;
        results.push({
          start: parseIsapiTime(text(item, 'startTime')),
          end: parseIsapiTime(text(item, 'endTime')),
          event: Boolean(event),
          events: event ? [HIK_TYPES[event] || event] : [],
          size: 0,
        });
      }
      const status = (text(xml, 'responseStatusStrg') || '').toUpperCase();
      if (status !== 'MORE') break;
    }
    return results.filter((r) => r.start && r.end).sort((a, b) => a.start - b.start);
  }

  playbackUrl(start, end, { sub = false } = {}) {
    const { host, port = 554, channel, username, password } = this.cam;
    const creds = username ? `${encodeURIComponent(username)}:${encodeURIComponent(password || '')}@` : '';
    const stop = end || new Date(start.getTime() + 6 * 3600 * 1000);
    return `rtsp://${creds}${host}:${port}/Streaming/tracks/${channel}0${sub ? 2 : 1}?starttime=${rtspTime(start)}&endtime=${rtspTime(stop)}`;
  }
}
