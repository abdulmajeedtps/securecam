// Manage cameras: add, edit, reorder, find on the network (server).
import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useApp } from '../context';
import { Badge, Btn, C, Card, Empty, Header, IconBtn, Note, Page, S, StatusPill, styles as ui } from '../ui';

export default function Cameras() {
  const { backend, cameras, back, go, reloadCameras, showNav } = useApp();
  const [found, setFound] = useState<{ host: string; port: number; name: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const move = async (i: number, d: number) => {
    const ids = cameras.map((c) => c.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    await backend.reorder(ids);
    reloadCameras();
  };

  const discover = async () => {
    setBusy(true);
    setError('');
    try {
      setFound(await backend.discover());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const evPill = (s?: string) => (!s || s === 'off' ? null
    : s === 'connected' ? <StatusPill label="Events connected" tone="ok" />
      : s.startsWith('error') ? <StatusPill label={s.replace(/^error:?\s*/, 'Events: ')} tone="danger" />
        : <StatusPill label="Events connecting…" tone="warn" />);

  return (
    <View style={{ flex: 1 }}>
      <Header title="Cameras" subtitle={`${cameras.length} added`} onBack={showNav ? undefined : back}>
        {backend.caps.discover ? <Btn small icon="⌕" label={busy ? 'Searching…' : 'Find on network'} onPress={discover} disabled={busy} style={{ marginLeft: 6 }} /> : null}
        <Btn small kind="primary" icon="+" label="Add" onPress={() => go({ name: 'edit' })} style={{ marginLeft: 6 }} hasTVPreferredFocus />
      </Header>
      {cameras.length === 0 && !found ? (
        <Empty icon="▣" title="No cameras yet" text="Add a camera or NVR channel. Dahua, Hikvision, Reolink, Uniview, TP-Link and any RTSP/ONVIF camera work."
          action={<Btn kind="primary" icon="+" label="Add a camera" onPress={() => go({ name: 'edit' })} />} />
      ) : (
        <Page>
          {error ? <Note tone="danger">{error}</Note> : null}
          {found ? (
            <Card title={`Found on your network (${found.length})`} right={<IconBtn kind="ghost" size={34} icon="✕" label="Close" onPress={() => setFound(null)} />}>
              {found.length === 0 ? <Note>Nothing answered. Make sure ONVIF is enabled on the camera/NVR.</Note> : null}
              {found.map((f) => (
                <Btn key={f.host} small icon="+" style={{ marginTop: 6, justifyContent: 'flex-start' }} label={`${f.host}${f.name ? ` · ${f.name}` : ''}`}
                  onPress={() => go({ name: 'edit', prefill: { host: f.host, httpPort: f.port, name: f.name || undefined } })} />
              ))}
            </Card>
          ) : null}
          {cameras.map((c, i) => (
            <View key={c.id} style={[ui.card, st.item]}>
              <View style={st.num}><Text style={{ color: C.accent, fontWeight: '800', fontSize: 15 * S }}>{i + 1}</Text></View>
              <View style={{ flex: 1, marginLeft: 14 }}>
                <Text style={st.name} numberOfLines={1}>{c.name}</Text>
                <Text style={st.meta} numberOfLines={1}>{c.host} · channel {c.channel} · {c.brand}{c.serial ? ` · SN ${c.serial}` : ''}</Text>
                <View style={[ui.row, { marginTop: 8, gap: 6 }]}>
                  {c.ptz !== 'none' ? <Badge label="PTZ" tone="info" /> : null}
                  {c.playback !== 'none' ? <Badge label="SD/NVR playback" tone="info" /> : null}
                  {c.twoWayAudio ? <Badge label="Talk" tone="info" /> : null}
                  {evPill(c.eventStatus)}
                  {c.recordStatus && c.recordStatus !== 'off' ? <StatusPill label={`Recording: ${c.recordStatus}`} tone={c.recordStatus.startsWith('error') ? 'danger' : 'ok'} /> : null}
                </View>
              </View>
              <IconBtn icon="▲" label="Move up" size={38} onPress={() => move(i, -1)} disabled={i === 0} style={st.b} />
              <IconBtn icon="▼" label="Move down" size={38} onPress={() => move(i, 1)} disabled={i === cameras.length - 1} style={st.b} />
              <Btn small label="Edit" onPress={() => go({ name: 'edit', cameraId: c.id })} style={st.b} />
            </View>
          ))}
        </Page>
      )}
    </View>
  );
}

const st = StyleSheet.create({
  item: { flexDirection: 'row', alignItems: 'center' },
  num: { width: 40 * S, height: 40 * S, borderRadius: 12, backgroundColor: C.accentSoft, alignItems: 'center', justifyContent: 'center' },
  name: { color: C.text, fontSize: 16 * S, fontWeight: '700' },
  meta: { color: C.muted, fontSize: 13 * S, marginTop: 2 },
  b: { marginLeft: 6 },
});
