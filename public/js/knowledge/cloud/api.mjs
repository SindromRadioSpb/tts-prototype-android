// The page's only way to the server. Nothing about books goes into an address except their fingerprints.
const BASE = '/api/me/library';
export const session = { user: null, csrf: null };
const wait = ms => new Promise(ok => setTimeout(ok, ms));
const problem = (code, extra) => Object.assign(new Error(code), { code, ...extra });

async function request(url, { method = 'GET', body, headers = {}, signal, keepalive, tries = 3, timeout = 15000 } = {}) {
  for (let i = 1; ; i++) {
    let r, data = null;
    try {
      r = await fetch(url, { method, keepalive, credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer',
        signal: signal ? AbortSignal.any?.([signal, AbortSignal.timeout(timeout)]) || signal : AbortSignal.timeout(timeout),
        headers: { ...(method !== 'GET' && session.csrf ? { 'X-LP-CSRF': session.csrf } : {}), ...(body instanceof Blob ? { 'Content-Type': 'application/octet-stream' } : body ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: body instanceof Blob ? body : body ? JSON.stringify(body) : undefined });
      if (r.status === 304) return { status: 304, headers: r.headers, data: null };
      data = await r.json().catch(() => null);
    } catch (e) {
      if (signal?.aborted) throw e;
      if (i < tries) { await wait(400 * i); continue; }
      throw problem('OFFLINE');
    }
    // A restart of the server for a new release takes a few seconds; its proxy answers 502, 503 or a bare 404 meanwhile.
    const away = [502, 503, 504].includes(r.status) || (r.status === 404 && !data);
    if (away && i < tries) { await wait(700 * i); continue; }
    if (r.ok && data) return { status: r.status, headers: r.headers, data };
    if (r.status === 401) document.dispatchEvent(new CustomEvent('lib-signed-out'));
    throw problem(data?.error || (away ? 'OFFLINE' : 'FAILED'), { status: r.status });
  }
}
// OFFLINE: no network. AWAY: the server is there but cannot say who is signed in.
export async function me() {
  const r = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(10000) }).catch(() => null);
  if (!r) throw problem('OFFLINE');
  const data = await r.json().catch(() => null);
  if (r.status >= 500 || (!data && !r.ok)) throw problem('AWAY');
  session.user = (r.ok && data?.user) || null; session.csrf = (r.ok && data?.csrf) || null;
  return session.user;
}
export const raw = (path, options) => request(BASE + path, options);
export const get = async (path, options) => (await request(BASE + path, options)).data;
export const send = async (method, path, body, options) => (await request(BASE + path, { ...options, method, body })).data;
export const site = async (method, path, body) => (await request(path, { method, body })).data;
