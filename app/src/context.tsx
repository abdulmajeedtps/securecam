import React, { createContext, useContext } from 'react';
import type { AppSettings, Backend, Camera, CamEvent } from './types';
import type { TabName } from './ui';

export type Route =
  | { name: 'grid' }
  | { name: 'live'; cameraId: string }
  | { name: 'playback'; cameraId?: string; at?: string; clip?: string; recordingAt?: { url: string; offset: number } | null }
  | { name: 'events'; cameraId?: string; since?: string }
  | { name: 'cameras' }
  | { name: 'edit'; cameraId?: string; prefill?: Partial<Camera> }
  | { name: 'settings' }
  | { name: 'zone'; cameraId: string };

export type AppCtx = {
  backend: Backend;
  settings: AppSettings;
  setSettings: (s: AppSettings) => Promise<void>;
  /** Saves preferences (alerts, night watch) without reconnecting. */
  updatePrefs: (p: Partial<AppSettings>) => Promise<void>;
  /** Switches Home/Away and rewrites every camera's detection zones. Returns a status message. */
  setSecurityMode: (m: 'home' | 'away') => Promise<string>;
  /** Asks for the PIN if one is set. Resolves true when allowed. */
  requirePin: (reason: string) => Promise<boolean>;
  cameras: Camera[];
  reloadCameras: () => Promise<void>;
  go: (r: Route) => void;
  back: () => void;
  /** Switch to a top-level section. */
  tab: (t: TabName) => void;
  recentEvents: CamEvent[];
  /** The navigation bar is visible: top-level screens hide their back button. */
  showNav: boolean;
  /** Wide layout (tablet, desktop, TV). */
  wide: boolean;
};

export const Ctx = createContext<AppCtx>(null as unknown as AppCtx);
export const useApp = () => useContext(Ctx);
