// A tapped word opens the common word card. Its scripts load on the first tap, after the text is on the screen.
// The book is not a saved material: no text key, no occurrence. Its sentences are the rows of the word card.
import { lang } from './strings.mjs';

const SCRIPTS = ['/i18n/index.js', '/js/notes-autogen.js', '/js/inflection-render.js?v=763', '/js/lemma-canon.js', '/js/fsrs-core.js', '/js/key-alias-core.js?v=804', '/js/inflection-dict.js',
  '/js/pealim-function-links.js?v=802', '/js/function-usage.js', '/js/pealim-identity-overrides.js', '/js/proclitic-segment.js', '/js/ru-forms.js?v=739', '/js/dicta-lexicon.js?v=769', '/js/dicta-enrich.js?v=1156',
  '/js/learning-field-provenance.js?v=802', '/js/learning-targets.js?v=804', '/js/reader-morph.js?v=1153', '/js/word-gloss.js?v=908', '/js/reader-dicta.js', '/js/word-gloss-ai.js?v=1086', '/js/lexical-resolution-core.js', '/js/morph-host.js?v=807'];
const LOCALE = { ru: '/i18n/locales/ru.js?v=1158', en: '/i18n/locales/en.js?v=1158', he: '/i18n/locales/he.js?v=1158' };
const add = src => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.async = false; s.onload = ok; s.onerror = no; document.head.append(s); });
let loading = null, base = null, host = null, handle = null, mounted = null;

async function load() {
  // `async = false` keeps the order, the files themselves arrive together
  await Promise.all([add(LOCALE[lang]), ...SCRIPTS.map(add)]);
  base = await import('/db/local-db.js?v=1156');
  await base.initLocalDB?.();
  const toast = text => document.dispatchEvent(new CustomEvent('lib-toast', { detail: text }));
  const day = () => { const d = new Date(); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-'); };
  host = window.MorphHost.createHost({ ldb: async () => base, getTextKey: async () => null, verifyOccurrence: async () => null, toast, onProfileChanged() {},
    getTtsKey: () => { try { return localStorage.getItem('v3.gcpTtsApiKey') || ''; } catch (_) { return ''; } }, dayStr: day, getDueNowCount: () => 0, getContextOverlay: () => null, applyI18n: () => window.applyI18n?.() });
}
function attach(page) {
  if (mounted === page) return;
  handle?.detach(); mounted = page;
  handle = window.ReaderMorph.attach(page, { deferWrap: true, cellSelector: '.lib-s', rowSelector: '.lib-s', rowIndexAttribute: 'data-i', getRow: i => page.sentences?.[i] || null, getTextKey: () => null,
    shouldWrap: (row, cell) => !cell.querySelector('mark'), buildOccurrence: () => null,
    contextProvider: host.makeContextProvider(), refineContext: host.makeRefineProvider(), canRefine: () => host.canRefine(), grantContextConsent: () => host.grantContextConsent(),
    saveWord: (c, o) => host.saveWord(c, o), lookupNote: c => host.lookupNote(c), loadWordNote: c => host.loadWordNote(c), saveWordPersonal: (c, o, f) => host.saveWordPersonal(c, o, f), speakWord: x => host.speakWord(x),
    getWordStates: () => host.ensureWordStates(), getWordStatus: k => base.getWordStatus(k), listLearningTargets: k => base.listLearningTargets(k), enrollLearningTarget: (c, k, o) => host.enrollLearningTarget(c, k, o),
    setWordStatus: async (k, s) => { const r = await host.markWordStatus(k, s, null); host.invalidateWordStates(); return r; },
    lookupUserMeaning: c => host.lookupUserMeaning(c), saveUserMeaning: (c, o, v) => host.saveUserMeaning(c, o, v) });
}
const LETTER = /[א-ת\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7'"׳״]/;
export function wordAt(x, y) {
  const r = document.caretRangeFromPoint?.(x, y), p = r ? null : document.caretPositionFromPoint?.(x, y);
  const node = r?.startContainer || p?.offsetNode, at = r?.startOffset ?? p?.offset;
  if (node?.nodeType !== 3) return null;
  const s = node.data;
  let a = at, b = at;
  while (a > 0 && LETTER.test(s[a - 1])) a--;
  while (b < s.length && LETTER.test(s[b])) b++;
  while (a < b && /['"׳״]/.test(s[a])) a++;
  while (b > a && /["״]/.test(s[b - 1])) b--;
  if (!/[א-ת]/.test(s.slice(a, b))) return null;
  const range = document.createRange(); range.setStart(node, a); range.setEnd(node, b);
  const box = range.getBoundingClientRect();
  return x < box.left - 12 || x > box.right + 12 || y < box.top - 12 || y > box.bottom + 12 ? null : { word: s.slice(a, b), range };
}
// The first tap brings the card's scripts; from then on every page is ready for taps as in the Reading Room.
export function wrapWords(page) { if (host) { attach(page); handle.refresh(); } }
export async function openWord(page, { word, range }, x, y) {
  try { if (window.Highlight) CSS.highlights.set('lib-word', new Highlight(range)); } catch (_) {}
  const sentences = page.sentences;
  await (loading ||= load().catch(e => { loading = null; throw e; }));
  if (sentences !== page.sentences) return;   // the page was turned meanwhile
  wrapWords(page);
  const span = document.elementFromPoint(x, y)?.closest('.rm-w');
  if (span) { try { CSS.highlights?.delete('lib-word'); } catch (_) {} span.click(); return; }
  const plain = word.replace(/[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]/g, '');
  await window.ReaderMorph.openWordCard(plain, plain === word ? '' : word);
}
export function closeWord() { try { CSS.highlights?.delete('lib-word'); if (window.ReaderMorph?.isSheetOpen?.()) { window.ReaderMorph.closeSheet(); return true; } } catch (_) {} return false; }
