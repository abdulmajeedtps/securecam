// Camera identity by serial number. Routers can hand cameras new IP addresses (DHCP); the serial never changes.

/**
 * cams: [{ id, host, serial? }]; seen: Map(camId → serial answering at its address, or '' if unreachable).
 * learned: cameras whose serial we can remember now (first contact, serial not owned by another camera).
 * lost: cameras with a known serial that is not at their address (unreachable, or another camera answers).
 */
export function compareSerials(cams, seen) {
  const learned = new Map();
  const lost = [];
  for (const cam of cams) {
    const sn = seen.get(cam.id) || '';
    if (!sn) { if (cam.serial) lost.push(cam); continue; }
    if (!cam.serial) {
      if (!cams.some((o) => o.id !== cam.id && o.serial === sn)) learned.set(cam.id, sn);
    } else if (cam.serial !== sn) {
      lost.push(cam);
    }
  }
  return { learned, lost };
}

/** found: Map(serial → host) from a network scan. Returns Map(camId → new host). */
export function newAddresses(lost, found) {
  const moved = new Map();
  for (const cam of lost) {
    const host = found.get(cam.serial);
    if (host && host !== cam.host) moved.set(cam.id, host);
  }
  return moved;
}
