// Simulated Dahua and Hikvision devices for tests: Digest auth, event streams, PTZ and SD-card search.
import http from 'node:http';
import crypto from 'node:crypto';

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');

function digestOk(req, user, pass, realm) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Digest ')) return false;
  const p = {};
  for (const m of h.slice(7).matchAll(/(\w+)=(?:"([^"]*)"|([^\s,]*))/g)) p[m[1]] = m[2] ?? m[3];
  const ha1 = md5(`${user}:${realm}:${pass}`);
  const ha2 = md5(`${req.method}:${p.uri}`);
  const expected = md5(`${ha1}:${p.nonce}:${p.nc}:${p.cnonce}:${p.qop}:${ha2}`);
  return p.username === user && p.response === expected && p.uri === req.url;
}

export function startMockDevice({ port = 0, user = 'admin', pass = 'secret123' } = {}) {
  const realm = 'Login to MOCK';
  const calls = [];
  const streams = new Set();
  const server = http.createServer((req, res) => {
    if (!digestOk(req, user, pass, realm)) {
      res.writeHead(401, { 'WWW-Authenticate': `Digest realm="${realm}", qop="auth", nonce="${crypto.randomBytes(8).toString('hex')}", opaque="abc"` });
      return res.end('Unauthorized');
    }
    calls.push(req.url);
    const url = new URL(req.url, 'http://x');

    // ---- Dahua ----
    if (url.pathname === '/cgi-bin/eventManager.cgi') {
      res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=myboundary' });
      streams.add(res);
      req.on('close', () => streams.delete(res));
      res.write('--myboundary\r\nContent-Type: text/plain\r\nContent-Length: 9\r\n\r\nHeartbeat\r\n');
      return undefined;
    }
    if (url.pathname === '/cgi-bin/ptz.cgi') {
      if (url.searchParams.get('action') === 'getPresets') return res.end('presets[0].Index=1\r\npresets[0].Name=Gate\r\npresets[1].Index=2\r\npresets[1].Name=Garden\r\n');
      return res.end('OK\r\n');
    }
    if (url.pathname === '/cgi-bin/mediaFileFind.cgi') {
      const a = url.searchParams.get('action');
      if (a === 'factory.create') return res.end('result=3021\r\n');
      if (a === 'findFile') return res.end('OK\r\n');
      if (a === 'findNextFile') {
        if (res.req.mockServed) return res.end('found=0\r\n');
        const day = '2026-12-11';
        return res.end([
          'found=2',
          `items[0].Channel=0`, `items[0].StartTime=${day} 10:00:00`, `items[0].EndTime=${day} 10:30:00`, 'items[0].Type=dav', 'items[0].Length=104857600', 'items[0].Flags[0]=Timing',
          `items[1].Channel=0`, `items[1].StartTime=${day} 11:02:10`, `items[1].EndTime=${day} 11:03:40`, 'items[1].Type=dav', 'items[1].Events[0]=SmartMotionHuman', 'items[1].Flags[0]=Event',
        ].join('\r\n'));
      }
      return res.end('OK\r\n');
    }

    // ---- Hikvision ----
    if (url.pathname === '/ISAPI/Event/notification/alertStream') {
      res.writeHead(200, { 'Content-Type': 'multipart/mixed; boundary=boundary' });
      streams.add(res);
      req.on('close', () => streams.delete(res));
      return undefined;
    }
    if (url.pathname === '/ISAPI/ContentMgmt/search') {
      return res.end(`<?xml version="1.0" encoding="UTF-8"?><CMSearchResult version="2.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">
<responseStatusStrg>OK</responseStatusStrg><numOfMatches>1</numOfMatches><matchList>
<searchMatchItem><sourceID>{0000}</sourceID><trackID>101</trackID><timeSpan><startTime>2026-12-11T09:00:00Z</startTime><endTime>2026-12-11T09:10:00Z</endTime></timeSpan>
<mediaSegmentDescriptor><contentType>video</contentType><playbackURI>rtsp://x/Streaming/tracks/101/?starttime=20261211T090000Z</playbackURI></mediaSegmentDescriptor>
<metadataMatches><metadataDescriptor>recordType.meta.std-cgi.com/VMD</metadataDescriptor></metadataMatches></searchMatchItem></matchList></CMSearchResult>`);
    }
    if (url.pathname.startsWith('/ISAPI/PTZCtrl/')) {
      if (url.pathname.endsWith('/presets')) return res.end('<PTZPresetList><PTZPreset><enabled>true</enabled><id>1</id><presetName>Door</presetName></PTZPreset><PTZPreset><enabled>false</enabled><id>2</id><presetName>x</presetName></PTZPreset></PTZPresetList>');
      return res.end('<ResponseStatus><statusCode>1</statusCode></ResponseStatus>');
    }
    res.writeHead(404).end('not found');
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        calls,
        /** Sends a Dahua event to all connected event streams. */
        dahuaEvent(code, action, index = 0, data) {
          const body = `Code=${code};action=${action};index=${index}${data ? `;data=${JSON.stringify(data, null, 1)}` : ''}`;
          for (const s of streams) s.write(`--myboundary\r\nContent-Type: text/plain\r\nContent-Length: ${body.length}\r\n\r\n${body}\r\n`);
        },
        hikEvent(eventType, state, channel = 1, target = '') {
          const xml = `<?xml version="1.0" encoding="UTF-8"?><EventNotificationAlert version="2.0"><channelID>${channel}</channelID><eventType>${eventType}</eventType><eventState>${state}</eventState>${target ? `<targetType>${target}</targetType>` : ''}</EventNotificationAlert>`;
          for (const s of streams) s.write(`--boundary\r\nContent-Type: application/xml; charset="UTF-8"\r\nContent-Length: ${xml.length}\r\n\r\n${xml}\r\n`);
        },
        get openStreams() { return streams.size; },
        close() {
          for (const s of streams) s.destroy();
          server.closeAllConnections?.();
          server.close();
        },
      });
    });
  });
}
