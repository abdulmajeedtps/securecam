// Detection zone editor: where on the picture the camera's AI looks for people / vehicles / animals.
// Works with a TV remote: trace a zone of any shape with a crosshair (ZoneTracer), then fine-tune corners.
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useApp } from '../context';
import Player from '../player/Player';
import { Btn, C, Card, Header, Note, styles as ui } from '../ui';
import { load, save as store } from '../storage';
import { type Detection, type IntruderZones, type Source, type ZoneKind, type ZoneKinds } from '../types';
import ZoneTracer, { Outline } from './ZoneTracer';

const MAX = 8191;
const FULL: number[][] = [[0, 0], [0, 4095], [0, MAX], [MAX, MAX], [MAX, 4095], [MAX, 0]];
// Default suggestion: a band across the top of the picture (wall tops, above gates).
const TOP_BAND: number[][] = [[0, 0], [0, 2400], [8191, 2400], [8191, 0]];
// Away suggestion: the lower part of the picture (usually the property, nearest the camera).
const BOTTOM: number[][] = [[0, 3000], [0, 8191], [8191, 8191], [8191, 3000]];
const ZONE_COLORS = ['#F59E0B', '#38BDF8', '#A78BFA', '#34D399'];

export default function Zone({ cameraId }: { cameraId: string }) {
  const { backend, cameras, back, settings } = useApp();
  const mode = settings.securityMode ?? 'home';
  const cam = cameras.find((c) => c.id === cameraId);
  const [source, setSource] = useState<Source | null>(null);
  const [det, setDet] = useState<Detection | null>(null);
  const [zone, setZone] = useState(0);
  const [point, setPoint] = useState(0);
  const [step, setStep] = useState(256);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [msg, setMsg] = useState('');
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  // Index of the zone being traced (regions.length = a new zone), or null.
  const [tracing, setTracing] = useState<number | null>(null);

  // Two zones per camera: Home = danger spots (wall tops, above gates); Away = your whole property, not the street.
  const [which, setWhich] = useState<'home' | 'away'>(mode);
  const key = which === 'home' ? 'intruderZones' : 'awayZones';
  // What this camera's Home zones mean: a door/visitor spot or an intrusion spot. Away zones are always intrusion.
  const [kind, setKind] = useState<ZoneKind>('intrusion');
  const chooseKind = async (k: ZoneKind) => {
    setKind(k);
    const all = await load<ZoneKinds>('zoneKinds', {});
    await store('zoneKinds', { ...all, [cameraId]: k });
    setMsg(k === 'door'
      ? '✓ Door zone: a person here brings up a calm "At the door" card with a chime. No alarm.'
      : '✓ Intrusion zone: a person here brings up a red card and rings the alarm.');
  };
  const door = which === 'home' && kind === 'door';

  useEffect(() => {
    if (!cam) return;
    backend.liveSource(cam, false).then(setSource).catch(() => {});
  }, [backend, cam]);

  useEffect(() => {
    if (!cam || !backend.getDetection) return;
    setDet(null); setZone(0); setPoint(0); setMsg(''); setDirty(false);
    Promise.all([backend.getDetection(cam), load<IntruderZones>(key, {}), load<ZoneKinds>('zoneKinds', {})])
      .then(([d, zones, kinds]) => {
        const stored = zones[cam.id];
        setKind(kinds[cam.id] ?? 'intrusion');
        const isDoor = which === 'home' && kinds[cam.id] === 'door';
                setDet({ ...d, regions: stored ?? (which === 'home' ? [TOP_BAND] : [BOTTOM]) });
        if (!stored) {
          setDirty(true);
          setMsg(isDoor
            ? 'Press ✎ Redraw zone 1 and trace the ground just outside the door or gate where visitors stand: what counts is where their feet are. Then Save.'
            : which === 'home'
            ? 'Press ✎ Redraw zone 1 and trace the surfaces someone would stand on to break in: wall tops, ledges, roof edges. What counts is where their feet are, so people walking in front stay out. Add more zones for other spots, then Save.'
            : 'Press ✎ Redraw zone 1 and trace your property with the crosshair, leaving out the street and the neighbours. Any person here rings the alarm when you are away. Then Save.');
        }
      })
      .catch((e) => setMsg((e as Error).message));
  }, [backend, cam, which]);

  if (!cam) return null;
  if (!backend.getDetection) {
    return (
      <View style={{ flex: 1 }}>
        <Header title="Detection zone" onBack={back} />
        <Note>Detection zones can be set when the app connects directly to the cameras.</Note>
      </View>
    );
  }

  const change = (d: Detection) => { setDet(d); setDirty(true); setMsg(''); };
  const regions = det?.regions ?? [];
  const pts = regions[zone] ?? [];

  const setPts = (next: number[][]) => det && change({ ...det, regions: regions.map((r, i) => (i === zone ? next : r)) });
  const move = (dx: number, dy: number) => {
    if (!pts[point]) return;
    const clamp = (v: number) => Math.max(0, Math.min(MAX, v));
    setPts(pts.map((p, i) => (i === point ? [clamp(p[0] + dx * step), clamp(p[1] + dy * step)] : p)));
  };
  const addCorner = () => {
    const a = pts[point];
    const b = pts[(point + 1) % pts.length];
    if (!a || !b) return;
    const mid = [Math.round((a[0] + b[0]) / 2), Math.round((a[1] + b[1]) / 2)];
    setPts([...pts.slice(0, point + 1), mid, ...pts.slice(point + 1)]);
    setPoint(point + 1);
  };
  const removeCorner = () => {
    if (pts.length <= 3) return setMsg('A zone needs at least 3 corners');
    setPts(pts.filter((_, i) => i !== point));
    setPoint(Math.max(0, point - 1));
  };
  const traced = (next: number[][] | null) => {
    const target = tracing;
    setTracing(null);
    if (!next || !det || target === null) return;
    const list = target >= regions.length ? [...regions, next] : regions.map((r, i) => (i === target ? next : r));
    change({ ...det, regions: list });
    setZone(Math.min(target, list.length - 1));
    setPoint(0);
    setMsg(`Zone ${Math.min(target, list.length - 1) + 1} drawn with ${next.length} corners. Draw another zone or press Save to camera.`);
  };

  if (tracing !== null) {
    return (
      <ZoneTracer source={source} color={ZONE_COLORS[tracing % ZONE_COLORS.length]} onDone={traced}
        others={regions.map((r, i) => ({ pts: r, color: ZONE_COLORS[i % ZONE_COLORS.length] })).filter((_, i) => i !== tracing)} />
    );
  }
  const removeZone = () => {
    if (!det || regions.length <= 1) return setMsg('Keep at least one zone (use "Whole picture" to watch everything)');
    change({ ...det, regions: regions.filter((_, i) => i !== zone) });
    setZone(0);
    setPoint(0);
  };
  const save = async () => {
    if (!det || !backend.setDetection) return;
    setSaving(true);
    try {
      const zones = await load<IntruderZones>(key, {});
      zones[cam.id] = det.regions;
      await store(key, zones);
      // The camera holds one set of regions: write these only if this zone's mode is the one in use.
      if (which === mode) await backend.setDetection(cam, det);
      else {
        const current = await backend.getDetection!(cam);
        await backend.setDetection(cam, { ...det, regions: current.regions });
      }
      setDirty(false);
      const label = which === 'home' ? 'Home' : 'Away';
      setMsg(which === mode
        ? `✓ Saved. In ${label} mode this camera now alerts only for people inside the ${door ? 'door' : 'intrusion'} zone.`
        : `✓ Saved. This zone is used when you switch to ${label}.`);
    } catch (e) {
      setMsg(`✗ ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const px = (p: number[]) => ({ x: (p[0] / MAX) * size.w, y: (p[1] / MAX) * size.h });

  return (
    <View style={{ flex: 1 }}>
      <Header title={`Detection zone · ${cam.name}`} subtitle={door
        ? 'Door zone: where visitors stand. A person here brings up an "At the door" card with a chime, no alarm'
        : which === 'home'
        ? 'Intrusion zone: danger spots (wall tops, roof edge, above gates). A person here rings the alarm while you are home'
        : 'Away zone: your property, not the street. Any person here rings the alarm while you are away'} onBack={back}>
        <Btn small kind="primary" label={saving ? 'Saving…' : dirty ? 'Save to camera' : 'Saved'} onPress={save} disabled={saving || !dirty || !det} />
      </Header>
      <View style={st.body}>
        <View style={st.left}>
          <View style={st.video} onLayout={(e) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
            {source ? <Player source={source} muted style={StyleSheet.absoluteFill} showStatus={false} /> : null}
            {regions.map((r, zi) => <Outline key={zi} pts={r} size={size} color={ZONE_COLORS[zi % ZONE_COLORS.length]} opacity={zi === zone ? 1 : 0.5} />)}
            {pts.map((p, i) => {
              const a = px(p);
              const on = i === point;
              return (
                <Pressable key={i} onPress={() => setPoint(i)} accessibilityLabel={`Corner ${i + 1}`}
                  style={[st.dot, { left: a.x - 16, top: a.y - 16, backgroundColor: on ? '#fff' : ZONE_COLORS[zone % ZONE_COLORS.length] }]}>
                  <Text style={{ color: '#111', fontWeight: '900', fontSize: 13 }}>{i + 1}</Text>
                </Pressable>
              );
            })}
            {!det && !msg ? <ActivityIndicator color={C.accent} style={StyleSheet.absoluteFill} /> : null}
          </View>
          {msg ? <Note tone={msg.startsWith('✓') ? 'ok' : msg.startsWith('✗') ? 'danger' : 'warn'}>{msg}</Note> : null}
        </View>

        <View style={st.right}><ScrollView>
          <View style={[ui.row, { marginBottom: 8 }]}>
            <Btn pill label={`${mode === 'home' ? '● ' : ''}Home zone`} active={which === 'home'} onPress={() => setWhich('home')} style={st.chip} />
            <Btn pill label={`${mode === 'away' ? '● ' : ''}Away zone`} active={which === 'away'} onPress={() => setWhich('away')} style={st.chip} />
          </View>
          {which === 'home' ? (
            <Card title="Zone type (this camera)">
              <View style={ui.row}>
                <Btn small pill label={`${kind === 'door' ? '✓ ' : ''}Door / visitor`} active={kind === 'door'} onPress={() => chooseKind('door')} style={st.chip} />
                <Btn small pill label={`${kind === 'intrusion' ? '✓ ' : ''}Intrusion`} active={kind === 'intrusion'} onPress={() => chooseKind('intrusion')} style={st.chip} />
              </View>
            </Card>
          ) : null}
          <Card title="Zones">
            <View style={ui.row}>
              {regions.map((_, i) => <Btn key={i} small pill label={`Zone ${i + 1}`} active={i === zone} onPress={() => { setZone(i); setPoint(0); }} style={st.chip} />)}
            </View>
            <View style={ui.row}>
              <Btn small kind="primary" label={`✎ Redraw zone ${zone + 1}`} onPress={() => setTracing(zone)} hasTVPreferredFocus style={st.chip} />
              {regions.length < 4 ? <Btn small label="+ Draw another zone" onPress={() => setTracing(regions.length)} style={st.chip} /> : null}
              {regions.length > 1 ? <Btn small label="Remove zone" onPress={removeZone} style={st.chip} /> : null}
              <Btn small label="Whole picture" onPress={() => { if (det) { change({ ...det, regions: [FULL] }); setZone(0); setPoint(0); } }} style={st.chip} />
            </View>
          </Card>
          <Card title="Fine-tune a corner">
            <View style={ui.row}>
              {pts.map((_, i) => <Btn key={i} small pill label={`${i + 1}`} active={i === point} onPress={() => setPoint(i)} style={st.chip} />)}
            </View>
            <View style={st.pad}>
              <View style={st.padBtn} />
              <Btn label="▲" onPress={() => move(0, -1)} style={st.padBtn} />
              <View style={st.padBtn} />
              <Btn label="◀" onPress={() => move(-1, 0)} style={st.padBtn} />
              <Btn small label={step > 128 ? 'Big' : 'Fine'} onPress={() => setStep(step > 128 ? 64 : 256)} style={st.padBtn} />
              <Btn label="▶" onPress={() => move(1, 0)} style={st.padBtn} />
              <View style={st.padBtn} />
              <Btn label="▼" onPress={() => move(0, 1)} style={st.padBtn} />
              <View style={st.padBtn} />
            </View>
            <View style={[ui.row, { marginTop: 8 }]}>
              <Btn small label="+ Corner" onPress={addCorner} style={st.chip} />
              <Btn small label="− Corner" onPress={removeCorner} style={st.chip} />
            </View>
          </Card>
          {det ? (
            <Card title="Detect">
              <View style={ui.row}>
                <Btn small pill label={`${det.people ? '✓ ' : ''}People`} active={det.people} onPress={() => change({ ...det, people: !det.people })} style={st.chip} />
                <Btn small pill label={`${det.vehicles ? '✓ ' : ''}Vehicles`} active={det.vehicles} onPress={() => change({ ...det, vehicles: !det.vehicles })} style={st.chip} />
                <Btn small pill label={`${det.animals ? '✓ ' : ''}Animals`} active={det.animals} onPress={() => change({ ...det, animals: !det.animals })} style={st.chip} />
              </View>
              <Btn small pill label={`${det.track ? '✓ ' : ''}Follow people (auto-tracking)`} active={det.track} onPress={() => change({ ...det, track: !det.track })} style={[st.chip, { marginTop: 4 }]} />
              {det.track ? <Note>The camera turns to follow a person, then returns. While it is turned, the zone covers a different area.</Note> : null}
              <Text style={[ui.label, { marginTop: 10 }]}>Sensitivity</Text>
              <View style={ui.row}>
                {['Low', 'Middle', 'High'].map((v) => <Btn key={v} small pill label={v === 'Middle' ? 'Medium' : v} active={det.sensitivity === v} onPress={() => change({ ...det, sensitivity: v })} style={st.chip} />)}
              </View>
            </Card>
          ) : null}
        </ScrollView></View>
      </View>
    </View>
  );
}

const st = StyleSheet.create({
  body: { flex: 1, flexDirection: 'row', paddingHorizontal: 24, paddingBottom: 16 },
  left: { flex: 62, marginRight: 16 },
  right: { flex: 38 },
  video: { width: '100%', aspectRatio: 16 / 9, backgroundColor: '#000', borderRadius: 12, overflow: 'hidden' },
  dot: { position: 'absolute', width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: '#111' },
  chip: { marginRight: 6, marginBottom: 6 },
  pad: { flexDirection: 'row', flexWrap: 'wrap', width: 3 * 96, marginTop: 8 },
  padBtn: { width: 90, margin: 3, justifyContent: 'center' },
});
