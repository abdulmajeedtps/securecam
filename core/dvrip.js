// Dahua private protocol ("DVRIP", TCP port 37777) with JSON-RPC calls after login.
// Some Dahua cameras (e.g. DH-H3I Wi-Fi cams) answer nothing on HTTP port 80 and have no ONVIF,
// so this is the only way to reach their PTZ, SD-card search and events.
//
// Needs raw TCP. The host app registers a socket factory: Node's `net` on the server,
// react-native-tcp-socket in the TV/phone app. Without one, DahuaClient falls back to HTTP CGI.
import { md5, utf8 } from './hash.js';

let socketFactory = null;

/** fn(host, port, opts?: { timeoutMs }) → socket with on('connect'|'data'|'error'|'close'), write(Uint8Array), destroy(). */
export function setSocketFactory(fn) { socketFactory = fn; }
export const hasDvrip = () => socketFactory !== null;
export const tcpConnect = (host, port, opts) => {
  if (!socketFactory) throw new Error('No TCP sockets on this platform');
  return socketFactory(host, port, opts);
};

const MD5U = (s) => md5(s).toUpperCase();

function header(first4, len, rest) {
  const h = new Uint8Array(32);
  const dv = new DataView(h.buffer);
  h.set(first4, 0);
  dv.setUint32(4, len, true);
  if (rest) rest(dv, h);
  return h;
}

function concat(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function decodeUtf8(bytes) {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 4096) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 4096));
  try { return decodeURIComponent(escape(bin)); } catch { return bin; }
}

const LOGIN_ERRORS = { 1: 'wrong password', 2: 'unknown user', 4: 'user already logged in', 5: 'account locked', 6: 'user blocked', 7: 'too many logins' };

class ConnectError extends Error {
  constructor(msg) { super(msg); this.connect = true; }
}

export class DvripSession {
  constructor({ host, port = 37777, username = 'admin', password = '', timeoutMs = 8000 }) {
    Object.assign(this, { host, port, username, password, timeoutMs });
    this.buf = new Uint8Array(0);
    this.pending = new Map();
    this.rawWaiter = null;
    this.pushListeners = new Set();
    this.closeListeners = new Set();
    this.nextId = 1;
    this.session = 0;
    this.closed = false;
    this.cache = {}; // per-session objects (ptz instance, …)
  }

  /** Connects and logs in. Rejects with e.connect=true when the port can't be reached. */
  async open() {
    if (!socketFactory) throw new ConnectError('No TCP sockets on this platform');
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { reject(new ConnectError(`${this.host}:${this.port} did not answer`)); this.close(); }, this.timeoutMs);
      let sock;
      try { sock = socketFactory(this.host, this.port, { timeoutMs: this.timeoutMs }); } catch (e) { clearTimeout(timer); reject(new ConnectError(e.message)); return; }
      this.sock = sock;
      sock.on('connect', () => { clearTimeout(timer); resolve(); });
      sock.on('data', (d) => this.onData(d instanceof Uint8Array ? d : new Uint8Array(d)));
      sock.on('error', (e) => { clearTimeout(timer); reject(new ConnectError(e?.message || 'connection error')); this.close(e); });
      sock.on('close', () => { clearTimeout(timer); reject(new ConnectError('connection closed')); this.close(); });
    });
    // 1) ask for realm + random
    const r1 = await this.raw(concat(Uint8Array.from([0xa0, 0x01, 0, 0]), concat(new Uint8Array(20), Uint8Array.from([5, 2, 1, 1, 0, 0, 0xa1, 0xaa]))));
    const txt = decodeUtf8(r1.body);
    const realm = txt.match(/Realm:(.*)\r\n/)?.[1];
    const random = txt.match(/Random:(.*)\r\n/)?.[1];
    if (!realm || !random) throw new Error('Device did not offer DVRIP login');
    // 2) login
    const hash = MD5U(`${this.username}:${random}:${MD5U(`${this.username}:${realm}:${this.password}`)}`);
    const data = utf8(`${this.username}&&${hash}`);
    const h = header([0xa0, 0x05, 0, 0], data.length, (dv, b) => b.set([5, 2, 0, 8, 0, 0, 0xa1, 0xaa], 24));
    const r2 = await this.raw(concat(h, data));
    if (r2.head[8] !== 0) {
      this.close();
      const why = LOGIN_ERRORS[r2.head[9]] || `code ${r2.head[9]}`;
      const e = new Error(`Camera refused login (${why})`);
      e.auth = true;
      throw e;
    }
    this.session = new DataView(r2.head.buffer, r2.head.byteOffset).getUint32(16, true);
    this.keepAlive = setInterval(() => { this.rpc('global.keepAlive', { timeout: 60, active: true }).catch(() => {}); }, 20000);
    return this;
  }

  raw(packet) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.rawWaiter = null; reject(new Error('Login timed out')); this.close(); }, this.timeoutMs);
      this.rawWaiter = { resolve: (m) => { clearTimeout(timer); resolve(m); }, reject: (e) => { clearTimeout(timer); reject(e); } };
      this.send(packet);
    });
  }

  send(bytes) {
    if (this.closed || !this.sock) throw new Error('Connection closed');
    this.sock.write(bytes);
  }

  onData(chunk) {
    this.buf = this.buf.length ? concat(this.buf, chunk) : chunk;
    while (this.buf.length >= 32) {
      const len = new DataView(this.buf.buffer, this.buf.byteOffset).getUint32(4, true);
      if (this.buf.length < 32 + len) break;
      const head = this.buf.slice(0, 32);
      const body = this.buf.slice(32, 32 + len);
      this.buf = this.buf.slice(32 + len);
      this.onPacket(head, body);
    }
  }

  onPacket(head, body) {
    if (this.rawWaiter) {
      const w = this.rawWaiter;
      this.rawWaiter = null;
      w.resolve({ head, body });
      return;
    }
    // Large replies come in 32 KB fragments: bytes 16..20 hold the total length.
    const total = new DataView(head.buffer, head.byteOffset).getUint32(16, true);
    if (head[0] === 0xf6 && total > body.length) {
      this.frag = this.frag ? concat(this.frag, body) : body;
      if (this.frag.length < total) return;
      body = this.frag;
      this.frag = null;
    } else if (this.frag) {
      body = concat(this.frag, body);
      this.frag = null;
    }
    let msg;
    try { msg = JSON.parse(decodeUtf8(body).replace(/\0+$/, '')); } catch { return; }
    if (msg.method) { // pushed by the device (events)
      this.pushListeners.forEach((fn) => { try { fn(msg); } catch {} });
      return;
    }
    const p = this.pending.get(msg.id);
    if (p) {
      this.pending.delete(msg.id);
      p.resolve(msg);
    }
  }

  /** JSON-RPC call; resolves with the whole reply ({ result, params, error }). */
  rpc(method, params = null, object, timeoutMs = this.timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const msg = { method, params, id, session: this.session };
      if (object !== undefined) msg.object = object;
      const body = utf8(JSON.stringify(msg));
      const h = header([0xf6, 0, 0, 0], body.length, (dv) => {
        dv.setUint32(8, id, true);
        dv.setUint32(16, body.length, true);
        dv.setUint32(24, this.session, true);
      });
      // No answer means the link is dead (camera unplugged, Wi-Fi gone): drop it so the next call reconnects.
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} timed out`)); this.close(new Error('Camera stopped answering')); }, timeoutMs);
      this.pending.set(id, {
        resolve: (m) => { clearTimeout(timer); resolve(m); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      try { this.send(concat(h, body)); } catch (e) { this.pending.delete(id); clearTimeout(timer); reject(e); }
    });
  }

  /** rpc() that throws unless result is truthy; returns the reply. */
  async call(method, params, object) {
    const r = await this.rpc(method, params, object);
    if (!r.result) throw new Error(`${method} failed${r.error?.message ? `: ${r.error.message}` : ''}`);
    return r;
  }

  onPush(fn) { this.pushListeners.add(fn); return () => this.pushListeners.delete(fn); }
  onClose(fn) { this.closeListeners.add(fn); return () => this.closeListeners.delete(fn); }

  close(err) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.keepAlive);
    try { this.sock?.destroy(); } catch {}
    const e = new Error(err?.message || 'Connection closed');
    this.rawWaiter?.reject(e);
    this.rawWaiter = null;
    this.pending.forEach((p) => p.reject(e));
    this.pending.clear();
    this.closeListeners.forEach((fn) => { try { fn(e); } catch {} });
  }
}

// ---- shared sessions: one login per camera, reused by PTZ / playback / events -------------

const pool = new Map();
const IDLE_MS = 90000;

/** Returns a logged-in session for the camera, reusing an open one. */
export function dvripFor(cam) {
  const key = `${cam.host}|${cam.dvripPort || 37777}|${cam.username}|${cam.password}`;
  let entry = pool.get(key);
  if (entry && !entry.failedAt && (!entry.session || !entry.session.closed)) {
    entry.lastUse = Date.now();
    return entry.promise;
  }
  // After a refused login, wait before trying again so the camera doesn't lock us out.
  if (entry?.failedAt && Date.now() - entry.failedAt < 30000) return entry.promise;
  const s = new DvripSession({ host: cam.host, port: cam.dvripPort || 37777, username: cam.username || 'admin', password: cam.password || '' });
  entry = { session: s, lastUse: Date.now(), failedAt: 0 };
  entry.promise = s.open().catch((e) => { entry.failedAt = Date.now(); throw e; });
  entry.promise.catch(() => {});
  s.onClose(() => { if (pool.get(key) === entry && !entry.failedAt) pool.delete(key); });
  pool.set(key, entry);
  return entry.promise;
}

const sweeper = setInterval(() => {
  const now = Date.now();
  for (const [key, e] of pool) {
    if (e.session.pushListeners.size === 0 && now - e.lastUse > IDLE_MS) {
      e.session.close();
      pool.delete(key);
    }
  }
}, 30000);
sweeper.unref?.(); // don't keep Node alive

// ---- camera identity: the serial number never changes, the IP address can (router DHCP) ----

/** True when something accepts a TCP connection on host:port within ms. */
export function probePort(host, port = 37777, ms = 1500) {
  return new Promise((resolve) => {
    let sock;
    let done = false;
    const end = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock?.destroy(); } catch {}
      resolve(ok);
    };
    const timer = setTimeout(() => end(false), ms);
    try {
      sock = tcpConnect(host, port, { timeoutMs: ms }); // frees the native connect thread quickly
      sock.on('connect', () => end(true));
      sock.on('error', () => end(false));
      sock.on('close', () => end(false));
    } catch { end(false); }
  });
}

/** Serial number of the camera, over its shared session. */
export async function serialOf(cam) {
  const s = await dvripFor(cam);
  const r = await s.call('magicBox.getSerialNo');
  return String(r.params?.sn || '');
}

/**
 * Looks for Dahua devices on the /24 networks of the given hosts and reads their serial numbers.
 * One login per device that answers (with the given account), so it can't lock a camera out.
 * Returns Map(serial → host).
 * @param {string[]} hosts
 * @param {{ username?: string, password?: string }} account
 * @param {{ batch?: number, probeMs?: number, log?: (msg: string) => void }} [opts]
 */
export async function findSerials(hosts, account, { batch = 32, probeMs = 800, log = () => {} } = {}) {
  const prefixes = [...new Set(hosts.map((h) => (/^(\d+\.\d+\.\d+)\.\d+$/.exec(h) || [])[1]).filter(Boolean))];
  const open = [];
  for (const p of prefixes) {
    const all = Array.from({ length: 254 }, (_, i) => `${p}.${i + 1}`);
    for (let i = 0; i < all.length; i += batch) {
      const part = all.slice(i, i + batch);
      const ok = await Promise.all(part.map((h) => probePort(h, 37777, probeMs)));
      part.forEach((h, j) => { if (ok[j]) open.push(h); });
    }
  }
  log(`open: ${open.join(', ') || 'none'}`);
  const found = new Map();
  for (const host of open) {
    const s = new DvripSession({ host, username: account.username || 'admin', password: account.password || '', timeoutMs: 8000 });
    try {
      await s.open();
      const r = await s.call('magicBox.getSerialNo');
      if (r.params?.sn) found.set(String(r.params.sn), host);
    } catch (e) { log(`${host}: ${e?.message || e}`); /* not ours, or another password */ }
    s.close();
  }
  return found;
}
