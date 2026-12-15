// Cameras store recordings in their own local time (no time zone). We assume the camera's clock
// is set to the same time zone as the phone/TV/server, which is how DMSS behaves too.

export const pad2 = (n) => String(n).padStart(2, '0');

/** Formats a Date as device local time: deviceTime(d, '-', ' ', ':') → "2026-12-11 10:05:00". */
export function deviceTime(d, dateSep, mid, timeSep) {
  return `${d.getFullYear()}${dateSep}${pad2(d.getMonth() + 1)}${dateSep}${pad2(d.getDate())}`
    + `${mid}${pad2(d.getHours())}${timeSep}${pad2(d.getMinutes())}${timeSep}${pad2(d.getSeconds())}`;
}

/** Start and end of a local calendar day. */
export function dayRange(date) {
  const d = typeof date === 'string' ? new Date(`${date}T00:00:00`) : new Date(date);
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0);
  const end = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59);
  return { start, end };
}

export const localDate = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
