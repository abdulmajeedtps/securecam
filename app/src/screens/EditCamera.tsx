// Add / edit a camera. Brand presets fill in the stream paths; anything with RTSP works.
import React, { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { useApp } from '../context';
import Player from '../player/Player';
import { Btn, Card, Choice, Field, Header, Note, Page, Toggle, isWeb, styles as ui } from '../ui';
import { PRESETS as CORE_PRESETS, presetList, rtspUrl } from '../../../core/camera.js';
import type { Camera, ProbeResult } from '../types';

const presets = presetList() as { id: string; label: string; events: string; ptz: string; playback: string }[];
const PRESETS = CORE_PRESETS as Record<string, { main: (c: number) => string; sub: (c: number) => string; events: string; ptz: string; playback: string }>;

export default function EditCamera({ cameraId, prefill }: { cameraId?: string; prefill?: Partial<Camera> }) {
  const { backend, cameras, back, reloadCameras } = useApp();
  const existing = cameras.find((c) => c.id === cameraId);
  const [f, setF] = useState<Partial<Camera>>(() => existing ? { ...existing, password: '' } : {
    brand: 'dahua', port: 554, httpPort: 80, channel: 1, username: 'admin', password: '',
    mainPath: PRESETS.dahua.main(1), subPath: PRESETS.dahua.sub(1), events: 'dahua', ptz: 'dahua', playback: 'dahua',
    record: 'events', gridUsesMain: false, twoWayAudio: false, ...prefill,
  });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [test, setTest] = useState<{ main?: ProbeResult; sub?: ProbeResult | null } | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [previewInfo, setPreviewInfo] = useState('');
  const set = (patch: Partial<Camera>) => setF((x) => ({ ...x, ...patch }));
  const server = backend.mode === 'server';

  const applyPreset = (brand: string, channel = f.channel || 1) => {
    const p = PRESETS[brand];
    if (!p) return;
    set({
      brand, mainPath: p.main(channel) || f.mainPath, subPath: p.sub(channel) || (brand === 'custom' ? f.subPath : ''),
      events: p.events as Camera['events'], ptz: p.ptz as Camera['ptz'], playback: p.playback as Camera['playback'],
    });
  };
  const setChannel = (txt: string) => {
    const ch = Math.max(1, parseInt(txt, 10) || 1);
    const p = PRESETS[f.brand || 'custom'];
    set({ channel: ch, ...(p && f.brand !== 'custom' ? { mainPath: p.main(ch), subPath: p.sub(ch) } : {}) });
  };

  const payload = useMemo(() => {
    const out: Partial<Camera> = { ...f };
    if (!out.password) delete out.password; // keep the saved one
    delete out.eventStatus;
    delete out.recordStatus;
    delete out.hasPassword;
    delete out.serial; // learned from the camera itself, never typed
    return out;
  }, [f]);

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      await backend.saveCamera(payload, existing?.id);
      await reloadCameras();
      back();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const runTest = async () => {
    setError('');
    setTest(null);
    if (server) {
      try {
        setTest(await backend.testCamera({ ...payload, id: existing?.id }));
      } catch (e) {
        setError((e as Error).message);
      }
    } else {
      const cam = { ...existing, ...f, password: f.password || existing?.password || '' } as Camera;
      setPreviewInfo('');
      setPreview(rtspUrl(cam, cam.mainPath));
    }
  };

  const remove = async () => {
    if (!existing) return;
    await backend.deleteCamera(existing.id);
    await reloadCameras();
    back();
  };

  const probeLine = (label: string, r?: ProbeResult | null) => r ? (
    <Note tone={r.ok ? 'ok' : 'danger'}>
      {label}: {r.ok ? `✓ ${r.video?.label}${r.audio ? ` + ${r.audio.label} audio` : ', no audio'}` : `✗ ${r.error}`}
    </Note>
  ) : null;

  return (
    <View style={{ flex: 1 }}>
      <Header title={existing ? `Edit ${existing.name}` : 'Add camera'} onBack={back}>
        <Btn small kind="primary" label={saving ? 'Saving…' : 'Save'} onPress={save} disabled={saving} />
      </Header>
      <Page>
        <Card title="Camera">
        <Field style={{ marginTop: 0 }} label="Name" value={f.name || ''} onChangeText={(v) => set({ name: v })} placeholder="e.g. Front gate" autoCapitalize="words" hasTVPreferredFocus />

        <Text style={[ui.label, { marginTop: 14 }]}>Brand / stream format</Text>
        <View style={ui.row}>
          {presets.map((p) => <Btn key={p.id} small pill label={p.label} active={f.brand === p.id} onPress={() => applyPreset(p.id)} style={{ marginRight: 6, marginBottom: 6 }} />)}
        </View>
        </Card>

        <Card title="Connection">

        <View style={[ui.row, { alignItems: 'flex-start' }]}>
          <Field style={{ flex: 3, minWidth: 180, marginRight: 8 }} label="Camera / NVR IP address" value={f.host || ''} onChangeText={(v) => set({ host: v.trim() })} placeholder="192.168.1.108" keyboardType={isWeb ? 'default' : 'numbers-and-punctuation'} />
          <Field style={{ flex: 1, minWidth: 80, marginRight: 8 }} label="NVR channel" value={String(f.channel ?? 1)} onChangeText={setChannel} keyboardType="number-pad" />
          <Field style={{ flex: 1, minWidth: 80, marginRight: 8 }} label="RTSP port" value={String(f.port ?? 554)} onChangeText={(v) => set({ port: parseInt(v, 10) || 554 })} keyboardType="number-pad" />
          <Field style={{ flex: 1, minWidth: 80 }} label="HTTP port" value={String(f.httpPort ?? 80)} onChangeText={(v) => set({ httpPort: parseInt(v, 10) || 80 })} keyboardType="number-pad" />
        </View>
        <View style={[ui.row, { alignItems: 'flex-start' }]}>
          <Field style={{ flex: 1, minWidth: 160, marginRight: 8 }} label="Username" value={f.username || ''} onChangeText={(v) => set({ username: v })} />
          <Field style={{ flex: 1, minWidth: 160 }} label="Password" value={f.password || ''} onChangeText={(v) => set({ password: v })} secureTextEntry
            placeholder={existing?.password || existing?.hasPassword ? '(unchanged)' : ''} />
        </View>

        </Card>

        <Card title="Streams">
        <Field style={{ marginTop: 0 }} label="Main stream (full resolution, up to 4K): path or full rtsp:// URL" value={f.mainPath || ''} onChangeText={(v) => set({ mainPath: v })} />
        <Field label="Substream (lighter, used in the grid): optional" value={f.subPath || ''} onChangeText={(v) => set({ subPath: v })} />
        <Toggle label="Use the full-resolution stream in the grid too" value={Boolean(f.gridUsesMain)} onChange={(v) => set({ gridUsesMain: v })}
          hint="Heavier. Most TVs can decode only 1–2 4K streams at once." />
        </Card>

        <Card title="Features">
        <Choice label="Events & alerts" value={(f.events || 'none') as string} onChange={(v) => set({ events: v as Camera['events'] })}
          options={[{ value: 'dahua', label: 'Dahua' }, { value: 'hikvision', label: 'Hikvision' }, { value: 'onvif', label: 'ONVIF (any brand)' }, { value: 'none', label: 'Off' }]} />
        <Choice label="PTZ (pan / tilt / zoom)" value={(f.ptz || 'none') as string} onChange={(v) => set({ ptz: v as Camera['ptz'] })}
          options={[{ value: 'dahua', label: 'Dahua' }, { value: 'hikvision', label: 'Hikvision' }, { value: 'onvif', label: 'ONVIF (any brand)' }, { value: 'none', label: 'Off' }]} />
        <Choice label="Playback from camera SD card / NVR disk" value={(f.playback || 'none') as string} onChange={(v) => set({ playback: v as Camera['playback'] })}
          options={[{ value: 'dahua', label: 'Dahua' }, { value: 'hikvision', label: 'Hikvision' }, { value: 'none', label: 'Off' }]} />
        {server ? (
          <>
            <Choice label="Server recording" value={(f.record || 'events') as string} onChange={(v) => set({ record: v as Camera['record'] })}
              options={[{ value: 'events', label: 'Event clips' }, { value: 'continuous', label: '24/7' }, { value: 'off', label: 'Off' }]}
              hint="Saved on the HomeCam server's disk, never on phones or TVs." />
            <Toggle label="Two-way audio (talk through the camera's speaker)" value={Boolean(f.twoWayAudio)} onChange={(v) => set({ twoWayAudio: v })}
              hint="Only for cameras/doorbells with a speaker." />
          </>
        ) : (
          <Note>Server recording and talk-back are available when you use the HomeCam server (Settings).</Note>
        )}
        </Card>

        <View style={[ui.row, { marginTop: 20 }]}>
          <Btn icon="▶" label={server ? 'Test connection' : 'Preview'} onPress={runTest} style={{ marginRight: 8 }} />
          <Btn kind="primary" label={saving ? 'Saving…' : 'Save'} onPress={save} disabled={saving} style={{ marginRight: 8 }} />
          {existing ? <Btn kind="danger" label="Delete camera" onPress={remove} style={{ marginLeft: 'auto' }} /> : null}
        </View>
        {error ? <Note tone="danger">{error}</Note> : null}
        {test ? <>{probeLine('Main stream', test.main)}{probeLine('Substream', test.sub)}</> : null}
        {preview ? (
          <View style={{ marginTop: 12 }}>
            <Player source={{ kind: 'rtsp', uri: preview }} style={{ height: 240, borderRadius: 12 }} onInfo={setPreviewInfo} />
            <Note tone={previewInfo ? 'ok' : 'muted'}>{previewInfo ? `✓ Playing ${previewInfo}` : 'Connecting to the main stream…'}</Note>
          </View>
        ) : null}
      </Page>
    </View>
  );
}
