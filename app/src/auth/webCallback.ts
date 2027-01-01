// A code removed only after mounting the layout can reappear on Back or
// reload. Keep the original callback in memory just until AuthProvider takes
// it. Never put it in a new route, storage, analytics or an error message.
const callbackKeys = ['code', 'error', 'errorCode', 'error_code', 'error_description',
  'access_token', 'refresh_token', 'id_token', 'provider_token', 'provider_refresh_token', 'token_hash'];
const relatedKeys = ['expires_at', 'expires_in', 'token_type', 'type', 'sb'];

export function clearWebCallback(): string | null {
  if (typeof window === 'undefined' || !window.location?.href) return null;
  const url = new URL(window.location.href);
  if (url.pathname !== '/') return null;
  const hash = new URLSearchParams(url.hash.slice(1));
  const inHash = callbackKeys.some(key => hash.has(key));
  if (!inHash && !callbackKeys.some(key => url.searchParams.has(key))) return null;
  const original = url.href;
  let changedHash = false;
  for (const key of [...callbackKeys, ...relatedKeys]) {
    url.searchParams.delete(key);
    if (hash.has(key)) {
      hash.delete(key);
      changedHash = true;
    }
  }
  if (changedHash) url.hash = hash.toString();
  window.history.replaceState(window.history.state, '', url.toString());
  return original;
}

let initial = typeof document === 'undefined' ? null : clearWebCallback();

export function takeWebCallback() {
  const value = initial;
  initial = null;
  return value;
}
