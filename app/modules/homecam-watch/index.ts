// Background watching + live pop-up over other apps (Android TV). On other platforms `Watch` is null.
import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

export type PopupInfo = {
  id: string;        // one pop-up per id (camera)
  title: string;     // camera name
  badge: string;     // e.g. "INTRUDER", "PERSON", "LOITERING"
  detail: string;    // e.g. "Danger zone · 19:42"
  color: string;     // badge / border colour, #RRGGBB
  url: string;       // RTSP url of the camera's sub-stream (with credentials)
  pulse: boolean;    // pulsing border for intruders
};

/** A person found in a camera frame, in zone coordinates (0..8191). feetX/feetY = where they stand. */
export type FoundPerson = { feetX: number; feetY: number; left: number; top: number; right: number; score: number };

type WatchModule = {
  canOverlay(): boolean;
  openOverlaySettings(): boolean;
  startWatch(): void;
  stopWatch(): void;
  show(info: PopupInfo): void;
  hide(id: string): void;
  hideAll(): void;
  moveToBack(): void;
  launchedAtBoot(): boolean;
  /** Looks at a few frames of the stream and finds people; null if no picture arrived in time. */
  findPeople(url: string, frames: number, timeoutMs: number): Promise<FoundPerson[] | null>;
};

export const Watch: WatchModule | null = Platform.OS === 'android' ? requireOptionalNativeModule<WatchModule>('HomeCamWatch') : null;

/** JS task that stays open while the background service runs, so JS timers keep firing. */
export const KEEP_ALIVE_TASK = 'HomeCamKeepAlive';
