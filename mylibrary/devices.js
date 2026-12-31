'use strict';
// A computer is connected by one press on the site. The program keeps a secret and shows the site only its hash;
// it gets a key that can send books and nothing else.
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const sha256 = s => createHash('sha256').update(String(s)).digest('hex');
const fail = code => Object.assign(new Error(code), { code });
const LIFE_MS = 10 * 60 * 1000;

function createDevices({ db, now = () => new Date().toISOString() }) {
  const d = () => (typeof db === 'function' ? db() : db);
  const run = (sql, p = []) => new Promise((ok, no) => d().run(sql, p, function (e) { e ? no(e) : ok(this.changes); }));
  const get = (sql, p = []) => new Promise((ok, no) => d().get(sql, p, (e, r) => e ? no(e) : ok(r)));
  const all = (sql, p = []) => new Promise((ok, no) => d().all(sql, p, (e, r) => e ? no(e) : ok(r)));

  return {
    async approve(userId, { challenge, label } = {}) {
      if (!/^[a-f0-9]{64}$/.test(challenge || '')) throw fail('CONNECT_INVALID');
      const name = (typeof label === 'string' ? label : '').replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, '').trim().slice(0, 60) || 'ПК', at = now();
      await run('DELETE FROM library_connects WHERE expires_at<?', [new Date(Date.parse(at) - 24 * 3600e3).toISOString()]);
      await run('INSERT OR IGNORE INTO library_connects(challenge,user_id,label,created_at,expires_at) VALUES(?,?,?,?,?)',
        [challenge, userId, name, at, new Date(Date.parse(at) + LIFE_MS).toISOString()]);
      if ((await get('SELECT user_id FROM library_connects WHERE challenge=?', [challenge])).user_id !== userId) throw fail('CONNECT_TAKEN');
    },
    async claim(verifier) {
      if (typeof verifier !== 'string' || !/^[\w-]{43}$/.test(verifier)) throw fail('CONNECT_INVALID');
      const challenge = sha256(verifier), at = now();
      const c = await get('SELECT * FROM library_connects WHERE challenge=?', [challenge]);
      if (!c) return { pending: true };
      if (!await run('UPDATE library_connects SET used_at=? WHERE challenge=? AND used_at IS NULL AND expires_at>=?', [at, challenge, at])) throw fail('CONNECT_EXPIRED');
      const key = 'lpl_' + randomBytes(32).toString('base64url'), deviceId = randomUUID();
      await run('INSERT INTO library_devices(device_id,user_id,label,key_sha256,created_at) VALUES(?,?,?,?,?)', [deviceId, c.user_id, c.label, sha256(key), at]);
      return { key, deviceId };
    },
    // null: the request carries no computer key at all.
    async resolve(req) {
      const m = /^Library (lpl_[\w-]{43})$/.exec(req.get('authorization') || '');
      if (!m) return null;
      const row = await get('SELECT * FROM library_devices WHERE key_sha256=? AND revoked_at IS NULL', [sha256(m[1])]);
      if (!row) throw fail('DEVICE_DISCONNECTED');
      const at = now();
      if (!row.last_seen_at || Date.parse(at) - Date.parse(row.last_seen_at) > 60000) await run('UPDATE library_devices SET last_seen_at=? WHERE device_id=?', [at, row.device_id]);
      return { userId: row.user_id, deviceId: row.device_id };
    },
    async list(userId) {
      return (await all('SELECT * FROM library_devices WHERE user_id=? AND revoked_at IS NULL ORDER BY created_at DESC', [userId]))
        .map(r => ({ id: r.device_id, label: r.label, connectedAt: r.created_at, seenAt: r.last_seen_at }));
    },
    // The books are being removed: no computer brings them back without a new press on the site.
    async revokeAll(userId) {
      await run('DELETE FROM library_connects WHERE user_id=? AND used_at IS NULL', [userId]);
      await run('UPDATE library_devices SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL', [now(), userId]);
    },
    async revoke(userId, deviceId) {
      if (!await run('UPDATE library_devices SET revoked_at=? WHERE user_id=? AND device_id=? AND revoked_at IS NULL', [now(), userId, String(deviceId)])) throw fail('DEVICE_NOT_FOUND');
    }
  };
}
module.exports = { createDevices };
