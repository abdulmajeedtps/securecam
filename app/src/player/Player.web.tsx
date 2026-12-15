// Browsers / desktop: live and device playback through go2rtc (WebRTC, MSE or HLS, picked automatically);
// server recordings as plain MP4.
import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { PlayerProps, PlayerStatus } from './types';
import { resolutionLabel } from './types';
// @ts-ignore - vendored JS module
import { VideoRTC } from './video-rtc.js';

const TAG = 'homecam-video';
if (typeof window !== 'undefined' && !customElements.get(TAG)) {
  customElements.define(TAG, class extends VideoRTC {});
}

export default function Player({ source, muted = true, style, onInfo, showStatus = true, paused = false, onStatus }: PlayerProps) {
  const box = useRef<any>(null); // RN-web View ref is the DOM element
  const [status, setStatus] = useState<PlayerStatus>('connecting');
  useEffect(() => { onStatus?.(status); }, [status, onStatus]);

  useEffect(() => {
    const host = box.current as unknown as HTMLElement | null;
    if (!host) return undefined;
    setStatus('connecting');
    let video: HTMLVideoElement;
    let el: any = null;

    if (source.kind === 'go2rtc') {
      el = document.createElement(TAG);
      el.mode = 'webrtc,mse,hls,mjpeg';
      el.media = muted ? 'video' : 'video,audio';
      el.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;';
      host.appendChild(el);
      video = el.video as HTMLVideoElement;
      video.controls = false;
      video.muted = muted;
      video.style.objectFit = 'contain';
      el.src = source.wsUrl;
    } else if (source.kind === 'file') {
      video = document.createElement('video');
      video.src = source.uri;
      video.controls = true;
      video.autoplay = true;
      video.playsInline = true;
      video.muted = muted;
      video.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000;';
      video.addEventListener('loadedmetadata', () => {
        if (source.startAt) video.currentTime = source.startAt;
      }, { once: true });
      host.appendChild(video);
    } else {
      setStatus('error');
      return undefined;
    }

    const onSize = () => {
      if (video.videoWidth) {
        setStatus('playing');
        onInfo?.(resolutionLabel(video.videoWidth, video.videoHeight));
      }
    };
    video.addEventListener('resize', onSize);
    video.addEventListener('loadeddata', onSize);
    video.addEventListener('playing', onSize);
    video.addEventListener('error', () => setStatus('error'));

    return () => {
      if (el) {
        el.ondisconnect?.();
        el.remove();
      } else {
        video.pause();
        video.removeAttribute('src');
        video.load();
        video.remove();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.kind, (source as { uri?: string }).uri, (source as { wsUrl?: string }).wsUrl, muted]);

  useEffect(() => {
    const host = box.current as unknown as HTMLElement | null;
    const v = host?.querySelector('video');
    if (v) {
      if (paused) v.pause();
      else v.play().catch(() => {});
    }
  }, [paused]);

  return (
    <View ref={box} style={[styles.box, style]}>
      {showStatus && status !== 'playing' && (
        <View style={styles.overlay} pointerEvents="none">
          <Text style={styles.status}>
            {source.kind === 'rtsp' ? 'Browsers need the HomeCam server' : status === 'error' ? 'Offline · retrying…' : 'Connecting…'}
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { backgroundColor: '#000', overflow: 'hidden', position: 'relative' },
  overlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', zIndex: 2 },
  status: { color: '#fff', backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 4, fontSize: 13 },
});
