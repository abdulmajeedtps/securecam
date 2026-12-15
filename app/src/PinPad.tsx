// 4-digit PIN entry that works with a TV remote (focusable number buttons) and touch.
import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Btn, C, S } from './ui';

export default function PinPad({ pin, reason, onDone }: { pin: string; reason: string; onDone: (ok: boolean) => void }) {
  const [entry, setEntry] = useState('');
  const [msg, setMsg] = useState('');
  const [wrong, setWrong] = useState(0);
  const [lockedUntil, setLockedUntil] = useState(0);
  const [now, setNow] = useState(Date.now());
  const locked = lockedUntil > now;

  useEffect(() => {
    if (!locked) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [locked]);

  const press = (d: string) => {
    if (locked) return;
    const next = (entry + d).slice(0, 4);
    setEntry(next);
    setMsg('');
    if (next.length === 4) {
      if (next === pin) { onDone(true); return; }
      const n = wrong + 1;
      setWrong(n);
      setEntry('');
      if (n >= 5) {
        setLockedUntil(Date.now() + 60_000);
        setNow(Date.now());
        setWrong(0);
        setMsg('Too many wrong tries. Wait 1 minute.');
      } else setMsg('Wrong PIN');
    }
  };

  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', '✕'];
  return (
    <View style={st.backdrop}>
      <View style={st.box}>
        <Text style={st.title}>Enter PIN</Text>
        <Text style={st.reason}>{reason}</Text>
        <View style={st.dots}>
          {[0, 1, 2, 3].map((i) => <View key={i} style={[st.dot, i < entry.length && { backgroundColor: C.accent }]} />)}
        </View>
        <Text style={st.msg}>{locked ? `Locked · ${Math.ceil((lockedUntil - now) / 1000)} s` : msg}</Text>
        <View style={st.grid}>
          {keys.map((k, i) => (
            <Btn key={k} label={k} hasTVPreferredFocus={i === 0} style={st.key}
              onPress={() => (k === '✕' ? onDone(false) : k === '⌫' ? setEntry(entry.slice(0, -1)) : press(k))} />
          ))}
        </View>
      </View>
    </View>
  );
}

const st = StyleSheet.create({
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.75)', alignItems: 'center', justifyContent: 'center' },
  box: { backgroundColor: C.card, borderRadius: 18, padding: 24, alignItems: 'center', borderWidth: 1, borderColor: C.line },
  title: { color: C.text, fontSize: 22 * S, fontWeight: '800' },
  reason: { color: C.muted, fontSize: 14 * S, marginTop: 4, maxWidth: 340, textAlign: 'center' },
  dots: { flexDirection: 'row', marginTop: 16 },
  dot: { width: 16, height: 16, borderRadius: 8, marginHorizontal: 8, borderWidth: 2, borderColor: C.accent },
  msg: { color: '#FCA5A5', minHeight: 22, marginTop: 8, fontSize: 14 * S },
  grid: { flexDirection: 'row', flexWrap: 'wrap', width: 3 * 92, marginTop: 4 },
  key: { width: 84, margin: 4, justifyContent: 'center' },
});
