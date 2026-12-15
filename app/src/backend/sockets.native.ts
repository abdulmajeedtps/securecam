// Raw TCP for the Dahua DVRIP protocol (port 37777): PTZ, SD-card search and alerts
// on cameras that have no HTTP API. Web builds use sockets.ts (no raw TCP in browsers).
import TcpSocket from 'react-native-tcp-socket';
import { setSocketFactory } from '../../../core/dvrip.js';

setSocketFactory((host: string, port: number, opts?: { timeoutMs?: number }) =>
  TcpSocket.createConnection({ host, port, ...(opts?.timeoutMs ? { connectTimeout: opts.timeoutMs } : {}) }, () => {}));
