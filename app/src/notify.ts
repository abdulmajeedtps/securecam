// Phone alerts without a server: the TV posts each alert to ntfy (https://ntfy.sh), and the
// free ntfy phone app, subscribed to the same private topic, shows it anywhere in the world.
// Only the camera name, event and time are sent, never video or passwords.
import type { CamEvent } from './types';

export type PhoneAlerts = { topic: string; server?: string };

export function newTopic() {
  const abc = 'abcdefghijkmnpqrstuvwxyz23456789';
  let s = 'homecam-';
  for (let i = 0; i < 14; i++) s += abc[Math.floor(Math.random() * abc.length)];
  return s;
}

export async function sendPhoneAlert(cfg: PhoneAlerts, a: { title: string; message: string; urgent: boolean; tags?: string[] }) {
  const base = (cfg.server || 'https://ntfy.sh').replace(/\/+$/, '');
  const res = await fetch(`${base}/${encodeURIComponent(cfg.topic)}`, {
    method: 'POST',
    body: a.message,
    headers: {
      Title: a.title,
      Priority: a.urgent ? '5' : '3',
      Tags: (a.tags ?? [a.urgent ? 'rotating_light' : 'bell']).join(','),
    },
  });
  if (!res.ok) throw new Error(`ntfy answered ${res.status}`);
}

export function describe(ev: CamEvent, kind: 'zone' | 'door' | 'away' | 'night' | 'offline' | 'storage' | 'normal') {
  const time = new Date(ev.start).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  switch (kind) {
    case 'door': return { title: `At the door · ${ev.cameraName}`, message: `Someone at the door at ${time}.`, urgent: false, tags: ['door'] };
    case 'zone': return { title: `INTRUSION · ${ev.cameraName}`, message: `Person in an intrusion zone at ${time}: intruder, or a child in danger.`, urgent: true, tags: ['rotating_light'] };
    case 'away': return { title: `INTRUDER · ${ev.cameraName}`, message: `Person seen at ${time} while the house is set to Away.`, urgent: true, tags: ['rotating_light'] };
    case 'offline': return { title: `CAMERA OFFLINE · ${ev.cameraName}`, message: `Stopped answering at ${time}: power or network cut, or tampering.`, urgent: true, tags: ['warning'] };
    case 'storage': return { title: `SD card problem · ${ev.cameraName}`, message: 'Card missing, failed or full: recordings may stop.', urgent: false, tags: ['floppy_disk'] };
    case 'night': return { title: `Night: ${ev.type} · ${ev.cameraName}`, message: `${ev.type} at ${time}.`, urgent: true, tags: ['crescent_moon'] };
    default: return { title: `${ev.type[0].toUpperCase()}${ev.type.slice(1)} · ${ev.cameraName}`, message: `${ev.type} at ${time}.`, urgent: false };
  }
}
