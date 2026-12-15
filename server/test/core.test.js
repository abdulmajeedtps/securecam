import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMockDevice } from './mock-devices.js';
import { DahuaClient, HikvisionClient, watchEvents, normalizeCamera, rtspUrl, dayRange } from '../../core/index.js';
import { parseNotifications } from '../../core/onvif.js';
import { authorization } from '../../core/http.js';

const dev = await startMockDevice();
after(() => dev.close());
const cam = (extra = {}) => normalizeCamera({
  name: 'Gate', brand: 'dahua', host: '127.0.0.1', httpPort: dev.port, port: 554, channel: 1,
  username: 'admin', password: 'secret123', ...extra,
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('camera model: presets, URLs, special characters in passwords', () => {
  const c = normalizeCamera({ brand: 'dahua', host: '192.168.1.108', channel: 3, username: 'admin', password: 'p@ss:w/rd#1' });
  assert.equal(c.mainPath, '/cam/realmonitor?channel=3&subtype=0');
  assert.equal(c.events, 'dahua');
  assert.equal(c.playback, 'dahua');
  assert.equal(rtspUrl(c, c.mainPath), 'rtsp://admin:p%40ss%3Aw%2Frd%231@192.168.1.108:554/cam/realmonitor?channel=3&subtype=0');
  const h = normalizeCamera({ brand: 'hikvision', host: '10.0.0.5', channel: 2 });
  assert.equal(h.subPath, '/Streaming/Channels/202');
  const custom = normalizeCamera({ brand: 'custom', mainPath: 'rtsp://10.0.0.9:8554/live', username: 'u', password: 'p' });
  assert.equal(custom.host, '10.0.0.9');
  assert.equal(rtspUrl(custom, custom.mainPath), 'rtsp://u:p@10.0.0.9:8554/live');
  // Password kept when editing without retyping it
  const edited = normalizeCamera({ name: 'New name' }, c);
  assert.equal(edited.password, 'p@ss:w/rd#1');
  assert.throws(() => normalizeCamera({ brand: 'custom' }), /main stream/);
});

test('digest auth header matches RFC 2617 example', () => {
  const h = authorization({
    username: 'Mufasa', password: 'Circle Of Life', method: 'GET', url: 'http://www.nowhere.org/dir/index.html',
    challenge: 'Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"',
    cnonce: '0a4f113b',
  });
  assert.match(h, /response="6629fae49393a05397450978507c4ef1"/);
});

test('Dahua: events stream (NVR channel routing, IVS person, stop)', async () => {
  const got = [];
  const stop = watchEvents(cam({ channel: 2 }), { onEvent: (e) => got.push(e), log: { warn() {} } });
  for (let i = 0; i < 50 && dev.openStreams === 0; i++) await wait(20);
  assert.ok(dev.openStreams > 0, 'event stream connected with digest auth');
  dev.dahuaEvent('VideoMotion', 'Start', 0); // channel 1: not ours
  dev.dahuaEvent('VideoMotion', 'Start', 1); // channel 2
  dev.dahuaEvent('CrossLineDetection', 'Start', 1, { Object: { ObjectType: 'Human' } });
  dev.dahuaEvent('NTPAdjustTime', 'Pulse', 1); // ignored
  dev.dahuaEvent('VideoMotion', 'Stop', 1);
  await wait(200);
  stop();
  assert.deepEqual(got.map((e) => [e.type, e.active, e.channel]), [
    ['motion', true, 2], ['line crossing (person)', true, 2], ['motion', false, 2],
  ]);
});

test('Dahua: PTZ and presets', async () => {
  const d = new DahuaClient(cam());
  await d.ptzMove('upleft', 5);
  await d.ptzStop();
  assert.ok(dev.calls.some((u) => u.includes('code=LeftUp&arg1=5&arg2=5')));
  assert.ok(dev.calls.some((u) => u.includes('action=stop') && u.includes('code=LeftUp')));
  assert.deepEqual(await d.ptzPresets(), [{ token: '1', name: 'Gate' }, { token: '2', name: 'Garden' }]);
});

test('Dahua: SD card / NVR recording search and playback URL', async () => {
  const d = new DahuaClient(cam({ port: 554 }));
  const { start, end } = dayRange('2026-12-11');
  const list = await d.findRecordings(start, end);
  assert.equal(list.length, 2);
  assert.equal(list[1].event, true);
  assert.deepEqual(list[1].events, ['person']);
  assert.equal(list[0].start.getHours(), 10);
  assert.ok(dev.calls.some((u) => u.includes('condition.StartTime=2026-12-11%2000%3A00%3A00')));
  assert.ok(dev.calls.some((u) => u.includes('action=destroy')));
  const url = d.playbackUrl(list[1].start);
  assert.match(url, /^rtsp:\/\/admin:secret123@127\.0\.0\.1:554\/cam\/playback\?channel=1&starttime=2026_12_11_11_02_10&endtime=2026_12_11_17_02_10$/);
});

test('Hikvision: alert stream, PTZ, recording search', async () => {
  const hcam = cam({ brand: 'hikvision', events: 'hikvision', ptz: 'hikvision', playback: 'hikvision' });
  const got = [];
  const stop = watchEvents(hcam, { onEvent: (e) => got.push(e), log: { warn() {} } });
  for (let i = 0; i < 50 && dev.openStreams === 0; i++) await wait(20);
  dev.hikEvent('videoloss', 'inactive'); // heartbeat
  dev.hikEvent('VMD', 'active', 1, 'human');
  dev.hikEvent('linedetection', 'active', 1, 'vehicle');
  dev.hikEvent('VMD', 'active', 2); // other channel
  dev.hikEvent('VMD', 'inactive', 1);
  await wait(200);
  stop();
  assert.deepEqual(got.map((e) => [e.type, e.active]), [['person', true], ['line crossing (vehicle)', true], ['motion', false]]);

  const h = new HikvisionClient(hcam);
  await h.ptzMove('right', 8);
  assert.deepEqual(await h.ptzPresets(), [{ token: '1', name: 'Door' }]);
  const { start, end } = dayRange('2026-12-11');
  const rec = await h.findRecordings(start, end);
  assert.equal(rec.length, 1);
  assert.deepEqual(rec[0].events, ['motion']);
  assert.match(h.playbackUrl(rec[0].start), /\/Streaming\/tracks\/101\?starttime=20261211T090000Z&endtime=20261211T150000Z$/);
});

test('ONVIF: notification parsing (motion, people, ignores initial state)', () => {
  const xml = `<s:Envelope><s:Body><tev:PullMessagesResponse>
  <wsnt:NotificationMessage><wsnt:Topic Dialect="x">tns1:RuleEngine/CellMotionDetector/Motion</wsnt:Topic>
   <wsnt:Message><tt:Message UtcTime="2026-12-11T06:00:00Z" PropertyOperation="Changed">
   <tt:Source><tt:SimpleItem Name="VideoSourceConfigurationToken" Value="VideoSource_1"/></tt:Source>
   <tt:Data><tt:SimpleItem Name="IsMotion" Value="true"/></tt:Data></tt:Message></wsnt:Message></wsnt:NotificationMessage>
  <wsnt:NotificationMessage><wsnt:Topic>tns1:RuleEngine/CellMotionDetector/Motion</wsnt:Topic>
   <wsnt:Message><tt:Message PropertyOperation="Initialized"><tt:Data><tt:SimpleItem Name="IsMotion" Value="false"/></tt:Data></tt:Message></wsnt:Message></wsnt:NotificationMessage>
  <wsnt:NotificationMessage><wsnt:Topic>tns1:RuleEngine/MyRuleDetector/PeopleDetect</wsnt:Topic>
   <wsnt:Message><tt:Message PropertyOperation="Changed"><tt:Data><tt:SimpleItem Name="State" Value="false"/></tt:Data></tt:Message></wsnt:Message></wsnt:NotificationMessage>
  </tev:PullMessagesResponse></s:Body></s:Envelope>`;
  const ev = parseNotifications(xml);
  assert.deepEqual(ev.map((e) => [e.type, e.active, e.source]), [['motion', true, 'VideoSource_1'], ['person', false, undefined]]);
});

test('camera identity: learns serials, finds cameras that got new IP addresses', async () => {
  const { compareSerials, newAddresses } = await import('../../core/identity.js');
  // First contact: everyone learns, except a camera whose address shows a serial another camera owns.
  const fresh = [{ id: 'a', host: '10.0.0.5' }, { id: 'b', host: '10.0.0.6', serial: 'S2' }, { id: 'c', host: '10.0.0.7' }];
  const r1 = compareSerials(fresh, new Map([['a', 'S1'], ['b', 'S2'], ['c', 'S2']]));
  assert.deepEqual([...r1.learned], [['a', 'S1']]);
  assert.equal(r1.lost.length, 0);
  // The router swapped addresses: Floor .5 → .7 and Front gate .7 → .8.
  const cams = [{ id: 'floor', host: '10.0.0.5', serial: 'F' }, { id: 'tower', host: '10.0.0.6', serial: 'T' }, { id: 'gate', host: '10.0.0.7', serial: 'G' }];
  const r2 = compareSerials(cams, new Map([['floor', ''], ['tower', 'T'], ['gate', 'F']]));
  assert.deepEqual(r2.lost.map((c) => c.id), ['floor', 'gate']);
  const moved = newAddresses(r2.lost, new Map([['F', '10.0.0.7'], ['T', '10.0.0.6'], ['G', '10.0.0.8']]));
  assert.deepEqual([...moved], [['floor', '10.0.0.7'], ['gate', '10.0.0.8']]);
  // A camera that is really unplugged stays where it was.
  assert.equal(newAddresses([cams[1]], new Map()).size, 0);
  // Editing the address by hand forgets the serial so it is learned again; other edits keep it.
  const base = normalizeCamera({ brand: 'dahua', host: '10.0.0.5', serial: 'F' });
  assert.equal(normalizeCamera({ name: 'X' }, base).serial, 'F');
  assert.equal(normalizeCamera({ host: '10.0.0.9' }, base).serial, undefined);
});
