'use strict';
// Public corpora made by dot (docs/superpowers/specs/2026-12-02-dot-corpora-design.md, phase K1).
// A dot corpus is one shelf; its materials are ordinary publications kept in volumes of at most VOLUME_MAX materials
// (each volume a publisher corpus «<slug>-v<n>»), because every publish copies all rows of its corpus. Writes run as
// the owner (the canonical publication writers need that role); the journal names dot's editor or the owner.
// dot creates, uploads and hides; only the owner deletes and restores (owner decision 2026-12-02, В5).
const crypto = require('node:crypto');
const MaterialArchive = require('../publication/materialArchive');

const VOLUME_MAX = 500;
const CORPUS_MAX = 10000;
const BATCH_MAX = 50;
const PURGE_AFTER_DAYS = 30;
const ROWS_MAX = 3000;
const FIELD_MAX = 8000;
const FIELDS = { he_plain: 'hebrew_plain', he_niqqud: 'hebrew_niqqud', translit: 'translit', translit_ru: 'translit_ru', ru: 'russian', en: 'english' };
const SOURCE_KINDS = ['found', 'owner', 'generated'];
const LICENSES = ['public-domain', 'cc-by', 'cc-by-sa', 'cc0', 'youtube-embed', 'owner-provided', 'ai-generated', 'unknown', 'other'];

// Search text: Hebrew without niqqud/cantillation (U+0591–U+05C7), lower case; FTS5 unicode61 does the rest.
const NIQQUD = /[\u0591-\u05C7]/g;
const searchText = v => String(v == null ? '' : v).replace(NIQQUD, '').toLowerCase();
// A query → FTS5 prefix terms, each quoted (no operators reach FTS5). Up to 8 terms of 2+ characters.
function ftsQuery(q) {
  const terms = searchText(q).split(/[^\p{L}\p{N}]+/u).filter(t => t.length >= 2).slice(0, 8);
  return terms.length ? terms.map(t => '"' + t.replace(/"/g, '') + '"*').join(' ') : null;
}
const COVER_IMAGE = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const COVER_MAX = 512 * 1024;
function cleanCover(input, prior = {}) {
  if (input == null) return prior;
  if (typeof input !== 'object' || Array.isArray(input)) fail('DOT_CORPUS_INPUT_INVALID', 400, { field: 'cover' });
  const out = { ...prior };
  if (input.color !== undefined) {
    if (input.color === null || input.color === '') delete out.color;
    else if (typeof input.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(input.color)) out.color = input.color.toLowerCase();
    else fail('DOT_CORPUS_INPUT_INVALID', 400, { field: 'cover.color' });
  }
  if (input.emoji !== undefined) {
    if (input.emoji === null || input.emoji === '') delete out.emoji;
    else if (typeof input.emoji === 'string' && [...input.emoji].length <= 4 && input.emoji.length <= 16 && !/[<>&"'\s]/.test(input.emoji)) out.emoji = input.emoji;
    else fail('DOT_CORPUS_INPUT_INVALID', 400, { field: 'cover.emoji' });
  }
  if (input.image === null) delete out.image;
  return out;
}

class DotCorpusError extends Error {
  constructor(code, status = 400, detail = null) { super(code); this.code = code; this.status = status; this.detail = detail; }
}
const fail = (code, status = 400, detail = null) => { throw new DotCorpusError(code, status, detail); };
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const rid = p => p + crypto.randomBytes(12).toString('hex');
const str = (v, max, field, required = false) => {
  if (v == null || v === '') { if (required) fail('DOT_CORPUS_INPUT_INVALID', 400, { field }); return ''; }
  if (typeof v !== 'string') fail('DOT_CORPUS_INPUT_INVALID', 400, { field });
  const t = v.trim();
  if ((required && !t) || t.length > max) fail('DOT_CORPUS_INPUT_INVALID', 400, { field });
  return t;
};
const strList = (v, maxItems, maxLen, field) => {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > maxItems) fail('DOT_CORPUS_INPUT_INVALID', 400, { field });
  return v.map(x => str(x, maxLen, field, true));
};
// Public work id the publication gives a copied item (publicationRepo publicWorkIdOf for MY_TEXTS).
const publicWorkIdOf = sourceWorkId => 'work-' + sha('MY_TEXTS:local:' + sourceWorkId).slice(0, 24);

function cleanSource(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('DOT_CORPUS_SOURCE_REQUIRED', 400);
  const kind = str(input.kind, 20, 'source.kind', true);
  if (!SOURCE_KINDS.includes(kind)) fail('DOT_CORPUS_SOURCE_REQUIRED', 400, { field: 'source.kind' });
  const license = str(input.license, 40, 'source.license') || (kind === 'generated' ? 'ai-generated' : kind === 'owner' ? 'owner-provided' : 'unknown');
  if (!LICENSES.includes(license)) fail('DOT_CORPUS_INPUT_INVALID', 400, { field: 'source.license' });
  const url = str(input.url, 2000, 'source.url');
  if (url && !/^https?:\/\//i.test(url)) fail('DOT_CORPUS_INPUT_INVALID', 400, { field: 'source.url' });
  return { kind, license, url, title: str(input.title, 500, 'source.title'), author: str(input.author, 300, 'source.author') };
}

// dot's text material (JSON) → the library text a public reader opens (the shape of a «Мои тексты» card).
function textMaterial(input) {
  if (!input || typeof input !== 'object') fail('DOT_CORPUS_INPUT_INVALID', 400, { field: 'material' });
  const title = str(input.title, 300, 'title', true);
  const source = cleanSource(input.source);
  if (!Array.isArray(input.rows) || !input.rows.length || input.rows.length > ROWS_MAX) fail('DOT_CORPUS_INPUT_INVALID', 400, { field: 'rows' });
  const rows = input.rows.map((r, i) => {
    if (!r || typeof r !== 'object') fail('DOT_CORPUS_INPUT_INVALID', 400, { field: 'rows', row: i });
    const row = { order_index: i };
    for (const [from, to] of Object.entries(FIELDS)) row[to] = str(r[from], FIELD_MAX, 'rows.' + from, from === 'he_plain');
    const fm = MaterialArchive.boundedFieldMeta(r.field_meta);
    row.edit_meta = { _studio_material: { schema: 'material-projection-v1', imported: true, field_meta: fm } };
    return row;
  });
  const hebrew = rows.map(r => r.hebrew_plain).join('\n');
  const contentSha = sha('dot-text\n' + hebrew);
  const generated = source.kind === 'generated';
  const text = {
    title, topic: str(input.description, 4000, 'description'), level: str(input.level, 32, 'level'),
    tags: strList(input.tags, 32, 64, 'tags'), language: 'he',
    text_key: 'publication:dot:' + contentSha,
    source_meta: { dot_corpus: { source, generated } },
    rows,
  };
  const layer = input.word_gloss_ai_layer ? MaterialArchive.wordGlossLayerReport(input.word_gloss_ai_layer, rows.length) : { layer: null, rejected: [] };
  if (layer.layer) text.word_gloss_ai_layer = layer.layer;
  return { title, source, generated, contentSha, snapshot: { library: { texts: [text] } }, glossRejected: layer.rejected.length,
    taxonomyPath: strList(input.taxonomy_path, 6, 120, 'taxonomy_path'), sourceWorkId: 'dotm_' + contentSha.slice(0, 40) };
}

function createDotCorpora({ db, repo, ownerActor, coversDir = null, now = () => new Date().toISOString(), log = () => {} }) {
  const all = (sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r || [])));
  const get = (sql, p = []) => new Promise((res, rej) => db.get(sql, p, (e, r) => e ? rej(e) : res(r || null)));
  const run = (sql, p = []) => new Promise((res, rej) => db.run(sql, p, function (e) { e ? rej(e) : res(this); }));
  // One write at a time: volumes share drafts and the counters must not race.
  // Shared with dot's corrections (publicationRepo.mediathequeExclusive): both write the volumes' drafts.
  let chain = Promise.resolve();
  const exclusive = typeof repo.mediathequeExclusive === 'function' ? fn => repo.mediathequeExclusive(fn)
    : fn => { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; };
  const event = (corpusId, materialId, action, actor, detail = {}) => run(
    'INSERT INTO dot_corpus_events(event_id,corpus_id,material_id,action,actor,detail_json,created_at) VALUES(?,?,?,?,?,?,?)',
    [rid('dce_'), corpusId, materialId, action, String(actor), JSON.stringify(detail), now()]);
  const day = () => now().slice(0, 10);
  const preset = () => ({ public_read_allowed: true, public_stream_allowed: true, package_download_allowed: true,
    basis: 'OWNER_ATTESTATION_DOT_CORPUS_' + day().replaceAll('-', '_'), asserted_at: day() });

  async function corpusRow(corpusId, { allowDeleted = false } = {}) {
    const c = await get('SELECT * FROM dot_corpora WHERE corpus_id=?', [String(corpusId || '')]);
    if (!c || (c.status === 'deleted' && !allowDeleted)) fail('DOT_CORPUS_NOT_FOUND', 404);
    return c;
  }
  const view = c => c && ({ corpus_id: c.corpus_id, slug: c.slug, title: c.title, titles: JSON.parse(c.title_json || '{}'), description: c.description,
    category: c.category, taxonomy: JSON.parse(c.taxonomy_json || '[]'), lang_pair: c.lang_pair, status: c.status,
    cover: JSON.parse(c.cover_json || '{}'),
    material_count: Number(c.material_count), created_at: c.created_at, updated_at: c.updated_at, deleted_at: c.deleted_at || null });
  // The search index row of a material, from its current body (title, Hebrew without niqqud, translation).
  async function indexMaterial(materialId) {
    const m = await get('SELECT material_id,corpus_id,title,snapshot_sha256 FROM dot_corpus_materials WHERE material_id=?', [materialId]);
    await run('DELETE FROM dot_corpus_fts WHERE material_id=?', [materialId]);
    if (!m) return;
    const body = await get('SELECT snapshot_json FROM publication_snapshots WHERE snapshot_sha256=?', [m.snapshot_sha256]);
    let rows = [];
    try { rows = ((JSON.parse(body.snapshot_json).library || {}).texts || [])[0].rows || []; } catch (_) { rows = []; }
    const text = rows.map(r => [r.hebrew_plain || r.hebrew_niqqud || '', r.russian || '', r.english || ''].join(' ')).join('\n').slice(0, 200000);
    await run('INSERT INTO dot_corpus_fts(material_id,corpus_id,title,body) VALUES(?,?,?,?)', [m.material_id, m.corpus_id, searchText(m.title), searchText(text)]);
  }
  // Fill what the index lacks (materials uploaded before migration 109, a crash between upload and indexing).
  async function reindexMissing(limit = 500) {
    const rows = await all(`SELECT m.material_id FROM dot_corpus_materials m WHERE m.status!='purged'
      AND NOT EXISTS (SELECT 1 FROM dot_corpus_fts f WHERE f.material_id=m.material_id) LIMIT ?`, [limit]);
    for (const r of rows) await indexMaterial(r.material_id);
    return rows.length;
  }
  // A material dot corrected (a new body in its volume's edition): remember the body and re-index its text.
  async function refreshCorrected() {
    const rows = await all(`SELECT m.material_id,ei.snapshot_sha256 AS live FROM dot_corpus_materials m
      JOIN dot_corpus_volumes v ON v.corpus_id=m.corpus_id AND v.volume_no=m.volume_no
      JOIN published_corpora p ON p.corpus_id=v.pub_corpus_id
      JOIN published_corpus_edition_items ei ON ei.edition_id=p.current_edition_id AND ei.public_work_id=m.public_work_id
      WHERE m.status='live' AND ei.snapshot_sha256!=m.snapshot_sha256 LIMIT 500`);
    for (const r of rows) {
      await run('UPDATE dot_corpus_materials SET snapshot_sha256=?,updated_at=? WHERE material_id=?', [r.live, now(), r.material_id]);
      await indexMaterial(r.material_id);
    }
    return rows.length;
  }
  // Search every live dot corpus (public: only live materials of live corpora). → [{ corpus, material, slug, work_id, snippet }].
  async function search(q, { limit = 30 } = {}) {
    const match = ftsQuery(q);
    if (!match) return { results: [] };
    const lim = Math.min(50, Math.max(1, Number(limit) || 30));
    const rows = await all(`SELECT m.material_id,m.title,m.public_work_id,m.generated,c.corpus_id,c.slug,c.title AS corpus_title,c.title_json,c.category,v.pub_slug,
        snippet(dot_corpus_fts,3,'[',']','…',12) AS snip
      FROM dot_corpus_fts f JOIN dot_corpus_materials m ON m.material_id=f.material_id
      JOIN dot_corpora c ON c.corpus_id=m.corpus_id JOIN dot_corpus_volumes v ON v.corpus_id=m.corpus_id AND v.volume_no=m.volume_no
      WHERE dot_corpus_fts MATCH ? AND m.status='live' AND c.status='live' AND v.withdrawn=0
      ORDER BY bm25(dot_corpus_fts, 0, 0, 4, 1) LIMIT ?`, [match, lim]);
    return { results: rows.map(r => ({ material_id: r.material_id, title: r.title, generated: !!r.generated, slug: r.pub_slug, work_id: r.public_work_id,
      corpus: { corpus_id: r.corpus_id, slug: r.slug, title: r.corpus_title, titles: JSON.parse(r.title_json || '{}'), category: r.category }, snippet: r.snip || '' })) };
  }
  // A cover image (png/jpeg/webp up to 512 KB), stored by hash on the volume; the old one stays until no corpus uses it.
  async function setCoverImage(actorId, corpusId, bytes, mime) {
    if (!coversDir) fail('DOT_CORPUS_COVER_UNAVAILABLE', 503);
    const ext = COVER_IMAGE[String(mime || '').split(';')[0].trim().toLowerCase()];
    if (!ext) fail('DOT_CORPUS_COVER_INVALID', 400, { field: 'content-type' });
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > COVER_MAX) fail('DOT_CORPUS_COVER_INVALID', 400, { field: 'size', max: COVER_MAX });
    const magic = { png: b => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), jpg: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
      webp: b => b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP' };
    if (!magic[ext](bytes)) fail('DOT_CORPUS_COVER_INVALID', 400, { field: 'bytes' });
    return exclusive(async () => {
      const c = await corpusRow(corpusId);
      const file = sha(bytes).slice(0, 40) + '.' + ext;
      await require('node:fs').promises.mkdir(coversDir, { recursive: true });
      await require('node:fs').promises.writeFile(require('node:path').join(coversDir, file), bytes, { flag: 'wx' }).catch(e => { if (e.code !== 'EEXIST') throw e; });
      const cover = { ...JSON.parse(c.cover_json || '{}'), image: file };
      await run('UPDATE dot_corpora SET cover_json=?,updated_at=? WHERE corpus_id=?', [JSON.stringify(cover), now(), c.corpus_id]);
      await event(c.corpus_id, null, 'cover_image', actorId, { file });
      return view(await corpusRow(c.corpus_id));
    });
  }

  async function create(editorId, input = {}) {
    const titles = input.titles && typeof input.titles === 'object' ? input.titles : {};
    const title = str(input.title || titles.ru, 300, 'title', true);
    const t = {}; for (const k of ['ru', 'en', 'he']) if (titles[k] != null) t[k] = str(titles[k], 300, 'titles.' + k);
    const row = { title, title_json: JSON.stringify(t), description: str(input.description, 4000, 'description'),
      category: str(input.category, 120, 'category'), taxonomy_json: JSON.stringify(strList(input.taxonomy, 6, 60, 'taxonomy')),
      lang_pair: str(input.lang_pair, 16, 'lang_pair') || 'he-ru', cover_json: JSON.stringify(cleanCover(input.cover, {})) };
    if (!/^[a-z]{2}-[a-z]{2}$/.test(row.lang_pair)) fail('DOT_CORPUS_INPUT_INVALID', 400, { field: 'lang_pair' });
    return exclusive(async () => {
      const corpusId = rid('dc_'), slug = 'dot-' + corpusId.slice(3, 15), at = now();
      await run(`INSERT INTO dot_corpora(corpus_id,slug,title,title_json,description,category,taxonomy_json,lang_pair,cover_json,status,created_by,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,'live',?,?,?)`, [corpusId, slug, row.title, row.title_json, row.description, row.category, row.taxonomy_json, row.lang_pair, row.cover_json, String(editorId), at, at]);
      await event(corpusId, null, 'created', editorId, { title });
      return view(await corpusRow(corpusId));
    });
  }

  async function update(actorId, corpusId, input = {}, { owner = false } = {}) {
    return exclusive(async () => {
      const c = await corpusRow(corpusId);
      const sets = [], vals = [];
      if (input.title != null) { sets.push('title=?'); vals.push(str(input.title, 300, 'title', true)); }
      if (input.titles != null) { const t = {}; for (const k of ['ru', 'en', 'he']) if (input.titles[k] != null) t[k] = str(input.titles[k], 300, 'titles.' + k); sets.push('title_json=?'); vals.push(JSON.stringify(t)); }
      if (input.description != null) { sets.push('description=?'); vals.push(str(input.description, 4000, 'description')); }
      if (input.category != null) { sets.push('category=?'); vals.push(str(input.category, 120, 'category')); }
      if (input.taxonomy != null) { sets.push('taxonomy_json=?'); vals.push(JSON.stringify(strList(input.taxonomy, 6, 60, 'taxonomy'))); }
      if (input.cover != null) { sets.push('cover_json=?'); vals.push(JSON.stringify(cleanCover(input.cover, JSON.parse(c.cover_json || '{}')))); }
      if (input.status != null) {
        if (!['live', 'hidden'].includes(input.status)) fail('DOT_CORPUS_INPUT_INVALID', 400, { field: 'status' });
        sets.push('status=?'); vals.push(input.status);
      }
      if (!sets.length) return view(c);
      sets.push('updated_at=?'); vals.push(now());
      await run(`UPDATE dot_corpora SET ${sets.join(',')} WHERE corpus_id=?`, [...vals, c.corpus_id]);
      await event(c.corpus_id, null, input.status && input.status !== c.status ? (input.status === 'hidden' ? 'hidden' : 'unhidden') : 'updated', actorId, { owner, fields: Object.keys(input) });
      return view(await corpusRow(c.corpus_id));
    });
  }

  const liveCount = async (corpusId, volumeNo) => Number((await get(
    "SELECT COUNT(*) n FROM dot_corpus_materials WHERE corpus_id=? AND volume_no=? AND status='live'", [corpusId, volumeNo])).n);
  // A volume with room for n more materials, or a new one.
  async function volumeFor(owner, c, n) {
    const vols = await all('SELECT * FROM dot_corpus_volumes WHERE corpus_id=? AND withdrawn=0 ORDER BY volume_no DESC', [c.corpus_id]);
    for (const v of vols) if (await liveCount(c.corpus_id, v.volume_no) + n <= VOLUME_MAX) return v;
    const no = Number((await get('SELECT COALESCE(MAX(volume_no),0)+1 n FROM dot_corpus_volumes WHERE corpus_id=?', [c.corpus_id])).n);
    const pubSlug = c.slug + '-v' + no;
    const made = await repo.createCorpus(owner, { slug: pubSlug, title: no === 1 ? c.title : c.title + ' · ' + no, description: c.description },
      { idempotencyKey: 'dotc-' + c.corpus_id + '-vol-' + no });
    await run('INSERT INTO dot_corpus_volumes(corpus_id,volume_no,pub_corpus_id,pub_slug) VALUES(?,?,?,?)', [c.corpus_id, no, made.corpus_id, pubSlug]);
    return get('SELECT * FROM dot_corpus_volumes WHERE corpus_id=? AND volume_no=?', [c.corpus_id, no]);
  }
  // A fresh draft of the volume: a crash's leftover draft is archived first, so it never rides along.
  async function freshDraft(owner, v, key) {
    await repo.abandonActiveDraft(owner, v.pub_corpus_id);
    const corpus = await get('SELECT current_edition_id FROM published_corpora WHERE corpus_id=?', [v.pub_corpus_id]);
    if (corpus && corpus.current_edition_id) await repo.createRevisionDraft(owner, v.pub_corpus_id, { idempotencyKey: key + '-draft' });
    else if (!(await get("SELECT 1 ok FROM publication_drafts WHERE corpus_id=? AND state='ACTIVE'", [v.pub_corpus_id])))
      await repo.createRevisionDraft(owner, v.pub_corpus_id, { idempotencyKey: key + '-draft' });
    return (await repo.getPublisherCorpus(owner, v.pub_corpus_id)).draft;
  }
  async function finish(owner, v, draftVersion, itemIds, key) {
    const rights = await repo.recordMaterialRights(owner, v.pub_corpus_id, { itemIds, expectedVersion: draftVersion, preset: preset() }, { idempotencyKey: key + '-rights' });
    const validation = await repo.validateDraft(owner, v.pub_corpus_id, rights.draft_version);
    if (!validation.ready) fail('DOT_CORPUS_MATERIAL_INVALID', 400, { blocker: validation.blockers[0] && validation.blockers[0].code || null });
    await repo.publish(owner, v.pub_corpus_id, { expectedVersion: rights.draft_version }, { idempotencyKey: key + '-publish' });
  }

  // dot's batch of text materials (JSON). Each material is checked first; refused ones are reported, the rest publish
  // together in one edition of one volume. A material whose Hebrew is already in the corpus is reported as existing.
  async function addTexts(editorId, corpusId, materials) {
    if (!Array.isArray(materials) || !materials.length || materials.length > BATCH_MAX) fail('DOT_CORPUS_INPUT_INVALID', 400, { field: 'materials' });
    const results = materials.map(() => null), ready = [];
    materials.forEach((m, i) => {
      try { ready.push({ i, ...textMaterial(m) }); }
      catch (e) { if (!(e instanceof DotCorpusError)) throw e; results[i] = { ok: false, error: e.code, detail: e.detail }; }
    });
    return exclusive(async () => {
      const c = await corpusRow(corpusId);
      if (c.status !== 'live') fail('DOT_CORPUS_HIDDEN', 409);
      const fresh = [], seen = new Set();
      for (const m of ready) {
        const dup = await get('SELECT material_id,public_work_id,status FROM dot_corpus_materials WHERE corpus_id=? AND content_sha256=?', [c.corpus_id, m.contentSha]);
        if (dup || seen.has(m.contentSha)) { results[m.i] = { ok: true, existing: true, material_id: dup ? dup.material_id : null, status: dup ? dup.status : 'live' }; continue; }
        seen.add(m.contentSha); fresh.push(m);
      }
      if (Number(c.material_count) + fresh.length > CORPUS_MAX) fail('DOT_CORPUS_FULL', 409, { limit: CORPUS_MAX, count: Number(c.material_count) });
      if (fresh.length) {
        const owner = await ownerActor(), v = await volumeFor(owner, c, fresh.length);
        const key = 'dotc-' + sha(c.corpus_id + ':' + fresh.map(m => m.contentSha).join(',')).slice(0, 32);
        const draft = await freshDraft(owner, v, key);
        const copied = await repo.copyMyTextItems(owner, v.pub_corpus_id, { expectedVersion: draft.version,
          items: fresh.map(m => ({ sourceWorkId: m.sourceWorkId, title: m.title, creator: m.source.author || (m.generated ? 'dot' : ''), expectedAudioCount: 0, snapshot: m.snapshot })) },
          { idempotencyKey: key + '-copy' });
        await finish(owner, v, copied.draft_version, copied.items.map(x => x.item_id), key);
        const at = now();
        for (let k = 0; k < fresh.length; k++) {
          const m = fresh[k], materialId = rid('dm_'), workId = publicWorkIdOf(m.sourceWorkId);
          await run(`INSERT INTO dot_corpus_materials(material_id,corpus_id,volume_no,source_work_id,public_work_id,content_sha256,snapshot_sha256,title,taxonomy_path,source_json,generated,status,created_by,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,'live',?,?,?)`, [materialId, c.corpus_id, v.volume_no, m.sourceWorkId, workId, m.contentSha, copied.items[k].snapshot_sha256,
            m.title, JSON.stringify(m.taxonomyPath), JSON.stringify(m.source), m.generated ? 1 : 0, String(editorId), at, at]);
          results[m.i] = { ok: true, existing: false, material_id: materialId, slug: v.pub_slug, work_id: workId, gloss_rows_rejected: m.glossRejected };
        }
        await run('UPDATE dot_corpora SET material_count=material_count+?,updated_at=? WHERE corpus_id=?', [fresh.length, at, c.corpus_id]);
        for (const res of results) if (res && res.ok && !res.existing && res.material_id) await indexMaterial(res.material_id);
        await event(c.corpus_id, null, 'materials_added', editorId, { count: fresh.length, volume: v.volume_no });
        log(`dot-corpora: ${fresh.length} material(s) → ${v.pub_slug} by ${editorId}`);
      }
      return { corpus: view(await corpusRow(c.corpus_id)), results };
    });
  }

  // dot's learning archive (the Mediatheque ZIP, bound to a YouTube video) as one material.
  async function addArchive(editorId, corpusId, bytes, meta = {}) {
    if (!Buffer.isBuffer(bytes) || !bytes.length) fail('MATERIAL_ARCHIVE_INVALID', 400);
    const source = cleanSource(meta.source), taxonomyPath = strList(meta.taxonomy_path, 6, 120, 'taxonomy_path');
    const youtubeUrl = str(meta.youtube_url, 300, 'youtube_url');
    return exclusive(async () => {
      const c = await corpusRow(corpusId);
      if (c.status !== 'live') fail('DOT_CORPUS_HIDDEN', 409);
      if (Number(c.material_count) + 1 > CORPUS_MAX) fail('DOT_CORPUS_FULL', 409, { limit: CORPUS_MAX });
      const owner = await ownerActor();
      const prepared = await repo.prepareMediathequeArchive(owner, bytes, { mode: 'youtube', ...(youtubeUrl ? { youtubeUrl } : {}) })
        .catch(e => { throw e && e.code ? new DotCorpusError(String(e.code), 400) : new DotCorpusError('MATERIAL_ARCHIVE_INVALID', 400); });
      const contentSha = prepared.contentRoot, sourceWorkId = 'archive_' + contentSha;
      const dup = await get('SELECT material_id,status FROM dot_corpus_materials WHERE corpus_id=? AND content_sha256=?', [c.corpus_id, contentSha]);
      if (dup) return { corpus: view(c), result: { ok: true, existing: true, material_id: dup.material_id, status: dup.status } };
      if (await get('SELECT 1 ok FROM dot_corpus_materials WHERE source_work_id=?', [sourceWorkId])) fail('DOT_CORPUS_MATERIAL_ELSEWHERE', 409);
      const v = await volumeFor(owner, c, 1), key = 'dotc-' + sha(c.corpus_id + ':' + contentSha).slice(0, 32);
      const draft = await freshDraft(owner, v, key);
      const title = str(meta.title, 300, 'title') || prepared.title;
      const copied = await repo.copyMediathequeArchive(owner, v.pub_corpus_id, { token: prepared.token, title, description: str(meta.description, 4000, 'description'),
        creator: source.author || 'YouTube', expectedVersion: draft.version, dotCorpus: { source, generated: source.kind === 'generated' } }, { idempotencyKey: key + '-copy' })
        .catch(e => { throw e && /^(MATERIAL_|SOURCE_)/.test(String(e.code)) ? new DotCorpusError(String(e.code), 400) : e; });
      await finish(owner, v, copied.draft_version, copied.items.map(x => x.item_id), key);
      const materialId = rid('dm_'), workId = publicWorkIdOf(sourceWorkId), at = now();
      await run(`INSERT INTO dot_corpus_materials(material_id,corpus_id,volume_no,source_work_id,public_work_id,content_sha256,snapshot_sha256,title,taxonomy_path,source_json,generated,status,created_by,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,'live',?,?,?)`, [materialId, c.corpus_id, v.volume_no, sourceWorkId, workId, contentSha, copied.items[0].snapshot_sha256, title,
        JSON.stringify(taxonomyPath), JSON.stringify(source), source.kind === 'generated' ? 1 : 0, String(editorId), at, at]);
      await run('UPDATE dot_corpora SET material_count=material_count+1,updated_at=? WHERE corpus_id=?', [at, c.corpus_id]);
      await indexMaterial(materialId);
      await event(c.corpus_id, materialId, 'archive_added', editorId, { volume: v.volume_no });
      return { corpus: view(await corpusRow(c.corpus_id)), result: { ok: true, existing: false, material_id: materialId, slug: v.pub_slug, work_id: workId, video_id: prepared.videoId } };
    });
  }

  // Take materials out of their volumes' public editions (one edition per volume). A volume left empty is withdrawn
  // and never reused; its materials, when returned, go to a volume with room.
  async function takeOut(owner, rows, key) {
    const byVol = new Map();
    for (const r of rows) byVol.set(r.volume_no, [...(byVol.get(r.volume_no) || []), r]);
    for (const [no, list] of byVol) {
      const v = await get('SELECT * FROM dot_corpus_volumes WHERE corpus_id=? AND volume_no=?', [list[0].corpus_id, no]);
      if (!v || v.withdrawn) continue;
      // A material dot corrected since upload: keep the corrected body for a later return (unhide/restore).
      const pub = await get('SELECT current_edition_id FROM published_corpora WHERE corpus_id=?', [v.pub_corpus_id]);
      for (const r of list) {
        const live = pub && pub.current_edition_id ? await get('SELECT snapshot_sha256 FROM published_corpus_edition_items WHERE edition_id=? AND public_work_id=?', [pub.current_edition_id, r.public_work_id]) : null;
        if (live && live.snapshot_sha256 !== r.snapshot_sha256) { await run('UPDATE dot_corpus_materials SET snapshot_sha256=? WHERE material_id=?', [live.snapshot_sha256, r.material_id]); r.snapshot_sha256 = live.snapshot_sha256; }
      }
      const left = await liveCount(v.corpus_id, no);
      const k = key + '-v' + no;
      if (left <= list.length) {
        await repo.abandonActiveDraft(owner, v.pub_corpus_id);
        await repo.withdraw(owner, v.pub_corpus_id, { reasonCode: 'MATERIAL_DELETED' }, { idempotencyKey: k + '-withdraw' });
        await run('UPDATE dot_corpus_volumes SET withdrawn=1 WHERE corpus_id=? AND volume_no=?', [v.corpus_id, no]);
      } else {
        await repo.abandonActiveDraft(owner, v.pub_corpus_id);
        await repo.createRevisionDraft(owner, v.pub_corpus_id, { idempotencyKey: k + '-draft' }, list.map(r => r.public_work_id));
        const draft = (await repo.getPublisherCorpus(owner, v.pub_corpus_id)).draft;
        await repo.publish(owner, v.pub_corpus_id, { expectedVersion: Number(draft.version) }, { idempotencyKey: k + '-publish' });
      }
    }
  }
  // Put materials back (unhide/restore) into a volume with room, from their stored snapshot bodies.
  async function putBack(owner, c, rows, key) {
    const v = await volumeFor(owner, c, rows.length);
    const items = [];
    for (const r of rows) {
      const body = await get('SELECT snapshot_json FROM publication_snapshots WHERE snapshot_sha256=?', [r.snapshot_sha256]);
      if (!body) fail('DOT_CORPUS_MATERIAL_GONE', 410, { material_id: r.material_id });
      items.push({ sourceWorkId: r.source_work_id, title: r.title, creator: JSON.parse(r.source_json).author || '', expectedAudioCount: 0, snapshot: JSON.parse(body.snapshot_json) });
    }
    const draft = await freshDraft(owner, v, key);
    const copied = await repo.copyMyTextItems(owner, v.pub_corpus_id, { expectedVersion: draft.version, items }, { idempotencyKey: key + '-copy' });
    await finish(owner, v, copied.draft_version, copied.items.map(x => x.item_id), key);
    return v;
  }

  const MAT_STATES = { hide: ['live', 'hidden'], unhide: ['hidden', 'live'], delete: [null, 'deleted'], restore: ['deleted', 'live'] };
  // Material state changes. dot: hide/unhide. Owner: all four. Up to 200 materials of one corpus.
  async function setMaterials(actorId, corpusId, action, materialIds, { owner: isOwner = false } = {}) {
    if (!MAT_STATES[action]) fail('DOT_CORPUS_INPUT_INVALID', 400, { field: 'action' });
    if (!isOwner && (action === 'delete' || action === 'restore')) fail('OWNER_ONLY', 403);
    if (!Array.isArray(materialIds) || !materialIds.length || materialIds.length > 200) fail('DOT_CORPUS_INPUT_INVALID', 400, { field: 'material_ids' });
    return exclusive(async () => {
      const c = await corpusRow(corpusId);
      const [from, to] = MAT_STATES[action];
      const rows = [], skipped = [];
      for (const id of [...new Set(materialIds.map(String))]) {
        const r = await get('SELECT * FROM dot_corpus_materials WHERE corpus_id=? AND material_id=?', [c.corpus_id, id]);
        if (!r || r.status === 'purged') { skipped.push({ material_id: id, error: 'DOT_CORPUS_MATERIAL_NOT_FOUND' }); continue; }
        const ok = from ? r.status === from : r.status === 'live' || r.status === 'hidden';
        if (!ok) { skipped.push({ material_id: id, error: 'DOT_CORPUS_MATERIAL_STATE', status: r.status }); continue; }
        rows.push(r);
      }
      if (rows.length) {
        const owner = await ownerActor(), key = 'dotc-' + action + '-' + sha(rows.map(r => r.material_id).join(',') + now()).slice(0, 24);
        const wasLive = rows.filter(r => r.status === 'live');
        if (to === 'live') {
          const v = await putBack(owner, c, rows, key);
          await run(`UPDATE dot_corpus_materials SET status='live',volume_no=?,deleted_at=NULL,updated_at=? WHERE material_id IN (${rows.map(() => '?').join(',')})`, [v.volume_no, now(), ...rows.map(r => r.material_id)]);
          for (const r of rows) await indexMaterial(r.material_id);
        } else {
          if (wasLive.length) await takeOut(owner, wasLive, key);
          await run(`UPDATE dot_corpus_materials SET status=?,deleted_at=?,updated_at=? WHERE material_id IN (${rows.map(() => '?').join(',')})`, [to, to === 'deleted' ? now() : null, now(), ...rows.map(r => r.material_id)]);
        }
        const delta = action === 'delete' ? -rows.length : action === 'restore' ? rows.length : 0;
        if (delta) await run('UPDATE dot_corpora SET material_count=material_count+?,updated_at=? WHERE corpus_id=?', [delta, now(), c.corpus_id]);
        for (const r of rows) await event(c.corpus_id, r.material_id, 'material_' + action, actorId, { owner: isOwner });
      }
      return { changed: rows.map(r => r.material_id), skipped };
    });
  }

  // Owner only: the whole corpus leaves every surface (volumes withdrawn), or comes back within 30 days.
  async function deleteCorpus(ownerId, corpusId) {
    return exclusive(async () => {
      const c = await corpusRow(corpusId), owner = await ownerActor();
      for (const v of await all('SELECT * FROM dot_corpus_volumes WHERE corpus_id=? AND withdrawn=0', [c.corpus_id])) {
        const pub = await get('SELECT current_edition_id,status FROM published_corpora WHERE corpus_id=?', [v.pub_corpus_id]);
        if (pub && pub.current_edition_id && pub.status === 'PUBLISHED') {
          await repo.abandonActiveDraft(owner, v.pub_corpus_id);
          await repo.withdraw(owner, v.pub_corpus_id, { reasonCode: 'MATERIAL_DELETED' }, { idempotencyKey: 'dotc-del-' + v.pub_corpus_id + '-' + Date.now() });
        }
      }
      await run("UPDATE dot_corpora SET status='deleted',deleted_at=?,updated_at=? WHERE corpus_id=?", [now(), now(), c.corpus_id]);
      await event(c.corpus_id, null, 'corpus_deleted', ownerId, { prior_status: c.status });
      return view(await corpusRow(c.corpus_id, { allowDeleted: true }));
    });
  }
  async function restoreCorpus(ownerId, corpusId) {
    return exclusive(async () => {
      const c = await corpusRow(corpusId, { allowDeleted: true });
      if (c.status !== 'deleted') fail('DOT_CORPUS_STATE', 409);
      const owner = await ownerActor();
      for (const v of await all('SELECT * FROM dot_corpus_volumes WHERE corpus_id=? AND withdrawn=0', [c.corpus_id])) {
        const pub = await get('SELECT status FROM published_corpora WHERE corpus_id=?', [v.pub_corpus_id]);
        const last = await get('SELECT edition_id FROM published_corpus_editions WHERE corpus_id=? ORDER BY edition_number DESC LIMIT 1', [v.pub_corpus_id]);
        if (pub && pub.status === 'WITHDRAWN' && last) await repo.restore(owner, v.pub_corpus_id, { editionId: last.edition_id }, { idempotencyKey: 'dotc-restore-' + v.pub_corpus_id + '-' + Date.now() });
      }
      await run("UPDATE dot_corpora SET status='hidden',deleted_at=NULL,updated_at=? WHERE corpus_id=?", [now(), c.corpus_id]);
      await event(c.corpus_id, null, 'corpus_restored', ownerId, {});
      return view(await corpusRow(c.corpus_id));
    });
  }

  async function list({ includeDeleted = false } = {}) {
    const rows = await all(`SELECT * FROM dot_corpora ${includeDeleted ? '' : "WHERE status!='deleted'"} ORDER BY category,title,corpus_id`);
    return rows.map(view);
  }
  async function materials(corpusId, { status = null, limit = 100, offset = 0, owner = false } = {}) {
    const c = await corpusRow(corpusId, { allowDeleted: owner });
    const lim = Math.min(500, Math.max(1, Number(limit) || 100)), off = Math.max(0, Number(offset) || 0);
    const where = ['m.corpus_id=?'], p = [c.corpus_id];
    if (status) { where.push('m.status=?'); p.push(String(status)); }
    const rows = await all(`SELECT m.*,v.pub_slug FROM dot_corpus_materials m LEFT JOIN dot_corpus_volumes v ON v.corpus_id=m.corpus_id AND v.volume_no=m.volume_no
      WHERE ${where.join(' AND ')} ORDER BY m.created_at,m.material_id LIMIT ? OFFSET ?`, [...p, lim, off]);
    return { corpus: view(c), materials: rows.map(r => ({ material_id: r.material_id, title: r.title, status: r.status, slug: r.pub_slug, work_id: r.public_work_id,
      taxonomy_path: JSON.parse(r.taxonomy_path), source: JSON.parse(r.source_json), generated: !!r.generated, created_at: r.created_at, deleted_at: r.deleted_at || null })) };
  }
  // For the public list: which publisher corpora (volumes) belong to which dot corpus, and which are hidden.
  async function volumeIndex() {
    const rows = await all(`SELECT v.pub_slug,v.volume_no,c.corpus_id,c.slug,c.title,c.title_json,c.category,c.status,c.lang_pair,c.cover_json FROM dot_corpus_volumes v
      JOIN dot_corpora c ON c.corpus_id=v.corpus_id`);
    return new Map(rows.map(r => [r.pub_slug, { corpus_id: r.corpus_id, slug: r.slug, title: r.title, titles: JSON.parse(r.title_json || '{}'),
      category: r.category, status: r.status, lang_pair: r.lang_pair, volume_no: r.volume_no, cover: JSON.parse(r.cover_json || '{}') }]));
  }
  async function journal(corpusId, limit = 50) {
    const rows = await all('SELECT * FROM dot_corpus_events WHERE corpus_id=? ORDER BY created_at DESC,event_id LIMIT ?', [String(corpusId), Math.min(200, Number(limit) || 50)]);
    return rows.map(r => ({ action: r.action, material_id: r.material_id, actor: r.actor, detail: JSON.parse(r.detail_json), at: r.created_at }));
  }

  // Hourly: what the owner deleted PURGE_AFTER_DAYS ago is erased for good (texts gone from every edition of the
  // corpus's volumes; learners' saved copies stay on their devices). A deleted corpus erases all its materials.
  async function sweep({ days = PURGE_AFTER_DAYS, nowMs = Date.parse(now()) } = {}) {
    const cutoff = new Date(nowMs - days * 24 * 3600 * 1000).toISOString();
    const rows = await all(`SELECT m.* FROM dot_corpus_materials m JOIN dot_corpora c ON c.corpus_id=m.corpus_id
      WHERE m.status!='purged' AND ((m.status='deleted' AND m.deleted_at<?) OR (c.status='deleted' AND c.deleted_at<?)) LIMIT 200`, [cutoff, cutoff]);
    await reindexMissing().catch(() => 0);
    await refreshCorrected().catch(() => 0);
    if (!rows.length) return { purged: 0 };
    return exclusive(async () => {
      const owner = await ownerActor();
      let purged = 0;
      for (const r of rows) {
        const vols = await all('SELECT pub_corpus_id FROM dot_corpus_volumes WHERE corpus_id=?', [r.corpus_id]);
        for (const v of vols) {
          const known = await get(`SELECT 1 ok FROM published_corpus_edition_items ei JOIN published_corpus_editions e ON e.edition_id=ei.edition_id
            WHERE e.corpus_id=? AND ei.public_work_id=? LIMIT 1`, [v.pub_corpus_id, r.public_work_id]);
          if (known) await repo.purgeDotWork(owner, v.pub_corpus_id, r.public_work_id, { idempotencyKey: 'dotc-purge-' + r.material_id + '-' + v.pub_corpus_id });
        }
        await run("UPDATE dot_corpus_materials SET status='purged',updated_at=? WHERE material_id=?", [now(), r.material_id]);
        await run('DELETE FROM dot_corpus_fts WHERE material_id=?', [r.material_id]);
        await event(r.corpus_id, r.material_id, 'material_purged', 'system', {});
        purged++;
      }
      log(`dot-corpora: purged ${purged} material(s)`);
      return { purged };
    });
  }

  return { search, reindexMissing, refreshCorrected, setCoverImage, sweep, create, update, addTexts, addArchive, setMaterials, deleteCorpus, restoreCorpus, list, materials, volumeIndex, journal };
}

module.exports = { createDotCorpora, DotCorpusError, textMaterial, FIELDS, ftsQuery, searchText, COVER_MAX, VOLUME_MAX, CORPUS_MAX, BATCH_MAX };
