// Paths, JSON persistence and settings.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA = path.resolve(process.env.HOMECAM_DATA || path.join(ROOT, 'data'));
export const DIRS = {
  recordings: path.join(DATA, 'recordings'),
  events: path.join(DATA, 'events'),
  talk: path.join(DATA, 'talk'),
  tls: path.join(DATA, 'tls'),
};
for (const d of [DATA, ...Object.values(DIRS)]) fs.mkdirSync(d, { recursive: true });

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/** Atomic write: never leaves a half-written file if the PC loses power. */
export function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

const SETTINGS_FILE = path.join(DATA, 'settings.json');

const DEFAULTS = {
  port: 8080,
  httpsPort: 8443,
  /** Optional password for apps/browsers. Empty = open on your home network. */
  accessKey: '',
  /** Push notifications via ntfy (free app for Android/iPhone). Empty topic = off. */
  ntfy: { server: 'https://ntfy.sh', topic: '', token: '' },
  /** Public address used in notification links, e.g. http://192.168.1.10:8080 */
  publicUrl: '',
  retentionDays: 7,
  maxStorageGB: 200,
  clipSeconds: 30,
  eventCooldownSec: 30,
  /** Event types that trigger alerts + recording. Others are ignored. */
  eventTypes: ['motion', 'person', 'vehicle', 'line crossing', 'intrusion', 'alarm input',
    'doorbell', 'tamper', 'video loss', 'sound', 'face', 'loitering', 'object left', 'object removed'],
  /** Credentials go2rtc requires for its RTSP restream (used by Android apps). */
  rtspUser: 'homecam',
  rtspPass: '',
};

export function loadSettings() {
  const saved = readJson(SETTINGS_FILE, {});
  const s = { ...DEFAULTS, ...saved, ntfy: { ...DEFAULTS.ntfy, ...(saved.ntfy || {}) } };
  if (!s.rtspPass) {
    s.rtspPass = crypto.randomBytes(9).toString('base64url');
    writeJson(SETTINGS_FILE, s);
  }
  if (process.env.PORT) s.port = Number(process.env.PORT);
  if (process.env.HTTPS_PORT) s.httpsPort = Number(process.env.HTTPS_PORT);
  return s;
}

export function saveSettings(s) {
  writeJson(SETTINGS_FILE, s);
}

export const EDITABLE_SETTINGS = ['accessKey', 'ntfy', 'publicUrl', 'retentionDays', 'maxStorageGB',
  'clipSeconds', 'eventCooldownSec', 'eventTypes'];
