// Phones and TVs (Android, Android TV, iPhone, Apple TV): libVLC plays RTSP, 4K, H.264/H.265 directly.
// Small network cache for low delay; nothing is written to device storage.
import React, { useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { VLCPlayer } from 'react-native-vlc-media-player';
import type { PlayerProps, PlayerStatus } from './types';
import { resolutionLabel } from './types';
import SafeBoundary from '../SafeBoundary';

// A video error must never take the whole app down: each player has its own safety net.
export default function Player(props: PlayerProps) {
  return (
    <View style={[styles.box, props.style]}>
      <SafeBoundary compact label="player">
        <PlayerInner {...props} style={StyleSheet.absoluteFill} />
      </SafeBoundary>
    </View>
  );
}

function PlayerInner({ source, muted = true, style, onInfo, showStatus = true, paused = false, onStatus }: PlayerProps) {
  const [status, setStatus] = useState<PlayerStatus>('connecting');
  useEffect(() => { onStatus?.(status); }, [status, onStatus]);
  const [attempt, setAttempt] = useState(0);
  // HomeCam watching in the background (another app on screen): stop decoding video nobody sees.
  const [hidden, setHidden] = useState(AppState.currentState !== 'active' && AppState.currentState != null);
  // After the TV sleeps or the app goes to the background, the stream is dead: reopen it on return.
  useEffect(() => {
    let away = false;
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') { away = true; setHidden(true); }
      else if (away) {
        away = false;
        setHidden(false);
        failures.current = 0;
        setAttempt((a) => a + 1);
      }
    });
    return () => sub.remove();
  }, []);
  const retry = useRef<ReturnType<typeof setTimeout>>(undefined);
  const failures = useRef(0);
  useEffect(() => () => clearTimeout(retry.current), []);
  // Live streams reconnect by themselves when a camera drops off the network.
  // Back off 5s → 10s → 20s → 40s → 60s: a wrong password retried every few seconds makes
  // Dahua/Hikvision cameras lock out this device's IP, even after the password is fixed.
  const fail = () => {
    setStatus('error');
    if (source.kind === 'rtsp') {
      clearTimeout(retry.current);
      const delay = Math.min(5000 * 2 ** failures.current, 60000);
      failures.current += 1;
      retry.current = setTimeout(() => setAttempt((a) => a + 1), delay);
    }
  };

  if (source.kind === 'go2rtc') {
    return <View style={[styles.box, style]}><Text style={styles.status}>Unsupported source</Text></View>;
  }
  // Software decoding: on many Android TVs the hardware H.265 decoder renders black (or crashes
  // at high resolution) inside the player's TextureView. Skipping the loop filter keeps
  // software H.265 fast enough for full-resolution camera streams.
  const options = source.kind === 'rtsp'
    ? ['--network-caching=300', '--rtsp-tcp', '--no-stats', '--avcodec-skiploopfilter=4']
    : ['--network-caching=1500', ...(source.startAt ? [`--start-time=${Math.floor(source.startAt)}`] : [])];
  // hwDecoder* are read by the native view but missing from the library's typings.
  const vlcSource = { uri: source.uri, initType: 2 as const, initOptions: options, hwDecoderEnabled: 0, hwDecoderForced: 0 };

  if (hidden) return <View style={[styles.box, style]} />;

  return (
    <View style={[styles.box, style]}>
      <VLCPlayer
        key={`${source.uri}|${source.kind === 'file' ? source.startAt ?? '' : ''}|${attempt}`}
        style={StyleSheet.absoluteFill}
        source={vlcSource}
        autoplay
        paused={paused}
        muted={muted}
        resizeMode="contain"
        autoAspectRatio
        onBuffering={() => setStatus((s) => (s === 'playing' ? s : 'connecting'))}
        onPlaying={() => { failures.current = 0; setStatus('playing'); }}
        onLoad={(info) => {
          const w = info?.videoSize?.width;
          const h = info?.videoSize?.height;
          if (w && h) onInfo?.(resolutionLabel(w, h));
        }}
        onError={fail}
        onEnd={() => (source.kind === 'rtsp' ? fail() : setStatus('playing'))}
      />
      {showStatus && status !== 'playing' && (
        <View style={styles.overlay} pointerEvents="none">
          <Text style={styles.status}>{status === 'error' ? 'Offline · retrying…' : 'Connecting…'}</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { backgroundColor: '#000', overflow: 'hidden' },
  overlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  status: { color: '#fff', backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 4, fontSize: 13 },
});
