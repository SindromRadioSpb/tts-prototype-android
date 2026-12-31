'use strict';

// Real assistant routes, orders, consent and private learner_artifacts. No keys or providers.
// Only the two synthetic sessions and the assistant's linguistic response are simulated.
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const sql = require('../db/sqlite');
const artifacts = require('../db/learnerArtifactsRepo');
const { install } = require('../assistant/routes');
const text = 'שלום עולם';
const locator = { documentId: 'b2acdc90-1122-4133-a38c-80c2420ec3e9', editionId: 'cf50a38d-b888-4f00-8e13-56c3f451b599',
  sha256: '8'.repeat(64), anchor: 'pdf:4', physical: 4, printed: 'iii', start: 5, end: 5 + text.length };
const quotation = { ownerId: 'alice', privateLesson: true, title: 'Личный урок', text, knowledge: locator };
const response = { row_from: 0, row_to: 0, rows: [{ he_plain: text, he_niqqud: 'שָׁלוֹם עוֹלָם',
  translit: 'shalom olam', translit_ru: 'шалом олам', ru: 'Привет, мир', glosses: [{ gloss: 'привет' }, { gloss: 'мир' }] }] };
const endpoint = '/api/me/assistant/orders';

async function fixture() {
  await sql.initDb(':memory:');
  const db = sql.getDb();
  const exec = s => new Promise((resolve, reject) => db.exec(s, err => err ? reject(err) : resolve()));
  const migrations = path.join(__dirname, '..', 'migrations');
  for (const n of [20, 23, 48, 50, 105, 122, 123, 124, 125, 130, 143, 144, 145, 147, 152, 153]) {
    const name = fs.readdirSync(migrations).find(file => file.startsWith(String(n).padStart(3, '0') + '_'));
    await exec(fs.readFileSync(path.join(migrations, name), 'utf8'));
  }
  await exec("INSERT INTO users(id, role) VALUES ('alice','learner'),('bob','learner')");
  let tick = 0;
  const grant = (owner, on, version = artifacts.REQUIRED_CONSENT_VERSION) => new Promise((resolve, reject) =>
    db.run('INSERT INTO consent_records(id,user_id,consent_key,granted,consent_version,created_at) VALUES(?,?,?,?,?,?)',
      ['grant-' + ++tick, owner, 'cloud_texts', Number(on), version, new Date(Date.now() + tick * 1000).toISOString()],
      err => err ? reject(err) : resolve()));
  await grant('alice', true);
  const app = express();
  const owner = req => req.get('x-test-user');
  let base;
  const { repo, work } = install(app, {
    db, artifacts, origin: () => base,
    requireUser: async (req, res) => {
      const id = owner(req);
      if (['alice', 'bob'].includes(id)) return { user: { id, role: 'learner' } };
      res.status(401).json({ ok: false }); return null;
    },
    requireCsrf: (req, res, auth) => req.get('X-LP-CSRF') === 'csrf-' + auth.user.id ||
      (res.status(403).json({ ok: false, error: 'BAD_CSRF' }), false)
  });
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const post = async (user, body = quotation, csrf = 'csrf-' + user) => {
    const r = await fetch(base + endpoint, { method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-test-user': user, 'X-LP-CSRF': csrf } });
    return { status: r.status, ...await r.json() };
  };
  return { repo, work, grant, artifacts, post, base,
    close: async () => { await new Promise(r => server.close(r)); await sql.closeDb(); } };
}

module.exports = { fixture, response, quotation, locator, endpoint };
