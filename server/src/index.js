// HomeCam server: camera list, events, recording, PTZ, two-way audio, and the web app.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import express from 'express';
import multer from 'multer';
import httpProxy from 'http-proxy';
import { WebSocketServer } from 'ws';
import { ROOT, DATA, DIRS, loadSettings, saveSettings, EDITABLE_SETTINGS } from './store.js';
import { CameraStore, presetList, rtspUrl } from './cameras.js';
import { Go2rtc } from './go2rtc.js';
import { EventService } from './events.js';
import { Recorder } from './recorder.js';
import { ffmpegPath, probe } from './ffmpeg.js';
import { driverFor, dayRange } from '../../core/index.js';
import net from 'node:net';
import { setSocketFactory } from '../../core/dvrip.js';

// Dahua cameras without an HTTP API (e.g. Wi-Fi DH-H3I) are reached over DVRIP, port 37777.
setSocketFactory((host, port) => net.createConnection({ host, port }));

const VERSION = '1.0.0';
const log = {
  info: (...a) => console.log(new Date().toISOString().slice(11, 19), ...a),
  warn: (...a) => console.warn(new Date().toISOString().slice(11, 19), ...a),
  error: (...a) => console.error(new Date().toISOString().slice(11, 19), ...a),
};

const settings = loadSettings();
const cameras = new CameraStore();
const go2rtc = new Go2rtc(settings, log);
const recorder = new Recorder({ cameras, log });
const clients = new Set();
const broadcast = (msg) => {
  const data = JSON.stringify(msg);
  for (const ws of clients) if (ws.readyState === 1) ws.send(data);
};
const events = new EventService({ cameras, go2rtc, settings, broadcast, log });

// ---- access control ---------------------------------------------------------------------
// Optional access key. Accepted as header, ?key=, or a /k/<key>/ path prefix (the prefix keeps
// working for HLS players that fetch relative playlist/segment URLs).
function keyFromReq(req) {
  return req.headers['x-homecam-key'] || new URL(req.url, 'http://x').searchParams.get('key') || '';
}
function stripKeyPrefix(req) {
  const m = req.url.match(/^\/k\/([^/]+)(\/.*)?$/);
  if (m) {
    req.homecamKey = decodeURIComponent(m[1]);
    req.url = m[2] || '/';
  }
}
const authorized = (req) => !settings.accessKey || (req.homecamKey || keyFromReq(req)) === settings.accessKey;
const isLoopback = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);

// ---- app --------------------------------------------------------------------------------
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  stripKeyPrefix(req);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, x-homecam-key');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Audio files for two-way talk are fetched by go2rtc on this machine only.
app.use('/talkfiles', (req, res, next) => (isLoopback(req) ? next() : res.sendStatus(403)), express.static(DIRS.talk));

const guard = (req, res, next) => (authorized(req) ? next() : res.status(401).json({ error: 'Access key required' }));
app.use(['/api', '/go2rtc', '/media'], guard);

// go2rtc (live video: WebRTC, MSE, HLS) behind the same address and access key.
const proxy = httpProxy.createProxyServer({ target: go2rtc.api, ws: true, changeOrigin: true });
proxy.on('error', (err, req, res) => {
  if (res && 'writeHead' in res && !res.headersSent) res.writeHead(502).end('go2rtc unavailable');
  else res?.destroy?.();
});
app.use('/go2rtc', (req, res) => proxy.web(req, res));

// Only recordings and event files are served; config files (camera passwords) never are.
app.use('/media/recordings', express.static(DIRS.recordings, { index: false }));
app.use('/media/events', express.static(DIRS.events, { index: false }));
app.use('/media', (req, res) => res.sendStatus(404));

const api = express.Router();
api.use(express.json({ limit: '1mb' }));
const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => {
  log.warn(`[api] ${req.method} ${req.path}: ${e.message}`);
  res.status(e.status || 400).json({ error: e.message });
});
const camOr404 = (req) => {
  const cam = cameras.get(req.params.id);
  if (!cam) throw Object.assign(new Error('Camera not found'), { status: 404 });
  return cam;
};

api.get('/info', wrap(async (req, res) => {
  res.json({
    name: 'HomeCam',
    version: VERSION,
    go2rtc: go2rtc.ready || go2rtc.external,
    ffmpeg: Boolean(ffmpegPath()),
    rtsp: { port: 8554, username: settings.rtspUser, password: settings.rtspPass },
    hostname: os.hostname(),
    needsKey: Boolean(settings.accessKey),
  });
}));

api.get('/presets', (req, res) => res.json(presetList()));

api.get('/cameras', (req, res) => {
  const ev = events.status();
  const rec = recorder.status();
  res.json(cameras.list().map((c) => ({ ...CameraStore.public(c), eventStatus: ev[c.id], recordStatus: rec[c.id] || 'off' })));
});
api.post('/cameras', wrap((req, res) => res.json(CameraStore.public(cameras.add(req.body)))));
api.put('/cameras/:id', wrap((req, res) => {
  camOr404(req);
  res.json(CameraStore.public(cameras.update(req.params.id, req.body)));
}));
api.delete('/cameras/:id', wrap((req, res) => {
  camOr404(req);
  cameras.remove(req.params.id);
  res.json({ ok: true });
}));
api.post('/cameras/reorder', wrap((req, res) => {
  cameras.reorder(Array.isArray(req.body.ids) ? req.body.ids : []);
  res.json({ ok: true });
}));

/** Tests a camera before/after saving: opens the stream and reports codec + resolution. */
api.post('/test', wrap(async (req, res) => {
  const existing = req.body.id ? cameras.get(req.body.id) : undefined;
  const cam = cameras.normalize(req.body, existing ? { ...existing } : {});
  const [main, sub] = await Promise.all([
    probe(rtspUrl(cam, cam.mainPath)),
    cam.subPath ? probe(rtspUrl(cam, cam.subPath)) : Promise.resolve(null),
  ]);
  res.json({ main, sub });
}));

api.get('/cameras/:id/snapshot', wrap(async (req, res) => {
  const cam = camOr404(req);
  const r = await go2rtc.snapshot(req.query.sub && cam.subPath ? `${cam.id}_sub` : cam.id);
  if (!r.ok) throw new Error(`Snapshot failed (${r.status})`);
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'no-store');
  res.end(Buffer.from(await r.arrayBuffer()));
}));

// ---- PTZ ---------------------------------------------------------------------------------
const drivers = new Map(); // `${cameraId}:${feature}` -> { key, impl }
function driver(cam, feature) {
  const key = JSON.stringify([cam[feature], cam.host, cam.httpPort, cam.port, cam.channel, cam.username, cam.password]);
  const id = `${cam.id}:${feature}`;
  let d = drivers.get(id);
  if (!d || d.key !== key) {
    d = { key, impl: driverFor(cam, feature) };
    drivers.set(id, d);
  }
  if (!d.impl) throw new Error(feature === 'ptz' ? 'PTZ is turned off for this camera' : 'Playback from the camera is not available for this camera');
  return d.impl;
}
const ptzTimers = new Map();

// body: { action: 'move', direction, speed (1-8), durationMs? } | { action: 'stop' } | { action: 'preset', token }
api.post('/cameras/:id/ptz', wrap(async (req, res) => {
  const cam = camOr404(req);
  const d = driver(cam, 'ptz');
  const { action, direction, speed = 4, durationMs, token } = req.body;
  clearTimeout(ptzTimers.get(cam.id));
  if (action === 'move') {
    await d.ptzMove(direction, speed);
    // Safety: always stop, even if the app never sends "stop" (TV remotes, lost connection).
    const ms = Math.min(Number(durationMs) || 10000, 10000);
    ptzTimers.set(cam.id, setTimeout(() => d.ptzStop().catch(() => {}), ms));
  } else if (action === 'stop') {
    await d.ptzStop();
  } else if (action === 'preset') {
    await d.ptzGoto(token);
  } else throw new Error('Unknown action');
  res.json({ ok: true });
}));
api.get('/cameras/:id/ptz/presets', wrap(async (req, res) => {
  res.json(await driver(camOr404(req), 'ptz').ptzPresets());
}));

// ---- playback from the camera's SD card / NVR disk ------------------------------------------
api.get('/cameras/:id/device-recordings', wrap(async (req, res) => {
  const cam = camOr404(req);
  const { start, end } = dayRange(String(req.query.date || new Date().toISOString().slice(0, 10)));
  const list = await driver(cam, 'playback').findRecordings(start, end);
  res.json(list.map((r) => ({ ...r, start: r.start.toISOString(), end: r.end.toISOString() })));
}));

// Registers a temporary go2rtc stream that replays the device recording from `start`,
// so browsers (WebRTC/MSE) and apps (RTSP) can play it. Removed after 3 hours.
api.post('/cameras/:id/device-playback', wrap(async (req, res) => {
  const cam = camOr404(req);
  const start = new Date(req.body.start);
  if (Number.isNaN(start.getTime())) throw new Error('Invalid start time');
  const url = driver(cam, 'playback').playbackUrl(start, req.body.end ? new Date(req.body.end) : undefined);
  const name = `pb_${cam.id}_${Math.random().toString(36).slice(2, 8)}`;
  await go2rtc.addTemp(name, [`${url}#backchannel=0`, `ffmpeg:${name}#audio=aac`, `ffmpeg:${name}#audio=opus`], 3 * 3600 * 1000);
  res.json({ stream: name });
}));

// ---- two-way audio ------------------------------------------------------------------------
const upload = multer({ dest: DIRS.talk, limits: { fileSize: 10 * 1024 * 1024 } });
api.post('/cameras/:id/talk', upload.single('audio'), wrap(async (req, res) => {
  const cam = camOr404(req);
  if (!cam.twoWayAudio) throw new Error('Two-way audio is turned off for this camera');
  if (!req.file) throw new Error('No audio received');
  const url = `http://127.0.0.1:${settings.port}/talkfiles/${req.file.filename}`;
  setTimeout(() => fs.rm(req.file.path, { force: true }, () => {}), 120000).unref();
  await go2rtc.playAudio(cam.id, url);
  res.json({ ok: true });
}));

// ---- events ------------------------------------------------------------------------------
api.get('/events', (req, res) => {
  res.json(events.list(req.query).map((e) => (e.recording && !e.clip ? { ...e, recordingAt: recorder.find(e.cameraId, e.start) } : e)));
});
api.delete('/events/:id', (req, res) => res.json({ ok: events.remove(req.params.id) }));
api.post('/cameras/:id/test-event', wrap((req, res) => {
  const cam = camOr404(req);
  const ev = events.trigger(cam, req.body?.type || 'motion', true, { source: 'test' });
  setTimeout(() => events.trigger(cam, req.body?.type || 'motion', false), 15000).unref();
  res.json(ev || { ignored: true });
}));

// ---- recordings --------------------------------------------------------------------------
api.get('/recordings/:id/days', wrap((req, res) => {
  camOr404(req);
  res.json(recorder.days(req.params.id));
}));
api.get('/recordings/:id/:date', wrap((req, res) => {
  camOr404(req);
  res.json(recorder.segments(req.params.id, req.params.date));
}));

// ---- settings & discovery ------------------------------------------------------------------
api.get('/settings', (req, res) => {
  const out = {};
  for (const k of EDITABLE_SETTINGS) out[k] = settings[k];
  res.json(out);
});
api.put('/settings', wrap((req, res) => {
  for (const k of EDITABLE_SETTINGS) if (req.body[k] !== undefined) settings[k] = req.body[k];
  settings.retentionDays = Math.max(1, Number(settings.retentionDays) || 7);
  settings.maxStorageGB = Math.max(1, Number(settings.maxStorageGB) || 200);
  settings.clipSeconds = Math.min(300, Math.max(5, Number(settings.clipSeconds) || 30));
  settings.eventCooldownSec = Math.max(0, Number(settings.eventCooldownSec) || 30);
  saveSettings(settings);
  res.json({ ok: true });
}));
api.post('/settings/test-push', wrap(async (req, res) => {
  const cam = cameras.list()[0] || { id: 'test', name: 'HomeCam' };
  await events.notify(cam, { id: 'test', type: 'test notification', start: new Date().toISOString() });
  res.json({ ok: true });
}));

/** Finds ONVIF cameras/NVRs on the network (any brand). */
api.get('/discover', wrap(async (req, res) => {
  const { Discovery } = await import('onvif');
  const found = new Map();
  const devices = await Discovery.probe({ timeout: 4000 }).catch(() => []);
  for (const d of devices || []) {
    const host = d.hostname || d.host || d.address;
    if (host && !found.has(host)) found.set(host, { host, port: d.port || 80, name: d.name || d.hardware || '' });
  }
  res.json([...found.values()]);
}));

api.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use('/api', api);

// ---- web app -----------------------------------------------------------------------------
const WEB = path.resolve(process.env.WEB_DIR || path.join(ROOT, '..', 'app', 'dist'));
if (fs.existsSync(path.join(WEB, 'index.html'))) {
  app.use(express.static(WEB));
  app.use((req, res, next) => (req.method === 'GET' && req.accepts('html') ? res.sendFile(path.join(WEB, 'index.html')) : next()));
} else {
  app.get('/', (req, res) => res.type('text').send('HomeCam server is running. Web app not built yet: run "npm run web" in the app folder.'));
}

// ---- servers + websockets ----------------------------------------------------------------
const wss = new WebSocketServer({ noServer: true });
wss.on('connection', (ws) => {
  clients.add(ws);
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('close', () => clients.delete(ws));
  ws.send(JSON.stringify({ type: 'hello', version: VERSION }));
});
setInterval(() => {
  for (const ws of clients) {
    if (!ws.isAlive) { ws.terminate(); clients.delete(ws); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000).unref();

function onUpgrade(req, socket, head) {
  stripKeyPrefix(req);
  if (!authorized(req)) {
    socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
    return;
  }
  if (req.url.startsWith('/go2rtc/')) {
    req.url = req.url.slice('/go2rtc'.length);
    proxy.ws(req, socket, head);
  } else if (req.url.startsWith('/ws')) {
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  } else socket.destroy();
}

async function tlsOptions() {
  const keyFile = path.join(DIRS.tls, 'key.pem');
  const certFile = path.join(DIRS.tls, 'cert.pem');
  if (!fs.existsSync(keyFile)) {
    const { generate } = await import('selfsigned');
    const pems = await generate([{ name: 'commonName', value: 'homecam.local' }], { days: 3650, keySize: 2048 });
    fs.writeFileSync(keyFile, pems.private);
    fs.writeFileSync(certFile, pems.cert);
  }
  return { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) };
}

function lanAddresses() {
  return Object.values(os.networkInterfaces()).flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address);
}

async function main() {
  if (!ffmpegPath()) log.warn('[setup] ffmpeg not found: snapshots, audio conversion and recording need it. See README.');
  await go2rtc.start(cameras.list());
  await go2rtc.sync(cameras.list());
  events.restartDrivers();
  recorder.sync();

  cameras.onChange(async (list) => {
    await go2rtc.sync(list);
    events.restartDrivers();
    recorder.sync();
    drivers.clear();
    broadcast({ type: 'cameras' });
  });

  const prune = () => {
    try {
      events.prune(settings.retentionDays);
      recorder.prune(settings.retentionDays, settings.maxStorageGB);
    } catch (e) {
      log.warn(`[retention] ${e.message}`);
    }
  };
  prune();
  setInterval(prune, 15 * 60 * 1000).unref();

  const server = http.createServer(app);
  server.on('upgrade', onUpgrade);
  server.listen(settings.port, () => {
    log.info(`HomeCam ${VERSION} running`);
    for (const ip of ['localhost', ...lanAddresses()]) log.info(`  Open: http://${ip}:${settings.port}`);
  });

  if (settings.httpsPort) {
    try {
      const s = https.createServer(await tlsOptions(), app);
      s.on('upgrade', onUpgrade);
      s.listen(settings.httpsPort, () => log.info(`  Secure (needed for talk-back in browsers): https://<server-ip>:${settings.httpsPort}`));
    } catch (e) {
      log.warn(`[https] disabled: ${e.message}`);
    }
  }

  const shutdown = () => {
    log.info('Shutting down...');
    recorder.stopAll();
    go2rtc.stop();
    setTimeout(() => process.exit(0), 1500);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  log.error(e);
  process.exit(1);
});
