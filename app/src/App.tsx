import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, BackHandler, Platform, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { useKeepAwake } from 'expo-keep-awake';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Ctx, type Route } from './context';
import { DirectBackend } from './backend/direct';
import { ServerBackend } from './backend/server';
import { load, loadSettings, save } from './storage';
import { Btn, C, Dot, IconBtn, NavBar, S, TABS, cap, eventColor, fmtClock, isTV, type TabName } from './ui';
import { DEFAULT_ALERT_TYPES, DEFAULT_LOITER, DEFAULT_SCHEDULE, DEFAULT_WATCH, FULL_PICTURE, inWatchHours, type IntruderZones, type ZoneKinds, type AppSettings, type Backend, type Camera, type CamEvent } from './types';
import Grid from './screens/Grid';
import Live from './screens/Live';
import Playback from './screens/Playback';
import Events from './screens/Events';
import Cameras from './screens/Cameras';
import EditCamera from './screens/EditCamera';
import Settings from './screens/Settings';
import Zone from './screens/Zone';
import SafeBoundary from './SafeBoundary';
import PinPad from './PinPad';
import { describe, sendPhoneAlert } from './notify';
import { Watch } from '../modules/homecam-watch';
import { popupFor, type PopupKind } from './popup';

// tvOS: let the Menu button go "back" inside the app instead of leaving it.
let TVEventControl: { enableTVMenuKey?: () => void; disableTVMenuKey?: () => void } | undefined;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  TVEventControl = require('react-native').TVEventControl;
} catch { /* not tvOS */ }

function makeBackend(s: AppSettings): Backend {
  return s.mode === 'server' && s.serverUrl ? new ServerBackend(s.serverUrl, s.accessKey) : new DirectBackend();
}

/** Ray casting: is (x, y) inside the polygon (zone coordinates)? */
function insidePolygon(x: number, y: number, poly: number[][]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export default function App() {
  useKeepAwake(); // camera viewer: don't let the screen sleep
  const [settings, setSettingsState] = useState<AppSettings | null>(null);
  const [backend, setBackend] = useState<Backend | null>(null);
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [stack, setStack] = useState<Route[]>([{ name: 'grid' }]);
  const [alert, setAlert] = useState<CamEvent | null>(null);
  const [recent, setRecent] = useState<CamEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [unseen, setUnseen] = useState(0);
  const { width } = useWindowDimensions();
  const wide = isTV || width >= 820;
  const alertTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const prefs = useRef<AppSettings | null>(null);
  prefs.current = settings;
  const [intruder, setIntruder] = useState(false);
  const [danger, setDanger] = useState<'zone' | 'door' | 'away' | 'night' | null>(null);
  const alarm = useRef<AudioPlayer | null>(null);
  const alarmStop = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stopAlarm = useCallback(() => {
    clearTimeout(alarmStop.current);
    try { alarm.current?.pause(); alarm.current?.seekTo(0); } catch { /* not loaded */ }
  }, []);
  const soundAlarm = useCallback(() => {
    try {
      if (!alarm.current) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        alarm.current = createAudioPlayer(require('../assets/alarm.wav'));
        alarm.current.loop = true;
      }
      alarm.current.volume = 1;
      alarm.current.play();
      clearTimeout(alarmStop.current);
      alarmStop.current = setTimeout(stopAlarm, 45_000); // never ring forever
    } catch { /* audio unavailable */ }
  }, [stopAlarm]);
  const chime = useRef<AudioPlayer | null>(null);
  const playChime = useCallback(() => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      if (!chime.current) chime.current = createAudioPlayer(require('../assets/chime.wav'));
      chime.current.volume = 1;
      chime.current.seekTo(0);
      chime.current.play();
    } catch { /* audio unavailable */ }
  }, []);
  // Live pop-ups over other apps (TV): one per camera, hidden a while after the last detection.
  const camerasRef = useRef<Camera[]>([]);
  const popupTimers = useRef(new Map<string, { hide: ReturnType<typeof setTimeout>; first: number }>());
  const showPopup = useCallback(async (ev: CamEvent, kind: PopupKind) => {
    const cam = camerasRef.current.find((c) => c.id === ev.cameraId);
    if (!Watch || !cam || !backend) return;
    let url = '';
    try { const src = await backend.liveSource(cam, false); if (src.kind === 'rtsp') url = src.uri; } catch { return; }
    if (!url) return;
    Watch.show({ id: cam.id, url, ...popupFor(ev, kind) });
    const timers = popupTimers.current;
    const t = timers.get(cam.id);
    clearTimeout(t?.hide);
    const first = t?.first ?? Date.now();
    // Stay while detections keep coming (each one extends it), at most 2 minutes in a row.
    const wait = Math.max(5_000, Math.min(25_000, first + 120_000 - Date.now()));
    timers.set(cam.id, { first, hide: setTimeout(() => { timers.delete(cam.id); Watch?.hide(cam.id); }, wait) });
  }, [backend]);
  camerasRef.current = cameras;
  const backendRef = useRef<Backend | null>(null);
  backendRef.current = backend;
  const goRef = useRef<(r: Route) => void>(() => {});
  const [away, setAway] = useState<{ since: string; text: string } | null>(null);
  const [pinAsk, setPinAsk] = useState<{ reason: string; resolve: (ok: boolean) => void } | null>(null);
  const requirePin = useCallback((reason: string) => {
    const pin = prefs.current?.pin;
    if (!pin) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => setPinAsk({ reason, resolve }));
  }, []);
  const zonedCams = useRef(new Set<string>());
  const feetBusy = useRef(new Set<string>());
  const zoneKinds = useRef<ZoneKinds>({});
  // The zone shapes themselves, for the feet check (Home and Away sets).
  const zonePolys = useRef<{ home: IntruderZones; away: IntruderZones }>({ home: {}, away: {} });
  const routeName = stack[stack.length - 1]?.name;
  const routeRef = useRef(routeName);
  routeRef.current = routeName;
  useEffect(() => {
    // Re-read after leaving the zone editor so new intruder zones count straight away.
    load<IntruderZones>('intruderZones', {}).then((z) => { zonedCams.current = new Set(Object.keys(z)); zonePolys.current.home = z; });
    load<IntruderZones>('awayZones', {}).then((z) => { zonePolys.current.away = z; });
    load<ZoneKinds>('zoneKinds', {}).then((k) => { zoneKinds.current = k; });
  }, [backend, routeName]);

  useEffect(() => {
    loadSettings().then((s) => {
      setSettingsState(s);
      setBackend(makeBackend(s));
    });
  }, []);

  const reloadCameras = useCallback(async () => {
    if (!backend) return;
    try {
      setCameras(await backend.listCameras());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [backend]);

  useEffect(() => {
    if (!backend) return undefined;
    reloadCameras();
    // Start the dashboard with stored history; live alerts are added on top as they arrive.
    setRecent([]);
    backend.listEvents().then((list) => setRecent((r) => {
      const seen = new Set(r.map((e) => e.id));
      return [...r, ...list.filter((e) => !seen.has(e.id))].slice(0, 50);
    })).catch(() => {});
    const unsub = backend.subscribe((ev, isNew) => {
      setRecent((r) => [ev, ...r.filter((x) => x.id !== ev.id)].slice(0, 50));
      if (isNew) {
        setUnseen((n) => n + 1);
        // Pop up only the kinds of events the user cares about (people by default).
        const types = prefs.current?.alertTypes ?? DEFAULT_ALERT_TYPES;
        // Camera offline (power/cable cut, tampering) and SD-card problems always alert.
        const system = ev.type === 'camera offline' || ev.type === 'storage problem';
        if (!system && !types.includes(ev.type)) return;
        // Feet-based zones: the camera reports anyone whose outline overlaps a zone, even someone
        // standing in front of it. Check where their feet are before raising the alarm.
        // Door (visitor) zones skip it: a visitor card should appear at once, and a false one is harmless.
        const mode0 = prefs.current?.securityMode ?? 'home';
        const doorCam = mode0 === 'home' && zoneKinds.current[ev.cameraId] === 'door';
        const polys = ev.type === 'person' && !doorCam && prefs.current?.feetCheck !== false
          ? (mode0 === 'away' ? zonePolys.current.away : zonePolys.current.home)[ev.cameraId] : undefined;
        const cam = camerasRef.current.find((c) => c.id === ev.cameraId);
        if (polys && cam && Watch) {
          if (feetBusy.current.has(cam.id)) return; // already checking this camera
          feetBusy.current.add(cam.id);
          // Never longer than 15 s: a check that hangs (stream won't start) must not silence the camera.
          const cap = new Promise<'unknown'>((r) => setTimeout(() => r('unknown'), 15_000));
          Promise.race([feetVerdict(cam, polys), cap])
            .then((v) => {
              console.log(`HomeCam feet: ${cam.name} → ${v}`);
              if (v !== 'out') raise(ev, v === 'unknown');
            })
            .catch((e) => { console.warn(`HomeCam feet: ${cam.name} failed: ${(e as Error)?.message}`); raise(ev, true); })
            .finally(() => feetBusy.current.delete(cam.id));
          return;
        }
        raise(ev, false);
      }
    }, reloadCameras);
    /** Alerts for one event. `unsure`: a zone event the feet check couldn't confirm (no loud alarm). */
    function raise(ev: CamEvent, unsure: boolean) {
      {
        const system = ev.type === 'camera offline' || ev.type === 'storage problem';
        const watch = prefs.current?.watch ?? DEFAULT_WATCH;
        // Away: every person is an intruder. Home: the cameras only see people inside the
        // intruder zones (wall tops, above gates), so a person there is an intruder too.
        const mode = prefs.current?.securityMode ?? 'home';
        const zoned = (ev.type === 'person' && (mode === 'away' || zonedCams.current.has(ev.cameraId))) || ev.type === 'camera offline';
        const nightHit = watch.enabled && inWatchHours(ev.start, watch);
        // Home zones are either a door/visitor spot (calm) or an intrusion spot (alarm), per camera. Away: all intrusion.
        const door = zoned && ev.type === 'person' && mode === 'home' && zoneKinds.current[ev.cameraId] === 'door';
        const threat = zoned && !door;
        const night = threat || nightHit;
        // Home mode: an ordinary person on a camera without a Home zone (family, people on the
        // street) is only logged. Pop-ups and phone alerts are for door and intrusion zones, Away, loitering,
        // night watch and camera problems.
        if (ev.type === 'person' && !zoned && !nightHit) return;
        setIntruder(night);
        const background = AppState.currentState !== 'active';
        // TV pop-up cards only for a person inside a zone (Home: door or intrusion zone, Away: property).
        // Night watch, loitering and other activity are still logged, banner-alerted and sent to the phone.
        if (background && Watch && prefs.current?.popups !== false && zoned && ev.type === 'person') {
          showPopup(ev, door ? 'door' : mode === 'away' ? 'away' : 'zone').catch(() => {});
        }
        if (zoned && ev.type === 'person') playChime();
        setDanger(door ? 'door' : mode === 'away' && zoned ? 'away' : zoned ? 'zone' : night ? 'night' : null);
        if (zoned) {
          // Intrusion: someone on a wall / roof edge / above a gate. Door: a visitor, chime only.
          if (threat && !unsure && prefs.current?.alarmSound !== false) soundAlarm();
          // Never yank the user out of the zone editor (they may be mid-trace); the banner still shows.
          if (prefs.current?.autoOpen !== false && ev.type !== 'camera offline' && routeRef.current !== 'zone') goRef.current({ name: 'live', cameraId: ev.cameraId });
        }
        const phone = prefs.current?.phone;
        if (phone?.enabled && phone.topic) {
          const kind = ev.type === 'camera offline' ? 'offline' : ev.type === 'storage problem' ? 'storage'
            : door ? 'door' : zoned ? (mode === 'away' ? 'away' : 'zone') : night ? 'night' : 'normal';
          sendPhoneAlert(phone, describe(ev, kind)).catch(() => {});
        }
        setAlert(ev);
        clearTimeout(alertTimer.current);
        // Night-watch alerts stay until dismissed; others fade after a few seconds.
        if (!night) alertTimer.current = setTimeout(() => setAlert(null), 8000);
      }
    }
    /** Is anyone standing (feet) inside the zone? Looks again a few times (capped at 15 s by the caller). */
    async function feetVerdict(cam: Camera, zones: number[][][]): Promise<'in' | 'out' | 'unknown'> {
      const src = await backend!.liveSource(cam, false);
      if (src.kind !== 'rtsp' || !Watch) return 'unknown';
      let sawSomeone = false;
      for (let i = 0; i < 3; i++) {
        const people = await Watch.findPeople(src.uri, 3, 6000);
        console.log(`HomeCam feet: ${cam.name} try ${i + 1}: ${people === null ? 'no picture' : JSON.stringify(people.map((p) => [p.feetX, p.feetY, Math.round(p.score * 100)]))}`);
        if (people?.length) {
          sawSomeone = true;
          if (people.some((p) => zones.some((z) => insidePolygon(p.feetX, p.feetY, z)))) return 'in';
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
      return sawSomeone ? 'out' : 'unknown';
    }
    return () => {
      unsub();
      backend.close();
    };
  }, [backend, reloadCameras, showPopup, playChime]);

  // Background watching on the TV: keeps alerts and pop-ups coming while another app is on screen.
  useEffect(() => {
    if (!Watch || !backend) return;
    if (backend.mode === 'direct' && isTV && settings?.popups !== false) {
      try { Watch.startWatch(); } catch { /* service not allowed */ }
    } else {
      try { Watch.stopWatch(); Watch.hideAll(); } catch { /* not running */ }
    }
  }, [backend, settings?.popups]);
  // Started by the TV at power-on: get out of the way, keep watching behind the home screen.
  useEffect(() => {
    if (!Watch?.launchedAtBoot()) return undefined;
    const t = setTimeout(() => Watch?.moveToBack(), 4000);
    return () => clearTimeout(t);
  }, []);

  // "While the TV was off": when the app starts or wakes up, summarise who the cameras saw meanwhile.
  useEffect(() => {
    if (!backend || backend.mode !== 'direct') return undefined;
    let lastActive = 0;
    let alive = true;
    const mark = () => { lastActive = Date.now(); save('lastActive', lastActive).catch(() => {}); };
    const summarise = async (since: number) => {
      if (!since || Date.now() - since < 3 * 60_000) return;
      const days = Math.min(7, Math.max(1, Math.ceil((Date.now() - since) / 86_400_000)));
      const types = prefs.current?.alertTypes ?? DEFAULT_ALERT_TYPES;
      const list = (await backend.listEvents(undefined, days)).filter((e) => Date.parse(e.start) > since && types.includes(e.type));
      if (!alive || !list.length) return;
      const byCam = new Map<string, number>();
      list.forEach((e) => byCam.set(e.cameraName, (byCam.get(e.cameraName) || 0) + 1));
      const people = list.filter((e) => e.type === 'person').length;
      const other = list.length - people;
      const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
      const what = people
        ? `${plural(people, 'person', 'people')}${other ? ` + ${plural(other, 'other event', 'other events')}` : ''} seen`
        : `${plural(other, 'event', 'events')}, no people`;
      setAway({ since: new Date(since).toISOString(), text: `${what} · ${[...byCam].map(([n, c]) => `${n} ${c}`).join(' · ')}` });
    };
    load<number>('lastActive', 0).then((t) => { summarise(t).catch(() => {}); mark(); });
    // Only while HomeCam is on screen: in the background it keeps watching, but you aren't looking.
    const timer = setInterval(() => { if (AppState.currentState === 'active') mark(); }, 60_000);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') { Watch?.hideAll(); summarise(lastActive).catch(() => {}); mark(); } else mark();
    });
    return () => { alive = false; clearInterval(timer); sub.remove(); };
  }, [backend]);

  const setSettings = useCallback(async (s: AppSettings) => {
    await save('settings', s);
    setSettingsState(s);
    setBackend(makeBackend(s));
    setStack([{ name: 'grid' }]);
  }, []);

  const updatePrefs = useCallback(async (p: Partial<AppSettings>) => {
    const next = { ...(prefs.current as AppSettings), ...p };
    prefs.current = next;
    setSettingsState(next);
    await save('settings', next);
  }, []);

  const setSecurityMode = useCallback(async (mode: 'home' | 'away') => {
    if (!backend?.setDetection) return 'Home/Away needs a direct connection to the cameras';
    const zones = await load<IntruderZones>('intruderZones', {});
    const awayZones = await load<IntruderZones>('awayZones', {});
    zonedCams.current = new Set(Object.keys(zones));
    zonePolys.current = { home: zones, away: awayZones };
    await updatePrefs({ securityMode: mode });
    const missing: string[] = [];
    const failed: string[] = [];
    await Promise.all(cameras.filter((c) => c.events === 'dahua').map(async (c) => {
      const regions = mode === 'away' ? awayZones[c.id] ?? [FULL_PICTURE] : zones[c.id];
      if (!regions) { missing.push(c.name); return; }
      try { await backend.setDetection!(c, { regions, people: true, enabled: true }); } catch { failed.push(c.name); }
    }));
    const wholeAway = cameras.filter((c) => c.events === 'dahua' && !awayZones[c.id]).map((c) => c.name);
    let text = mode === 'away' ? 'Away: every person inside your property zones is an intruder.' : 'Home: alerts only for people in your door and intrusion zones.';
    if (mode === 'away' && wholeAway.length) text += ` ${wholeAway.join(', ')} watch the whole picture (street too): open the camera → Zone → Away zone.`;
    if (mode === 'home' && missing.length) text += ` No zone yet for ${missing.join(', ')}: open the camera → Zone.`;
    if (failed.length) text += ` Could not reach ${failed.join(', ')}.`;
    return text;
  }, [backend, cameras, updatePrefs]);

  // Loitering threshold for the live event watcher.
  useEffect(() => {
    if (backend instanceof DirectBackend) backend.loiterSeconds = settings?.loiterSeconds ?? DEFAULT_LOITER;
  }, [backend, settings?.loiterSeconds]);

  // Automatic Home/Away: switch when the clock enters or leaves the scheduled Away hours.
  // A manual switch stays until the next scheduled change.
  const lastScheduled = useRef<'home' | 'away' | null>(null);
  useEffect(() => {
    const sched = settings?.schedule ?? DEFAULT_SCHEDULE;
    if (!sched.enabled || !backend || backend.mode !== 'direct' || !cameras.length) { lastScheduled.current = null; return undefined; }
    const check = () => {
      const want = inWatchHours(new Date().toISOString(), { from: sched.awayFrom, to: sched.awayTo }) ? 'away' : 'home';
      if (want !== lastScheduled.current) {
        lastScheduled.current = want;
        if ((prefs.current?.securityMode ?? 'home') !== want) setSecurityMode(want).catch(() => {});
      }
    };
    check();
    const t = setInterval(check, 30_000);
    return () => clearInterval(t);
  }, [backend, cameras.length, settings?.schedule, setSecurityMode]);

  const go = useCallback((r: Route) => setStack((st) => [...st, r]), []);
  goRef.current = go;
  const tab = useCallback(async (t: TabName) => {
    if (t === 'settings' && !(await requirePin('Settings are locked'))) return;
    setStack(t === 'grid' ? [{ name: 'grid' }] : [{ name: 'grid' }, { name: t } as Route]);
  }, [requirePin]);
  const back = useCallback(() => setStack((st) => (st.length > 1 ? st.slice(0, -1) : st)), []);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (stack.length > 1) {
        back();
        return true;
      }
      // Leaving HomeCam with Back must not close it while it watches in the background:
      // closing would stop the alerts and pop-ups. Go behind the home screen instead.
      if (Watch && isTV && prefs.current?.popups !== false && backendRef.current?.mode === 'direct') {
        Watch.moveToBack();
        return true;
      }
      return false;
    });
    if (Platform.OS === 'ios' && Platform.isTV) {
      if (stack.length > 1) TVEventControl?.enableTVMenuKey?.();
      else TVEventControl?.disableTVMenuKey?.();
    }
    return () => sub.remove();
  }, [stack, back]);

  const route = stack[stack.length - 1];
  // Top-level sections show the navigation bar; screens opened from inside them (live, edit,
  // playback of one event…) take the whole screen and get a back button instead.
  const showNav = stack.length <= 2 && TABS.some((t) => t.name === route.name);
  useEffect(() => {
    if (route.name === 'events') setUnseen(0);
  }, [route.name]);

  const ctx = useMemo(() => (backend && settings ? {
    backend, settings, setSettings, updatePrefs, setSecurityMode, requirePin, cameras, reloadCameras, go, back, tab, recentEvents: recent, showNav, wide,
  } : null), [backend, settings, setSettings, updatePrefs, setSecurityMode, requirePin, cameras, reloadCameras, go, back, tab, recent, showNav, wide]);

  if (!ctx) return <View style={{ flex: 1, backgroundColor: C.bg }} />;

  return (
    <SafeAreaProvider>
      <Ctx.Provider value={ctx}>
        <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }} edges={isTV ? [] : ['top', 'left', 'right']}>
          <StatusBar style="light" hidden={route.name === 'live'} />
          <View style={{ flex: 1, flexDirection: wide ? 'row' : 'column-reverse' }}>
            {showNav ? (
              <NavBar vertical={wide} current={route.name as TabName} onSelect={tab} badges={{ events: unseen }} />
            ) : null}
            <View style={{ flex: 1 }}>
              {error && route.name === 'grid' ? (
                <View style={styles.error}>
                  <Dot color={C.danger} />
                  <Text style={{ color: '#FECACA', flex: 1, marginLeft: 10, fontSize: 13 * S }}>Can't reach the HomeCam server: {error}</Text>
                  <Btn small label="Settings" onPress={() => tab('settings')} />
                </View>
              ) : null}
              <View style={{ flex: 1 }} key={stack.length + route.name}>
                <SafeBoundary label={route.name}>
                {route.name === 'grid' && <Grid />}
                {route.name === 'live' && <Live cameraId={route.cameraId} />}
                {route.name === 'playback' && <Playback {...route} />}
                {route.name === 'events' && <Events cameraId={route.cameraId} since={route.since} />}
                {route.name === 'cameras' && <Cameras />}
                {route.name === 'edit' && <EditCamera cameraId={route.cameraId} prefill={route.prefill} />}
                {route.name === 'settings' && <Settings />}
                {route.name === 'zone' && <Zone cameraId={route.cameraId} />}
                </SafeBoundary>
              </View>
            </View>
          </View>
          {away && !alert ? (
            <View style={[styles.alert, { borderColor: '#F59E0B' }]}>
              <View style={[styles.alertIcon, { backgroundColor: '#F59E0B' }]}>
                <Text style={{ color: '#111', fontWeight: '900', fontSize: 15 * S }}>!</Text>
              </View>
              <View style={{ flex: 1, marginRight: 10 }}>
                <Text style={styles.alertText}>While the TV was off</Text>
                <Text style={{ color: C.muted, fontSize: 13 * S }} numberOfLines={2}>{away.text}</Text>
              </View>
              <Btn small kind="primary" label="Review" hasTVPreferredFocus onPress={() => { const since = away.since; setAway(null); go({ name: 'events', since }); }} />
              <IconBtn kind="ghost" size={34} icon="✕" label="Dismiss" onPress={() => setAway(null)} style={{ marginLeft: 4 }} />
            </View>
          ) : null}
          {alert ? (
            <View style={[styles.alert, intruder ? styles.intruder : { borderColor: eventColor(alert.type) }]}>
              <View style={[styles.alertIcon, { backgroundColor: intruder ? '#EF4444' : eventColor(alert.type) }]}>
                <Text style={{ color: '#111', fontWeight: '900', fontSize: 15 * S }}>!</Text>
              </View>
              <View style={{ flex: 1, marginRight: 10 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <Text style={[styles.alertBadge, { backgroundColor: intruder ? '#EF4444' : eventColor(alert.type) }]}>
                    {alert.type === 'camera offline' ? 'CAMERA OFFLINE' : alert.type === 'storage problem' ? 'SD CARD' : danger === 'door' ? 'AT THE DOOR' : danger === 'zone' ? 'INTRUSION' : danger === 'away' ? 'INTRUDER' : intruder ? 'NIGHT WATCH' : alert.type.toUpperCase()}
                  </Text>
                  <Text style={[styles.alertText, { marginLeft: 8, flexShrink: 1 }]} numberOfLines={1}>{alert.cameraName}</Text>
                </View>
                <Text style={{ color: intruder ? '#FCA5A5' : C.muted, fontSize: 13 * S, marginTop: 3 }} numberOfLines={1}>
                  {alert.type === 'camera offline' ? 'Power or network cut, or someone disabled it' : alert.type === 'storage problem' ? 'Card missing, failed or full: recordings may stop' : danger === 'door' ? 'Someone at the door' : danger === 'zone' ? 'Person in an intrusion zone' : danger === 'away' ? 'Person on your property while set to Away' : intruder ? `${cap(alert.type)} seen at night` : `${cap(alert.type)} detected`}
                </Text>
                <Text style={{ color: C.faint, fontSize: 12 * S, marginTop: 1 }}>{fmtClock(alert.start)}</Text>
              </View>
              <Btn small kind="primary" label="View" hasTVPreferredFocus={intruder} onPress={() => { stopAlarm(); setAlert(null); go({ name: 'live', cameraId: alert.cameraId }); }} />
              <IconBtn kind="ghost" size={34} icon="✕" label="Dismiss" onPress={() => { stopAlarm(); setAlert(null); }} style={{ marginLeft: 4 }} />
            </View>
          ) : null}
          {pinAsk ? <PinPad pin={prefs.current?.pin ?? ''} reason={pinAsk.reason} onDone={(ok) => { pinAsk.resolve(ok); setPinAsk(null); }} /> : null}
        </SafeAreaView>
      </Ctx.Provider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  alert: {
    position: 'absolute', top: isTV ? 24 : 10, right: isTV ? 48 : 10, left: isTV ? undefined : 10,
    flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(16,22,31,0.97)', borderWidth: 1.5,
    borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, maxWidth: 520, alignSelf: 'flex-end',
    shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 12,
  },
  intruder: { borderColor: '#EF4444', borderWidth: 3, backgroundColor: 'rgba(42,16,18,0.97)', maxWidth: 680 },
  alertBadge: { color: '#fff', fontSize: 11 * S, fontWeight: '900', letterSpacing: 0.8, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, overflow: 'hidden' },
  alertIcon: { width: 32 * S, height: 32 * S, borderRadius: 10, alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  alertText: { color: C.text, fontSize: 17 * S, fontWeight: '800' },
  error: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#2A1012', borderBottomWidth: 1, borderBottomColor: '#7F1D1D', paddingHorizontal: 16, paddingVertical: 8 },
});
