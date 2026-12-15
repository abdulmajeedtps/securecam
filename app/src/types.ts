export type DriverKind = 'dahua' | 'hikvision' | 'onvif' | 'none';

export type Camera = {
  id: string;
  name: string;
  brand: string;
  host: string;
  port: number;
  httpPort: number;
  channel: number;
  username: string;
  /** Present in direct mode only (server mode never sends passwords to apps). */
  password?: string;
  hasPassword?: boolean;
  /** Device serial number: identifies the camera even if the router gives it a new IP address. */
  serial?: string;
  mainPath: string;
  subPath: string;
  gridUsesMain: boolean;
  events: DriverKind;
  ptz: DriverKind;
  playback: 'dahua' | 'hikvision' | 'none';
  record: 'events' | 'continuous' | 'off';
  twoWayAudio: boolean;
  eventStatus?: string;
  recordStatus?: string;
};

/** What a player should open. */
export type Source =
  | { kind: 'rtsp'; uri: string }
  | { kind: 'go2rtc'; wsUrl: string }
  | { kind: 'file'; uri: string; startAt?: number };

export type CamEvent = {
  id: string;
  cameraId: string;
  cameraName: string;
  type: string;
  start: string;
  end?: string | null;
  /** Absolute URLs (server mode only). */
  snapshot?: string | null;
  clip?: string | null;
  recordingAt?: { url: string; offset: number } | null;
};

export type Recording = {
  start: string;
  end: string;
  event: boolean;
  events: string[];
  /** 'device' = camera SD card / NVR disk; 'server' = HomeCam server 24/7 recording. */
  source: 'device' | 'server';
  url?: string;
};

export type Direction = 'up' | 'down' | 'left' | 'right' | 'upleft' | 'upright' | 'downleft' | 'downright' | 'zoomin' | 'zoomout';

export type PtzCommand =
  | { action: 'move'; direction: Direction; speed?: number; durationMs?: number }
  | { action: 'stop' }
  | { action: 'preset'; token: string };

export type Preset = { id: string; label: string; main: string; sub: string; events: string; ptz: string; playback: string };

/** Points are [x, y] in 0..8191 across the picture. */
export type Detection = { enabled: boolean; sensitivity: string; people: boolean; vehicles: boolean; animals: boolean; track: boolean; regions: number[][][] };

export type AppSettings = {
  mode: 'direct' | 'server';
  serverUrl: string;
  accessKey: string;
  /** Which live events pop up on screen (default: people only). */
  alertTypes?: string[];
  /** Night watch: events inside these hours show as a red intruder alert. */
  watch?: { enabled: boolean; from: number; to: number };
  /** Home: cameras look for people only in each camera's intruder zones (wall tops, above gates).
   *  Away: whole picture, every person is an intruder. */
  securityMode?: 'home' | 'away';
  /** Danger / intruder alerts: loud alarm on the TV and jump straight to that camera. */
  alarmSound?: boolean;
  autoOpen?: boolean;
  /** TV: live pop-up over other apps when someone is detected (default on). */
  popups?: boolean;
  /** Feet-based zones: confirm on the TV that a person stands inside the zone (default on). */
  feetCheck?: boolean;
  /** Alert when a person stays this many seconds (0 = off). */
  loiterSeconds?: number;
  /** Switch to Away automatically between these hours every day. */
  schedule?: { enabled: boolean; awayFrom: number; awayTo: number };
  /** 4-digit PIN for disarming (Away → Home) and Settings. Empty = no lock. */
  pin?: string;
  /** Phone alerts through ntfy (works with no server). */
  phone?: { topic: string; server?: string; enabled: boolean };
};

export const DEFAULT_LOITER = 60;
export const DEFAULT_SCHEDULE = { enabled: false, awayFrom: 1, awayTo: 6 };

/** Per-camera intruder zones used in Home mode, stored on this device. */
export type IntruderZones = Record<string, number[][][]>;
/** What a camera's Home zones mean: a door/visitor spot (calm card + chime) or an intrusion spot (alarm). */
export type ZoneKind = 'door' | 'intrusion';
export type ZoneKinds = Record<string, ZoneKind>;
export const FULL_PICTURE: number[][] = [[0, 0], [0, 4095], [0, 8191], [8191, 8191], [8191, 4095], [8191, 0]];

export const DEFAULT_ALERT_TYPES = ['person', 'loitering'];
export const DEFAULT_WATCH = { enabled: false, from: 22, to: 6 };

/** True when the time falls in the night-watch hours (handles windows past midnight). */
export function inWatchHours(iso: string, w: { from: number; to: number }) {
  const h = new Date(iso).getHours();
  return w.from <= w.to ? h >= w.from && h < w.to : h >= w.from || h < w.to;
}

export interface Backend {
  mode: 'direct' | 'server';
  caps: { talk: boolean; serverRecording: boolean; testCamera: boolean; snapshots: boolean; discover: boolean };
  listCameras(): Promise<Camera[]>;
  saveCamera(input: Partial<Camera>, id?: string): Promise<Camera>;
  deleteCamera(id: string): Promise<void>;
  reorder(ids: string[]): Promise<void>;
  testCamera(input: Partial<Camera>): Promise<{ main?: ProbeResult; sub?: ProbeResult | null }>;
  discover(): Promise<{ host: string; port: number; name: string }[]>;
  liveSource(cam: Camera, hd: boolean): Promise<Source>;
  ptz(cam: Camera, cmd: PtzCommand): Promise<void>;
  ptzPresets(cam: Camera): Promise<{ token: string; name: string }[]>;
  recordings(cam: Camera, date: string): Promise<{ list: Recording[]; errors: string[] }>;
  playbackSource(cam: Camera, rec: Recording, at: Date): Promise<Source>;
  /** days: how far back to look (direct mode searches the cameras' SD cards). */
  listEvents(cameraId?: string, days?: number): Promise<CamEvent[]>;
  /** Live alerts. Returns unsubscribe. */
  subscribe(onEvent: (e: CamEvent, isNew: boolean) => void, onCamerasChanged?: () => void): () => void;
  talk(cam: Camera, audio: { uri: string; mime: string }): Promise<void>;
  /** Live two-way talk (direct mode): starts streaming the microphone to the camera. */
  startTalk?(cam: Camera, onEnd: (error?: string) => void, onLevel?: (level: number) => void): Promise<{ stop(): void }>;
  /** Camera AI detection settings and zones (direct mode, Dahua). */
  getDetection?(cam: Camera): Promise<Detection>;
  setDetection?(cam: Camera, d: Partial<Detection>): Promise<void>;
  close(): void;
}

export type ProbeResult = { ok: boolean; video?: { label: string }; audio?: { label: string }; error?: string };
