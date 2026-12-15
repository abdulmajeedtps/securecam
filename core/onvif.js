// Minimal ONVIF client (pure JS): events via PullPoint and PTZ. Works with any ONVIF camera/NVR.
import { authFetch } from './http.js';
import { withHost } from './url.js';
import { sha1Bytes, base64, randomBytes, utf8 } from './hash.js';
import { all, one, text, attr, tags, esc } from './xml.js';

/** ONVIF topic + data → HomeCam event type, or null to ignore. */
export function onvifType(topic = '', items = {}) {
  const t = topic.toLowerCase();
  const obj = String(items.ObjectType || items.ClassTypes || items.Type || '').toLowerCase();
  if (/human|people|person/.test(t) || /human|person/.test(obj)) return 'person';
  if (/vehicle/.test(t) || /vehicle|car/.test(obj)) return 'vehicle';
  if (/linedetector|crossed|tripwire|linecross/.test(t)) return 'line crossing';
  if (/fielddetector|objectsinside|intrusion|regiondetect/.test(t)) return 'intrusion';
  if (/face/.test(t)) return 'face';
  if (/loiter/.test(t)) return 'loitering';
  if (/tamper|blind|globalscenechange/.test(t)) return 'tamper';
  if (/videoloss|signalloss/.test(t)) return 'video loss';
  if (/digitalinput|logicalstate|alarmin/.test(t)) return 'alarm input';
  if (/doorbell|callbutton/.test(t)) return 'doorbell';
  if (/audio|sound|noise/.test(t)) return 'sound';
  if (/motion/.test(t)) return 'motion';
  return null;
}

/** Whether the event means "started/true". */
export function onvifActive(items) {
  const keys = ['State', 'IsMotion', 'IsInside', 'IsTamper', 'LogicalState', 'IsPeople', 'IsHuman', 'IsVehicle', 'Active', 'IsSoundDetected', 'Value'];
  for (const k of keys) if (items[k] !== undefined) return /^(true|1|active|on)$/i.test(String(items[k]));
  return true; // pulse events (line crossing) carry no state
}

/** Parses a PullMessages response into events. Exported for tests. */
export function parseNotifications(xml) {
  const out = [];
  for (const msg of all(xml, 'NotificationMessage')) {
    const topic = text(msg, 'Topic') || '';
    if (attr(msg, 'Message', 'PropertyOperation') === 'Initialized') continue; // current state, not a new event
    const items = {};
    for (const a of tags(msg, 'SimpleItem')) if (a.Name) items[a.Name] = a.Value;
    const type = onvifType(topic, items);
    if (!type) continue;
    const source = items.VideoSourceConfigurationToken || items.VideoSourceToken || items.Source || items.InputToken;
    out.push({ type, active: onvifActive(items), topic, source, items });
  }
  return out;
}

const NS = {
  device: 'http://www.onvif.org/ver10/device/wsdl',
  media: 'http://www.onvif.org/ver10/media/wsdl',
  events: 'http://www.onvif.org/ver10/events/wsdl',
  ptz: 'http://www.onvif.org/ver20/ptz/wsdl',
  schema: 'http://www.onvif.org/ver10/schema',
  wsnt: 'http://docs.oasis-open.org/wsn/b-2',
};

const VEC = {
  up: [0, 1, 0], down: [0, -1, 0], left: [-1, 0, 0], right: [1, 0, 0],
  upleft: [-1, 1, 0], upright: [1, 1, 0], downleft: [-1, -1, 0], downright: [1, -1, 0],
  zoomin: [0, 0, 1], zoomout: [0, 0, -1],
};

export class OnvifClient {
  /** cam: { host, httpPort (ONVIF port, usually 80), channel, username, password } */
  constructor(cam) {
    this.cam = cam;
    this.deviceUrl = `http://${cam.host}:${cam.httpPort || 80}/onvif/device_service`;
    this.timeOffset = 0;
    this.ready = null;
  }

  /** Rewrites device-reported addresses to the address we actually use (NAT, wrong IPs). */
  fix(url) {
    try {
      return withHost(url, this.cam.host, this.cam.httpPort || 80);
    } catch {
      return url;
    }
  }

  security() {
    if (!this.cam.username) return '';
    const nonce = randomBytes(16);
    const created = new Date(Date.now() + this.timeOffset).toISOString().replace(/\.\d+Z$/, 'Z');
    const c = utf8(created);
    const p = utf8(this.cam.password || '');
    const buf = new Uint8Array(nonce.length + c.length + p.length);
    buf.set(nonce); buf.set(c, nonce.length); buf.set(p, nonce.length + c.length);
    const digest = base64(sha1Bytes(buf));
    return '<Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">'
      + `<UsernameToken><Username>${esc(this.cam.username)}</Username>`
      + `<Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest}</Password>`
      + `<Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">${base64(nonce)}</Nonce>`
      + `<Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${created}</Created>`
      + '</UsernameToken></Security>';
  }

  async soap(url, body, { action, auth = true, signal, timeoutMs = 10000 } = {}) {
    const header = (action ? `<a:Action>${action}</a:Action><a:To>${esc(url)}</a:To>` : '') + (auth ? this.security() : '');
    const envelope = '<?xml version="1.0" encoding="UTF-8"?>'
      + '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="http://www.w3.org/2005/08/addressing">'
      + `<s:Header>${header}</s:Header><s:Body>${body}</s:Body></s:Envelope>`;
    const r = await authFetch(url, {
      username: this.cam.username, password: this.cam.password, method: 'POST', signal, timeoutMs,
      headers: { 'Content-Type': `application/soap+xml; charset=utf-8${action ? `; action="${action}"` : ''}` },
      body: envelope,
    });
    const xml = await r.text();
    if (!r.ok || /<(\w+:)?Fault[\s>]/.test(xml)) {
      const reason = text(xml, 'Text') || text(xml, 'Reason') || `HTTP ${r.status}`;
      throw new Error(`ONVIF: ${reason}${r.status === 401 || /not ?authori|sender/i.test(reason) ? ' (check username/password and camera time)' : ''}`);
    }
    return xml;
  }

  init() {
    this.ready ||= (async () => {
      // Sync clocks: WS-Security fails if the camera's clock differs by more than a few seconds.
      try {
        const t = await this.soap(this.deviceUrl, `<GetSystemDateAndTime xmlns="${NS.device}"/>`, { auth: false });
        const utc = one(t, 'UTCDateTime');
        if (utc) {
          const n = (k) => Number(text(utc, k));
          const device = Date.UTC(n('Year'), n('Month') - 1, n('Day'), n('Hour'), n('Minute'), n('Second'));
          if (Number.isFinite(device)) this.timeOffset = device - Date.now();
        }
      } catch { /* optional */ }
      const caps = await this.soap(this.deviceUrl, `<GetCapabilities xmlns="${NS.device}"><Category>All</Category></GetCapabilities>`);
      const xaddr = (section) => {
        const s = one(caps, section);
        const x = s && text(s, 'XAddr');
        return x ? this.fix(x) : undefined;
      };
      this.eventsUrl = xaddr('Events');
      this.ptzUrl = xaddr('PTZ');
      this.mediaUrl = xaddr('Media');
      this.profiles = [];
      if (this.mediaUrl) {
        const xml = await this.soap(this.mediaUrl, `<GetProfiles xmlns="${NS.media}"/>`);
        for (const p of all(xml, 'Profiles')) {
          this.profiles.push({ token: undefined, source: text(one(p, 'VideoSourceConfiguration') || '', 'SourceToken') });
        }
        // Profile tokens are attributes on the <Profiles> element itself.
        const toks = [...xml.matchAll(/<(?:[\w-]+:)?Profiles\b[^>]*?\btoken="([^"]+)"/g)].map((m) => m[1]);
        this.profiles.forEach((p, i) => { p.token = toks[i]; });
      }
      this.sources = [...new Set(this.profiles.map((p) => p.source).filter(Boolean))];
    })().catch((e) => {
      this.ready = null;
      throw e;
    });
    return this.ready;
  }

  /** The first media profile of this camera's channel (NVRs list one video source per channel). */
  profileToken() {
    const src = this.sources[this.cam.channel - 1];
    return (this.profiles.find((p) => p.source === src) || this.profiles[0])?.token;
  }

  /** True if an event's source token belongs to this camera's channel (or can't tell). */
  isMine(source) {
    if (!source || this.sources.length <= 1) return true;
    const mine = this.sources[this.cam.channel - 1];
    const configs = this.profiles.filter((p) => p.source === mine);
    return source === mine || configs.some((p) => p.token === source) || !this.sources.includes(source);
  }

  async streamEvents({ onEvent, onOpen, signal }) {
    await this.init();
    if (!this.eventsUrl) throw new Error('This device has no ONVIF events');
    const created = await this.soap(this.eventsUrl,
      `<CreatePullPointSubscription xmlns="${NS.events}"><InitialTerminationTime>PT120S</InitialTerminationTime></CreatePullPointSubscription>`,
      { action: `${NS.events}/EventPortType/CreatePullPointSubscriptionRequest`, signal });
    const ref = one(created, 'SubscriptionReference');
    const address = this.fix(text(ref || created, 'Address'));
    onOpen?.();
    let renewed = Date.now();
    try {
      while (!signal?.aborted) {
        const xml = await this.soap(address,
          `<PullMessages xmlns="${NS.events}"><Timeout>PT10S</Timeout><MessageLimit>50</MessageLimit></PullMessages>`,
          { action: `${NS.events}/PullPointSubscription/PullMessagesRequest`, signal, timeoutMs: 25000 });
        for (const ev of parseNotifications(xml)) if (this.isMine(ev.source)) onEvent({ ...ev, channel: this.cam.channel });
        if (Date.now() - renewed > 60000) {
          await this.soap(address, `<Renew xmlns="${NS.wsnt}"><TerminationTime>PT120S</TerminationTime></Renew>`,
            { action: 'http://docs.oasis-open.org/wsn/bw-2/SubscriptionManager/RenewRequest', signal });
          renewed = Date.now();
        }
      }
    } finally {
      this.soap(address, `<Unsubscribe xmlns="${NS.wsnt}"/>`,
        { action: 'http://docs.oasis-open.org/wsn/bw-2/SubscriptionManager/UnsubscribeRequest', timeoutMs: 3000 }).catch(() => {});
    }
  }

  async ptzMove(direction, speed = 4) {
    await this.init();
    if (!this.ptzUrl) throw new Error('This device has no ONVIF PTZ');
    const v = VEC[direction];
    if (!v) throw new Error(`Unknown direction ${direction}`);
    const s = Math.max(1, Math.min(8, speed)) / 8;
    const pt = v[0] || v[1] ? `<PanTilt xmlns="${NS.schema}" x="${v[0] * s}" y="${v[1] * s}"/>` : '';
    const z = v[2] ? `<Zoom xmlns="${NS.schema}" x="${v[2] * s}"/>` : '';
    await this.soap(this.ptzUrl, `<ContinuousMove xmlns="${NS.ptz}"><ProfileToken>${esc(this.profileToken())}</ProfileToken><Velocity>${pt}${z}</Velocity></ContinuousMove>`);
  }

  async ptzStop() {
    await this.init();
    await this.soap(this.ptzUrl, `<Stop xmlns="${NS.ptz}"><ProfileToken>${esc(this.profileToken())}</ProfileToken><PanTilt>true</PanTilt><Zoom>true</Zoom></Stop>`);
  }

  async ptzPresets() {
    await this.init();
    const xml = await this.soap(this.ptzUrl, `<GetPresets xmlns="${NS.ptz}"><ProfileToken>${esc(this.profileToken())}</ProfileToken></GetPresets>`);
    const blocks = [...xml.matchAll(/<(?:[\w-]+:)?Preset\b[^>]*?\btoken="([^"]+)"[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?Preset>/g)];
    return blocks.map((m) => ({ token: m[1], name: text(m[2], 'Name') || m[1] }));
  }

  async ptzGoto(token) {
    await this.init();
    await this.soap(this.ptzUrl, `<GotoPreset xmlns="${NS.ptz}"><ProfileToken>${esc(this.profileToken())}</ProfileToken><PresetToken>${esc(token)}</PresetToken></GotoPreset>`);
  }
}
