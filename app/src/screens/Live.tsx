// One camera full screen at full resolution (up to 4K), with audio, PTZ, talk-back and playback shortcuts.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAudioRecorder, RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync } from 'expo-audio';
import { useApp } from '../context';
import Player from '../player/Player';
import { Badge, Btn, C, IconBtn, S, Scrim, isTV, isWeb } from '../ui';
import type { PlayerStatus } from '../player/types';
import type { Direction, Source } from '../types';

const PAD: (Direction | null)[][] = [
  ['upleft', 'up', 'upright'],
  ['left', null, 'right'],
  ['downleft', 'down', 'downright'],
];
const ARROWS: Record<string, string> = { up: '▲', down: '▼', left: '◀', right: '▶', upleft: '◤', upright: '◥', downleft: '◣', downright: '◢' };

export default function Live({ cameraId }: { cameraId: string }) {
  const { backend, cameras, back, go } = useApp();
  const [id, setId] = useState(cameraId);
  const index = Math.max(0, cameras.findIndex((c) => c.id === id));
  const cam = cameras[index];
  const [source, setSource] = useState<Source | null>(null);
  const [info, setInfo] = useState('');
  const [muted, setMuted] = useState(true);
  const [ptzOpen, setPtzOpen] = useState(false);
  const [presets, setPresets] = useState<{ token: string; name: string }[]>([]);
  const [msg, setMsg] = useState('');
  const [talking, setTalking] = useState(false);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const [status, setStatus] = useState<PlayerStatus>('connecting');
  const [chrome, setChrome] = useState(true); // controls visible
  const [clock, setClock] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setClock(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  // Phones/browsers: controls fade out after a few seconds; tap the video to bring them back.
  useEffect(() => {
    if (isTV || !chrome || ptzOpen || talking) return undefined;
    const t = setTimeout(() => setChrome(false), 6000);
    return () => clearTimeout(t);
  }, [chrome, ptzOpen, talking, id]);

  useEffect(() => {
    if (!cam) return;
    setSource(null);
    setInfo('');
    setPresets([]);
    backend.liveSource(cam, true).then(setSource).catch((e) => setMsg(e.message));
  }, [backend, cam]);

  // Browsers without H.265 support (Firefox, some PCs) can't show many 4K main streams:
  // fall back to the substream instead of a black screen.
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    setFallback(false);
  }, [cam?.id]);
  useEffect(() => {
    if (!isWeb || !cam?.subPath || info || fallback || !source) return undefined;
    const t = setTimeout(() => {
      setFallback(true);
      backend.liveSource(cam, false).then(setSource).catch(() => {});
      setMsg("This browser can't play the camera's full-resolution stream (usually H.265). Showing the substream. Chrome or Edge on Windows/Mac and Safari can usually play it.");
    }, 10000);
    return () => clearTimeout(t);
  }, [backend, cam, info, fallback, source]);

  useEffect(() => {
    if (!msg) return undefined;
    const t = setTimeout(() => setMsg(''), msg.length > 60 ? 9000 : 4000);
    return () => clearTimeout(t);
  }, [msg]);

  // Direct mode streams the mic live (also on TVs with a built-in mic); server mode sends a recorded clip.
  const liveTalk = Boolean(backend.startTalk) && backend.caps.talk;
  const canTalk = liveTalk ? Boolean(cam && (cam.brand === 'dahua' || cam.twoWayAudio)) : !isTV && backend.caps.talk && cam?.twoWayAudio;
  const talkSession = useRef<{ stop(): void } | null>(null);
  const [playerKey, setPlayerKey] = useState(0);
  useEffect(() => () => { talkSession.current?.stop(); talkSession.current = null; }, [cam?.id]);
  const [level, setLevel] = useState(0);
  const levelAt = useRef(0);
  const toggleLiveTalk = async () => {
    if (talkSession.current || talking) {
      talkSession.current?.stop();
      return;
    }
    if (!cam || !backend.startTalk) return;
    setTalking(true);
    setMsg('Connecting microphone to camera…');
    try {
      talkSession.current = await backend.startTalk(cam, (error) => {
        talkSession.current = null;
        setTalking(false);
        // Some TVs leave the video's audio output stuck after the mic was used: reopen the stream.
        setPlayerKey((k) => k + 1);
        setMsg(error ? `Talk stopped: ${error}` : '');
        setLevel(0);
      }, (l) => {
        const now = Date.now();
        if (now - levelAt.current > 150) { levelAt.current = now; setLevel(l); }
      });
      setMsg('Talking: speak toward the TV');
    } catch (e) {
      talkSession.current = null;
      setTalking(false);
      setMsg((e as Error).message);
    }
  };
  const canPtz = cam && cam.ptz !== 'none';
  const canPlayback = useMemo(() => cam && (cam.playback !== 'none' || (backend.caps.serverRecording && cam.record === 'continuous')), [cam, backend]);

  if (!cam) return <View style={{ flex: 1, backgroundColor: '#000' }} />;

  const step = (delta: number) => setId(cameras[(index + delta + cameras.length) % cameras.length].id);

  const ptz = (direction: Direction, hold: boolean) =>
    backend.ptz(cam, { action: 'move', direction, speed: 5, durationMs: hold ? 10000 : 700 }).catch((e) => setMsg(e.message));
  const ptzStop = () => backend.ptz(cam, { action: 'stop' }).catch(() => {});

  const openPtz = async () => {
    setPtzOpen((o) => !o);
    if (!presets.length) backend.ptzPresets(cam).then(setPresets).catch(() => {});
  };

  const startTalk = async () => {
    try {
      const p = await requestRecordingPermissionsAsync();
      if (!p.granted) return setMsg('Microphone permission is needed to talk');
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      setTalking(true);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const endTalk = async () => {
    if (!talking) return;
    setTalking(false);
    try {
      await recorder.stop();
      await setAudioModeAsync({ allowsRecording: false });
      if (recorder.uri) {
        setMsg('Sending to camera…');
        await backend.talk(cam, { uri: recorder.uri, mime: 'audio/mp4' });
        setMsg('Played on the camera speaker');
      }
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const [res, codecLabel] = info ? [info.split(' · ')[0], info.split(' · ')[1]] : ['', ''];

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      {source ? <Player key={playerKey} source={source} muted={muted} style={StyleSheet.absoluteFill} onInfo={setInfo} onStatus={setStatus} /> : null}
      {!isTV ? <Pressable style={StyleSheet.absoluteFill} onPress={() => setChrome((v) => !v)} accessibilityLabel="Show or hide controls" /> : null}

      {chrome ? <Scrim side="top" height={isTV ? 200 : 120} /> : null}
      {chrome ? <Scrim side="bottom" height={isTV ? 260 : 160} max={0.6} /> : null}
      {chrome ? (
        <View style={styles.top}>
          <IconBtn kind="glass" icon="‹" label="Back" onPress={back} textStyle={{ fontSize: 22 }} />
          <View style={{ marginLeft: 12, flexShrink: 1 }}>
            <Text style={styles.name} numberOfLines={1}>{cam.name}</Text>
            <Text style={styles.sub} numberOfLines={1}>{status === 'error' ? 'Camera not reachable' : `Camera ${index + 1} of ${cameras.length}`}</Text>
          </View>
          <Badge label={status === 'playing' ? '● LIVE' : status === 'error' ? 'OFFLINE' : 'CONNECTING'} tone={status === 'playing' ? 'live' : 'offline'} style={{ marginLeft: 12, alignSelf: 'center' }} />
          <View style={styles.chips}>
            {res ? <Text style={styles.chip}>{res}{codecLabel ? ` · ${codecLabel}` : ''}</Text> : null}
            {fallback ? <Text style={styles.chip}>Substream</Text> : null}
            <Text style={styles.chip}>{clock.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</Text>
          </View>
        </View>
      ) : null}

      {ptzOpen && chrome ? (
        <View style={styles.ptz}>
          <Text style={styles.ptzTitle}>PAN · TILT · ZOOM</Text>
          <View style={styles.pad}>
            {PAD.map((row, r) => (
              <View key={r} style={{ flexDirection: 'row' }}>
                {row.map((d, c) => d ? (
                  <Pressable
                    key={c}
                    accessibilityLabel={`Move ${d}`}
                    style={({ pressed, focused }: { pressed: boolean; focused?: boolean }) => [styles.arrow, (pressed || focused) && styles.arrowOn]}
                    onPress={isTV ? () => ptz(d, false) : undefined}
                    onPressIn={isTV ? undefined : () => ptz(d, true)}
                    onPressOut={isTV ? undefined : ptzStop}
                  >
                    <Text style={styles.arrowText}>{ARROWS[d]}</Text>
                  </Pressable>
                ) : <View key={c} style={styles.arrowHub} />)}
              </View>
            ))}
          </View>
          <View style={{ flexDirection: 'row', marginTop: 10, gap: 8 }}>
            <Btn small label="Zoom −" onPress={() => ptz('zoomout', false)} style={{ flex: 1 }} />
            <Btn small label="Zoom +" onPress={() => ptz('zoomin', false)} style={{ flex: 1 }} />
          </View>
          {presets.length ? (
            <>
              <Text style={[styles.ptzTitle, { marginTop: 14 }]}>PRESETS</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {presets.slice(0, 12).map((p) => (
                  <Btn key={p.token} small pill label={p.name}
                    onPress={() => backend.ptz(cam, { action: 'preset', token: p.token }).catch((e) => setMsg(e.message))} />
                ))}
              </View>
            </>
          ) : null}
        </View>
      ) : null}

      {msg ? (
        <View style={[styles.msgBox, { flexDirection: 'row', alignItems: 'center' }]}>
          <Text style={styles.msgText}>{msg}</Text>
          {talking && talkSession.current ? (
            // Live microphone level: shows the TV hears you.
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', marginLeft: 14, height: 22 }}>
              {Array.from({ length: 10 }, (_, i) => (
                <View key={i} style={{ width: 6, height: 6 + i * 1.6, marginLeft: 3, borderRadius: 2,
                  backgroundColor: level * 10 > i ? (i > 7 ? '#F87171' : '#4ADE80') : 'rgba(255,255,255,0.18)' }} />
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      {chrome ? (
        <View style={styles.bottom} pointerEvents="box-none">
          {cameras.length > 1 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
              {cameras.map((c) => (
                <Btn key={c.id} small kind="glass" label={c.name} active={c.id === cam.id} onPress={() => setId(c.id)} style={{ marginRight: 6 }} />
              ))}
            </ScrollView>
          ) : null}
          <View style={styles.dock}>
            {cameras.length > 1 ? <IconBtn icon="◀" label="Previous camera" onPress={() => step(-1)} style={styles.b} /> : null}
            <Btn icon={muted ? '🔇' : '🔊'} label={muted ? 'Sound off' : 'Sound on'} active={!muted} onPress={() => setMuted((m) => !m)} style={styles.b} hasTVPreferredFocus />
            {canPtz ? <Btn icon="✥" label="PTZ" active={ptzOpen} onPress={openPtz} style={styles.b} /> : null}
            {canTalk && liveTalk ? (
              <Btn icon="●" label={talking ? 'Stop talking' : 'Talk'} active={talking} onPress={toggleLiveTalk} style={styles.b} />
            ) : canTalk ? (
              <Btn icon="●" label={talking ? 'Release to send' : 'Hold to talk'} active={talking} onPressIn={startTalk} onPressOut={endTalk} style={styles.b} />
            ) : null}
            {canPlayback ? <Btn icon="↺" label="Playback" onPress={() => go({ name: 'playback', cameraId: cam.id })} style={styles.b} /> : null}
            <Btn icon="◉" label="Events" onPress={() => go({ name: 'events', cameraId: cam.id })} style={styles.b} />
            {backend.getDetection && cam.events === 'dahua' ? <Btn icon="⬚" label="Zone" onPress={() => go({ name: 'zone', cameraId: cam.id })} style={styles.b} /> : null}
            {cameras.length > 1 ? <IconBtn icon="▶" label="Next camera" onPress={() => step(1)} style={styles.b} /> : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  top: {
    position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: isTV ? 48 : 14, paddingVertical: isTV ? 24 : 12,
  },
  name: { color: '#fff', fontSize: 20 * S, fontWeight: '800' },
  sub: { color: '#B6C2CF', fontSize: 12 * S, marginTop: 1 },
  chips: { marginLeft: 'auto', flexDirection: 'row', gap: 8, paddingLeft: 10 },
  chip: {
    color: '#fff', fontSize: 12 * S, fontWeight: '600', backgroundColor: C.glass, borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)',
    paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, overflow: 'hidden',
  },
  bottom: { position: 'absolute', bottom: isTV ? 24 : 14, left: 0, right: 0, alignItems: 'center' },
  strip: { paddingHorizontal: 14, paddingBottom: 10 },
  dock: {
    flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', backgroundColor: C.glass, borderRadius: 18,
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)', padding: 6, marginHorizontal: 10,
  },
  b: { margin: 3 },
  ptz: {
    position: 'absolute', right: isTV ? 48 : 14, top: isTV ? 110 : 76, width: 230 * S, backgroundColor: C.glass,
    borderRadius: 18, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)', padding: 14,
  },
  ptzTitle: { color: C.muted, fontSize: 11 * S, fontWeight: '800', letterSpacing: 1, marginBottom: 10 },
  pad: { alignSelf: 'center', backgroundColor: C.card, borderRadius: 999, padding: 8, borderWidth: 1, borderColor: C.lineHi },
  arrow: { width: 52 * S, height: 52 * S, margin: 2, borderRadius: 26 * S, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: 'transparent' },
  arrowOn: { borderColor: C.accent, backgroundColor: C.accentSoft },
  arrowHub: { width: 52 * S, height: 52 * S, margin: 2, borderRadius: 26 * S, backgroundColor: C.cardHi, borderWidth: 1, borderColor: C.lineHi },
  arrowText: { color: '#fff', fontSize: 18 * S },
  msgBox: {
    position: 'absolute', alignSelf: 'center', top: '42%', maxWidth: 760, backgroundColor: 'rgba(10,14,20,0.92)',
    borderWidth: 1, borderColor: C.lineHi, paddingVertical: 12, paddingHorizontal: 16, borderRadius: 12,
  },
  msgText: { color: '#fff', fontSize: 14 * S, textAlign: 'center', flexShrink: 1 },
});
