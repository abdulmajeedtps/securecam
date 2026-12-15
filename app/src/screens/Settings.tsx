// App mode (direct to cameras, or via the optional HomeCam server) and server options.
import React, { useEffect, useState } from 'react';
import { AppState, Text, View } from 'react-native';
import { useApp } from '../context';
import { ServerBackend } from '../backend/server';
import { Btn, C, Card, Choice, Field, Header, Note, Page, S, StatusPill, isWeb, styles as ui } from '../ui';
import { newTopic, sendPhoneAlert } from '../notify';
import { Watch } from '../../modules/homecam-watch';
import { DEFAULT_ALERT_TYPES, DEFAULT_LOITER, DEFAULT_SCHEDULE, DEFAULT_WATCH, type AppSettings } from '../types';
import { EVENT_TYPES } from '../../../core/camera.js';

type ServerSettings = {
  accessKey: string; publicUrl: string; retentionDays: number; maxStorageGB: number; clipSeconds: number; eventCooldownSec: number;
  eventTypes: string[]; ntfy: { server: string; topic: string; token: string };
};

export default function Settings() {
  const { settings, setSettings, updatePrefs, backend, back, showNav } = useApp();
  const alertTypes = settings.alertTypes ?? DEFAULT_ALERT_TYPES;
  const [newPin, setNewPin] = useState('');
  const [pinMsg, setPinMsg] = useState('');
  const [phoneMsg, setPhoneMsg] = useState('');
  const [overlayMsg, setOverlayMsg] = useState('');
  const [overlayOk, setOverlayOk] = useState(() => { try { return Watch?.canOverlay() ?? false; } catch { return false; } });
  useEffect(() => {
    // Re-check when coming back from the TV's permission screen.
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') { try { setOverlayOk(Watch?.canOverlay() ?? false); } catch { /* no module */ } } });
    return () => sub.remove();
  }, []);
  const phone = settings.phone;
  const testPhone = async () => {
    if (!phone?.topic) return;
    setPhoneMsg('Sending…');
    try {
      await sendPhoneAlert(phone, { title: 'HomeCam test', message: 'Phone alerts from your TV are working.', urgent: false, tags: ['white_check_mark'] });
      setPhoneMsg('✓ Sent. It should appear on your phone in a few seconds.');
    } catch (e) {
      setPhoneMsg(`✗ ${(e as Error).message}. Is the TV online?`);
    }
  };
  const watch = settings.watch ?? DEFAULT_WATCH;
  const hours = [18, 19, 20, 21, 22, 23, 0, 1, 5, 6, 7, 8];
  const hh = (h: number) => `${((h + 11) % 12) + 1} ${h < 12 ? 'am' : 'pm'}`;
  const [s, setS] = useState<AppSettings>(settings);
  const [status, setStatus] = useState('');
  const [srv, setSrv] = useState<ServerSettings | null>(null);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    if (backend instanceof ServerBackend) backend.api<ServerSettings>('/settings').then(setSrv).catch(() => {});
  }, [backend]);

  const testConnection = async () => {
    setStatus('Connecting…');
    try {
      const b = new ServerBackend(s.serverUrl, s.accessKey);
      const info = await b.api<{ version: string; go2rtc: boolean; ffmpeg: boolean }>('/info');
      await b.api('/cameras'); // checks the access key
      setStatus(`✓ Connected to HomeCam server ${info.version}${info.ffmpeg ? '' : ' (ffmpeg missing on server)'}`);
      return true;
    } catch (e) {
      setStatus(`✗ ${(e as Error).message}`);
      return false;
    }
  };

  const apply = async () => {
    if (s.mode === 'server' && !(await testConnection())) return;
    await setSettings(s);
  };

  const saveServer = async () => {
    if (!srv || !(backend instanceof ServerBackend)) return;
    try {
      await backend.api('/settings', { method: 'PUT', body: JSON.stringify(srv) });
      setMsg('✓ Saved');
    } catch (e) {
      setMsg(`✗ ${(e as Error).message}`);
    }
  };

  const testPush = async () => {
    if (!(backend instanceof ServerBackend)) return;
    try {
      await saveServer();
      await backend.api('/settings/test-push', { method: 'POST', body: '{}' });
      setMsg('✓ Test notification sent');
    } catch (e) {
      setMsg(`✗ ${(e as Error).message}`);
    }
  };

  const changed = s.mode !== settings.mode || s.serverUrl !== settings.serverUrl || s.accessKey !== settings.accessKey;

  return (
    <View style={{ flex: 1 }}>
      <Header title="Settings" onBack={showNav ? undefined : back}>
        <StatusPill label={backend.mode === 'server' ? 'HomeCam server' : 'Direct to cameras'} tone={backend.mode === 'server' ? 'ok' : 'muted'} />
      </Header>
      <Page>
        <Card title="How this app connects">
        {isWeb ? (
          <Note>The browser version always uses the HomeCam server it was opened from.</Note>
        ) : (
          <Choice label="Mode" value={s.mode} onChange={(mode) => setS({ ...s, mode })}
            options={[{ value: 'direct', label: 'Direct to cameras (no server)' }, { value: 'server', label: 'HomeCam server' }]}
            hint={s.mode === 'direct'
              ? 'Live view, PTZ, SD-card/NVR playback and in-app alerts, with no extra software. Cameras are saved on this device.'
              : 'Adds phone notifications when the app is closed, 24/7 recording on your PC, talk-back and browser access. Cameras are shared by all devices.'} />
        )}
        {s.mode === 'server' ? (
          <>
            <Field label="Server address" value={s.serverUrl} onChangeText={(v) => setS({ ...s, serverUrl: v.trim() })} placeholder="http://192.168.1.10:8080" keyboardType="url" />
            <Field label="Access key (if set on the server)" value={s.accessKey} onChangeText={(v) => setS({ ...s, accessKey: v })} secureTextEntry />
            <View style={[ui.row, { marginTop: 10 }]}>
              <Btn small label="Test connection" onPress={testConnection} style={{ marginRight: 8 }} />
            </View>
          </>
        ) : null}
        {status ? <Note tone={status.startsWith('✓') ? 'ok' : status.startsWith('✗') ? 'danger' : 'muted'}>{status}</Note> : null}
        {changed ? <Btn kind="primary" label="Apply" onPress={apply} style={{ marginTop: 12, alignSelf: 'flex-start' }} /> : null}
        </Card>

        {backend.mode === 'direct' ? (
          <Card title="Phone alerts when you're out">
            <Note>Free, no server: this TV sends danger, intruder, loitering and camera-offline alerts to your phone through ntfy. Only the camera name, event and time are sent (never video or passwords). Alerts keep coming while you watch other apps.</Note>
            {phone?.topic ? (
              <>
                <Text style={[ui.label, { marginTop: 12 }]}>1. Install the free "ntfy" app on your phone (Play Store / App Store)</Text>
                <Text style={[ui.label, { marginTop: 6 }]}>2. In ntfy tap +, and subscribe to this topic (type it exactly):</Text>
                <Text selectable style={{ color: C.text, fontSize: 26 * S, fontWeight: '800', letterSpacing: 1, marginTop: 6 }}>{phone.topic}</Text>
                <Choice label="Send alerts to phone" value={phone.enabled ? 'on' : 'off'} onChange={(v) => updatePrefs({ phone: { ...phone, enabled: v === 'on' } })}
                  options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} />
                <View style={[ui.row, { marginTop: 10 }]}>
                  <Btn small kind="primary" label="Send test alert" onPress={testPhone} style={{ marginRight: 8 }} />
                  <Btn small label="New private topic" onPress={() => { updatePrefs({ phone: { ...phone, topic: newTopic() } }); setPhoneMsg('New topic: subscribe to it on your phone again.'); }} />
                </View>
                {phoneMsg ? <Note tone={phoneMsg.startsWith('✓') ? 'ok' : phoneMsg.startsWith('✗') ? 'danger' : 'muted'}>{phoneMsg}</Note> : null}
              </>
            ) : (
              <Btn kind="primary" label="Set up phone alerts" onPress={() => updatePrefs({ phone: { topic: newTopic(), enabled: true } })} style={{ marginTop: 12, alignSelf: 'flex-start' }} />
            )}
          </Card>
        ) : null}

        {backend.mode === 'direct' && Watch ? (
          <Card title="Pop-up over other apps">
            <Note>While you watch YouTube or TV, a live picture of the camera slides in on the right only when someone enters a zone: a door or intrusion zone at Home, or the property in Away mode. Nothing else brings it up. It hides itself when they leave. Your remote keeps controlling what you watch.</Note>
            <Choice label="Live pop-up" value={settings.popups === false ? 'off' : 'on'}
              onChange={(v) => updatePrefs({ popups: v === 'on' })} options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} />
            {settings.popups !== false ? (
              overlayOk ? (
                <Note tone="ok">✓ Allowed. HomeCam keeps watching in the background and starts by itself when the TV is switched on.</Note>
              ) : (
                <>
                  <Note tone="warn">The TV needs to allow HomeCam to "display over other apps".</Note>
                  <Btn small kind="primary" label="Allow pop-ups" style={{ alignSelf: 'flex-start', marginTop: 8 }}
                    onPress={() => { if (!Watch?.openOverlaySettings()) setOverlayMsg('This TV hides that setting. Settings → Apps → Special app access → Display over other apps → HomeCam, or ask for it to be enabled with adb.'); }} />
                  {overlayMsg ? <Note>{overlayMsg}</Note> : null}
                </>
              )
            ) : null}
          </Card>
        ) : null}

        {backend.mode === 'direct' ? (
          <Card title="What raises an alert">
            <Note>The cameras' own AI tells people apart from animals, shadows and rain, so "people" alerts are the genuine ones. Every event stays searchable under Events either way.</Note>
            <Text style={[ui.label, { marginTop: 14 }]}>Alert for</Text>
            <View style={ui.row}>
              {['person', 'vehicle', 'animal', 'motion'].map((t) => {
                const on = alertTypes.includes(t);
                return <Btn key={t} small pill label={`${on ? '✓ ' : ''}${t === 'person' ? 'People' : t === 'motion' ? 'Any motion' : `${t[0].toUpperCase()}${t.slice(1)}s`}`} active={on} style={{ marginRight: 6, marginBottom: 6 }}
                  onPress={() => updatePrefs({ alertTypes: on ? alertTypes.filter((x) => x !== t) : [...alertTypes, t] })} />;
              })}
            </View>
            <Choice label="Loitering: alert when a person stays" value={String(settings.loiterSeconds ?? DEFAULT_LOITER)}
              onChange={(v) => updatePrefs({ loiterSeconds: Number(v) })}
              options={[{ value: '30', label: '30 s' }, { value: '60', label: '1 min' }, { value: '120', label: '2 min' }, { value: '300', label: '5 min' }, { value: '0', label: 'Off' }]}
              hint="Someone hanging around the gate or roof, rather than walking past." />
          </Card>
        ) : null}

        {backend.mode === 'direct' ? (
          <Card title="When someone enters a zone">
            <Note>A chime plays for every person in a door or intrusion zone. The alarm is only for intrusion.</Note>
            <Choice label="Loud alarm on the TV" value={settings.alarmSound === false ? 'off' : 'on'}
              onChange={(v) => updatePrefs({ alarmSound: v === 'on' })} options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
              hint="For people in an intrusion zone (Home; door zones only chime) or anywhere in your Away zone. Stops when you press View or ✕, or after 45 s." />
            <Choice label="Only count people standing in the zone (feet check)" value={settings.feetCheck === false ? 'off' : 'on'}
              onChange={(v) => updatePrefs({ feetCheck: v === 'on' })} options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
              hint="The TV looks at the picture and checks where the person's feet are, so someone walking in front of a wall or ledge is not an intruder. Adds 2–4 s. If it can't see anyone clearly it still alerts, without the loud alarm." />
            <Choice label="Open that camera full screen (when HomeCam is on screen)" value={settings.autoOpen === false ? 'off' : 'on'}
              onChange={(v) => updatePrefs({ autoOpen: v === 'on' })} options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} />
          </Card>
        ) : null}

        {backend.mode === 'direct' ? (
          <Card title="Home & Away schedule">
            <Choice label="Switch to Away automatically every night" value={(settings.schedule ?? DEFAULT_SCHEDULE).enabled ? 'on' : 'off'}
              onChange={(v) => updatePrefs({ schedule: { ...(settings.schedule ?? DEFAULT_SCHEDULE), enabled: v === 'on' } })}
              options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
              hint="Away uses each camera's Away zone (your property): every person there is an intruder. Back to Home in the morning. You can still switch by hand on the home screen." />
            {(settings.schedule ?? DEFAULT_SCHEDULE).enabled ? (
              <>
                <Choice label="Away from" value={String((settings.schedule ?? DEFAULT_SCHEDULE).awayFrom)}
                  onChange={(v) => updatePrefs({ schedule: { ...(settings.schedule ?? DEFAULT_SCHEDULE), awayFrom: Number(v) } })}
                  options={[22, 23, 0, 1, 2].map((h) => ({ value: String(h), label: hh(h) }))} />
                <Choice label="Back to Home at" value={String((settings.schedule ?? DEFAULT_SCHEDULE).awayTo)}
                  onChange={(v) => updatePrefs({ schedule: { ...(settings.schedule ?? DEFAULT_SCHEDULE), awayTo: Number(v) } })}
                  options={[4, 5, 6, 7].map((h) => ({ value: String(h), label: hh(h) }))} />
              </>
            ) : null}
            <Choice label="Night watch: alert for any person at night" value={watch.enabled ? 'on' : 'off'}
              onChange={(v) => updatePrefs({ watch: { ...watch, enabled: v === 'on' } })}
              options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
              hint="The red alert stays on screen until you dismiss it." />
            {watch.enabled ? (
              <>
                <Choice label="Starts at" value={String(watch.from)} onChange={(v) => updatePrefs({ watch: { ...watch, from: Number(v) } })}
                  options={hours.filter((h) => h >= 18 || h <= 1).map((h) => ({ value: String(h), label: hh(h) }))} />
                <Choice label="Ends at" value={String(watch.to)} onChange={(v) => updatePrefs({ watch: { ...watch, to: Number(v) } })}
                  options={hours.filter((h) => h >= 5 && h <= 8).map((h) => ({ value: String(h), label: hh(h) }))} />
              </>
            ) : null}
          </Card>
        ) : null}

        {backend.mode === 'direct' ? (
          <Card title="PIN lock">
            <Note>Asked before opening Settings and before switching from Away to Home.</Note>
            <View style={[ui.row, { marginTop: 8 }]}>
              <Field style={{ width: 180, marginRight: 8 }} label="" value={newPin} onChangeText={(v) => setNewPin(v.replace(/\D/g, '').slice(0, 4))} placeholder="4 digits" keyboardType="number-pad" secureTextEntry />
              <Btn small label={settings.pin ? 'Change PIN' : 'Set PIN'} disabled={newPin.length !== 4} onPress={() => { updatePrefs({ pin: newPin }); setNewPin(''); setPinMsg('✓ PIN saved'); }} style={{ marginRight: 8, alignSelf: 'center' }} />
              {settings.pin ? <Btn small label="Remove PIN" onPress={() => { updatePrefs({ pin: '' }); setPinMsg('PIN removed'); }} style={{ alignSelf: 'center' }} /> : null}
            </View>
            {pinMsg ? <Note tone="ok">{pinMsg}</Note> : null}
          </Card>
        ) : null}

        {srv && backend.mode === 'server' ? (
          <>
            <Card title="Phone notifications (ntfy)">
            <Note>Install the free “ntfy” app on your phone, subscribe to the same topic name, and alerts with a snapshot arrive even when HomeCam is closed. Pick a long, hard-to-guess topic name.</Note>
            <Field label="Topic name (empty = off)" value={srv.ntfy.topic} onChangeText={(v) => setSrv({ ...srv, ntfy: { ...srv.ntfy, topic: v.trim() } })} placeholder="homecam-7f3k2q9x" />
            <Field label="ntfy server" value={srv.ntfy.server} onChangeText={(v) => setSrv({ ...srv, ntfy: { ...srv.ntfy, server: v.trim() } })} />
            <Field label="Link opened from notifications (optional)" value={srv.publicUrl} onChangeText={(v) => setSrv({ ...srv, publicUrl: v.trim() })} placeholder="http://192.168.1.10:8080" />

            </Card>
            <Card title="Which events alert and record">
            <View style={[ui.row, { marginTop: 6 }]}>
              {(EVENT_TYPES as string[]).map((t) => {
                const on = srv.eventTypes.includes(t);
                return <Btn key={t} small pill label={`${on ? '✓ ' : ''}${t}`} active={on} style={{ marginRight: 6, marginBottom: 6 }}
                  onPress={() => setSrv({ ...srv, eventTypes: on ? srv.eventTypes.filter((x) => x !== t) : [...srv.eventTypes, t] })} />;
              })}
            </View>

            </Card>
            <Card title="Recording on the server">
            <View style={[ui.row, { alignItems: 'flex-start' }]}>
              <Field style={{ flex: 1, minWidth: 140, marginRight: 8 }} label="Keep recordings (days)" value={String(srv.retentionDays)} onChangeText={(v) => setSrv({ ...srv, retentionDays: parseInt(v, 10) || 1 })} keyboardType="number-pad" />
              <Field style={{ flex: 1, minWidth: 140, marginRight: 8 }} label="Max disk use (GB)" value={String(srv.maxStorageGB)} onChangeText={(v) => setSrv({ ...srv, maxStorageGB: parseInt(v, 10) || 1 })} keyboardType="number-pad" />
              <Field style={{ flex: 1, minWidth: 140 }} label="Event clip length (s)" value={String(srv.clipSeconds)} onChangeText={(v) => setSrv({ ...srv, clipSeconds: parseInt(v, 10) || 30 })} keyboardType="number-pad" />
            </View>

            </Card>
            <Card title="Security">
            <Field label="Access key for apps and browsers (empty = open on your home network)" value={srv.accessKey} onChangeText={(v) => setSrv({ ...srv, accessKey: v })} secureTextEntry />

            <View style={[ui.row, { marginTop: 16 }]}>
              <Btn kind="primary" label="Save server settings" onPress={saveServer} style={{ marginRight: 8 }} />
              <Btn label="Send test notification" onPress={testPush} />
            </View>
            {msg ? <Note tone={msg.startsWith('✓') ? 'ok' : 'danger'}>{msg}</Note> : null}
            </Card>
          </>
        ) : null}

        <Card title="About">
          <Text style={{ color: C.muted, fontSize: 13 * S }}>
            HomeCam 1.0 · streams only; videos are never stored on this device.
          </Text>
        </Card>
      </Page>
    </View>
  );
}
