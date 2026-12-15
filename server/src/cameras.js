// Camera list storage. The camera model itself lives in ../../core (shared with the apps).
import path from 'node:path';
import { DATA, readJson, writeJson } from './store.js';
import { normalizeCamera } from '../../core/camera.js';

export { rtspUrl, presetList } from '../../core/camera.js';

export class CameraStore {
  constructor() {
    this.file = path.join(DATA, 'cameras.json');
    this.cameras = readJson(this.file, []);
    this.listeners = new Set();
  }

  onChange(fn) {
    this.listeners.add(fn);
  }

  save() {
    writeJson(this.file, this.cameras);
    for (const fn of this.listeners) fn(this.cameras);
  }

  list() {
    return this.cameras;
  }

  get(id) {
    return this.cameras.find((c) => c.id === id);
  }

  /** Version safe to send to apps: no password. */
  static public(c) {
    const { password, ...rest } = c;
    return { ...rest, hasPassword: Boolean(password) };
  }

  normalize(input, existing = {}) {
    return normalizeCamera(input, existing, this.cameras.length);
  }

  add(input) {
    const cam = this.normalize(input);
    this.cameras.push(cam);
    this.save();
    return cam;
  }

  update(id, input) {
    const i = this.cameras.findIndex((c) => c.id === id);
    if (i < 0) return null;
    this.cameras[i] = this.normalize(input, this.cameras[i]);
    this.save();
    return this.cameras[i];
  }

  remove(id) {
    const before = this.cameras.length;
    this.cameras = this.cameras.filter((c) => c.id !== id);
    if (this.cameras.length !== before) this.save();
    return this.cameras.length !== before;
  }

  reorder(ids) {
    const byId = new Map(this.cameras.map((c) => [c.id, c]));
    const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
    const rest = this.cameras.filter((c) => !ids.includes(c.id));
    this.cameras = [...ordered, ...rest];
    this.save();
  }
}
