// Playback from the camera's SD card / NVR disk (Dahua, Hikvision), the server's 24/7 recording,
// or an event clip. Video is streamed, never downloaded to the device.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useApp } from '../context';
import Player from '../player/Player';
import { Badge, Btn, C, Card, Dot, IconBtn, Note, PAD_X, S, cap, eventColor, fmtClock, fmtTime, isTV, styles as ui } from '../ui';
import type { CamEvent, Recording, Source } from '../types';

import { localDate } from '../../../core/time.js';

const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00`);
  x.setDate(x.getDate() + n);
  return localDate(x) as string;
};

type Props = { cameraId?: string; at?: string; clip?: string; recordingAt?: { url: string; offset: number } | null };

export default function Playback({ cameraId, at, clip, recordingAt }: Props) {
  const { backend, cameras, back, showNav, wide } = useApp();
  const playable = cameras.filter((c) => c.playback !== 'none' || (backend.caps.serverRecording && c.record === 'continuous'));
  const [camId, setCamId] = useState(cameraId || playable[0]?.id || cameras[0]?.id);
  const cam = cameras.find((c) => c.id === camId);
  const [date, setDate] = useState<string>(localDate(at ? new Date(at) : new Date()));
  const [list, setList] = useState<Recording[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [source, setSource] = useState<Source | null>(
    clip ? { kind: 'file', uri: clip } : recordingAt ? { kind: 'file', uri: recordingAt.url, startAt: recordingAt.offset } : null,
  );
  const [current, setCurrent] = useState<{ rec: Recording; at: Date; startedAt: number } | null>(null);
  const [info, setInfo] = useState('');
  const [msg, setMsg] = useState('');
  const autoPlayed = useRef(Boolean(clip || recordingAt));
  const { width } = useWindowDimensions();
  const [dayEvents, setDayEvents] = useState<CamEvent[]>([]);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!current) return undefined;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [current]);

  useEffect(() => {
    if (!cam) return;
    let live = true;
    backend.listEvents(cam.id)
      .then((l) => live && setDayEvents(l.filter((e) => localDate(new Date(e.start)) === date)))
      .catch(() => live && setDayEvents([]));
    return () => { live = false; };
  }, [backend, cam, date]);

  useEffect(() => {
    if (!cam) return;
    let live = true;
    setLoading(true);
    setList([]);
    setErrors([]);
    backend.recordings(cam, date).then((r) => {
      if (!live) return;
      setList(r.list);
      setErrors(r.errors);
    }).catch((e) => live && setErrors([e.message])).finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [backend, cam, date]);

  const play = useCallback(async (rec: Recording, when: Date) => {
    if (!cam) return;
    setMsg('');
    setInfo('');
    try {
      const t = new Date(Math.max(new Date(rec.start).getTime(), Math.min(when.getTime(), new Date(rec.end).getTime() - 5000)));
      setSource(await backend.playbackSource(cam, rec, t));
      setCurrent({ rec, at: t, startedAt: Date.now() });
    } catch (e) {
      setMsg((e as Error).message);
    }
  }, [backend, cam]);

  // Opened from an event: jump to 10 s before it.
  useEffect(() => {
    if (autoPlayed.current || !at || !list.length) return;
    const t = new Date(new Date(at).getTime() - 10000);
    const rec = list.find((r) => new Date(r.start) <= t && t <= new Date(r.end)) || list.find((r) => new Date(r.end) >= t);
    if (rec) {
      autoPlayed.current = true;
      play(rec, t);
    }
  }, [at, list, play]);

  const position = () => (current ? new Date(current.at.getTime() + (Date.now() - current.startedAt)) : null);
  const jump = (seconds: number) => {
    const pos = position();
    if (!pos || !current) return;
    const target = new Date(pos.getTime() + seconds * 1000);
    const rec = list.find((r) => new Date(r.start) <= target && target <= new Date(r.end) && r.source === current.rec.source) || current.rec;
    play(rec, target);
  };

  const dayStart = useMemo(() => {
    const [y, m, d] = date.split('-').map(Number);
    return new Date(y, m - 1, d, 0, 0, 0).getTime();
  }, [date]);
  const HOUR = 3600000;
  /** Recordings cut into the 24 hour cells of the timeline, as fractions of each hour. */
  const hourCells = useMemo(() => Array.from({ length: 24 }, (_, h) => {
    const a = dayStart + h * HOUR;
    const b = a + HOUR;
    const segs: { from: number; to: number; event: boolean }[] = [];
    for (const r of list) {
      const s0 = Math.max(a, new Date(r.start).getTime());
      const e0 = Math.min(b, new Date(r.end).getTime());
      if (e0 > s0) segs.push({ from: (s0 - a) / HOUR, to: (e0 - a) / HOUR, event: r.event });
    }
    const marks = dayEvents.map((e) => new Date(e.start).getTime()).filter((t) => t >= a && t < b).map((t) => (t - a) / HOUR);
    return { h, segs, marks, has: segs.length > 0 };
  }), [list, dayEvents, dayStart]);

  const playHour = (h: number) => {
    const t = new Date(dayStart + h * HOUR);
    const rec = list.find((r) => new Date(r.end) > t && new Date(r.start) <= new Date(t.getTime() + 3599000));
    if (rec) play(rec, new Date(Math.max(t.getTime(), new Date(rec.start).getTime())));
  };

  const openEvent = (e: CamEvent) => {
    if (e.clip) {
      setCurrent(null);
      setSource({ kind: 'file', uri: e.clip });
      return;
    }
    const t = new Date(new Date(e.start).getTime() - 10000);
    const rec = list.find((r) => new Date(r.start) <= t && t <= new Date(r.end)) || list.find((r) => new Date(r.end) >= t);
    if (rec) play(rec, t);
    else setMsg('No recording found around this event.');
  };

  const pos = position();
  const playhead = pos && pos.getTime() >= dayStart && pos.getTime() < dayStart + 24 * HOUR ? pos.getTime() - dayStart : null;
  const twoCol = wide && width >= 1000;
  const playerW = twoCol ? width - (isTV ? 96 : 32) - 340 * S - (showNav ? 80 * S : 0) : width - (isTV ? 96 : 32) - (showNav && wide ? 80 * S : 0);
  const playerH = Math.max(180, Math.min(isTV ? 560 : 480, (playerW * 9) / 16));
  const isToday = date >= localDate(new Date());

  const eventsPanel = (
    <Card title={`Events on this day (${dayEvents.length})`} style={twoCol ? { marginTop: 0 } : undefined}>
      {dayEvents.length === 0 ? <Text style={{ color: C.muted, fontSize: 13 * S }}>No events for this camera on this day.</Text> : null}
      {dayEvents.slice(0, 60).map((e) => (
        <Pressable key={e.id} onPress={() => openEvent(e)} style={({ focused }: { focused?: boolean }) => [st.ev, focused && { borderColor: C.accent }]}>
          <Dot color={eventColor(e.type)} />
          <Text style={{ color: C.text, fontSize: 13 * S, fontWeight: '600', marginLeft: 8, flex: 1 }} numberOfLines={1}>{cap(e.type)}</Text>
          <Text style={{ color: C.muted, fontSize: 12 * S }}>{fmtClock(e.start)}</Text>
        </Pressable>
      ))}
    </Card>
  );

  return (
    <View style={{ flex: 1 }}>
      <View style={st.header}>
        {!showNav ? <IconBtn icon="‹" label="Back" onPress={back} size={40} style={{ marginRight: 12 }} textStyle={{ fontSize: 22 }} /> : null}
        <Text style={ui.title}>Playback</Text>
        <View style={[ui.rowNoWrap, st.date]}>
          <IconBtn kind="ghost" size={36} icon="‹" label="Previous day" onPress={() => setDate(addDays(date, -1))} />
          <Text style={st.dateText}>{new Date(`${date}T12:00:00`).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</Text>
          <IconBtn kind="ghost" size={36} icon="›" label="Next day" onPress={() => setDate(addDays(date, 1))} disabled={isToday} />
          {!isToday ? <Btn small kind="ghost" label="Today" onPress={() => setDate(localDate(new Date()))} textStyle={{ color: C.accent }} /> : null}
        </View>
      </View>

      <ScrollView contentContainerStyle={{ paddingHorizontal: PAD_X, paddingBottom: 32 }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 12 }}>
          {cameras.map((c) => (
            <Btn key={c.id} small pill label={c.name} active={c.id === camId} onPress={() => setCamId(c.id)} style={st.chip} hasTVPreferredFocus={!source && c.id === camId} />
          ))}
        </ScrollView>

        <View style={{ flexDirection: twoCol ? 'row' : 'column', marginTop: 12, gap: 16 }}>
          <View style={{ flex: 1 }}>
            <View style={[st.player, { height: playerH }]}>
              {source ? (
                <Player source={source} muted={false} style={StyleSheet.absoluteFill} onInfo={setInfo} />
              ) : (
                <View style={st.idle}>
                  <Text style={{ color: C.faint, fontSize: 34 * S }}>↺</Text>
                  <Text style={{ color: C.muted, fontSize: 14 * S, marginTop: 8 }}>
                    {loading ? 'Looking for recordings…' : list.length ? 'Pick an hour on the timeline or an event' : 'No recordings on this day'}
                  </Text>
                </View>
              )}
              {source ? (
                <View style={st.overlay} pointerEvents="none">
                  <Badge tone="info" label={current ? (current.rec.source === 'device' ? 'PLAYBACK · CAMERA STORAGE' : 'PLAYBACK · SERVER') : clip ? 'EVENT CLIP' : 'RECORDING'} />
                  {pos ? <Badge label={fmtTime(pos.toISOString())} style={{ marginLeft: 'auto' }} /> : null}
                </View>
              ) : null}
            </View>

            {source ? (
              <View style={[ui.row, { marginTop: 10, gap: 8 }]}>
                {current ? (
                  <>
                    <Btn small label="−30 s" onPress={() => jump(-30)} />
                    <Btn small label="+30 s" onPress={() => jump(30)} />
                    <Btn small label="+5 min" onPress={() => jump(300)} />
                  </>
                ) : null}
                {info ? <Text style={st.meta}>{info}</Text> : null}
                <Btn small kind="ghost" icon="✕" label="Close" onPress={() => { setSource(null); setCurrent(null); }} style={{ marginLeft: 'auto' }} />
              </View>
            ) : null}
            {msg ? <Note tone="danger">{msg}</Note> : null}

            <Card style={{ marginTop: 14 }}>
              <View style={[ui.rowNoWrap, { marginBottom: 10, gap: 14 }]}>
                <Text style={ui.cardTitle}>Timeline</Text>
                <View style={ui.rowNoWrap}><View style={[st.key, { backgroundColor: '#1F6F99' }]} /><Text style={st.keyText}>Recording</Text></View>
                <View style={ui.rowNoWrap}><View style={[st.key, { backgroundColor: C.warn }]} /><Text style={st.keyText}>Event</Text></View>
                {loading ? <ActivityIndicator color={C.accent} style={{ marginLeft: 'auto' }} /> : null}
              </View>
              <View style={st.timeline}>
                {hourCells.map((cell) => (
                  <Pressable key={cell.h} disabled={!cell.has} onPress={() => playHour(cell.h)} accessibilityLabel={`Play from ${cell.h}:00`}
                    style={({ focused }: { focused?: boolean }) => [st.hour, focused && st.hourFocus]}>
                    {cell.segs.map((sg, i) => (
                      <View key={i} style={[st.seg, { left: `${sg.from * 100}%`, width: `${Math.max(2, (sg.to - sg.from) * 100)}%` }, sg.event && st.segEvent]} />
                    ))}
                    {cell.marks.map((m, i) => <View key={`m${i}`} style={[st.mark, { left: `${m * 100}%` }]} />)}
                    {playhead !== null && Math.floor(playhead / HOUR) === cell.h ? (
                      <View style={[st.playhead, { left: `${((playhead % HOUR) / HOUR) * 100}%` }]} />
                    ) : null}
                  </Pressable>
                ))}
              </View>
              <View style={[ui.rowNoWrap, { justifyContent: 'space-between', marginTop: 6 }]}>
                {['00:00', '04:00', '08:00', '12:00', '16:00', '20:00', '24:00'].map((l) => <Text key={l} style={st.keyText}>{l}</Text>)}
              </View>
              {errors.map((e) => <Note key={e} tone="warn">{e}</Note>)}
            </Card>

            {list.length ? (
              <Card title={`Recordings (${list.length})`}>
                {list.slice(0, 80).map((r, i) => (
                  <Pressable key={`${r.source}${r.start}${i}`} onPress={() => play(r, new Date(r.start))}
                    style={({ focused }: { focused?: boolean }) => [st.rec, current?.rec === r && { backgroundColor: C.accentSoft }, focused && { borderColor: C.accent }]}>
                    <Dot color={r.event ? C.warn : '#1F6F99'} />
                    <Text style={st.recTime}>{fmtTime(r.start)} – {fmtTime(r.end)}</Text>
                    <Text style={st.recMeta} numberOfLines={1}>{r.event ? r.events.join(', ') || 'event' : 'continuous'} · {r.source === 'device' ? 'camera storage' : 'server'}</Text>
                  </Pressable>
                ))}
              </Card>
            ) : null}
          </View>
          {twoCol ? <View style={{ width: 340 * S }}>{eventsPanel}</View> : eventsPanel}
        </View>
      </ScrollView>
    </View>
  );
}

const st = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', paddingHorizontal: PAD_X, paddingVertical: 12, minHeight: 68, borderBottomWidth: 1, borderBottomColor: C.line },
  date: { marginLeft: 'auto', backgroundColor: C.card, borderRadius: 10, borderWidth: 1, borderColor: C.line, padding: 3 },
  dateText: { color: C.text, fontSize: 14 * S, fontWeight: '600', marginHorizontal: 6 },
  chip: { marginRight: 6 },
  player: { borderRadius: 14, overflow: 'hidden', backgroundColor: '#05080C', borderWidth: 1, borderColor: C.line },
  idle: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  overlay: { position: 'absolute', top: 10, left: 10, right: 10, flexDirection: 'row' },
  meta: { color: C.muted, fontSize: 13 * S, marginLeft: 6 },
  key: { width: 10, height: 10, borderRadius: 2, marginRight: 5 },
  keyText: { color: C.muted, fontSize: 11 * S },
  timeline: { flexDirection: 'row', height: 44 * S, backgroundColor: C.bg, borderRadius: 8, overflow: 'hidden' },
  hour: { flex: 1, borderRightWidth: 1, borderRightColor: C.line, borderWidth: 2, borderColor: 'transparent' },
  hourFocus: { borderColor: C.accent, backgroundColor: C.accentSoft },
  seg: { position: 'absolute', top: '30%', bottom: '30%', backgroundColor: '#1F6F99' },
  segEvent: { backgroundColor: C.warn, top: '18%', bottom: '18%' },
  mark: { position: 'absolute', top: 2, width: 2, height: 8, backgroundColor: C.warn },
  playhead: { position: 'absolute', top: 0, bottom: 0, width: 2, backgroundColor: '#FFFFFF' },
  ev: { flexDirection: 'row', alignItems: 'center', padding: 10, borderRadius: 10, backgroundColor: C.panel, marginBottom: 6, borderWidth: 2, borderColor: 'transparent' },
  rec: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, paddingHorizontal: 10, borderRadius: 8, borderWidth: 2, borderColor: 'transparent' },
  recTime: { color: C.text, fontSize: 13 * S, fontWeight: '600', marginLeft: 10 },
  recMeta: { color: C.muted, fontSize: 12 * S, marginLeft: 12, flex: 1 },
});
