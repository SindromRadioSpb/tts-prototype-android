'use strict';
// A disposable server with a synthetic library for the browser checks of «Моя библиотека».
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), zlib = require('node:zlib');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { smokeServerEnv, SMOKE_SERVER_BOOTSTRAP, waitForSmokeServer, waitForSmokeHealth } = require('../smoke-server-env');
const { REQUIRED_CONSENT_VERSION } = require('../../db/learnerArtifactsRepo');
const root = path.resolve(__dirname, '../..'), sha = s => createHash('sha256').update(s).digest('hex');

const H = 'בבוקר ההוא יצאתי מן הבית מוקדם מן הרגיל. הרחוב היה ריק, ורק מוכר העיתונים עמד בפינה וחיכה לקונה הראשון. אמרתי לו שלום, והוא חייך אליי כאילו הכיר אותי שנים רבות.';
const text = (book, n) => `עמוד ${n + 1} בספר ${book}.\n${H}\n${H.split('. ').reverse().join('. ')}`;
const TITLES = [['ספר הגעגועים', 'Книга тоски', 'אהוד בן עזר', 'Эхуд Бен-Эзер', 'Книга'], ['התחלה', 'Начало', '', '', 'Книга'], ['סיפור חיי', 'История моей жизни', 'יעקב קציר', 'Яаков Кацир', 'Книга'],
  ['שוחר שלום', 'Ищущий мира', 'שרת', 'Шарет', 'Книга'], ['אחות רחוקה', 'Далёкая сестра', 'זיוה שמיר', 'Зива Шамир', 'Книга'], ['ספרות כאובדן שליטה', 'Литература как потеря контроля', 'שוורץ', 'Шварц', 'Книга'],
  ['דחק, כרך ה׳', 'Дхак, том 5', '', '', 'Журнал'], ['מוטיב 132', 'Мотив, № 132', '', '', 'Журнал'], ['סְפָר, גיליון א', 'Сфар, № 1', '', '', 'Журнал']];
function books(extra = 6) {
  const list = [...TITLES, ...Array.from({ length: extra }, (_, i) => [`ספר נוסף ${i + 1}`, `Ещё одна книга ${i + 1}`, 'פלוני', 'Имярек', 'Книга'])];
  return list.map(([title, titleRu, author, authorRu, kind], b) => ({ sha: sha('book' + b), meta: { title, titleRu, author, authorRu, kind, format: 'pdf', year: '2008' },
    pages: Array.from({ length: b === 0 ? 46 : 12 }, (_, n) => ({ n, anchor: `pdf:${n + 1}`, printed: String(n + 1), chapter: b === 0 && n % 10 === 0 ? `פרק ${n / 10 + 1}` : null,
      text: b === 0 && n === 5 ? '???' : text(b + 1, n), needsOcr: b === 0 && n === 5, ocr: false })) }));
}

// The stand draws its own pages: a picture whose width tells the page. LP_LIBRARY_PAGES=<folder of .jpg> shows real ones.
const PAGES = `
const cp = require("node:child_process"), zlib = require("node:zlib"), pfs = require("node:fs"), real = cp.execFile, folder = process.env.LP_LIBRARY_PAGES;
const some = folder ? pfs.readdirSync(folder).filter(f => f.endsWith(".jpg")).sort() : [];
const chunk = (type, data) => { const b = Buffer.concat([Buffer.from(type), data]), c = Buffer.alloc(4), l = Buffer.alloc(4); l.writeUInt32BE(data.length); c.writeUInt32BE(zlib.crc32(b)); return Buffer.concat([l, b, c]); };
cp.execFile = (file, args, options, done) => {
  if (file !== "pdftocairo") return real(file, args, options, done);
  const n = Number(args[args.indexOf("-f") + 1]), out = args.at(-1) + ".jpg", w = 1000 + n, h = 1400, head = Buffer.alloc(13);
  if (n === 5) { setImmediate(done, new Error("broken page")); return { pid: 0 }; }
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 0, 0, 0, 0], 8);
  const lines = Buffer.concat(Array.from({ length: h }, (_, y) => { const row = Buffer.alloc(w + 1, y % 40 < 14 && y > 120 && y < 1280 ? 90 : 245); row[0] = 0; row.fill(245, 1, 100); row.fill(245, w - 100); return row; }));
  pfs.writeFileSync(out, some.length ? pfs.readFileSync(folder + "/" + some[(n - 1) % some.length]) : Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(lines)), chunk("IEND", Buffer.alloc(0))]));
  setTimeout(done, 60, null); return { pid: 0 };
};
`;

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-my-library-')), secret = randomBytes(24).toString('hex');
  fs.mkdirSync(path.join(dir, 'keys')); fs.writeFileSync(path.join(dir, 'keys', 'library-box.json'), JSON.stringify({ folder: path.join(dir, 'box') }));
  const bootstrap = PAGES + SMOKE_SERVER_BOOTSTRAP + `
process.on("message", async m => {
  if (m && m.helper) {
    const sql = require("./db/sqlite"), run = q => sql._exec(sql.getDb(), q), at = new Date().toISOString();
    await run("INSERT INTO assistant_oauth_clients(client_id,client_name,redirect_uris_json,created_at) VALUES('fixture','Fixture','[]','" + at + "')");
    await run("INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,created_at,scope) VALUES('fixture','" + m.helper + "','fixture','Fixture','" + at + "','orders')");
    await run("INSERT INTO assistant_tokens(token_sha256,connection_id,user_id,kind,expires_at) VALUES('" + m.hash + "','fixture','" + m.helper + "','access','" + new Date(Date.now() + 600000).toISOString() + "')");
    return process.send({ helper: m.helper });
  }
  if (!m || !m.learner) return;
  const sql = require("./db/sqlite"); await sql._exec(sql.getDb(), "INSERT OR IGNORE INTO users(id, role) VALUES ('" + m.learner + "','learner')");
  if (m.consent) await sql._exec(sql.getDb(), "INSERT INTO consent_records(id,user_id,consent_key,granted,consent_version) VALUES ('fixture-" + m.learner + "','" + m.learner + "','cloud_texts',1,'" + m.consent + "')");
  const s = await require("./db/identityRepo").createSession(m.learner); process.send({ learner: m.learner, cookie: s.cookieValue }); });`;
  const child = spawn(process.execPath, ['-e', bootstrap], { cwd: root, env: { ...smokeServerEnv(dir, 0), AUTH_BOOTSTRAP_SECRET: secret, TTS_ENABLED: 'false', LP_LIBRARY_PAGES: process.env.LP_LIBRARY_PAGES || '' }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true });
  let log = ''; child.stderr.on('data', c => { log = (log + c).slice(-3000); });
  const stop = () => { child.kill(); };
  let base;
  try { base = 'http://127.0.0.1:' + await waitForSmokeServer(child, 45000); await waitForSmokeHealth(base, { timeoutMs: 65000 }); }
  catch (e) { stop(); throw Error(e.message + '\n' + log); }

  async function owner(context) {
    const login = await context.request.post(base + '/api/auth/bootstrap-login', { data: { secret } }), who = await login.json();
    if (login.status() !== 200) throw Error('sign in ' + login.status());
    return who;
  }
  // agreed: the consent is written straight into the base; the server itself takes ten of them a minute.
  async function learner(context, id, agreed = false) {
    const cookie = await new Promise(ok => { const on = m => { if (m?.learner === id) { child.off('message', on); ok(m.cookie); } }; child.on('message', on); child.send({ learner: id, consent: agreed ? REQUIRED_CONSENT_VERSION : null }); });
    const [own] = (await (async () => { const c = await context.request.post(base + '/api/auth/bootstrap-login', { data: { secret } }); void c; return context.cookies(base); })()).filter(c => c.httpOnly);
    await context.clearCookies(); await context.addCookies([{ ...own, value: cookie }]);
    return (await (await context.request.get(base + '/api/auth/me')).json());
  }
  // The learner's own helper: a function that calls its real channel.
  async function helper(id) {
    const token = randomBytes(24).toString('hex');
    await new Promise(ok => { const on = m => { if (m?.helper === id) { child.off('message', on); ok(); } }; child.on('message', on); child.send({ helper: id, hash: sha(token) }); });
    return async (name, args = {}) => {
      const r = await fetch(base + '/mcp/assistant', { method: 'POST', headers: { authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream', 'content-type': 'application/json', 'mcp-protocol-version': '2025-11-25' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      const body = await r.text(), out = body.startsWith('event:') ? body.split(/\r?\n/).filter(x => x.startsWith('data:')).at(-1).slice(5) : body;
      return JSON.parse(out).result.structuredContent;
    };
  }
  // dot: the owner's editor key and the real addresses it works through.
  async function dot(context, csrf) {
    const made = await (await context.request.post(base + '/api/news/editor/editors', { headers: { 'X-LP-CSRF': csrf }, data: { label: 'dot ' + randomBytes(4).toString('hex') } })).json(), key = made.key || made.editor?.key;
    if (!key) throw Error('editor ' + JSON.stringify(Object.keys(made)));
    return async function ask(url, body = {}) {
      const r = await (await fetch(base + '/api/news/editor/library-orders' + url, { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
      if (r.error !== 'TOO_MANY_REQUESTS') return r;
      await new Promise(ok => setTimeout(ok, 2000));   // dot waits too
      return ask(url, body);
    };
  }
  // One portion made as dot makes it. `skip`: numbers of lines left out.
  async function make(ask, { skip = [], reason = 'Колонтитул повторяется на каждой странице', change = r => r } = {}) {
    const { order } = await ask('/next');
    if (!order) return null;
    const rows = order.lines.filter(l => !skip.includes(l.i)).map(l => { const he = l.text ?? 'שורה מן התמונה'; return { src: [l.i], he_plain: he, he_niqqud: /[א-ת]/.test(he) ? he.replace(/([א-ת])(?=[א-ת])/, '$1ָ') : he, translit: 'x', translit_ru: 'х', ru: 'Строка урока ' + (l.i + 1), glosses: (he.match(/[א-ת\u05b0-\u05c7"'׳״]+/g) || []).map(() => ({ gloss: 'слово' })) }; }).map(change);
    for (let from = 0; from < order.lines.length; from += 40) {
      const to = Math.min(order.lines.length, from + 40) - 1, within = x => x >= from && x <= to, left = skip.filter(within), part = rows.filter(r => within(r.src[0]));
      const give = () => ask(`/${order.order_id}/parts`, { src_from: from, src_to: to, rows: part, skipped: left.length ? [{ src: left, reason }] : [] });
      let r = await give();
      if (r.rows_without_context) { for (const x of r.rows_without_context) part[x.row].glosses = x.words.map(() => ({ gloss: 'слово' })); r = await give(); }
      if (!r.ok || r.rows_without_context) throw Error('part ' + JSON.stringify(r).slice(0, 400));
    }
    const done = await ask(`/${order.order_id}/finish`, { review: { fixed: [], note: 'Перечитано целиком' } });
    if (done.status !== 'READY') throw Error('finish ' + JSON.stringify(done).slice(0, 400));
    return order;
  }
  // dot corrects a lesson: one row, or none when `ru` is empty. between(order) runs while dot is at it.
  async function correct(ask, ru, note, between = async () => {}) {
    const { order } = await ask('/next');
    if (!order?.fix) throw Error('no correction ' + JSON.stringify(order).slice(0, 200));
    await between(order);
    const row = order.fix.rows[order.fix.row ?? 2];
    if (ru) { const r = await ask(`/${order.order_id}/parts`, { src_from: row.src[0], src_to: row.src.at(-1), rows: [{ ...row, ru }], skipped: [] }); if (!r.ok) throw Error('correction ' + JSON.stringify(r).slice(0, 400)); }
    const done = await ask(`/${order.order_id}/finish`, { review: { fixed: [], note } });
    if (done.status !== 'READY') throw Error('correction finish ' + JSON.stringify(done).slice(0, 400));
    return order;
  }
  const consent = (context, csrf, granted = true) => context.request.post(base + '/api/auth/consent', { headers: { 'X-LP-CSRF': csrf }, data: { key: 'cloud_texts', granted, version: REQUIRED_CONSENT_VERSION } });
  async function fill(context, csrf, list, kind = 'folder') {
    const call = async (method, url, data, headers = {}) => { const r = await context.request.fetch(base + '/api/me/library' + url, { method, data, headers: { 'X-LP-CSRF': csrf, ...headers } }); if (!r.ok()) throw Error(url + ' ' + r.status() + ' ' + await r.text()); return r.json(); };
    const { scanId } = await call('POST', '/scans', { sourceId: randomUUID(), kind, name: 'Книги' });
    await call('POST', `/scans/${scanId}/files`, { files: list.map(b => ({ key: sha('key' + b.sha), sha: b.sha, folder: '', meta: b.meta })) });
    for (const b of list) await call('PUT', `/scans/${scanId}/books/${b.sha}`, zlib.gzipSync(JSON.stringify({ pages: b.pages })), { 'Content-Type': 'application/octet-stream' });
    await call('POST', `/scans/${scanId}/finish`, {});
  }
  // A connected computer sends the files; the file of a stand book is the very text its fingerprint is made of.
  async function computer(context, csrf) {
    const verifier = randomBytes(32).toString('base64url');
    await context.request.post(base + '/api/me/library/devices', { headers: { 'X-LP-CSRF': csrf }, data: { challenge: sha(verifier), label: 'Стенд' } });
    const { key } = await (await context.request.post(base + '/api/library-connect', { data: { verifier } })).json();
    return async (method, url, body) => { const raw = Buffer.isBuffer(body), r = await fetch(base + '/api/me/library' + url, { method, headers: { authorization: 'Library ' + key, 'content-type': raw ? 'application/octet-stream' : 'application/json' }, body: raw ? body : JSON.stringify(body) }); return r.json(); };
  }
  async function originals(context, csrf, list, extra = {}) {
    const pc = await computer(context, csrf);
    await pc('POST', '/originals/wanted', { files: list.map(b => ({ sha: b.sha, bytes: Buffer.byteLength(b.file), format: b.meta.format })), ...extra });
    for (const b of list) { const file = Buffer.from(b.file), r = await pc('PUT', `/originals/${b.sha}?offset=0&total=${file.length}`, file); if (!r.ready) throw Error(JSON.stringify(r)); }
  }
  return { dot, make, correct, computer, originals, base, stop, secret, version: REQUIRED_CONSENT_VERSION, owner, learner, helper, consent, fill, log: () => log };
}
module.exports = { start, books, sha, H };
