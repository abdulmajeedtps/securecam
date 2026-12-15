// Server mode: the optional HomeCam server handles cameras, push alerts, 24/7 recording and talk-back.
import { Platform } from 'react-native';
import type { Backend, Camera, CamEvent, PtzCommand, Recording, Source } from '../types';

type Info = { rtsp: { port: number; username: string; password: string }; needsKey: boolean; version: string };

export class ServerBackend implements Backend {
  mode = 'server' as const;
  caps = { talk: true, serverRecording: true, testCamera: true, snapshots: true, discover: true };
  readonly base: string;
  readonly host: string;
  private info: Info | null = null;
  private ws: WebSocket | null = null;
  private closed = false;

  constructor(serverUrl: string, private accessKey: string) {
    const url = serverUrl.trim().replace(/\/+$/, '');
    const withScheme = /^https?:\/\//i.test(url) ? url : `http://${url}`;
    this.base = accessKey ? `${withScheme}/k/${encodeURIComponent(accessKey)}` : withScheme;
    this.host = withScheme.replace(/^https?:\/\//i, '').split(/[/:]/)[0];
  }

  /** Makes server-relative paths (/media/...) absolute. */
  abs(path?: string | null) {
    return path ? (/^https?:/.test(path) ? path : `${this.base}${path}`) : path;
  }

  async api<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
    if (init.body && typeof init.body === 'string') headers['Content-Type'] = 'application/json';
    const r = await fetch(`${this.base}/api${path}`, { ...init, headers });
    const text = await r.text();
    let data: unknown;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text }; }
    if (!r.ok) throw new Error((data as { error?: string }).error || `Server error ${r.status}`);
    return data as T;
  }

  async getInfo() {
    this.info ??= await this.api<Info>('/info');
    return this.info;
  }

  listCameras() {
    return this.api<Camera[]>('/cameras');
  }

  saveCamera(input: Partial<Camera>, id?: string) {
    return this.api<Camera>(id ? `/cameras/${id}` : '/cameras', { method: id ? 'PUT' : 'POST', body: JSON.stringify(input) });
  }

  async deleteCamera(id: string) {
    await this.api(`/cameras/${id}`, { method: 'DELETE' });
  }

  async reorder(ids: string[]) {
    await this.api('/cameras/reorder', { method: 'POST', body: JSON.stringify({ ids }) });
  }

  testCamera(input: Partial<Camera>) {
    return this.api<{ main?: never; sub?: never }>('/test', { method: 'POST', body: JSON.stringify(input) });
  }

  discover() {
    return this.api<{ host: string; port: number; name: string }[]>('/discover');
  }

  /** Apps get RTSP from the server's go2rtc (low delay, one camera connection shared by all); browsers get WebRTC/MSE. */
  async streamSource(stream: string): Promise<Source> {
    if (Platform.OS === 'web') {
      return { kind: 'go2rtc', wsUrl: `${this.base.replace(/^http/, 'ws')}/go2rtc/api/ws?src=${encodeURIComponent(stream)}` };
    }
    const { rtsp } = await this.getInfo();
    return { kind: 'rtsp', uri: `rtsp://${encodeURIComponent(rtsp.username)}:${encodeURIComponent(rtsp.password)}@${this.host}:${rtsp.port}/${stream}` };
  }

  liveSource(cam: Camera, hd: boolean) {
    const sub = !hd && !cam.gridUsesMain && cam.subPath;
    return this.streamSource(sub ? `${cam.id}_sub` : cam.id);
  }

  async ptz(cam: Camera, cmd: PtzCommand) {
    await this.api(`/cameras/${cam.id}/ptz`, { method: 'POST', body: JSON.stringify(cmd) });
  }

  ptzPresets(cam: Camera) {
    return this.api<{ token: string; name: string }[]>(`/cameras/${cam.id}/ptz/presets`);
  }

  async recordings(cam: Camera, date: string) {
    const errors: string[] = [];
    const list: Recording[] = [];
    if (cam.playback !== 'none') {
      try {
        const dev = await this.api<Omit<Recording, 'source'>[]>(`/cameras/${cam.id}/device-recordings?date=${date}`);
        list.push(...dev.map((r) => ({ ...r, source: 'device' as const })));
      } catch (e) {
        errors.push(`Camera storage: ${(e as Error).message}`);
      }
    }
    try {
      const segs = await this.api<{ start: string; end: string; url: string; inProgress: boolean }[]>(`/recordings/${cam.id}/${date}`);
      list.push(...segs.filter((s) => !s.inProgress).map((s) => ({
        start: s.start, end: s.end, event: false, events: [], source: 'server' as const, url: this.abs(s.url)!,
      })));
    } catch { /* camera without server recording */ }
    list.sort((a, b) => a.start.localeCompare(b.start));
    return { list, errors };
  }

  async playbackSource(cam: Camera, rec: Recording, at: Date): Promise<Source> {
    if (rec.source === 'server' && rec.url) {
      return { kind: 'file', uri: rec.url, startAt: Math.max(0, (at.getTime() - new Date(rec.start).getTime()) / 1000) };
    }
    const { stream } = await this.api<{ stream: string }>(`/cameras/${cam.id}/device-playback`, {
      method: 'POST', body: JSON.stringify({ start: at.toISOString() }),
    });
    return this.streamSource(stream);
  }

  async listEvents(cameraId?: string) {
    const list = await this.api<CamEvent[]>(`/events?limit=300${cameraId ? `&camera=${cameraId}` : ''}`);
    return list.map((e) => this.fixEvent(e));
  }

  private fixEvent(e: CamEvent): CamEvent {
    return {
      ...e,
      snapshot: this.abs(e.snapshot),
      clip: this.abs(e.clip),
      recordingAt: e.recordingAt ? { ...e.recordingAt, url: this.abs(e.recordingAt.url)! } : e.recordingAt,
    };
  }

  subscribe(onEvent: (e: CamEvent, isNew: boolean) => void, onCamerasChanged?: () => void) {
    let retry: ReturnType<typeof setTimeout>;
    let stopped = false;
    const connect = () => {
      if (stopped || this.closed) return;
      const ws = new WebSocket(`${this.base.replace(/^http/, 'ws')}/ws`);
      this.ws = ws;
      ws.onmessage = (m) => {
        try {
          const msg = JSON.parse(String(m.data));
          if (msg.type === 'event') onEvent(this.fixEvent(msg.event), true);
          else if (msg.type === 'event-update') onEvent(this.fixEvent(msg.event), false);
          else if (msg.type === 'cameras') onCamerasChanged?.();
        } catch { /* ignore */ }
      };
      ws.onclose = () => { retry = setTimeout(connect, 5000); };
      ws.onerror = () => ws.close();
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      this.ws?.close();
    };
  }

  async talk(cam: Camera, audio: { uri: string; mime: string }) {
    const form = new FormData();
    if (Platform.OS === 'web') {
      const blob = await (await fetch(audio.uri)).blob();
      form.append('audio', blob, 'talk.webm');
    } else {
      // React Native uploads a local file from its uri.
      form.append('audio', { uri: audio.uri, name: 'talk.m4a', type: audio.mime } as unknown as Blob);
    }
    const r = await fetch(`${this.base}/api/cameras/${cam.id}/talk`, { method: 'POST', body: form });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Talk failed (${r.status})`);
  }

  close() {
    this.closed = true;
    this.ws?.close();
  }
}
