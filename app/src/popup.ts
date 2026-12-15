// What the live pop-up over other apps says, per kind of detection.
import type { CamEvent } from './types';
import { fmtClock } from './ui';

export type PopupKind = 'away' | 'zone' | 'door' | 'night' | 'loiter' | 'normal';

const LOOK: Record<PopupKind, { badge: string; color: string; why: string; pulse: boolean }> = {
  away: { badge: 'Intruder', color: '#EF4444', why: 'Away mode', pulse: true },
  door: { badge: 'At the door', color: '#38BDF8', why: 'Someone at the door', pulse: false },
  zone: { badge: 'Intrusion', color: '#F97316', why: 'Person in an intrusion zone', pulse: true },
  night: { badge: 'Night watch', color: '#A855F7', why: 'Seen during night watch', pulse: false },
  loiter: { badge: 'Loitering', color: '#EAB308', why: 'Someone hanging around', pulse: false },
  normal: { badge: 'Activity', color: '#38BDF8', why: 'Detected', pulse: false },
};

export function popupFor(ev: CamEvent, kind: PopupKind) {
  const l = LOOK[kind];
  const what = ev.type === 'person' || ev.type === 'loitering' ? '' : `${ev.type[0].toUpperCase()}${ev.type.slice(1)} · `;
  return { title: ev.cameraName, badge: l.badge, color: l.color, pulse: l.pulse, detail: `${what}${l.why} · ${fmtClock(ev.start)}` };
}
