// Tiny namespace-agnostic XML helpers (enough for ISAPI and ONVIF SOAP responses).

const re = (name) => new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?(?:/>|>([\\s\\S]*?)</(?:[\\w-]+:)?${name}\\s*>)`, 'g');

/** Inner text of all elements with this local name. */
export function all(xml, name) {
  return [...String(xml).matchAll(re(name))].map((m) => m[1] ?? '');
}

/** Inner text of the first element with this local name (or undefined). */
export function one(xml, name) {
  return all(xml, name)[0];
}

/** Trimmed, entity-decoded text of the first element. */
export function text(xml, name) {
  const v = one(xml, name);
  return v === undefined ? undefined : decode(v.replace(/<[^>]+>/g, '').trim());
}

/** Value of an attribute on the first element with this local name. */
export function attr(xml, name, attribute) {
  const m = String(xml).match(new RegExp(`<(?:[\\w-]+:)?${name}\\s[^>]*?\\b${attribute}="([^"]*)"`));
  return m ? decode(m[1]) : undefined;
}

/** All opening tags (with attributes) of an element, e.g. SimpleItem Name/Value pairs. */
export function tags(xml, name) {
  return [...String(xml).matchAll(new RegExp(`<(?:[\\w-]+:)?${name}\\s([^>]*?)/?>`, 'g'))].map((m) => {
    const attrs = {};
    for (const a of m[1].matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[a[1].replace(/^.*:/, '')] = decode(a[2]);
    return attrs;
  });
}

export function decode(s) {
  return String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

export function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
