// Full-screen zone tracing with a TV remote: arrows move a crosshair, OK drops a corner,
// OK on the first corner (or a long OK press) closes the shape, Back undoes the last corner.
// Any shape works: follow a wall top, a ledge, the space over a gate.
import React, { useEffect, useRef, useState } from 'react';
import { BackHandler, DeviceEventEmitter, Pressable, StyleSheet, Text, View, useTVEventHandler } from 'react-native';
import Player from '../player/Player';
import type { Source } from '../types';

export const MAX = 8191;
const MAX_CORNERS = 20;
const CLOSE_DIST = 420;

type P = { x: number; y: number };

/** Straight lines between points, drawn with rotated Views (no SVG needed). */
export function Outline({ pts, size, color, closed = true, width = 4, opacity = 1 }: {
  pts: number[][]; size: { w: number; h: number }; color: string; closed?: boolean; width?: number; opacity?: number;
}) {
  const px = (p: number[]): P => ({ x: (p[0] / MAX) * size.w, y: (p[1] / MAX) * size.h });
  const n = closed ? pts.length : pts.length - 1;
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = px(pts[i]);
    const b = px(pts[(i + 1) % pts.length]);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    out.push(
      <View key={i} pointerEvents="none" style={{
        position: 'absolute', height: width, borderRadius: width / 2, backgroundColor: color, opacity, width: len,
        left: (a.x + b.x) / 2 - len / 2, top: (a.y + b.y) / 2 - width / 2,
        transform: [{ rotate: `${Math.atan2(b.y - a.y, b.x - a.x)}rad` }],
      }} />,
    );
  }
  return <>{out}</>;
}

export default function ZoneTracer({ source, others, color, onDone }: {
  source: Source | null;
  others: { pts: number[][]; color: string }[];
  color: string;
  onDone: (pts: number[][] | null) => void;
}) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [pts, setPts] = useState<number[][]>([]);
  const [cursor, setCursor] = useState<number[]>([MAX / 2, MAX / 2]);
  const speed = useRef({ at: 0, v: 180 });
  const ptsRef = useRef(pts);
  ptsRef.current = pts;

  // Remote arrows arrive as hardware key events. Listen on both channels React Native TV
  // offers (some builds only deliver one); identical events within a few ms are ignored.
  const last = useRef({ type: '', at: 0 });
  const onKey = useRef<(evt: { eventType?: string; eventKeyAction?: number | string }) => void>(() => {});
  onKey.current = (evt) => {
    const type = String(evt.eventType ?? '');
    const now = Date.now();
    if (Number(evt.eventKeyAction) === 1) return; // 1 = key released
    if (last.current.type === type && now - last.current.at < 15) return;
    last.current = { type, at: now };
    if (type === 'longSelect') { if (ptsRef.current.length >= 3) onDone(ptsRef.current); return; }
    const dir = ({ left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] } as Record<string, number[]>)[type];
    if (!dir) return;
    const s = speed.current;
    s.v = now - s.at < 220 ? Math.min(s.v * 1.35, 900) : 180; // hold an arrow to go faster
    s.at = now;
    setCursor((c) => [Math.max(0, Math.min(MAX, c[0] + dir[0] * s.v)), Math.max(0, Math.min(MAX, c[1] + dir[1] * s.v))]);
  };
  useTVEventHandler((evt) => onKey.current(evt));
  const center = useRef<React.ComponentRef<typeof View> | null>(null);
  const focusMove = (d: 'up' | 'down' | 'left' | 'right') => {
    // Skip if the key event already moved the cross for this press.
    if (Date.now() - speed.current.at > 150) onKey.current({ eventType: d, eventKeyAction: 0 });
    setTimeout(() => (center.current as unknown as { requestTVFocus?: () => void } | null)?.requestTVFocus?.(), 0);
  };
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('onHWKeyEvent', (evt) => onKey.current(evt));
    return () => sub.remove();
  }, []);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (ptsRef.current.length) setPts((p) => p.slice(0, -1));
      else onDone(null);
      return true;
    });
    return () => sub.remove();
  }, [onDone]);

  const nearFirst = pts.length >= 3 && Math.hypot(cursor[0] - pts[0][0], cursor[1] - pts[0][1]) < CLOSE_DIST;
  const press = () => {
    if (nearFirst) return onDone(pts);
    const next = [...pts, [Math.round(cursor[0]), Math.round(cursor[1])]];
    if (next.length >= MAX_CORNERS) return onDone(next);
    setPts(next);
  };

  const cx = (cursor[0] / MAX) * size.w;
  const cy = (cursor[1] / MAX) * size.h;
  const hint = pts.length === 0
    ? 'Move the cross with the arrows to the first corner of the zone, then press OK'
    : nearFirst
      ? 'Press OK to close the zone'
      : pts.length < 3
        ? `Corner ${pts.length} placed. Move to the next corner and press OK · Back undoes`
        : `${pts.length} corners. Go back to corner 1 and press OK to close (or hold OK) · Back undoes`;

  return (
    <View style={st.root} onLayout={(e) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
      {source ? <Player source={source} muted style={StyleSheet.absoluteFill} showStatus={false} /> : null}
      {others.map((o, i) => <Outline key={i} pts={o.pts} size={size} color={o.color} opacity={0.45} />)}
      {pts.length ? <Outline pts={[...pts, cursor]} size={size} color={color} closed={false} width={5} /> : null}
      {pts.length >= 2 ? <Outline pts={[cursor, pts[0]]} size={size} color={color} closed={false} width={2} opacity={0.5} /> : null}
      {pts.map((p, i) => (
        <View key={i} pointerEvents="none" style={[st.dot, {
          left: (p[0] / MAX) * size.w - 14, top: (p[1] / MAX) * size.h - 14,
          backgroundColor: i === 0 && nearFirst ? '#fff' : color, transform: [{ scale: i === 0 && nearFirst ? 1.5 : 1 }],
        }]}>
          <Text style={st.dotText}>{i + 1}</Text>
        </View>
      ))}
      <View pointerEvents="none" style={[st.crossH, { top: cy - 1, left: cx - 40 }]} />
      <View pointerEvents="none" style={[st.crossV, { left: cx - 1, top: cy - 40 }]} />
      <View pointerEvents="none" style={[st.ring, { left: cx - 18, top: cy - 18, borderColor: color }]} />
      <View pointerEvents="none" style={st.hintBar}>
        <Text style={st.hint}>{hint}</Text>
      </View>
      {/* Remote input. A small invisible button in the middle takes OK; four invisible neighbours
          catch arrow presses through focus movement (works even where key events don't reach JS)
          and hand focus straight back. */}
      <Pressable ref={center} style={[st.focusDot, { left: size.w / 2 - 30, top: size.h / 2 - 30 }]} onPress={press}
        hasTVPreferredFocus accessibilityLabel="Place corner" />
      {(['up', 'down', 'left', 'right'] as const).map((d) => (
        <Pressable key={d} accessibilityLabel={`Move ${d}`} onFocus={() => focusMove(d)} style={[st.focusDot, {
          left: size.w / 2 - 30 + (d === 'left' ? -220 : d === 'right' ? 220 : 0),
          top: size.h / 2 - 30 + (d === 'up' ? -220 : d === 'down' ? 220 : 0),
        }]} />
      ))}
    </View>
  );
}

const st = StyleSheet.create({
  root: { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, backgroundColor: '#000' },
  focusDot: { position: 'absolute', width: 60, height: 60, backgroundColor: 'transparent' },
  dot: { position: 'absolute', width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: '#111' },
  dotText: { color: '#111', fontWeight: '900', fontSize: 12 },
  crossH: { position: 'absolute', width: 80, height: 2, backgroundColor: '#fff' },
  crossV: { position: 'absolute', width: 2, height: 80, backgroundColor: '#fff' },
  ring: { position: 'absolute', width: 36, height: 36, borderRadius: 18, borderWidth: 3 },
  hintBar: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingVertical: 18, paddingHorizontal: 32, backgroundColor: 'rgba(0,0,0,0.7)' },
  hint: { color: '#fff', fontSize: 22, fontWeight: '700', textAlign: 'center' },
});
