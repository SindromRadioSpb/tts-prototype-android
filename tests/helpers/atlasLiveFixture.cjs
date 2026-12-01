'use strict';
// A small published 97001 edition (21 sections, one page each) with its prepared context pack, for live corrections.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto'), { execFileSync } = require('node:child_process');
const P = require('../../lib/atlasEdition');
const B = require('../../scripts/atlas/build-train-bank.cjs');
const L = require('../../lib/atlasLiveEdition');
const AW = require('../../public/js/atlas-words.js');
const Contract = require('../../public/js/atlas-context-contract.js');
const ReaderMorph = require('../../public/js/reader-morph.js');
const ROOT = path.join(__dirname, '..', '..');

const WORDS = [['מבוא', 'מָבוֹא', 'Введение'], ['ספר טוב', 'סֵפֶר טוֹב', 'Сила и вес'], ['שלום עולם', 'שָׁלוֹם עוֹלָם', 'Скорость тела']];
async function atlasLiveFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-live-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source'), editions = path.join(root, 'editions'), gitContext = path.join(root, 'git-context'), context = path.join(root, 'context');
  const write = (dir, name, v) => { const p = path.join(dir, name); fs.mkdirSync(path.dirname(p), { recursive: true }); const b = Buffer.isBuffer(v) ? v : Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)); fs.writeFileSync(p, b); return P.sha(b); };
  const rev = crypto.createHash('sha256').update('fixture-rev').digest('hex');
  const png = Buffer.from('fixture-image-bytes');
  const pngName = P.sha(png) + '.png';
  const sections = Array.from({ length: 21 }, (_, i) => {
    const id = 's' + String(i).padStart(2, '0') + '-fixture';
    return { schema: 'linguistpro.atlas-reader-section.1.0.0', atlas_id: 'a97001', id, title_he: 'פרק', title_ru: 'Раздел ' + i, first: i + 1, last: i + 1,
      structure_revision: rev, content_pack_sha256: crypto.createHash('sha256').update(id).digest('hex'), terms: {},
      pages: [{ page: i + 1, image: '/data/atlas/a97001/assets/' + pngName, items: WORDS.map((w, k) => ({ id: 'a97001:p' + (i + 1) + ':b00' + (k + 1), type: 'block', kind: 'prose', y: 10 * k, he: w[0], he_niqqud: w[1], ru: w[2] + ' ' + i })) }] };
  });
  const shas = Object.fromEntries(sections.map(s => [s.id, write(source, 'sections/' + s.id + '.json', s)]));
  write(source, 'index.json', { atlas_id: 'a97001', structure_revision: rev, sections: sections.map(s => ({ id: s.id })), sections_sha256: shas, search_sha256: '' });
  write(source, 'structure-migration.json', { schema: 'linguistpro.atlas-structure-migration.1', atlas_id: 'a97001', revision: rev, groups: [] });
  write(source, 'assets/' + pngName, png);
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/atlas/build-search-index.cjs'), source], { stdio: 'ignore' });
  write(source, 'train/terms.json', B.buildTermsIndex(sections, 'a97001'));
  write(source, 'train/find.json', B.buildFindBank(sections, JSON.parse(fs.readFileSync(path.join(source, 'index.json'))).sections_sha256, 'a97001'));
  const staged = P.stage(source, editions);
  // The prepared context pack, bound to that edition, one gloss per word.
  global.window = global.window || {}; global.window.ReaderMorph = ReaderMorph;
  const pack = path.join(gitContext, 'a97001', 'tmp');
  const files = {};
  for (const s of sections) {
    const expected = Contract.describe(AW.glossRows(AW.sectionContext('a97001', s, null)), L.AI), revision = await Contract.revision(expected);
    const layer = { schema: 'word-gloss-ai-layer-v1', contract: 'atlas-context-v2', atlas: 'a97001', section: s.id, source_revision: revision, coverage_mode: 'complete',
      provenance: { kind: 'prepared_ai', producer: 'fixture', review_scope: 'all rows' },
      rows: expected.map(r => ({ row_id: r.id, order_index: r.order_index, key: r.key, model: 'fixture', glosses: r.words.map(() => ({ gloss: 'слово' })), mwe: [] })) };
    const bytes = Buffer.from(JSON.stringify(layer));
    write(pack, s.id + '.json', bytes);
    files[s.id + '.json'] = { sha256: P.sha(bytes), bytes: bytes.length, source_revision: revision };
  }
  const manifestBytes = Buffer.from(JSON.stringify({ schema: 'linguistpro.atlas-context.1', atlas_id: 'a97001', edition_revision: rev, edition_manifest_sha256: staged.manifest_sha256, files }));
  const pin = P.sha(manifestBytes);
  fs.writeFileSync(path.join(pack, 'manifest.json'), manifestBytes);
  fs.renameSync(pack, path.join(gitContext, 'a97001', pin));
  const base = { revision: rev, manifest_sha256: staged.manifest_sha256, context_pin: pin };
  const builder = opts => L.buildCorrected({ editionsDir: editions, contextRoot: context, gitContextRoot: gitContext, ...opts });
  return { root, editions, context, gitContext, base, sections, builder, pngName };
}
module.exports = { atlasLiveFixture, WORDS };
