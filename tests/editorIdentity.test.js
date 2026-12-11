'use strict';
// Editor connector, Task 2: each editor connection acts as its own news editor (plan 2026-12-11-editor-connector).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3');
const { createNewsEditorAuth } = require('../news/newsEditorAuth');
const { editorActor } = require('../editor/identity');

const exec = (db, s) => new Promise((res, rej) => db.exec(s, e => e ? rej(e) : res()));
const all = (db, s, p = []) => new Promise((res, rej) => db.all(s, p, (e, r) => e ? rej(e) : res(r)));

async function harness() {
  const db = new sqlite3.Database(':memory:');
  await exec(db, fs.readFileSync(path.join(__dirname, '..', 'migrations', '078_news.sql'), 'utf8'));
  return { db, auth: createNewsEditorAuth({ db }) };
}
const conn = { connection_id: 'acn_abc', client_name: 'Claude', owner_id: 'uo' };

test('the same connection always gets the same editor, one row', async () => {
  const { db, auth } = await harness();
  const a = await auth.ensureConnectionEditor(conn);
  const b = await auth.ensureConnectionEditor(conn);
  assert.match(a.editor_id, /^ned_[0-9a-f]{16}$/);
  assert.deepEqual(a, b);
  assert.equal(a.label, 'Claude');
  assert.equal((await all(db, 'SELECT * FROM news_editors')).length, 1);
});

test('no key logs in as a connection editor', async () => {
  const { auth } = await harness();
  await auth.ensureConnectionEditor(conn);
  assert.equal(await auth.login('lpne_' + 'A'.repeat(43)), null);
  assert.equal(await auth.resolve({ headers: { authorization: 'Bearer lpne_' + 'A'.repeat(43) } }), null);
});

test('a revoked connection editor does not come back', async () => {
  const { db, auth } = await harness();
  const a = await auth.ensureConnectionEditor(conn);
  await auth.revokeConnectionEditor('acn_abc');
  assert.equal((await all(db, 'SELECT status FROM news_editors WHERE editor_id=?', [a.editor_id]))[0].status, 'REVOKED');
  assert.equal(await auth.ensureConnectionEditor(conn), null);
});

test('an empty client name becomes "assistant"; a long one is cut to 80', async () => {
  const { auth } = await harness();
  assert.equal((await auth.ensureConnectionEditor({ ...conn, connection_id: 'acn_1', client_name: '' })).label, 'assistant');
  assert.equal((await auth.ensureConnectionEditor({ ...conn, connection_id: 'acn_2', client_name: 'x'.repeat(200) })).label.length, 80);
});

test('editorActor gives the actor shape the news and media services expect, null when revoked', async () => {
  const { auth } = await harness();
  const principal = { user_id: 'uo', connection_id: 'acn_abc', client_name: 'Claude', scope: 'editor' };
  const actor = await editorActor(principal, auth);
  assert.equal(actor.kind, 'editor'); assert.equal(actor.via, 'connection'); assert.equal(actor.label, 'Claude');
  assert.equal(actor.id, 'editor:' + actor.editor_id);
  await auth.revokeConnectionEditor('acn_abc');
  assert.equal(await editorActor(principal, auth), null);
});
