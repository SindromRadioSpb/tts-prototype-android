'use strict';
// OAuth 2.1 for a person's own AI assistant (spec 2026-12-10-personal-dot-studio-design §7.2; migration 123).
// Written by hand on purpose (plan decision 2): open dynamic client registration, authorization code + PKCE
// S256, refresh with rotation, revocation, one scope "orders". The person signs in with Google (accounts for
// everyone, 3.11.968) and presses "Allow". Codes and tokens are opaque; only their sha256 is stored. A token
// reaches only its own user's orders and is never an app session. One active connection per person.
const crypto = require('node:crypto');
const express = require('express');
const { withTxnLock } = require('../db/txnLock');

const REQUEST_TTL_MS = 10 * 60 * 1000;
const CODE_TTL_MS = 2 * 60 * 1000;
const ACCESS_TTL_S = 3600;
const REFRESH_TTL_MS = 30 * 24 * 3600 * 1000;
const SCOPE = 'orders';
// The owner's editorial connector (plan 2026-12-11-editor-connector): its own resource and scope, owner only.
const EDITOR_SCOPE = 'editor';
const STATE_MAX = 4096;
const CONNECTIONS_MAX = 5;
const MCP_PATH = '/mcp/assistant';
const PR_PATH = '/.well-known/oauth-protected-resource' + MCP_PATH;
const EDITOR_MCP_PATH = '/mcp/editor';
const EDITOR_PR_PATH = '/.well-known/oauth-protected-resource' + EDITOR_MCP_PATH;
const AS_PATH = '/.well-known/oauth-authorization-server';

const run = (db, sql, p = []) => new Promise((res, rej) => db.run(sql, p, function (e) { e ? rej(e) : res(this); }));
const get = (db, sql, p = []) => new Promise((res, rej) => db.get(sql, p, (e, r) => e ? rej(e) : res(r)));
const all = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r || [])));
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const rnd = (n = 32) => crypto.randomBytes(n).toString('base64url');
const later = (now, ms) => new Date(Date.parse(now) + ms).toISOString();

function redirectAllowed(u) {
  let url; try { url = new URL(String(u)); } catch (_) { return false; }
  if (url.hash) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}
// Editor rights reach every reader (review I1, 2026-12-11): an editor code goes only to a known assistant's callback,
// so a lookalike client registered by anyone cannot phish the owner into handing them out.
// Keep the Muse exception scoped to Meta's exact callback, not the whole host.
const EDITOR_REDIRECT_HOSTS = new Set(['claude.ai', 'claude.com', 'chatgpt.com']);
const MUSE_EDITOR_REDIRECT_URI = 'https://agent.meta.ai/api/hatch/oauth/callback';
function editorRedirectAllowed(u) {
  if (u === MUSE_EDITOR_REDIRECT_URI) return true;
  let url; try { url = new URL(String(u)); } catch (_) { return false; }
  if (url.protocol === 'https:') return EDITOR_REDIRECT_HOSTS.has(url.hostname);
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}
function withParams(uri, params) {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.searchParams.set(k, v);
  return u.toString();
}
const tokenError = (res, error, status = 400) => res.status(status).set('Cache-Control', 'no-store').json({ error });

function createAssistantOAuth({ db, now = () => new Date().toISOString() }) {
  const d = () => (typeof db === 'function' ? db() : db);
  // Listeners told the ids of connections that stop living (the editor connector revokes its news editor).
  const retireHooks = [];
  const onRetire = fn => { retireHooks.push(fn); };
  const told = async ids => { for (const fn of retireHooks) { try { await fn(ids); } catch (_) {} } };

  async function issueTokens(conn, scope = SCOPE) {
    const access = rnd(), refresh = rnd(), at = now();
    await run(d(), 'INSERT INTO assistant_tokens(token_sha256,connection_id,user_id,kind,expires_at) VALUES(?,?,?,?,?)',
      [sha(access), conn.connection_id, conn.user_id, 'access', later(at, ACCESS_TTL_S * 1000)]);
    await run(d(), 'INSERT INTO assistant_tokens(token_sha256,connection_id,user_id,kind,expires_at) VALUES(?,?,?,?,?)',
      [sha(refresh), conn.connection_id, conn.user_id, 'refresh', later(at, REFRESH_TTL_MS)]);
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_S, refresh_token: refresh, scope };
  }

  // With a name (Ф1.2a): only that assistant's connections of scope orders; without one — every connection, as before.
  async function revokeForUser(userId, clientName) {
    if (clientName != null) {
      const ids = (await all(d(), "SELECT connection_id FROM assistant_connections WHERE user_id=? AND scope='orders' AND client_name=? AND revoked_at IS NULL",
        [userId, String(clientName)])).map(r => r.connection_id);
      return retire(ids);
    }
    const at = now();
    const ids = (await all(d(), 'SELECT connection_id FROM assistant_connections WHERE user_id=? AND revoked_at IS NULL', [userId])).map(r => r.connection_id);
    // Revocation also drops the connection's pending plan drafts. It must
    // never become part of another request's transaction on this connection.
    await withTxnLock(async () => {
      await run(d(), 'UPDATE assistant_connections SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL', [at, userId]);
      await run(d(), 'DELETE FROM assistant_tokens WHERE user_id=?', [userId]);
    });
    if (ids.length) await told(ids);
  }

  // 2026-12-11 owner: several connections side by side (ChatGPT, the OpenAI plugin dashboard, …). Only the same
  // registration approving again replaces its own: the dashboard registers with ChatGPT's very name and redirect
  // (seen live), so nothing else tells two clients apart. At most CONNECTIONS_MAX live; a new one retires the oldest.
  async function retire(ids) {
    if (!ids.length) return;
    const at = now(), q = ids.map(() => '?').join(',');
    await withTxnLock(async () => {
      await run(d(), `UPDATE assistant_connections SET revoked_at=? WHERE connection_id IN (${q}) AND revoked_at IS NULL`, [at, ...ids]);
      await run(d(), `DELETE FROM assistant_tokens WHERE connection_id IN (${q})`, ids);
    });
    await told(ids);
  }
  // The limit of live connections counts within one scope: editor connections never push out the person's own.
  async function liveConnections(userId, scope = SCOPE) {
    return all(d(), `SELECT connection_id, client_id, client_name, display_name, created_at FROM assistant_connections
      WHERE user_id=? AND scope=? AND revoked_at IS NULL ORDER BY created_at DESC, rowid DESC`, [userId, scope]);
  }
  const sameClient = (c, r) => c.client_id === r.client_id;

  // The person's assistants (scope orders), one per name — reconnecting makes a new row under the same name; the freshest
  // row speaks for the name. Editor connections are not "the assistant" of the page and the materials.
  async function assistants(userId) {
    const rows = await all(d(), `SELECT connection_id, client_id, client_name, display_name, created_at, last_seen_at FROM assistant_connections
      WHERE user_id=? AND scope='orders' AND revoked_at IS NULL ORDER BY created_at DESC, rowid DESC`, [userId]);
    const byName = new Map();
    for (const r of rows) {
      const b = byName.get(r.client_name);
      if (!b) byName.set(r.client_name, { ...r });
      else if (r.last_seen_at && (!b.last_seen_at || r.last_seen_at > b.last_seen_at)) b.last_seen_at = r.last_seen_at;
    }
    return [...byName.values()];
  }
  // Ф1.2a (spec 2026-12-16 Д1): orders go to the assistant the person chose; until they choose (or when the chosen one
  // is no longer connected) — to the one active most recently, so nobody's queue stops waiting for a choice.
  async function receiverOf(userId, list) {
    if (!list.length) return null;
    const pick = await get(d(), 'SELECT client_name FROM assistant_receiver WHERE user_id=?', [userId]);
    const chosen = pick && list.find(c => c.client_name === pick.client_name);
    if (chosen) return chosen;
    return list.slice().sort((a, b) => String(b.last_seen_at || '').localeCompare(String(a.last_seen_at || '')))[0];
  }
  const view = c => ({ ...c, assistant_name: c.display_name || c.client_name });
  async function connection(userId) {
    const r = await receiverOf(userId, await assistants(userId));
    return r ? view(r) : null;
  }
  async function connections(userId) {
    const list = await assistants(userId), r = await receiverOf(userId, list);
    return list.map(c => ({ client_name: c.client_name, assistant_name: c.display_name || c.client_name, created_at: c.created_at,
      last_seen_at: c.last_seen_at, receiver: !!r && c.client_name === r.client_name }))
      .sort((a, b) => Number(b.receiver) - Number(a.receiver));
  }
  async function setReceiver(userId, clientName) {
    const name = String(clientName || '');
    if (!(await assistants(userId)).some(c => c.client_name === name)) return { ok: false, error: 'UNKNOWN_ASSISTANT' };
    await run(d(), `INSERT INTO assistant_receiver(user_id, client_name, chosen_at) VALUES(?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET client_name=excluded.client_name, chosen_at=excluded.chosen_at`, [userId, name, now()]);
    return { ok: true };
  }
  // The person's own name for their assistant: one line, at most 40 characters. null when there is no connection.
  // It names the receiver (every live connection of that assistant), not the others.
  async function rename(userId, name) {
    const c = await connection(userId);
    if (!c) return null;
    await run(d(), "UPDATE assistant_connections SET display_name=? WHERE user_id=? AND scope='orders' AND client_name=? AND revoked_at IS NULL", [name, userId, c.client_name]);
    return connection(userId);
  }

  // Bearer → { user_id, connection_id, client_name, scope } for a live access token of a live connection of `scope`;
  // else null. An editor connection works only while its user is the owner (checked on every call).
  async function verifyBearer(req, { scope = SCOPE } = {}) {
    const m = /^Bearer\s+([A-Za-z0-9_\-.~+/]+=*)$/.exec(String(req.get('authorization') || ''));
    if (!m) return null;
    const at = now();
    const r = await get(d(), `SELECT t.user_id, t.connection_id, c.client_name, c.scope, u.role FROM assistant_tokens t
      JOIN assistant_connections c ON c.connection_id=t.connection_id LEFT JOIN users u ON u.id=t.user_id
      WHERE t.token_sha256=? AND t.kind='access' AND t.expires_at > ? AND c.revoked_at IS NULL`, [sha(m[1]), at]);
    if (!r || r.scope !== scope) return null;
    if (scope === EDITOR_SCOPE && String(r.role || '').toLowerCase() !== 'owner') return null;
    await run(d(), 'UPDATE assistant_connections SET last_seen_at=? WHERE connection_id=?', [at, r.connection_id]);
    return { user_id: r.user_id, connection_id: r.connection_id, client_name: r.client_name, scope: r.scope };
  }

  function install(rawApp, { origin, requireUser, requireCsrf, limiter = (req, res, next) => next(), grantStudy = null }) {
    const app = require('./safeRoutes').safeRoutes(rawApp, () => ({ error: 'server_error' }));
    const json = express.json({ limit: '16kb' });
    const form = express.urlencoded({ extended: false, limit: '16kb' });
    const meta = (req) => {
      const o = origin(req);
      return {
        issuer: o, authorization_endpoint: o + '/assistant-oauth/authorize', token_endpoint: o + '/assistant-oauth/token',
        registration_endpoint: o + '/assistant-oauth/register', revocation_endpoint: o + '/assistant-oauth/revoke',
        response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], scopes_supported: [SCOPE, EDITOR_SCOPE],
      };
    };
    app.get(PR_PATH, (req, res) => res.set('Cache-Control', 'no-store').json({
      resource: origin(req) + MCP_PATH, authorization_servers: [origin(req)], scopes_supported: [SCOPE], bearer_methods_supported: ['header'] }));
    app.get(EDITOR_PR_PATH, (req, res) => res.set('Cache-Control', 'no-store').json({
      resource: origin(req) + EDITOR_MCP_PATH, authorization_servers: [origin(req)], scopes_supported: [EDITOR_SCOPE], bearer_methods_supported: ['header'] }));
    app.get(AS_PATH, (req, res) => res.set('Cache-Control', 'no-store').json(meta(req)));

    app.post('/assistant-oauth/register', limiter, json, async (req, res) => {
      const b = req.body || {};
      const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.map(String) : [];
      if (!uris.length || uris.length > 5 || !uris.every(redirectAllowed)) return res.status(400).json({ error: 'invalid_redirect_uri' });
      const name = String(b.client_name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80);
      const id = 'ac_' + rnd(18);
      await run(d(), 'INSERT INTO assistant_oauth_clients(client_id,client_name,redirect_uris_json,created_at) VALUES(?,?,?,?)', [id, name, JSON.stringify(uris), now()]);
      res.status(201).set('Cache-Control', 'no-store').json({ client_id: id, client_name: name, redirect_uris: uris,
        token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] });
    });

    const client = id => get(d(), 'SELECT * FROM assistant_oauth_clients WHERE client_id=?', [String(id || '')]);

    // Errors before the redirect URI is trusted are shown here; after that they go back to the client.
    app.get('/assistant-oauth/authorize', limiter, async (req, res) => {
      const q = req.query || {};
      const c = await client(q.client_id);
      if (!c) return res.status(400).type('text').send('invalid_client');
      const uris = JSON.parse(c.redirect_uris_json);
      if (!uris.includes(String(q.redirect_uri || ''))) return res.status(400).type('text').send('invalid_redirect_uri');
      const resource = q.resource ? String(q.resource) : null;
      const byResource = { [origin(req) + MCP_PATH]: SCOPE, [origin(req) + EDITOR_MCP_PATH]: EDITOR_SCOPE };
      if (resource && !byResource[resource]) return res.status(400).type('text').send('invalid_target');
      const back = e => res.redirect(302, withParams(q.redirect_uri, { error: e, state: q.state }));
      if (q.response_type !== 'code') return back('unsupported_response_type');
      if (q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(String(q.code_challenge || ''))) {
        return res.status(400).type('text').send('invalid_request: PKCE S256 required');
      }
      // One scope per request: from the resource, or from scope when no resource is named; never both kinds at once.
      const asked = q.scope ? [...new Set(String(q.scope).split(/\s+/).filter(Boolean))] : [];
      if (asked.length > 1 || (asked.length && ![SCOPE, EDITOR_SCOPE].includes(asked[0]))) return back('invalid_scope');
      const scope = resource ? byResource[resource] : (asked[0] || SCOPE);
      if (asked.length && asked[0] !== scope) return back('invalid_scope');
      if (scope === EDITOR_SCOPE && !editorRedirectAllowed(q.redirect_uri)) return res.status(400).type('text').send('invalid_redirect_uri: not allowed for the editor connector');
      // state goes back byte for byte (the OpenAI dashboard sends a long base64 JSON); too long is refused, never cut.
      if (q.state != null && String(q.state).length > STATE_MAX) return res.status(400).type('text').send('invalid_request: state too long');
      const id = rnd(16);
      await run(d(), 'INSERT INTO assistant_oauth_requests(id,client_id,redirect_uri,state,code_challenge,resource,scope,expires_at) VALUES(?,?,?,?,?,?,?,?)',
        [id, c.client_id, String(q.redirect_uri), q.state == null ? null : String(q.state), String(q.code_challenge), resource, scope, later(now(), REQUEST_TTL_MS)]);
      res.redirect(302, '/assistant-consent.html?i=' + encodeURIComponent(id));
    });

    const pending = async id => {
      const r = await get(d(), `SELECT r.*, c.client_name FROM assistant_oauth_requests r JOIN assistant_oauth_clients c ON c.client_id=r.client_id
        WHERE r.id=? AND r.expires_at > ?`, [String(id || ''), now()]);
      return r || null;
    };
    app.get('/assistant-oauth/request/:id', async (req, res) => {
      const r = await pending(req.params.id);
      res.set('Cache-Control', 'no-store');
      if (!r) return res.status(404).json({ ok: false, error: 'REQUEST_EXPIRED' });
      res.json({ ok: true, client_name: r.client_name, redirect_host: new URL(r.redirect_uri).host, scope: r.scope || SCOPE,
        known: editorRedirectAllowed(r.redirect_uri) });
    });
    app.post('/assistant-oauth/request/:id/:decision(approve|deny)', json, async (req, res) => {
      const auth = await requireUser(req, res, 'account'); if (!auth) return;
      if (!requireCsrf(req, res, auth)) return;
      const r = await pending(req.params.id);
      if (!r) return res.status(404).json({ ok: false, error: 'REQUEST_EXPIRED' });
      await run(d(), 'DELETE FROM assistant_oauth_requests WHERE id=?', [r.id]);
      const scope = r.scope || SCOPE;
      const denied = req.params.decision === 'deny' || (scope === EDITOR_SCOPE && String(auth.user.role || '').toLowerCase() !== 'owner');
      if (denied) return res.json({ ok: true, redirect: withParams(r.redirect_uri, { error: 'access_denied', state: r.state }) });
      const live = await liveConnections(auth.user.id, scope);
      const same = live.filter(c => sameClient(c, r));
      const others = live.filter(c => !sameClient(c, r));
      await retire([...same, ...others.slice(CONNECTIONS_MAX - 1)].map(c => c.connection_id));
      const conn = { connection_id: 'acn_' + rnd(12), user_id: auth.user.id };
      const keptName = (live.find(c => c.display_name) || {}).display_name || null;
      await run(d(), 'INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,display_name,scope,created_at) VALUES(?,?,?,?,?,?,?)',
        [conn.connection_id, conn.user_id, r.client_id, r.client_name, scope === SCOPE ? keptName : null, scope, now()]);
      // Study access chosen on the same screen. A failure leaves the connection without it: the assistant page shows and fixes that.
      if (grantStudy && scope === SCOPE && req.body && req.body.study) {
        try { await grantStudy(conn.user_id, conn.connection_id, req.body.study); }
        catch (e) { console.warn('[assistant] study access at connection failed:', e.message); }
      }
      const code = rnd();
      await run(d(), `INSERT INTO assistant_oauth_codes(code_sha256,request_id,client_id,redirect_uri,code_challenge,user_id,connection_id,expires_at) VALUES(?,?,?,?,?,?,?,?)`,
        [sha(code), r.id, r.client_id, r.redirect_uri, r.code_challenge, conn.user_id, conn.connection_id, later(now(), CODE_TTL_MS)]);
      res.json({ ok: true, redirect: withParams(r.redirect_uri, { code, state: r.state }) });
    });

    app.post('/assistant-oauth/token', limiter, form, json, async (req, res) => {
      const b = req.body || {};
      if (b.grant_type === 'authorization_code') {
        const row = await get(d(), 'SELECT * FROM assistant_oauth_codes WHERE code_sha256=?', [sha(b.code || '')]);
        if (!row || row.used_at || row.expires_at <= now()) return tokenError(res, 'invalid_grant');
        const claimed = await run(d(), 'UPDATE assistant_oauth_codes SET used_at=? WHERE code_sha256=? AND used_at IS NULL', [now(), row.code_sha256]);
        if (!claimed.changes) return tokenError(res, 'invalid_grant');
        if (row.client_id !== String(b.client_id || '') || row.redirect_uri !== String(b.redirect_uri || '')) return tokenError(res, 'invalid_grant');
        const challenge = crypto.createHash('sha256').update(String(b.code_verifier || '')).digest('base64url');
        if (challenge !== row.code_challenge) return tokenError(res, 'invalid_grant');
        const live = await get(d(), 'SELECT connection_id, scope FROM assistant_connections WHERE connection_id=? AND revoked_at IS NULL', [row.connection_id]);
        if (!live) return tokenError(res, 'invalid_grant');
        return res.set('Cache-Control', 'no-store').json(await issueTokens({ connection_id: row.connection_id, user_id: row.user_id }, live.scope));
      }
      if (b.grant_type === 'refresh_token') {
        const row = await get(d(), `SELECT t.*, c.client_id, c.scope FROM assistant_tokens t JOIN assistant_connections c ON c.connection_id=t.connection_id
          WHERE t.token_sha256=? AND t.kind='refresh' AND t.expires_at > ? AND c.revoked_at IS NULL`, [sha(b.refresh_token || ''), now()]);
        if (!row || (b.client_id && String(b.client_id) !== row.client_id)) return tokenError(res, 'invalid_grant');
        const spent = await run(d(), 'DELETE FROM assistant_tokens WHERE token_sha256=?', [row.token_sha256]);
        if (!spent.changes) return tokenError(res, 'invalid_grant');
        return res.set('Cache-Control', 'no-store').json(await issueTokens({ connection_id: row.connection_id, user_id: row.user_id }, row.scope));
      }
      return tokenError(res, 'unsupported_grant_type');
    });

    app.post('/assistant-oauth/revoke', limiter, form, json, async (req, res) => {
      const t = String((req.body || {}).token || '');
      if (t) await run(d(), 'DELETE FROM assistant_tokens WHERE token_sha256=?', [sha(t)]);
      res.status(200).json({});
    });
  }

  // Live connections of a scope across users (the editor connector finds the one behind a revoked news editor).
  const liveOfScope = scope => all(d(), 'SELECT connection_id, user_id FROM assistant_connections WHERE scope=? AND revoked_at IS NULL', [scope]);
  return { install, verifyBearer, revokeForUser, connection, connections, setReceiver, rename, onRetire, retire, liveOfScope };
}

module.exports = { createAssistantOAuth, MCP_PATH, PR_PATH, AS_PATH, SCOPE, EDITOR_SCOPE, EDITOR_MCP_PATH, EDITOR_PR_PATH, redirectAllowed };
