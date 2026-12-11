'use strict';
// The server-side workspace of a News edition or order taken through the editor connector
// (plan docs/superpowers/plans/2026-12-11-editor-connector.md, Task 4). What dot unpacks on its own computer,
// the server unpacks here: <root>/<editor_id>/<work_id>/. The assistant fills the drafts through tools, the server
// checks and packs them with scripts/news/build-pack.js. A folder untouched for 24 hours is swept away.
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');

const TTL_MS = 24 * 3600 * 1000;
const EDITOR = /^ned_[A-Za-z0-9]{1,32}$/;
const WORK = /^[eom]_[A-Za-z0-9_-]{1,80}$/;
const TOUCHED = '.touched';
const fail = (code, status = 400) => { throw Object.assign(new Error(code), { code, status }); };

// Every entry stays inside the folder: no absolute path, no drive, no backslash, no "..".
function safeEntries(buf) {
  let zip; try { zip = new AdmZip(buf); } catch (_) { fail('ZIP_INVALID'); }
  const out = [];
  for (const e of zip.getEntries()) {
    const name = e.entryName;
    if (!name || name.includes('\\') || name.includes(':') || name.startsWith('/') || name.split('/').some(s => s === '..' || s === '.')) fail('ZIP_ENTRY_INVALID');
    if (!e.isDirectory) out.push({ name, data: e.getData() });
  }
  return out;
}
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); } catch (_) { return null; } };
const str = v => typeof v === 'string' && v.trim().length > 0;

function createWorkspace({ root, now = () => Date.now() }) {
  const editorDir = editorId => (EDITOR.test(String(editorId)) ? path.join(root, editorId) : null);
  const touch = dir => fs.writeFileSync(path.join(dir, TOUCHED), String(now()));
  const workId = (kind, refId) => {
    const id = (kind === 'edition' ? 'e_' : kind === 'order' ? 'o_' : kind === 'media' ? 'm_' : fail('WORK_KIND_INVALID')) + String(refId);
    return WORK.test(id) ? id : fail('WORK_ID_INVALID');
  };

  function dir(editorId, work_id) {
    const base = editorDir(editorId);
    if (!base || !WORK.test(String(work_id))) return null;
    const d = path.join(base, work_id);
    let t = NaN; try { t = Number(fs.readFileSync(path.join(d, TOUCHED), 'utf8')); } catch (_) { return null; }
    // Past its 24 hours a folder is gone for every caller, even before the next sweep removes it.
    return Number.isFinite(t) && now() - t <= TTL_MS ? d : null;
  }
  function write(target, entries, { keep }) {
    for (const { name, data } of entries) {
      const f = path.join(target, ...name.split('/'));
      if (keep && fs.existsSync(f)) continue;
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, data);
    }
  }
  function open(editorId, kind, refId, buf) {
    const base = editorDir(editorId) || fail('EDITOR_INVALID');
    const work_id = workId(kind, refId);
    sweep();
    const existing = dir(editorId, work_id);
    if (existing) { touch(existing); return { work_id, reopened: true }; }
    const entries = safeEntries(buf);
    const target = path.join(base, work_id), tmp = target + '.tmp-' + process.pid + '-' + Date.now();
    fs.mkdirSync(tmp, { recursive: true });
    try {
      write(tmp, entries, { keep: false });
      fs.writeFileSync(path.join(tmp, '.meta.json'), JSON.stringify({ kind, ref_id: String(refId) }));
      fs.writeFileSync(path.join(tmp, TOUCHED), String(now()));
      fs.rmSync(target, { recursive: true, force: true });
      fs.renameSync(tmp, target);
    } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e; }
    return { work_id, reopened: false };
  }
  function merge(editorId, work_id, buf) {
    const d = dir(editorId, work_id) || fail('WORK_NOT_FOUND', 404);
    write(d, safeEntries(buf), { keep: true });
    touch(d);
  }
  function meta(d) { return readJson(path.join(d, '.meta.json')) || {}; }
  function sweep() {
    if (!fs.existsSync(root)) return;
    for (const ed of fs.readdirSync(root)) {
      const base = path.join(root, ed);
      if (!EDITOR.test(ed) || !fs.statSync(base).isDirectory()) continue;
      for (const w of fs.readdirSync(base)) {
        const d = path.join(base, w);
        let t = NaN; try { t = Number(fs.readFileSync(path.join(d, TOUCHED), 'utf8')); } catch (_) {}
        if (!Number.isFinite(t) || now() - t > TTL_MS) fs.rmSync(d, { recursive: true, force: true });
      }
    }
  }
  function close(editorId, work_id) { const d = dir(editorId, work_id); if (d) fs.rmSync(d, { recursive: true, force: true }); }

  // The drafts of a folder (root and rework/), with what is still to fill. Rework reasons come from harvest.json.
  function drafts(d) {
    const harvest = readJson(path.join(d, 'harvest.json')) || {};
    const reasons = new Map(((harvest.rework) || []).filter(x => x && x.draft).map(x => [x.draft, x.reason || null]));
    const list = name => fs.existsSync(name) ? fs.readdirSync(name).filter(f => f.endsWith('.draft.json')) : [];
    const files = [...list(d), ...list(path.join(d, 'rework')).map(f => 'rework/' + f)].sort();
    return files.map(file => {
      const draft = readJson(path.join(d, ...file.split('/'))) || {};
      const l = draft.learning || {}, or = (l.versions || []).find(v => v && v.level === 'OR') || (l.versions || [])[0] || { rows: [] };
      const rows = or.rows || [];
      const gloss = or.word_gloss_ai ? readJson(path.join(d, file.slice(0, -'.draft.json'.length), or.word_gloss_ai)) : null;
      const missing = [];
      if (!str(l.title_ru)) missing.push('title_ru');
      if (str(l.subtitle_he) && !str(l.subtitle_ru)) missing.push('subtitle_ru');
      if (!str(l.summary_ru)) missing.push('summary_ru');
      (draft.images || []).forEach((im, i) => {
        if (str(im.caption_he) && !str(im.caption_ru)) missing.push(`images[${i}].caption_ru`);
        if (!str(im.alt_ru)) missing.push(`images[${i}].alt_ru`);
      });
      return { draft: file, title_he: l.title_he || null, rows: rows.length, rework_reason: reasons.has(file) ? reasons.get(file) : null,
        filled: { rows_done: rows.filter(r => str(r.ru) && str(r.he_niqqud) && str(r.translit) && str(r.translit_ru)).length,
          gloss_rows: gloss && Array.isArray(gloss.rows) ? gloss.rows.length : 0, fields_missing: missing } };
    });
  }
  // The editor's own live work folders (oldest first), so a broken-off chat finds its work again.
  function list(editorId) {
    const base = editorDir(editorId);
    if (!base || !fs.existsSync(base)) return [];
    return fs.readdirSync(base).filter(w => WORK.test(w) && dir(editorId, w))
      .map(w => ({ work_id: w, ...meta(path.join(base, w)) })).map(x => ({ work_id: x.work_id, kind: x.kind, ref_id: x.ref_id }));
  }
  function keep(editorId, work_id) { const d = dir(editorId, work_id); if (d) touch(d); }
  return { open, merge, dir, drafts, sweep, close, meta, list, keep };
}

module.exports = { createWorkspace, TTL_MS };
