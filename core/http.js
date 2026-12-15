// HTTP with Digest/Basic auth + long-lived text streams, working in Node, browsers and React Native.
import { md5, base64, randomHex, utf8 } from './hash.js';
import { splitUrl, timeoutSignal } from './url.js';

export function parseChallenge(header) {
  const out = { scheme: (header.match(/^\s*(\w+)/) || [])[1] || '' };
  const body = header.replace(/^\s*\w+\s+/, '');
  for (const m of body.matchAll(/(\w+)=(?:"([^"]*)"|([^\s,]*))/g)) out[m[1].toLowerCase()] = m[2] ?? m[3];
  return out;
}

/** Builds an Authorization header answering a WWW-Authenticate challenge. */
export function authorization({ username, password, method, url, challenge, nc = 1, cnonce }) {
  const c = parseChallenge(challenge);
  if (/^basic$/i.test(c.scheme)) return `Basic ${base64(`${username}:${password}`)}`;
  const algo = (c.algorithm || 'MD5').toUpperCase();
  if (algo.startsWith('SHA')) throw new Error(`Digest ${algo} not supported`);
  const uri = splitUrl(url).path;
  cnonce ||= randomHex(8);
  const ncHex = nc.toString(16).padStart(8, '0');
  let ha1 = md5(`${username}:${c.realm}:${password}`);
  if (algo === 'MD5-SESS') ha1 = md5(`${ha1}:${c.nonce}:${cnonce}`);
  const ha2 = md5(`${method}:${uri}`);
  const qops = (c.qop || '').split(',').map((s) => s.trim()).filter(Boolean);
  const qop = qops.includes('auth') ? 'auth' : qops[0];
  const response = qop ? md5(`${ha1}:${c.nonce}:${ncHex}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${c.nonce}:${ha2}`);
  let h = `Digest username="${username}", realm="${c.realm}", nonce="${c.nonce}", uri="${uri}", algorithm=${c.algorithm || 'MD5'}, response="${response}"`;
  if (qop) h += `, qop=${qop}, nc=${ncHex}, cnonce="${cnonce}"`;
  if (c.opaque !== undefined) h += `, opaque="${c.opaque}"`;
  return h;
}

const withTimeout = (ms, signal) => timeoutSignal(ms, signal);

/** fetch() that answers Digest/Basic challenges. Returns the Response. */
export async function authFetch(url, { username = '', password = '', method = 'GET', headers = {}, body, signal, timeoutMs = 10000 } = {}) {
  const sig = withTimeout(timeoutMs, signal);
  const first = await fetch(url, { method, headers, body, signal: sig });
  if (first.status !== 401 || !username) return first;
  const challenge = first.headers.get('www-authenticate') || '';
  try { await first.text(); } catch { /* ignore */ }
  const auth = authorization({ username, password, method, url, challenge });
  return fetch(url, { method, headers: { ...headers, Authorization: auth }, body, signal: withTimeout(timeoutMs, signal) });
}

export async function authText(url, opts) {
  const r = await authFetch(url, opts);
  const text = await r.text();
  if (!r.ok) {
    const err = new Error(`HTTP ${r.status}${r.status === 401 ? ' (wrong username or password)' : ''}: ${text.trim().slice(0, 120)}`);
    err.status = r.status;
    throw err;
  }
  return text;
}

const isReactNative = typeof navigator !== 'undefined' && navigator.product === 'ReactNative';

const httpError = (status) => new Error(`HTTP ${status}${status === 401 ? ' (wrong username or password)' : ''}`);

/**
 * Opens a never-ending HTTP response (camera event streams) and delivers text as it arrives.
 * React Native's fetch can't stream, so XMLHttpRequest progress events are used there.
 * Resolves when the stream ends; rejects on error. Abort with the signal.
 */
export function openTextStream(url, opts = {}) {
  return isReactNative ? xhrStream(url, opts) : fetchStream(url, opts);
}

async function fetchStream(url, { username, password, onOpen, onText, signal }) {
  let r = await fetch(url, { signal });
  if (r.status === 401 && username) {
    const challenge = r.headers.get('www-authenticate') || '';
    try { await r.body?.cancel(); } catch { /* ignore */ }
    r = await fetch(url, { headers: { Authorization: authorization({ username, password, method: 'GET', url, challenge }) }, signal });
  }
  if (!r.ok) throw httpError(r.status);
  onOpen?.(r.headers);
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onText(decoder.decode(value, { stream: true }));
  }
}

async function xhrStream(url, { username, password, onOpen, onText, signal }) {
  const attempt = (auth) => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let seen = 0;
    let finished = false;
    const done = (fn, v) => { if (!finished) { finished = true; fn(v); } };
    const onAbort = () => xhr.abort();
    signal?.addEventListener('abort', onAbort);
    xhr.open('GET', url);
    if (auth) xhr.setRequestHeader('Authorization', auth);
    xhr.onreadystatechange = () => {
      if (xhr.readyState !== 2) return;
      if (xhr.status === 401 && !auth && username) {
        const challenge = xhr.getResponseHeader('WWW-Authenticate') || '';
        done(resolve, { retryWith: authorization({ username, password, method: 'GET', url, challenge }) });
        xhr.abort();
      } else if (xhr.status >= 400) {
        done(reject, httpError(xhr.status));
        xhr.abort();
      } else {
        onOpen?.({ get: (h) => xhr.getResponseHeader(h) });
      }
    };
    xhr.onprogress = () => {
      if (finished || xhr.status >= 400) return;
      const t = xhr.responseText || '';
      if (t.length > seen) {
        onText(t.slice(seen));
        seen = t.length;
      }
      if (seen > 4_000_000) xhr.abort(); // ends the stream; caller reconnects (frees memory)
    };
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    xhr.onload = () => { cleanup(); done(resolve, {}); };
    xhr.onabort = () => { cleanup(); done(resolve, {}); };
    xhr.onerror = () => { cleanup(); done(reject, new Error('connection failed')); };
    xhr.send();
  });
  const first = await attempt();
  if (first.retryWith && !signal?.aborted) await attempt(first.retryWith);
}

/** Splits a multipart/x-mixed-replace stream into parts. Feed text in, get whole parts out. */
export class MultipartSplitter {
  constructor(boundary = 'boundary') {
    this.setBoundary(boundary);
    this.buf = '';
  }

  setBoundary(b) {
    const clean = String(b || 'boundary').replace(/"/g, '');
    this.marker = clean.startsWith('--') ? clean : `--${clean}`;
  }

  push(text) {
    this.buf += text;
    const parts = this.buf.split(this.marker);
    this.buf = parts.pop();
    // Cameras send the boundary *before* each part, so the newest part would otherwise wait for
    // the next event. Emit it now if it is complete (by Content-Length, or a closed XML alert).
    if (this.isComplete(this.buf)) {
      parts.push(this.buf);
      this.buf = '';
    }
    if (this.buf.length > 2_000_000) this.buf = '';
    return parts.filter((p) => p.trim());
  }

  isComplete(part) {
    const sep = part.indexOf('\r\n\r\n') >= 0 ? '\r\n\r\n' : '\n\n';
    const i = part.indexOf(sep);
    if (i < 0) return false;
    const len = part.slice(0, i).match(/content-length:\s*(\d+)/i);
    const body = part.slice(i + sep.length);
    if (len) return utf8(body).length >= Number(len[1]);
    return /<\/(?:\w+:)?EventNotificationAlert>\s*$/.test(body);
  }
}

export const boundaryOf = (contentType) => (contentType || '').match(/boundary=([^;]+)/)?.[1];
