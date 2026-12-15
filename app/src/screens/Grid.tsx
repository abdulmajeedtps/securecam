// Home: all cameras live in a grid (auto, 2×2, 3×3 or 4×4 with pages), with status badges,
// a side panel of today's numbers and recent events on wide screens.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useApp } from '../context';
import Player from '../player/Player';
import type { PlayerStatus } from '../player/types';
import { load, save } from '../storage';
import {
  Badge, Btn, C, Card, Dot, Empty, Header, IconBtn, S, Scrim, Segmented, StatTile, StatusPill, cap, eventColor, fmtClock, isTV,
} from '../ui';
import type { Camera, CamEvent, Source } from '../types';

type Layout = 'auto' | '1' | '4' | '9' | '16';
const LAYOUTS: { value: Layout; label: string }[] = [
  { value: 'auto', label: 'Auto' }, { value: '1', label: '1' }, { value: '4', label: '2×2' }, { value: '9', label: '3×3' }, { value: '16', label: '4×4' },
];
const RECENT_MS = 60_000; // a tile shows an event badge for one minute

function Tile({ cam, index, onOpen, first, event, onStatus }: {
  cam: Camera; index: number; onOpen: () => void; first: boolean; event?: CamEvent; onStatus: (id: string, s: PlayerStatus) => void;
}) {
  const { backend } = useApp();
  const [source, setSource] = useState<Source | null>(null);
  const [info, setInfo] = useState('');
  const [status, setStatus] = useState<PlayerStatus>('connecting');
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    let live = true;
    backend.liveSource(cam, false).then((s) => live && setSource(s)).catch(() => live && setStatus('error'));
    return () => { live = false; };
  }, [backend, cam]);
  const report = useCallback((s: PlayerStatus) => { setStatus(s); onStatus(cam.id, s); }, [cam.id, onStatus]);

  return (
    <Pressable
      onPress={onOpen}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      hasTVPreferredFocus={first}
      accessibilityLabel={`${cam.name}, open live view`}
      style={[styles.tile, focused && styles.tileFocus, event && { borderColor: eventColor(event.type) }]}
    >
      {source ? <Player source={source} muted style={StyleSheet.absoluteFill} onInfo={setInfo} onStatus={report} showStatus={false} /> : null}
      {status !== 'playing' ? (
        <View style={styles.placeholder} pointerEvents="none">
          <Text style={{ color: C.faint, fontSize: 30 * S }}>▣</Text>
        </View>
      ) : null}
      <View style={[styles.topRow, { zIndex: 2 }]} pointerEvents="none">
        <Badge label={status === 'playing' ? '● LIVE' : status === 'error' ? 'OFFLINE' : 'CONNECTING'} tone={status === 'playing' ? 'live' : 'offline'} />
        {info ? <Badge label={info.split(' · ')[0]} style={{ marginLeft: 6 }} /> : null}
        {event ? <Badge label={cap(event.type)} tone="warn" style={{ marginLeft: 'auto' }} /> : null}
      </View>
      <Scrim side="top" height={56} max={0.55} />
      <Scrim side="bottom" height={84} max={0.75} />
      <View style={styles.caption} pointerEvents="none">
        <Text style={styles.name} numberOfLines={1}>{cam.name}</Text>
        <Text style={styles.meta} numberOfLines={1}>{status === 'error' ? 'Not reachable' : event ? `${cap(event.type)} · ${fmtClock(event.start)}` : `Camera ${index + 1}`}</Text>
      </View>
    </Pressable>
  );
}

function EventRow({ e, onPress }: { e: CamEvent; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={({ focused }: { focused?: boolean }) => [styles.evRow, focused && { borderColor: C.accent }]}>
      <View style={[styles.evIcon, { backgroundColor: `${eventColor(e.type)}22` }]}><Dot color={eventColor(e.type)} size={10} /></View>
      <View style={{ flex: 1, marginLeft: 10 }}>
        <Text style={{ color: C.text, fontSize: 13 * S, fontWeight: '600' }} numberOfLines={1}>{cap(e.type)}</Text>
        <Text style={{ color: C.muted, fontSize: 11 * S }} numberOfLines={1}>{e.cameraName} · {fmtClock(e.start)}</Text>
      </View>
    </Pressable>
  );
}

export default function Grid() {
  const { cameras, go, tab, backend, recentEvents, wide, settings, setSecurityMode, requirePin } = useApp();
  const mode = settings.securityMode ?? 'home';
  const [modeMsg, setModeMsg] = useState('');
  const [switching, setSwitching] = useState(false);
  const toggleMode = async () => {
    // Disarming needs the PIN, so an intruder (or a child) can't switch the alarm off.
    if (mode === 'away' && !(await requirePin('Switching to Home turns off Away alarms'))) return;
    setSwitching(true);
    try { setModeMsg(await setSecurityMode(mode === 'home' ? 'away' : 'home')); } finally { setSwitching(false); }
  };
  // Daily summary: people seen today, busiest hour, last person per camera (from the cameras' SD cards).
  const [summary, setSummary] = useState('');
  useEffect(() => {
    if (backend.mode !== 'direct' || !cameras.length) return undefined;
    let alive = true;
    const run = () => backend.listEvents(undefined, 1).then((list) => {
      if (!alive) return;
      const today = new Date().toDateString();
      const people = list.filter((e) => e.type === 'person' && new Date(e.start).toDateString() === today);
      if (!people.length) { setSummary('Today: no people seen yet'); return; }
      const hours = new Array(24).fill(0);
      people.forEach((e) => { hours[new Date(e.start).getHours()] += 1; });
      const busy = hours.indexOf(Math.max(...hours));
      const h12 = (h: number) => `${((h + 11) % 12) + 1}${h < 12 ? 'am' : 'pm'}`;
      const last = people[0];
      setSummary(`Today: ${people.length} people seen · busiest ${h12(busy)}–${h12((busy + 1) % 24)} · last at ${last.cameraName} ${fmtClock(last.start)}`);
    }).catch(() => {});
    run();
    const t = setInterval(run, 5 * 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [backend, cameras.length]);

  useEffect(() => {
    if (!modeMsg) return undefined;
    const t = setTimeout(() => setModeMsg(''), 9000);
    return () => clearTimeout(t);
  }, [modeMsg]);
  const { width, height } = useWindowDimensions();
  const [layout, setLayout] = useState<Layout>('auto');
  const [page, setPage] = useState(0);
  const [statuses, setStatuses] = useState<Record<string, PlayerStatus>>({});
  const [now, setNow] = useState(() => new Date());

  useEffect(() => { load<Layout>('gridLayout', 'auto').then(setLayout); }, []);
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  const pickLayout = (l: Layout) => { setLayout(l); setPage(0); save('gridLayout', l); };
  const onStatus = useCallback((id: string, s: PlayerStatus) => setStatuses((m) => (m[id] === s ? m : { ...m, [id]: s })), []);

  const n = cameras.length;
  const perPage = layout === 'auto' ? Math.max(1, Math.min(n, 16)) : Number(layout);
  const pages = Math.max(1, Math.ceil(n / perPage));
  const pageNo = Math.min(page, pages - 1);
  const shown = cameras.slice(pageNo * perPage, pageNo * perPage + perPage);
  const count = layout === 'auto' ? shown.length : perPage;
  const portrait = height > width;
  // Phones in portrait get one column of 16:9 tiles that scrolls (see below).
  const cols = count <= 1 || (portrait && !wide) ? 1 : Math.ceil(Math.sqrt(count));
  const rows = Math.max(1, Math.ceil(count / cols));

  const latestByCam = useMemo(() => {
    const m = new Map<string, CamEvent>();
    const cutoff = now.getTime() - RECENT_MS;
    for (const e of recentEvents) if (new Date(e.start).getTime() > cutoff && !m.has(e.cameraId)) m.set(e.cameraId, e);
    return m;
  }, [recentEvents, now]);

  const online = cameras.filter((c) => statuses[c.id] === 'playing').length;
  const today = new Date().toDateString();
  const eventsToday = recentEvents.filter((e) => new Date(e.start).toDateString() === today).length;
  const recording = cameras.filter((c) => c.record && c.record !== 'off' && backend.caps.serverRecording).length;
  const sidePanel = wide && width >= 1100 && n > 0;
  const subtitle = `${online === n ? `All ${n} cameras online` : `${online} of ${n} online`} · ${now.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;

  return (
    <View style={{ flex: 1 }}>
      <Header title="Home" subtitle={n ? subtitle : undefined}>
        {n > 1 && width >= 600 ? <Segmented value={layout} options={LAYOUTS} onChange={pickLayout} style={{ marginRight: 10 }} /> : null}
        {wide ? (
          <View style={{ marginRight: 10 }}>
            {backend.mode === 'server'
              ? <StatusPill label="Server connected" tone="ok" />
              : <Btn small kind={mode === 'away' ? 'danger' : 'normal'} icon={mode === 'away' ? '🔒' : '🏠'}
                  label={switching ? 'Switching…' : mode === 'away' ? 'Away mode' : 'Home mode'} onPress={toggleMode} disabled={switching} />}
          </View>
        ) : null}
        <IconBtn kind="ghost" icon="+" label="Add camera" onPress={() => go({ name: 'edit' })} />
      </Header>
      {summary && !modeMsg ? <Text style={{ color: C.muted, paddingHorizontal: 24, paddingTop: 8, fontSize: 14 * S }} numberOfLines={1}>{mode === 'away' ? '🔒 Away · ' : '🏠 Home · '}{summary}</Text> : null}
      {modeMsg ? <Text style={{ color: mode === 'away' ? '#FCA5A5' : '#86EFAC', paddingHorizontal: 24, paddingTop: 8, fontSize: 14 * S }}>{modeMsg}</Text> : null}

      {n === 0 ? (
        <Empty
          icon="▣"
          title="No cameras yet"
          text={backend.mode === 'server'
            ? 'Add cameras once here. Every phone, TV and browser connected to your HomeCam server sees them.'
            : 'Add your cameras or NVR channels. The app connects to them directly; no server needed.'}
          action={<Btn kind="primary" icon="+" label="Add a camera" hasTVPreferredFocus onPress={() => go({ name: 'edit' })} />}
        />
      ) : (
        <View style={{ flex: 1, flexDirection: 'row' }}>
          <View style={{ flex: 1 }}>
            {portrait && !wide && count > 1 ? (
              // Phones in portrait: scroll a column of 16:9 tiles instead of squeezing them.
              <ScrollView contentContainerStyle={{ padding: 10, flexDirection: 'row', flexWrap: 'wrap' }}>
                {shown.map((cam, i) => (
                  <View key={cam.id} style={{ width: `${100 / cols}%`, aspectRatio: 16 / 9, padding: 4 }}>
                    <Tile cam={cam} index={pageNo * perPage + i} first={i === 0} event={latestByCam.get(cam.id)} onStatus={onStatus}
                      onOpen={() => go({ name: 'live', cameraId: cam.id })} />
                  </View>
                ))}
              </ScrollView>
            ) : (
              <View style={styles.grid}>
                {Array.from({ length: rows }, (_, r) => (
                  <View key={r} style={styles.row}>
                    {Array.from({ length: cols }, (__, c) => {
                      const i = r * cols + c;
                      const cam = shown[i];
                      return (
                        <View key={c} style={styles.cell}>
                          {cam ? (
                            <Tile cam={cam} index={pageNo * perPage + i} first={i === 0} event={latestByCam.get(cam.id)} onStatus={onStatus}
                              onOpen={() => go({ name: 'live', cameraId: cam.id })} />
                          ) : <View style={[styles.tile, styles.emptyCell]} />}
                        </View>
                      );
                    })}
                  </View>
                ))}
              </View>
            )}
            {pages > 1 ? (
              <View style={styles.pager}>
                <IconBtn icon="‹" label="Previous page" size={36} onPress={() => setPage((pageNo - 1 + pages) % pages)} />
                {Array.from({ length: pages }, (_, p) => (
                  <Pressable key={p} onPress={() => setPage(p)} accessibilityLabel={`Page ${p + 1}`} style={{ padding: 6 }}>
                    <Dot color={p === pageNo ? C.accent : C.lineHi} size={9} />
                  </Pressable>
                ))}
                <IconBtn icon="›" label="Next page" size={36} onPress={() => setPage((pageNo + 1) % pages)} />
              </View>
            ) : null}
          </View>

          {sidePanel ? (
            <View style={styles.side}>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <StatTile label="Events today" value={eventsToday} />
                <StatTile label={backend.caps.serverRecording ? 'Recording' : 'Online'} value={backend.caps.serverRecording ? recording : online} sub={`/ ${n}`} />
              </View>
              <Card title="Recent events" style={{ flex: 1, marginTop: 10, paddingBottom: 8 }}
                right={<Btn small kind="ghost" label="See all" onPress={() => tab('events')} textStyle={{ color: C.accent }} />}>
                {recentEvents.length === 0 ? (
                  <Text style={{ color: C.muted, fontSize: 13 * S }}>
                    {backend.mode === 'direct' ? 'Alerts appear here while the app is open.' : 'No events yet.'}
                  </Text>
                ) : (
                  <ScrollView>
                    {recentEvents.slice(0, 20).map((e) => (
                      <EventRow key={e.id} e={e} onPress={() => go({ name: 'playback', cameraId: e.cameraId, at: e.start, clip: e.clip || undefined, recordingAt: e.recordingAt })} />
                    ))}
                  </ScrollView>
                )}
              </Card>
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flex: 1, padding: isTV ? 20 : 8 },
  row: { flex: 1, flexDirection: 'row' },
  cell: { flex: 1, padding: 4 },
  tile: { flex: 1, backgroundColor: '#0E141C', borderRadius: 12, overflow: 'hidden', borderWidth: 2, borderColor: C.line },
  tileFocus: { borderColor: C.accent },
  emptyCell: { backgroundColor: 'transparent', borderStyle: 'dashed', borderColor: C.line },
  placeholder: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 30, alignItems: 'center', justifyContent: 'center' },
  topRow: { position: 'absolute', top: 8, left: 8, right: 8, flexDirection: 'row', alignItems: 'center' },
  caption: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 14, paddingBottom: 10 },
  name: { color: '#fff', fontSize: 16 * S, fontWeight: '800', textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 4 },
  meta: { color: '#D5DEE8', fontSize: 12 * S, marginTop: 2, textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 4 },
  pager: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingBottom: 8, gap: 4 },
  side: { width: 300 * S, paddingVertical: 12, paddingRight: isTV ? 48 : 16, paddingLeft: 4 },
  evRow: { flexDirection: 'row', alignItems: 'center', padding: 8, borderRadius: 10, backgroundColor: C.panel, marginBottom: 6, borderWidth: 2, borderColor: 'transparent' },
  evIcon: { width: 34 * S, height: 34 * S, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
});
