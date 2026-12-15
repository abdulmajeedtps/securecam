// URL parsing without the URL class (React Native's URL is incomplete).

/** "http://user@host:80/a/b?x=1" → { scheme, host, port, path } (path includes the query). */
export function splitUrl(url) {
  const m = String(url).match(/^([a-z][a-z0-9+.-]*):\/\/(?:[^@/?#]*@)?(\[[^\]]+\]|[^:/?#]*)(?::(\d+))?([^#]*)/i);
  if (!m) throw new Error(`Invalid URL: ${url}`);
  return { scheme: m[1].toLowerCase(), host: m[2], port: m[3] ? Number(m[3]) : undefined, path: m[4] || '/' };
}

/** Replaces host and port of a URL, keeping the path. */
export function withHost(url, host, port) {
  const u = splitUrl(url);
  return `${u.scheme}://${host}${port ? `:${port}` : ''}${u.path}`;
}

/** AbortSignal that fires after ms, optionally combined with another signal (works on React Native). */
export function timeoutSignal(ms, signal) {
  if (!ms) return signal;
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  if (signal) {
    if (signal.aborted) c.abort();
    else signal.addEventListener('abort', () => { clearTimeout(t); c.abort(); });
  }
  return c.signal;
}
