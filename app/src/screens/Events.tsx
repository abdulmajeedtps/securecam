// Event list: motion, person, vehicle, line crossing, doorbell... grouped by day, filtered by camera
// and type. Tap one to watch what happened.
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, SectionList, StyleSheet, Text, View } from 'react-native';
import { useApp } from '../context';
import { Btn, C, Dot, Empty, Header, Note, PAD_X, S, cap, eventColor, fmtClock, fmtDay } from '../ui';
import { DEFAULT_WATCH, inWatchHours, type CamEvent } from '../types';

function Row({ e, onOpen, wide }: { e: CamEvent; onOpen: () => void; wide: boolean }) {
  const [focused, setFocused] = useState(false);
  const color = eventColor(e.type);
  return (
    <Pressable onPress={onOpen} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={[st.row, focused && { borderColor: C.accent }]} accessibilityLabel={`${e.type} on ${e.cameraName}, play`}>
      {e.snapshot ? (
        <Image source={{ uri: e.snapshot }} style={st.thumb} resizeMode="cover" />
      ) : (
        <View style={[st.thumb, st.noThumb, { backgroundColor: `${color}1A` }]}>
          <Dot color={color} size={14} />
        </View>
      )}
      <View style={{ flex: 1, marginLeft: 14 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Dot color={color} />
          <Text style={st.type}>{cap(e.type)}</Text>
          <Text style={st.time}>{fmtClock(e.start)}</Text>
        </View>
        <Text style={st.meta}>{e.cameraName}</Text>
        <Text style={[st.meta, { color: e.clip ? '#86EFAC' : C.muted }]}>
          {e.clip ? '▶ Clip saved on server' : e.recordingAt ? '▶ In 24/7 recording' : '▶ Play from camera storage'}
        </Text>
      </View>
      {wide ? <Text style={{ color: C.faint, fontSize: 22 * S, marginLeft: 8 }}>›</Text> : null}
    </Pressable>
  );
}

const hh = (h: number) => `${((h + 11) % 12) + 1}${h < 12 ? 'am' : 'pm'}`;

export default function Events({ cameraId, since }: { cameraId?: string; since?: string }) {
  const { backend, cameras, back, go, recentEvents, showNav, wide, settings } = useApp();
  const [filter, setFilter] = useState<string | undefined>(cameraId);
  // People first: the quickest way to find who came to the gate, roof or tower.
  const [type, setType] = useState<string | undefined>('person');
  const [days, setDays] = useState(() => (since ? Math.min(7, Math.max(1, Math.ceil((Date.now() - Date.parse(since)) / 86_400_000))) : 1));
  const [onlySince, setOnlySince] = useState(since);
  const [nightOnly, setNightOnly] = useState(false);
  const watch = settings.watch ?? DEFAULT_WATCH;
  const [list, setList] = useState<CamEvent[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setList(null);
    backend.listEvents(filter, days).then(setList).catch((e) => { setError(e.message); setList([]); });
  }, [backend, filter, days, recentEvents.length]);

  const inScope = (e: CamEvent) => (!nightOnly || inWatchHours(e.start, watch)) && (!onlySince || e.start > onlySince);

  const types = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of (list || []).filter(inScope)) m.set(e.type, (m.get(e.type) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [list, nightOnly, onlySince, watch.from, watch.to]);

  const sections = useMemo(() => {
    const out: { title: string; data: CamEvent[] }[] = [];
    for (const e of (list || []).filter((x) => (!type || x.type === type) && inScope(x))) {
      const title = fmtDay(new Date(e.start));
      if (out[out.length - 1]?.title !== title) out.push({ title, data: [] });
      out[out.length - 1].data.push(e);
    }
    return out;
  }, [list, type, nightOnly, onlySince, watch.from, watch.to]);

  const open = (e: CamEvent) => go({ name: 'playback', cameraId: e.cameraId, at: e.start, clip: e.clip || undefined, recordingAt: e.recordingAt });
  const total = list?.length ?? 0;

  return (
    <View style={{ flex: 1 }}>
      <Header title="Events" subtitle={list ? `${total} event${total === 1 ? '' : 's'}${filter ? ` · ${cameras.find((c) => c.id === filter)?.name ?? ''}` : ''}` : undefined}
        onBack={showNav ? undefined : back} />
      <View style={{ paddingHorizontal: PAD_X, paddingTop: 12 }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <Btn small pill label="All cameras" active={!filter} onPress={() => setFilter(undefined)} style={st.chip} />
          {cameras.map((c) => <Btn key={c.id} small pill label={c.name} active={filter === c.id} onPress={() => setFilter(c.id)} style={st.chip} />)}
        </ScrollView>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 8 }}>
          {onlySince ? <Btn small pill active label={`Since ${fmtClock(onlySince)} ✕`} onPress={() => setOnlySince(undefined)} style={st.chip} /> : null}
          <Btn small pill icon="👤" label="People only" active={type === 'person'} onPress={() => setType(type === 'person' ? undefined : 'person')} style={st.chip} />
          <Btn small pill icon="☾" label={`Night ${hh(watch.from)}–${hh(watch.to)}`} active={nightOnly} onPress={() => setNightOnly((v) => !v)} style={st.chip} />
          {[1, 3, 7].map((d) => <Btn key={d} small pill label={d === 1 ? 'Last 24 h' : `Last ${d} days`} active={days === d} onPress={() => setDays(d)} style={st.chip} />)}
        </ScrollView>
        {types.length > 1 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 8 }}>
            <Btn small pill label={`All types ${total}`} active={!type} onPress={() => setType(undefined)} style={st.chip} />
            {types.map(([t, n]) => (
              <Btn key={t} small pill label={`${cap(t)} ${n}`} active={type === t} onPress={() => setType(type === t ? undefined : t)} style={st.chip} />
            ))}
          </ScrollView>
        ) : null}
        {backend.mode === 'direct' ? (
          <Note>Everything the cameras detect is listed here, including what happened while the TV was off. Pop-ups and phone alerts (Settings) are only for door and intrusion zones, Away mode, loitering and camera problems.</Note>
        ) : null}
        {error ? <Note tone="danger">{error}</Note> : null}
      </View>
      {list === null ? <ActivityIndicator color={C.accent} style={{ marginTop: 30 }} /> : sections.length === 0 ? (
        <Empty icon="◉" title={type || nightOnly ? 'Nothing matches these filters' : 'No events yet'}
          text={type || nightOnly ? 'Try another camera, a longer period, or turn off People only / Night.' : 'Motion, people, vehicles, doorbell presses and other alerts from your cameras show up here.'} />
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={(e) => e.id}
          stickySectionHeadersEnabled
          contentContainerStyle={{ paddingHorizontal: PAD_X, paddingBottom: 30 }}
          renderSectionHeader={({ section }) => (
            <View style={st.section}>
              <Text style={st.sectionText}>{section.title}</Text>
              <Text style={[st.sectionText, { color: C.faint, marginLeft: 8 }]}>{section.data.length}</Text>
            </View>
          )}
          renderItem={({ item }) => <Row e={item} wide={wide} onOpen={() => open(item)} />}
        />
      )}
    </View>
  );
}

const st = StyleSheet.create({
  chip: { marginRight: 6, marginBottom: 4 },
  section: { flexDirection: 'row', alignItems: 'center', backgroundColor: C.bg, paddingTop: 16, paddingBottom: 6 },
  sectionText: { color: C.muted, fontSize: 12 * S, fontWeight: '800', letterSpacing: 0.8, textTransform: 'uppercase' },
  row: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: C.card, borderRadius: 14, padding: 10, marginTop: 8,
    borderWidth: 2, borderColor: C.line,
  },
  thumb: { width: 128 * S, height: 72 * S, borderRadius: 8, backgroundColor: '#000' },
  noThumb: { alignItems: 'center', justifyContent: 'center' },
  type: { color: C.text, fontSize: 16 * S, fontWeight: '700', marginLeft: 8 },
  time: { color: C.muted, fontSize: 13 * S, marginLeft: 'auto', fontWeight: '600' },
  meta: { color: C.muted, fontSize: 13 * S, marginTop: 3 },
});
