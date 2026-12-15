// Camera model shared by apps and server. A camera is an RTSP source plus optional
// drivers for events, PTZ and device playback (each: 'dahua' | 'hikvision' | 'onvif' | 'none').

import { splitUrl } from './url.js';

const pad2 = (n) => String(n).padStart(2, '0');

export const EVENT_TYPES = ['motion', 'person', 'vehicle', 'line crossing', 'intrusion', 'face', 'loitering',
  'object left', 'object removed', 'alarm input', 'tamper', 'video loss', 'sound', 'doorbell', 'animal', 'camera offline', 'storage problem'];

export const PRESETS = {
  dahua: {
    label: 'Dahua / Amcrest',
    main: (ch) => `/cam/realmonitor?channel=${ch}&subtype=0`,
    sub: (ch) => `/cam/realmonitor?channel=${ch}&subtype=1`,
    events: 'dahua', ptz: 'dahua', playback: 'dahua',
  },
  hikvision: {
    label: 'Hikvision / HiLook / Annke',
    main: (ch) => `/Streaming/Channels/${ch}01`,
    sub: (ch) => `/Streaming/Channels/${ch}02`,
    events: 'hikvision', ptz: 'hikvision', playback: 'hikvision',
  },
  reolink: {
    label: 'Reolink',
    main: (ch) => `/h264Preview_${pad2(ch)}_main`,
    sub: (ch) => `/h264Preview_${pad2(ch)}_sub`,
    events: 'onvif', ptz: 'onvif', playback: 'none',
  },
  uniview: {
    label: 'Uniview',
    main: (ch) => `/unicast/c${ch}/s0/live`,
    sub: (ch) => `/unicast/c${ch}/s1/live`,
    events: 'onvif', ptz: 'onvif', playback: 'none',
  },
  tapo: {
    label: 'TP-Link Tapo / VIGI',
    main: () => '/stream1',
    sub: () => '/stream2',
    events: 'onvif', ptz: 'onvif', playback: 'none',
  },
  custom: { label: 'Other / custom RTSP (ONVIF)', main: () => '', sub: () => '', events: 'onvif', ptz: 'none', playback: 'none' },
};

export const presetList = () =>
  Object.entries(PRESETS).map(([id, p]) => ({
    id, label: p.label, main: p.main(1), sub: p.sub(1), events: p.events, ptz: p.ptz, playback: p.playback,
  }));

export const DRIVER_KINDS = {
  events: ['dahua', 'hikvision', 'onvif', 'none'],
  ptz: ['dahua', 'hikvision', 'onvif', 'none'],
  playback: ['dahua', 'hikvision', 'none'],
  record: ['events', 'continuous', 'off'],
};

const int = (v, d) => (v !== undefined && v !== null && String(v).trim() !== '' && Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : d);
const str = (v, d = '') => (v === undefined || v === null ? d : String(v).trim());

/** Builds an rtsp:// URL from a path, or passes a full URL through (adding credentials if missing). */
export function rtspUrl(cam, path) {
  const raw = str(path);
  const creds = cam.username ? `${encodeURIComponent(cam.username)}:${encodeURIComponent(cam.password || '')}@` : '';
  if (/^rtsps?:\/\//i.test(raw)) {
    const i = raw.indexOf('://') + 3;
    const authority = raw.slice(i).split('/')[0];
    return creds && !authority.includes('@') ? raw.slice(0, i) + creds + raw.slice(i) : raw;
  }
  return `rtsp://${creds}${cam.host}:${cam.port || 554}${raw.startsWith('/') ? raw : `/${raw}`}`;
}

const randomId = () => `cam${Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0')}`;

/**
 * Validates and fills defaults. `existing` keeps the saved password when the input has none.
 * Throws an Error with a user-readable message.
 */
export function normalizeCamera(input, existing = {}, count = 0) {
  const brand = PRESETS[input.brand] ? input.brand : existing.brand || 'custom';
  const preset = PRESETS[brand];
  const channel = Math.max(1, int(input.channel, existing.channel ?? 1));
  const pick = (k) => (DRIVER_KINDS[k].includes(input[k]) ? input[k] : existing[k] || preset[k] || DRIVER_KINDS[k][DRIVER_KINDS[k].length - 1]);
  const cam = {
    id: existing.id || input.id || randomId(),
    name: str(input.name, existing.name) || `Camera ${count + 1}`,
    brand,
    host: str(input.host, existing.host),
    port: int(input.port, existing.port ?? 554),
    httpPort: int(input.httpPort, existing.httpPort ?? 80),
    channel,
    username: str(input.username, existing.username ?? ''),
    password: input.password !== undefined && input.password !== null && input.password !== '' ? String(input.password) : existing.password || '',
    mainPath: str(input.mainPath, existing.mainPath) || preset.main(channel),
    subPath: input.subPath !== undefined ? str(input.subPath) : existing.subPath ?? preset.sub(channel),
    gridUsesMain: Boolean(input.gridUsesMain ?? existing.gridUsesMain ?? false),
    events: pick('events'),
    ptz: pick('ptz'),
    playback: pick('playback'),
    record: DRIVER_KINDS.record.includes(input.record) ? input.record : existing.record || 'events',
    twoWayAudio: Boolean(input.twoWayAudio ?? existing.twoWayAudio ?? false),
  };
  // The serial number identifies the camera when its IP address changes. A new address typed by hand
  // may point at another camera, so the serial is learned again from whatever answers there.
  const serial = input.serial !== undefined ? str(input.serial) : cam.host === existing.host ? existing.serial : '';
  if (serial) cam.serial = serial;
  if (!cam.mainPath) throw new Error('Enter the main stream path or a full rtsp:// URL');
  if (!cam.host && !/^rtsps?:\/\//i.test(cam.mainPath)) throw new Error('Enter the camera or NVR IP address');
  if (!cam.host) cam.host = splitUrl(cam.mainPath).host;
  return cam;
}
