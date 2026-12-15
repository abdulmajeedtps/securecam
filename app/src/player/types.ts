import type { StyleProp, ViewStyle } from 'react-native';
import type { Source } from '../types';

export type PlayerProps = {
  source: Source;
  muted?: boolean;
  paused?: boolean;
  style?: StyleProp<ViewStyle>;
  /** Called with e.g. "4K UHD · 3840×2160" once the video size is known. */
  onInfo?: (label: string) => void;
  showStatus?: boolean;
  /** Connection state, for LIVE / OFFLINE badges. */
  onStatus?: (status: PlayerStatus) => void;
};

export type PlayerStatus = 'connecting' | 'playing' | 'error';

export function resolutionLabel(w: number, h: number) {
  const px = Math.max(w, h);
  const tag = px >= 7680 ? '8K' : px >= 3840 ? '4K UHD' : px >= 2560 ? `${Math.min(w, h)}p` : px >= 1920 ? '1080p' : px >= 1280 ? '720p' : `${Math.min(w, h)}p`;
  return `${tag} · ${w}×${h}`;
}
