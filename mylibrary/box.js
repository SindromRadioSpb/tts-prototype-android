'use strict';
// Where the original files lie: the Storage Box over SFTP, or a plain folder on a stand. Paths are made of hashes only.
// Whatever goes wrong with the box itself is BOX_OFFLINE: neither its address nor its answer reaches a log or a person.
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');

const offline = () => Object.assign(new Error('BOX_OFFLINE'), { code: 'BOX_OFFLINE' });
const missing = () => Object.assign(new Error('BOX_NO_FILE'), { code: 'BOX_NO_FILE' });

function createFolderBox(dir) {
  const at = p => path.join(dir, ...p.split('/'));
  const none = async work => { try { return await work(); } catch (e) { if (e.code === 'ENOENT') return null; throw offline(); } };
  return {
    size: p => none(async () => (await fs.promises.stat(at(p))).size),
    async append(p, offset, data) {
      await fs.promises.mkdir(path.dirname(at(p)), { recursive: true });
      const file = await fs.promises.open(at(p), fs.existsSync(at(p)) ? 'r+' : 'w');
      try { await file.write(data, 0, data.length, offset); } finally { await file.close(); }
    },
    async read(p, { start = 0, end } = {}) {
      if (await this.size(p) == null) throw missing();
      return fs.createReadStream(at(p), { start, ...(end == null ? {} : { end }) });
    },
    async rename(from, to) { await fs.promises.rename(at(from), at(to)); },
    remove: p => none(() => fs.promises.unlink(at(p))).then(() => {}),
    async list(prefix = '') {
      const out = [], walk = async rel => {
        for (const f of await none(() => fs.promises.readdir(at(rel || '.'), { withFileTypes: true })) || []) {
          const p = rel ? rel + '/' + f.name : f.name;
          if (f.isDirectory()) await walk(p); else out.push({ path: p, size: (await fs.promises.stat(at(p))).size });
        }
      };
      await walk(prefix);
      return out;
    },
    async close() {}
  };
}

const CHUNK = 32 * 1024, AHEAD = 32, IDLE_MS = 60 * 1000, READY_MS = 15 * 1000, ANSWER_MS = 30 * 1000;
const NO_FILE = 2, DIR = 0o040000, KIND = 0o170000;

function createSftpBox({ host, port = 23, user, key, hostKey }) {
  let link = null, closed = false;   // { client, sftp: Promise, users, timer }
  const made = new Set();            // folders known to exist

  function connect() {
    const { Client } = require('ssh2'), client = new Client(), mine = { client, users: 0, timer: null, dead: false };
    mine.sftp = new Promise((ok, no) => {
      const lost = () => { mine.dead = true; if (link === mine) link = null; no(offline()); };
      client.on('ready', () => client.sftp((e, sftp) => e ? (client.end(), lost()) : ok(sftp))).on('error', lost).on('close', lost);
      try {
        client.connect({ host, port, username: user, privateKey: key, readyTimeout: READY_MS, keepaliveInterval: 10000, keepaliveCountMax: 3,
          hostVerifier: k => k.toString('base64') === hostKey });
      } catch (_) { lost(); }
    });
    mine.sftp.catch(() => {});
    return mine;
  }
  function take() {
    if (closed) throw offline();
    const mine = link && !link.dead ? link : link = connect();
    clearTimeout(mine.timer);
    mine.users++;
    let given = false;
    return { mine, give() {
      if (given) return;
      given = true;
      if (--mine.users || mine.dead) return;
      mine.timer = setTimeout(() => { mine.dead = true; if (link === mine) link = null; mine.client.end(); }, IDLE_MS);
      mine.timer.unref();
    } };
  }
  // One request with an answer: a broken connection must not leave it waiting for ever.
  const ask = (mine, call) => new Promise((ok, no) => {
    const done = f => v => { clearTimeout(timer); mine.client.off('close', gone); f(v); };
    const gone = done(() => no(offline())), timer = setTimeout(() => { mine.client.destroy(); gone(); }, ANSWER_MS);
    mine.client.once('close', gone);
    mine.client.setMaxListeners(0);
    mine.sftp.then(s => { try { call(s, done((r => r.e ? no(r.e) : ok(r.v)))); } catch (_) { gone(); } }, gone);
  });
  const answer = (mine, name, ...args) => ask(mine, (s, done) => s[name](...args, (e, v) => done({ e, v })));
  // The connection may have died while nobody used it: the first failure is tried again on a new one.
  async function once(work) {
    for (let turn = 0; ; turn++) {
      const held = take();
      try { return await work(held.mine); }
      catch (e) {
        if (e.code === NO_FILE) throw missing();
        if (turn || e.code !== 'BOX_OFFLINE' || closed) throw offline();
      } finally { held.give(); }
    }
  }
  const none = work => once(work).catch(e => { if (e.code === 'BOX_NO_FILE') return null; throw e; });
  async function folders(mine, p) {
    const parts = p.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) {
      const dir = parts.slice(0, i).join('/');
      if (made.has(dir)) continue;
      await answer(mine, 'mkdir', dir).catch(e => { if (e.code === 'BOX_OFFLINE') throw e; });   // it may exist already
      made.add(dir);
    }
  }
  async function* pieces(mine, handle, from, to, release) {
    const waiting = [];
    const piece = async (at, length) => {
      const buffer = Buffer.allocUnsafe(length);
      for (let got = 0; got < length;) {
        const n = await ask(mine, (s, done) => s.read(handle, buffer, got, length - got, at + got, (e, v) => done({ e, v })));
        if (!n) throw offline();
        got += n;
      }
      return buffer;
    };
    try {
      for (let at = from; at <= to || waiting.length;) {
        while (at <= to && waiting.length < AHEAD) {
          const length = Math.min(CHUNK, to - at + 1), next = piece(at, length);
          next.catch(() => {});
          waiting.push(next); at += length;
        }
        yield await waiting.shift();
      }
    } catch (_) { throw offline(); }
    finally {
      await Promise.allSettled(waiting);
      release();
    }
  }

  return {
    size: p => none(async mine => (await answer(mine, 'stat', p)).size),
    append: (p, offset, data) => once(async mine => {
      await folders(mine, p);
      const handle = await answer(mine, 'open', p, 'r+').catch(e => { if (e.code === NO_FILE) return answer(mine, 'open', p, 'w'); throw e; });
      try {
        let next = 0;
        await Promise.all(Array.from({ length: AHEAD }, async () => {
          while (next < data.length) {
            const at = next, length = Math.min(CHUNK, data.length - at);
            next += length;
            await answer(mine, 'write', handle, data, at, length, offset + at);
          }
        }));
      } finally { await answer(mine, 'close', handle).catch(() => {}); }
    }),
    async read(p, { start = 0, end } = {}) {
      const { handle, size, held } = await once(async mine => {
        const handle = await answer(mine, 'open', p, 'r'), size = (await answer(mine, 'fstat', handle)).size;
        const held = take();
        if (held.mine !== mine) { held.give(); throw offline(); }
        return { handle, size, held };
      });
      let open = true;
      const release = () => { if (open) { open = false; answer(held.mine, 'close', handle).catch(() => {}).finally(held.give); } };
      const stream = Readable.from(pieces(held.mine, handle, start, Math.min(end ?? size - 1, size - 1), release), { objectMode: false, highWaterMark: CHUNK * 4 });
      // A reader who leaves before the first piece never starts the generator.
      stream.once('close', () => { if (!stream.readableDidRead) release(); });
      return stream;
    },
    rename: (from, to) => once(mine => answer(mine, 'rename', from, to)),
    remove: p => none(mine => answer(mine, 'unlink', p)).then(() => {}),
    async list(prefix = '') {
      const out = [], walk = async rel => {
        for (const f of await none(mine => answer(mine, 'readdir', rel || '.')) || []) {
          if (f.filename === '.' || f.filename === '..') continue;
          const p = rel ? rel + '/' + f.filename : f.filename;
          if ((f.attrs.mode & KIND) === DIR) await walk(p); else out.push({ path: p, size: f.attrs.size });
        }
      };
      await walk(prefix);
      return out;
    },
    async close() { closed = true; if (link) { clearTimeout(link.timer); link.client.end(); link = null; } }
  };
}

// Written once on the server beside its key; no file means the site keeps no originals.
function openBox(file) {
  try {
    const { host, port, user, hostKey, folder } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof folder === 'string' && folder) return createFolderBox(folder);
    if (![host, user, hostKey].every(v => typeof v === 'string' && v)) return null;
    return createSftpBox({ host, port, user, hostKey, key: fs.readFileSync(file.replace(/\.json$/, '')) });
  } catch (_) { return null; }
}

module.exports = { createFolderBox, createSftpBox, openBox };
