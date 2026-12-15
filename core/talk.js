// Two-way audio ("talk back") through the camera's ONVIF RTSP backchannel.
// The app opens an RTSP session asking for the backchannel, sets up only the camera's
// "sendonly" audio track (usually G.711 A-law or µ-law, 8 kHz) and sends RTP over the same TCP link.
import { md5, utf8 } from './hash.js';
import { tcpConnect } from './dvrip.js';

const REQUIRE = 'www.onvif.org/ver20/backchannel';

// ---- G.711 ------------------------------------------------------------------------------

export function linearToAlaw(sample) {
  let s = sample >> 3; // 13-bit
  let mask;
  if (s >= 0) mask = 0xd5;
  else { mask = 0x55; s = -s - 1; }
  const seg = [0x1f, 0x3f, 0x7f, 0xff, 0x1ff, 0x3ff, 0x7ff, 0xfff].findIndex((end) => s <= end);
  if (seg < 0) return 0x7f ^ mask;
  const aval = (seg << 4) | ((seg < 2 ? s >> 1 : s >> seg) & 0x0f);
  return aval ^ mask;
}

export function linearToUlaw(sample) {
  const BIAS = 0x84;
  let s = sample;
  const sign = s < 0 ? 0x80 : 0;
  if (s < 0) s = -s;
  s = Math.min(s, 32635) + BIAS;
  let exp = 7;
  for (let m = 0x4000; (s & m) === 0 && exp > 0; m >>= 1) exp--;
  const mant = (s >> (exp + 3)) & 0x0f;
  return ~(sign | (exp << 4) | mant) & 0xff;
}

/** Simple resampler (linear interpolation) for mic rates like 16 kHz → 8 kHz. */
export function resample(pcm, from, to) {
  if (from === to) return pcm;
  const n = Math.floor((pcm.length * to) / from);
  const out = new Int16Array(n);
  const ratio = from / to;
  for (let i = 0; i < n; i++) {
    const x = i * ratio;
    const i0 = Math.floor(x);
    const i1 = Math.min(i0 + 1, pcm.length - 1);
    out[i] = pcm[i0] + (pcm[i1] - pcm[i0]) * (x - i0);
  }
  return out;
}

// ---- RTSP ------------------------------------------------------------------------------

function digest(challenge, { username, password, method, uri }) {
  const get = (k) => challenge.match(new RegExp(`${k}="([^"]*)"`))?.[1];
  const realm = get('realm');
  const nonce = get('nonce');
  const ha1 = md5(`${username}:${realm}:${password}`);
  const ha2 = md5(`${method}:${uri}`);
  return `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${md5(`${ha1}:${nonce}:${ha2}`)}"`;
}

function decode(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

/**
 * Opens a talk session. Returns { sampleRate, send(Int16Array pcm at sampleRate), close() }.
 * cam: { host, port, mainPath, username, password }
 * @param {any} cam
 * @param {{ timeoutMs?: number, onClose?: (err?: Error) => void }} [opts]
 * @returns {Promise<{ sampleRate: number, codec: string, send: (pcm: Int16Array) => void, close: () => void, readonly closed: boolean }>}
 */
export async function openTalk(cam, { timeoutMs = 8000, onClose } = {}) {
  const host = cam.host;
  const port = cam.port || 554;
  const url = `rtsp://${host}:${port}${cam.mainPath || '/cam/realmonitor?channel=1&subtype=0'}`;
  const sock = tcpConnect(host, port);
  let buf = new Uint8Array(0);
  let waiter = null;
  let closed = false;
  let cseq = 0;
  let challenge = null;
  let session = '';
  let keepAlive;

  const close = (err) => {
    if (closed) return;
    closed = true;
    clearInterval(keepAlive);
    try { sock.destroy(); } catch {}
    waiter?.reject(err || new Error('Talk connection closed'));
    onClose?.(err);
  };

  await new Promise((resolve, reject) => {
    const t = setTimeout(() => { reject(new Error('Camera did not answer (RTSP)')); close(); }, timeoutMs);
    sock.on('connect', () => { clearTimeout(t); resolve(); });
    sock.on('error', (e) => { clearTimeout(t); reject(e); close(e); });
    sock.on('close', () => { clearTimeout(t); reject(new Error('Connection closed')); close(); });
    sock.on('data', (d) => { buf = concat(buf, d instanceof Uint8Array ? d : new Uint8Array(d)); pump(); });
  });

  function concat(a, b) {
    const out = new Uint8Array(a.length + b.length);
    out.set(a);
    out.set(b, a.length);
    return out;
  }

  function pump() {
    for (;;) {
      if (buf.length && buf[0] === 0x24) { // interleaved RTP/RTCP from the camera: skip
        if (buf.length < 4) return;
        const len = (buf[2] << 8) | buf[3];
        if (buf.length < 4 + len) return;
        buf = buf.slice(4 + len);
        continue;
      }
      const text = decode(buf.subarray(0, Math.min(buf.length, 8192)));
      const end = text.indexOf('\r\n\r\n');
      if (end < 0) return;
      const head = text.slice(0, end);
      const cl = Number(head.match(/content-length:\s*(\d+)/i)?.[1] || 0);
      if (buf.length < end + 4 + cl) return;
      const body = decode(buf.subarray(end + 4, end + 4 + cl));
      buf = buf.slice(end + 4 + cl);
      const w = waiter;
      waiter = null;
      w?.resolve({ head, body, status: Number(head.match(/^RTSP\/1\.0 (\d+)/)?.[1] || 0) });
    }
  }

  async function request(method, uri, headers = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      cseq += 1;
      let msg = `${method} ${uri} RTSP/1.0\r\nCSeq: ${cseq}\r\nUser-Agent: HomeCam\r\nRequire: ${REQUIRE}\r\n`;
      if (session) msg += `Session: ${session}\r\n`;
      if (challenge) msg += `Authorization: ${digest(challenge, { username: cam.username || 'admin', password: cam.password || '', method, uri })}\r\n`;
      for (const [k, v] of Object.entries(headers)) msg += `${k}: ${v}\r\n`;
      const reply = await new Promise((resolve, reject) => {
        const t = setTimeout(() => { waiter = null; reject(new Error(`${method} timed out`)); }, timeoutMs);
        waiter = { resolve: (r) => { clearTimeout(t); resolve(r); }, reject: (e) => { clearTimeout(t); reject(e); } };
        sock.write(utf8(`${msg}\r\n`));
      });
      if (reply.status === 401 && attempt === 0) {
        challenge = reply.head.split('\r\n').find((l) => /^www-authenticate:\s*digest/i.test(l))?.replace(/^[^:]+:\s*/, '') || null;
        if (challenge) continue;
      }
      if (reply.status !== 200) throw new Error(reply.status === 401 ? 'Camera refused the password' : `${method} failed (${reply.status || 'no answer'})`);
      return reply;
    }
    throw new Error('Login failed');
  }

  try {
    const desc = await request('DESCRIBE', url, { Accept: 'application/sdp' });
    const base = desc.head.match(/content-base:\s*(\S+)/i)?.[1] || url;
    const media = desc.body.split(/\r?\nm=/).slice(1).map((m) => `m=${m}`);
    const back = media.find((m) => /a=sendonly/.test(m) && /^m=audio/.test(m));
    if (!back) throw new Error('This camera has no talk-back channel');
    const pt = Number(back.match(/^m=audio \d+ \S+ (\d+)/)?.[1] ?? 8);
    const rtpmap = back.match(new RegExp(`a=rtpmap:${pt} ([^/\\s]+)/(\\d+)`));
    const codec = (rtpmap?.[1] || (pt === 0 ? 'PCMU' : 'PCMA')).toUpperCase();
    const rate = Number(rtpmap?.[2] || 8000);
    if (codec !== 'PCMA' && codec !== 'PCMU') throw new Error(`Talk-back codec ${codec} not supported`);
    const control = back.match(/a=control:(\S+)/)?.[1] || '';
    const trackUrl = /^rtsp:/i.test(control) ? control : `${base.replace(/\/?$/, '/')}${control}`;
    const setup = await request('SETUP', trackUrl, { Transport: 'RTP/AVP/TCP;unicast;interleaved=0-1' });
    session = setup.head.match(/session:\s*([^;\r\n]+)/i)?.[1]?.trim() || '';
    const channel = Number(setup.head.match(/interleaved=(\d+)/i)?.[1] ?? 0);
    await request('PLAY', base, { Range: 'npt=0.000-' });
    keepAlive = setInterval(() => {
      if (closed) return;
      cseq += 1;
      try { sock.write(utf8(`GET_PARAMETER ${base} RTSP/1.0\r\nCSeq: ${cseq}\r\nSession: ${session}\r\n${challenge ? `Authorization: ${digest(challenge, { username: cam.username || 'admin', password: cam.password || '', method: 'GET_PARAMETER', uri: base })}\r\n` : ''}\r\n`)); } catch {}
    }, 25000);

    const encode = codec === 'PCMU' ? linearToUlaw : linearToAlaw;
    const ssrc = (Math.random() * 0xffffffff) >>> 0;
    let seq = (Math.random() * 0xffff) | 0;
    let ts = (Math.random() * 0xffffffff) >>> 0;
    let pending = [];
    const FRAME = rate / 50; // 20 ms

    const sendFrame = (samples) => {
      const pkt = new Uint8Array(4 + 12 + samples.length);
      const len = 12 + samples.length;
      pkt[0] = 0x24; pkt[1] = channel; pkt[2] = len >> 8; pkt[3] = len & 0xff;
      pkt[4] = 0x80; pkt[5] = pt & 0x7f;
      pkt[6] = (seq >> 8) & 0xff; pkt[7] = seq & 0xff;
      pkt[8] = (ts >>> 24) & 0xff; pkt[9] = (ts >>> 16) & 0xff; pkt[10] = (ts >>> 8) & 0xff; pkt[11] = ts & 0xff;
      pkt[12] = (ssrc >>> 24) & 0xff; pkt[13] = (ssrc >>> 16) & 0xff; pkt[14] = (ssrc >>> 8) & 0xff; pkt[15] = ssrc & 0xff;
      for (let i = 0; i < samples.length; i++) pkt[16 + i] = encode(samples[i]);
      seq = (seq + 1) & 0xffff;
      ts = (ts + samples.length) >>> 0;
      sock.write(pkt);
    };

    return {
      sampleRate: rate,
      codec,
      /** pcm: Int16Array, mono, at `sampleRate`. */
      send(pcm) {
        if (closed) throw new Error('Talk connection closed');
        for (let i = 0; i < pcm.length; i++) {
          pending.push(pcm[i]);
          if (pending.length === FRAME) { sendFrame(pending); pending = []; }
        }
      },
      close() {
        if (closed) return;
        cseq += 1;
        try { sock.write(utf8(`TEARDOWN ${base} RTSP/1.0\r\nCSeq: ${cseq}\r\nSession: ${session}\r\n\r\n`)); } catch {}
        setTimeout(() => close(), 200);
      },
      get closed() { return closed; },
    };
  } catch (e) {
    close(e);
    throw e;
  }
}
