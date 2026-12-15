// Entry point shared by the apps and the server.
import { DahuaClient } from './dahua.js';
import { HikvisionClient } from './hikvision.js';
import { OnvifClient } from './onvif.js';

export { DahuaClient, HikvisionClient, OnvifClient };
export { rtspUrl, PRESETS, presetList, normalizeCamera, EVENT_TYPES } from './camera.js';
export { dayRange, localDate } from './time.js';

const CLIENTS = { dahua: DahuaClient, hikvision: HikvisionClient, onvif: OnvifClient };

/**
 * Returns a driver for one feature of a camera.
 * @param {any} cam
 * @param {'events' | 'ptz' | 'playback'} feature
 * @returns {any}
 * feature: 'events' | 'ptz' | 'playback'; the camera's setting for it picks the protocol.
 */
export function driverFor(cam, feature) {
  const kind = cam[feature];
  if (!kind || kind === 'none' || kind === 'server') return null;
  if (feature === 'playback' && kind === 'onvif') return null;
  const Client = CLIENTS[kind];
  return Client ? new Client(cam) : null;
}

/**
 * Keeps a camera's event stream connected (reconnects with backoff). Returns stop().
 * @param {any} cam
 * @param {{ onEvent?: (ev: any) => void, onStatus?: (s: string) => void, log?: any }} [opts]
 * @returns {() => void}
 */
export function watchEvents(cam, { onEvent, onStatus, log = console } = {}) {
  const driver = driverFor(cam, 'events');
  if (!driver) return () => {};
  const controller = new AbortController();
  (async () => {
    let delay = 3000;
    while (!controller.signal.aborted) {
      try {
        onStatus?.('connecting');
        await driver.streamEvents({
          signal: controller.signal,
          onOpen: () => { delay = 3000; onStatus?.('connected'); },
          // NVRs report every channel on one stream; keep only this camera's channel.
          onEvent: (ev) => {
            if (ev.channel && cam.channel && ev.channel !== cam.channel) return;
            onEvent?.(ev);
          },
        });
      } catch (e) {
        if (!controller.signal.aborted) {
          log.warn?.(`[events ${cam.name}] ${e.message}`);
          onStatus?.(`error: ${e.message}`);
        }
      }
      if (controller.signal.aborted) break;
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 60000);
    }
    onStatus?.('off');
  })();
  return () => controller.abort();
}
