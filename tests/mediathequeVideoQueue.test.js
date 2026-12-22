'use strict';
// The owner's «Видео: очередь» dialog in the Mediatheque (spec 2026-11-27 §5.6; plan M1 Task 6).
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const Q = require('../public/js/mediatheque-video-queue.js');

const STATUSES = ['queued', 'acquiring', 'asr', 'asr_ready', 'dot_taken', 'publishing', 'published', 'failed_acquire', 'failed_asr', 'failed_upload', 'failed_publish', 'cancelled', 'withdrawn', 'owner_deleted'];

test('statusLabelKey covers every status', () => {
  assert.deepEqual(Q.STATUSES, STATUSES);
  for (const s of STATUSES) assert.equal(Q.statusLabelKey({ status: s }), 'videoQueue.status.' + s);
});
test('hintKey: known codes, unknown code falls back, no code → null', () => {
  assert.equal(Q.hintKey({ status: 'failed_acquire', error_code: 'YOUTUBE_SIGN_IN' }), 'videoQueue.hint.YOUTUBE_SIGN_IN');
  assert.equal(Q.hintKey({ status: 'queued', error_code: 'LEASE_EXPIRED' }), 'videoQueue.hint.LEASE_EXPIRED');
  assert.equal(Q.hintKey({ status: 'failed_asr', error_code: 'SOMETHING_NEW' }), 'videoQueue.hint.unknown');
  assert.equal(Q.hintKey({ status: 'asr_ready', error_code: null }), null);
});
test('a terminal job never shows a "will try again" hint', () => {
  assert.equal(Q.hintKey({ status: 'failed_acquire', error_code: 'ACQUIRE_FAILED' }), 'videoQueue.hint.ACQUIRE_FAILED_final');
  assert.equal(Q.hintKey({ status: 'failed_asr', error_code: 'LEASE_EXPIRED' }), 'videoQueue.hint.LEASE_EXPIRED_final');
  assert.equal(Q.hintKey({ status: 'failed_asr', error_code: 'ASR_FAILED' }), 'videoQueue.hint.ASR_FAILED');
  assert.equal(Q.hintKey({ status: 'queued', error_code: 'ACQUIRE_FAILED' }), 'videoQueue.hint.ACQUIRE_FAILED');
  for (const c of ['YOUTUBE_BLOCKED', 'TOOL_MISSING', 'YOUTUBE_LIVE']) assert.ok(Q.HINT_CODES.includes(c), c);
});
test('reopening the dialog leaves one poll and one click listener', async () => {
  const listeners = new Set(), dialogListeners = [];
  const body = { addEventListener: (n, f) => listeners.add(f), removeEventListener: (n, f) => listeners.delete(f),
    querySelector: () => ({ innerHTML: '', insertAdjacentHTML() {}, querySelector() { return null; }, querySelectorAll() { return []; } }) };
  const dialog = { open: true, addEventListener: (n, f, o) => dialogListeners.push({ n, f, o }) };
  let polls = 0;
  const realSet = global.setInterval, realClear = global.clearInterval, live = new Set();
  global.setInterval = (f, ms) => { const h = { f, ms }; live.add(h); return h; };
  global.clearInterval = h => live.delete(h);
  try {
    const ctx = { api: async () => { polls++; return { jobs: [] }; }, t: k => k, esc: s => String(s), showDialog: () => {}, announce: () => {}, errorText: e => String(e), dialog, body };
    await Q.open(ctx); await Q.open(ctx);
    assert.equal(listeners.size, 3, 'click, shared filter and scroll handlers'); assert.equal(live.size, 1, 'one poll timer');
    assert.ok(dialogListeners.some(l => l.n === 'close'), 'stops on dialog close');
    dialogListeners.filter(l => l.n === 'close').forEach(l => l.f());
    assert.equal(listeners.size, 0); assert.equal(live.size, 0);
  } finally { global.setInterval = realSet; global.clearInterval = realClear; }
});
test('retry only for failed_*', () => {
  for (const s of STATUSES) assert.equal(Q.canRetry({ status: s }), s.startsWith('failed_'), s);
});

test('calendar keeps unfinished old jobs in Now and uses stable, explicit dates', () => {
  const rows = [
    { job_id: 'old', status: 'queued', created_at: '2025-01-01T12:00:00' },
    { job_id: 'failed', status: 'failed_asr', created_at: '2025-01-02T12:00:00' },
    { job_id: 'ready', status: 'asr_ready', created_at: '2025-01-03T12:00:00' },
    { job_id: 'done', status: 'published', created_at: '2026-12-17T12:00:00', updated_at: '2026-12-18T12:00:00' },
    { job_id: 'unknown', status: 'cancelled', created_at: 'bad' }
  ];
  const groups = Q.calendarGroups(rows, 'queue');
  assert.deepEqual(groups.map(g => g.key), ['now', '2026-12-17', 'unknown']);
  assert.deepEqual(groups[0].rows.map(r => r.job_id), ['old', 'failed', 'ready']);
  assert.equal(Q.calendarGroups([{ published_at:'2026-12-16T12:00:00', created_at:'2026-12-18T12:00:00' }], 'candidates')[0].key, '2026-12-16');
  assert.equal(Q.calendarGroups([{ created_at:'2026-12-15T12:00:00' }], 'corrections')[0].key, '2026-12-15');
  assert.equal(Q.dayKey(null), 'unknown');
});

test('calendar labels use local day boundaries, yesterday across a year and explicit old years', () => {
  const reference = new Date(2027, 0, 1, 0, 5);
  assert.match(Q.dayLabel('2027-01-01', reference, 'en', k => k), /^today,/);
  assert.match(Q.dayLabel('2026-12-31', reference, 'en', k => k), /^yesterday,.*2026/);
  assert.match(Q.dayLabel('2025-12-31', reference, 'en', k => k), /2025/);
  const local = new Date(2026, 11, 18, 0, 1);
  assert.equal(Q.dayKey(local.toISOString()), '2026-12-18');
});
test('cancel until dot takes the job (queued/acquiring/asr/asr_ready)', () => {
  for (const s of STATUSES) assert.equal(Q.canCancel({ status: s }), ['queued', 'acquiring', 'asr', 'asr_ready'].includes(s), s);
});
test('withdraw and the open link only for published', () => {
  for (const s of STATUSES) assert.equal(Q.canWithdraw({ status: s }), s === 'published', s);
  const t = k => k, esc = x => String(x);
  const pub = Q.rowHtml({ job_id: 'mj_0123456789abcdef', video_id: 'dQw4w9WgXcQ', status: 'published', title: 'x', url: 'u' }, { t, esc });
  assert.ok(pub.includes('href="/mediatheque.html?section=catalog&amp;category=m_daily_video"'), 'open in the Mediatheque');
  assert.ok(pub.includes('data-vq="withdraw"'));
  const ready = Q.rowHtml({ job_id: 'mj_0123456789abcdef', video_id: 'dQw4w9WgXcQ', status: 'asr_ready', title: 'x', url: 'u' }, { t, esc });
  assert.ok(!ready.includes('m_daily_video') && !ready.includes('data-vq="withdraw"'));
  assert.ok(ready.includes('asr-zip'), 'ASR zip still downloadable');
});
test('dot refusal and publish failures have hints', () => {
  assert.equal(Q.hintKey({ status: 'failed_publish', error_code: 'DOT_REFUSED' }), 'videoQueue.hint.DOT_REFUSED');
  assert.equal(Q.hintKey({ status: 'dot_taken', error_code: 'MATERIAL_ARCHIVE_INVALID' }), 'videoQueue.hint.PUBLISH_FAILED');
  assert.equal(Q.hintKey({ status: 'dot_taken', error_code: 'MATERIAL_SOURCE_MISMATCH' }), 'videoQueue.hint.PUBLISH_FAILED');
});
test('rowHtml escapes the title and links the ASR zip only when ready', () => {
  const t = (k, v) => k + (v ? JSON.stringify(v) : ''), esc = s => String(s).replace(/</g, '&lt;');
  const ready = Q.rowHtml({ job_id: 'mj_0123456789abcdef', status: 'asr_ready', title: '<b>x</b>', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', duration_sec: 754, channel_title: 'Kan 11' }, { t, esc });
  assert.match(ready, /&lt;b>x&lt;\/b>/);
  assert.match(ready, /href="\/api\/media-queue\/jobs\/mj_0123456789abcdef\/asr-zip"/);
  assert.match(ready, /videoQueue\.duration\{"min":13\}/);
  const queued = Q.rowHtml({ job_id: 'mj_0123456789abcdef', video_id: 'dQw4w9WgXcQ', status: 'queued', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }, { t, esc });
  assert.ok(!/asr-zip/.test(queued)); assert.match(queued, /data-vq="cancel"/);
  assert.ok(queued.includes('>youtu.be/dQw4w9WgXcQ<'), 'untitled job is named by its short address');
  const he = Q.rowHtml({ job_id: 'mj_0123456789abcdef', video_id: 'dQw4w9WgXcQ', status: 'asr', title: 'x', url: 'u', channel_title: '<כאן>', duration_sec: 60 }, { t, esc });
  assert.ok(he.includes('<small><bdi>&lt;כאן></bdi> · videoQueue.duration'), 'channel isolated and escaped');
});

function localeObject(lang) {
  const window = { I18N_LOCALES: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'i18n', 'locales', lang + '.js'), 'utf8'), { window });
  return window.I18N_LOCALES[lang];
}
test('every key used exists in ru, en and he', () => {
  const keys = ['open', 'title', 'intro', 'url', 'add', 'added', 'already', 'empty', 'retry', 'cancel', 'download', 'duration', 'openMaterial', 'withdraw', 'withdrawn',
    ...STATUSES.map(s => 'status.' + s), ...Q.HINT_CODES.map(c => 'hint.' + c), ...Q.FINAL_HINT_CODES.map(c => 'hint.' + c + '_final'), 'hint.unknown', ...Q.M3_KEYS, ...Q.CORR_KEYS];
  for (const lang of ['ru', 'en', 'he']) {
    const vq = localeObject(lang).mediatheque.videoQueue;
    for (const k of keys) {
      const v = k.split('.').reduce((o, p) => o && o[p], vq);
      assert.equal(typeof v, 'string', lang + ': ' + k); assert.ok(v.trim(), lang + ': ' + k);
    }
  }
});

test('a server-side publish failure is not blamed on dot\'s archive', () => {
  assert.equal(Q.hintKey({ status: 'dot_taken', error_code: 'MEDIA_PUBLISH_RETRY' }), 'videoQueue.hint.MEDIA_PUBLISH_RETRY');
  assert.equal(Q.hintKey({ status: 'dot_taken', error_code: 'MEDIA_DAILY_DRAFT_BUSY' }), 'videoQueue.hint.MEDIA_DAILY_DRAFT_BUSY');
  assert.equal(Q.hintKey({ status: 'dot_taken', error_code: 'PACKAGE_HASH_MISMATCH' }), 'videoQueue.hint.PUBLISH_FAILED');
});

// ---- M3 Task 4: candidates and channels (plan ...-m3.md) --------------------------------------------------------------
const ctxT = { t: (k, p) => k + (p ? JSON.stringify(p) : ''), esc: s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;') };
const cand = o => ({ video_id: 'aaaaaaaaaaa', title: 'הפטריוטים <b>', title_ru: 'Патриоты', channel_title: 'C14', published_at: '2026-11-26T22:09:37.000Z', job_id: null, job_status: null, job_source: null, ...o });

test('a candidate without a job offers «В очередь»; its title is escaped and the translation shown', () => {
  const h = Q.candidateRowHtml(cand(), ctxT);
  assert.match(h, /data-vq-cand="enqueue"/); assert.ok(h.includes('data-url="https://www.youtube.com/watch?v=aaaaaaaaaaa"'));
  assert.ok(h.includes('הפטריוטים &lt;b>')); assert.ok(!h.includes('<b>'));
  const local = new Date(cand().published_at);
  const localDate = String(local.getDate()).padStart(2, '0') + '.' + String(local.getMonth() + 1).padStart(2, '0');
  assert.ok(h.includes('Патриоты')); assert.ok(h.includes('<bdi>C14</bdi>')); assert.ok(h.includes(localDate), 'row and calendar use the same local date');
});
test('a candidate dot picked shows ★ and the job status instead of the button', () => {
  const h = Q.candidateRowHtml(cand({ job_id: 'mj_1', job_status: 'asr', job_source: 'dot' }), ctxT);
  assert.ok(!h.includes('data-vq-cand')); assert.ok(h.includes('★'));
  assert.ok(h.includes('videoQueue.status.asr')); assert.ok(h.includes('videoQueue.byDot'));
  const own = Q.candidateRowHtml(cand({ job_id: 'mj_2', job_status: 'queued', job_source: 'owner' }), ctxT);
  assert.ok(!own.includes('★')); assert.ok(!own.includes('videoQueue.byDot'));
});
test('a finished job of a candidate (cancelled) offers the queue again', () => {
  assert.match(Q.candidateRowHtml(cand({ job_id: 'mj_1', job_status: 'cancelled', job_source: 'owner' }), ctxT), /data-vq-cand="enqueue"/);
});
test('a channel row shows its error and a remove button', () => {
  const h = Q.channelRowHtml({ channel_id: 'UCKEImtWikw9usC1pl_9m1nQ', title: 'C14 <x>', handle: 'c14news', last_ok_at: null, last_error: 'MEDIA_FEED_HTTP_403' }, ctxT);
  assert.ok(h.includes('videoQueue.channelError')); assert.ok(h.includes('MEDIA_FEED_HTTP_403'));
  assert.match(h, /data-vq-ch="remove" data-id="UCKEImtWikw9usC1pl_9m1nQ"/); assert.ok(h.includes('C14 &lt;x>')); assert.ok(h.includes('@c14news'));
  assert.ok(!Q.channelRowHtml({ channel_id: 'UCKEImtWikw9usC1pl_9m1nQ', title: 'C14', last_ok_at: '2026-11-27T08:00:00Z', last_error: null }, ctxT).includes('channelError'));
});
test('a job row shows dot translation and who picked it; too-long has a hint', () => {
  const h = Q.rowHtml({ job_id: 'mj_0123456789abcdef', video_id: 'aaaaaaaaaaa', url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', status: 'failed_acquire', source: 'dot', title: 'א', title_ru: 'Перевод', error_code: 'MEDIA_TOO_LONG' }, ctxT);
  assert.ok(h.includes('Перевод')); assert.ok(h.includes('videoQueue.byDot')); assert.ok(h.includes('videoQueue.hint.MEDIA_TOO_LONG'));
});

// ---- M4 Task 3: «Поделиться» and the PC line -----------------------------------------------------------------------
const P = o => new URLSearchParams(o);
test('sharedLink finds the YouTube video in what the phone shared', () => {
  assert.equal(Q.sharedLink(P({})), null);
  assert.equal(Q.sharedLink(P({ section: 'catalog' })), null, 'an ordinary visit is not a share');
  assert.deepEqual(Q.sharedLink(P({ share_url: 'https://youtu.be/z4NTzVuLp9U?si=abc' })), { url: 'https://www.youtube.com/watch?v=z4NTzVuLp9U' });
  // The YouTube app puts the link inside the text.
  assert.deepEqual(Q.sharedLink(P({ share_title: 'לגייס את טוראי זוננפלד', share_text: 'Смотри: https://m.youtube.com/watch?v=z4NTzVuLp9U&feature=share !' })), { url: 'https://www.youtube.com/watch?v=z4NTzVuLp9U' });
  assert.deepEqual(Q.sharedLink(P({ url: 'https://www.youtube.com/watch?v=z4NTzVuLp9U' })), { url: 'https://www.youtube.com/watch?v=z4NTzVuLp9U' }, 'the iPhone shortcut form');
  assert.deepEqual(Q.sharedLink(P({ share_text: 'просто текст без ссылки' })), { raw: 'просто текст без ссылки' });
  assert.deepEqual(Q.sharedLink(P({ share_url: 'https://www.youtube.com/shorts/z4NTzVuLp9U' })), { raw: 'https://www.youtube.com/shorts/z4NTzVuLp9U' });
  assert.deepEqual(Q.sharedLink(P({ share_url: 'https://evil.example/watch?v=z4NTzVuLp9U' })), { raw: 'https://evil.example/watch?v=z4NTzVuLp9U' });
});
test('playlist shares stay in preview mode, mixed links retain both choices, and durations include hours', () => {
  const list = 'PL1234567890abcdef';
  const link = 'https://www.youtube.com/playlist?list=' + list;
  assert.deepEqual(Q.sharedLink(P({ share_text: 'Смотри ' + link })), { url:link });
  const both = 'https://youtu.be/z4NTzVuLp9U?list=' + list;
  assert.equal(Q.playlistLink(both), link);
  assert.deepEqual(Q.sharedLink(P({ share_url:both })), { url:both });
  assert.equal(Q.playlistLink('https://example.org/playlist?list=' + list), null);
  assert.equal(Q.runtime(258789), '71:53:09');
  assert.equal(Q.runtime(45), '00:45');
  assert.equal(Q.runtime(null), '—');
});
test('sorting is stable and numeric, preserves the source order and keeps unknown durations last', () => {
  const rows = [45, null, 35, 45].map((duration_sec, index) => ({ index, duration_sec, title: 'סרט ' + [10,2,3,4][index] }));
  const order = (key, direction) => Q.sortPlaylist(rows, key, direction, 'he').map(r => r.index);
  assert.deepEqual(order('duration',1), [2,0,3,1]);
  assert.deepEqual(order('duration',-1), [0,3,2,1]);
  assert.deepEqual(order('title',1), [1,2,3,0]);
  assert.deepEqual(order('index',1), [0,1,2,3]);
  assert.equal(rows[0].duration_sec,45);
});

test('queue updates remove duplicates from the selection, preserve older results and refresh counters', () => {
  const data = {limit:100,slots:100,items:[{video_id:'x'}, {video_id:'y',job:{status:'published'},existing:true}, {video_id:'z'}]};
  const selected = new Set(['x','z']);
  const job = {video_id:'x',job_id:'1',source:'owner',status:'acquiring'};
  assert.equal(Q.syncPlaylist(data,[job],selected),true);
  assert.deepEqual(Array.from(selected),['z']);
  assert.equal(data.slots,99);
  assert.deepEqual(data.items.map(Q.playlistState),['working','ready','available']);
  assert.equal(Q.syncPlaylist(data,[job],selected),false);
  assert.equal(Q.syncPlaylist(data,[{...job,status:'failed_acquire'}],selected),true);
  assert.equal(data.slots,100); assert.equal(data.items[0].existing,false);
  assert.equal(Q.playlistState(data.items[0]),'problem');
});

test('a shared playlist offers preview without telling the owner to enqueue an individual video', async () => {
  const notes = [], nodes = new Map();
  let close;
  const body = { addEventListener() {}, removeEventListener() {}, querySelector(selector) {
    if (!nodes.has(selector)) nodes.set(selector, { innerHTML: '', querySelector() { return null; }, querySelectorAll() { return []; },
      insertAdjacentHTML(_, html) { if (selector === '.ml-vq-add') notes.push(html); } });
    return nodes.get(selector);
  } };
  const dialog = { open: true, addEventListener(k, fn) { if (k === 'close') close = fn; } };
  const ctx = { body, dialog, api: async () => ({ jobs: [] }), t: k => k, esc: String, showDialog() {}, announce() {}, errorText: String };
  try {
    await Q.open(ctx, { prefill: { url:'https://www.youtube.com/playlist?list=PL1234567890abcdef' } });
    assert.equal(body.querySelector('[data-vq-panel="queue"] button[type=submit]').textContent, 'videoQueue.playlist.preview');
    assert.equal(notes.length, 0);
    await Q.open(ctx, { prefill: { url:'https://youtu.be/z4NTzVuLp9U' } });
    assert.match(notes[0], /videoQueue\.shared/);
  } finally { close?.(); }
});
test('SHARE_KEYS names every parameter sharedLink reads, so the page can drop them', () => {
  assert.deepEqual(Q.SHARE_KEYS, ['share_url', 'share_text', 'share_title', 'url', 'text']);
});

const NOW = Date.parse('2026-11-27T08:30:00Z');
test('the PC line: seen recently with a compact connection status', () => {
  const h = Q.workerLineHtml({ seen_at: '2026-11-27T08:20:00Z', ytdlp_version: '2026.11.23' }, [{ status: 'queued' }], { ...ctxT, now: NOW });
  assert.ok(h.includes('videoQueue.pcSeen')); assert.ok(!h.includes('2026.11.23')); assert.ok(!h.includes('pcAway'));
});
test('the PC line: away for 25+ minutes while videos wait', () => {
  const h = Q.workerLineHtml({ seen_at: '2026-11-27T08:00:00Z', ytdlp_version: null }, [{ status: 'queued' }, { status: 'queued' }, { status: 'published' }], { ...ctxT, now: NOW });
  assert.ok(h.includes('videoQueue.pcAway')); assert.ok(h.includes('count&quot;:2')); assert.ok(h.includes('⏸'));
});
test('the PC line: away but nothing waits is calm; never seen and something waits says so', () => {
  assert.ok(Q.workerLineHtml({ seen_at: '2026-11-27T06:00:00Z' }, [{ status: 'published' }], { ...ctxT, now: NOW }).includes('videoQueue.pcSeen'));
  assert.ok(Q.workerLineHtml(null, [{ status: 'queued' }], { ...ctxT, now: NOW }).includes('videoQueue.pcNever'));
  assert.equal(Q.workerLineHtml(null, [], { ...ctxT, now: NOW }), '');
});

// 2026-11-29: a full prod disk answered MEDIA_QUEUE_INTERNAL and the page said «Проверьте поля» about a valid link.
test('a server-side failure names the server, never the owner\'s fields', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'mediatheque-ui.js'), 'utf8');
  assert.match(src, /MEDIA_\(URL_INVALID[^)]*STORAGE_FULL\|STORAGE_BUSY\)/, 'storage codes have their own hint');
  assert.ok(src.includes(String.raw`if (/_INTERNAL$|^HTTP_5\d\d$/.test(code)) return t('serverFailed')`), '_INTERNAL and HTTP 5xx → serverFailed');
  for (const lang of ['ru', 'en', 'he']) {
    const m = localeObject(lang).mediatheque;
    assert.ok(String(m.serverFailed || '').trim(), lang + ': serverFailed');
    assert.notEqual(m.serverFailed, m.failed, lang);
  }
  assert.ok(!/пол[яе]/i.test(localeObject('ru').mediatheque.videoQueue.hint.MEDIA_STORAGE_FULL));
});

test('corrections journal: rows show before/after, only live fixes can be rolled back, text is escaped', () => {
  const t = (k, v) => k + (v ? JSON.stringify(v) : ''), esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const batch = { batch_id: 'pcb_1', label: 'аудит <28–30>', source: 'dot', created_at: '2026-12-01T10:00:00Z', applied: 2, rejected: 1, rolled_back: 1,
    corrections: [
      { correction_id: 'c1', slug: 'media-a', public_work_id: 'work-1', order_index: 228, start_ms: 1142520, status: 'applied', before_text: 'по его <оценке>', after_text: 'Ты должен', defect: 'лицо' },
      { correction_id: 'c2', slug: 'media-a', public_work_id: 'work-1', order_index: 3, status: 'rolled_back', before_text: 'a', after_text: 'b' },
      { correction_id: 'c3', slug: 'media-a', public_work_id: 'work-1', order_index: 4, status: 'rejected', reject_code: 'CORRECTION_EXPECTED_MISMATCH', before_text: 'x' }] };
  const html = Q.correctionBatchHtml(batch, { t, esc });
  assert.ok(html.includes('data-vq-corr="batch" data-id="pcb_1"'));
  assert.equal((html.match(/data-vq-corr="one"/g) || []).length, 1, 'only the live fix has its own rollback');
  assert.ok(html.includes('<del>по его &lt;оценке></del>') && html.includes('<ins>Ты должен</ins>'));
  assert.ok(html.includes('19:02'), 'timecode');
  assert.ok(html.includes('CORRECTION_EXPECTED_MISMATCH'));
  assert.ok(html.includes('аудит &lt;28–30>'));
  assert.ok(html.includes('public_corpus=media-a&amp;public_work=work-1'));
  const done = Q.correctionBatchHtml({ ...batch, corrections: batch.corrections.slice(1) }, { t, esc });
  assert.ok(!done.includes('data-vq-corr="batch"'), 'nothing live → no batch rollback');
});

test('corrections journal: a News article row opens the article, a «Обзор дня» row its day, names its field', () => {
  const t = (k, v) => k + (v ? JSON.stringify(v) : ''), esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const article = Q.correctionRowHtml({ correction_id: 'n1', slug: 'news-ynet', public_work_id: 'na_' + 'a'.repeat(24) + '.b1', order_index: 4, field: 'russian', status: 'applied', before_text: 'a', after_text: 'b' }, { t, esc });
  assert.ok(article.includes('href="/library.html?news=na_' + 'a'.repeat(24) + '.b1"') && article.includes('videoQueue.corrOpenNews'));
  assert.ok(article.includes('videoQueue.corrRow{"row":5}'));
  const title = Q.correctionRowHtml({ correction_id: 'n2', slug: 'news-ynet', public_work_id: 'na_' + 'a'.repeat(24) + '.b1', order_index: 0, field: 'title_ru', status: 'applied', before_text: 'a', after_text: 'b' }, { t, esc });
  assert.ok(title.includes('videoQueue.corrField.title_ru') && !title.includes('corrRow'));
  const ov = Q.correctionRowHtml({ correction_id: 'n3', slug: 'news-overview-2026-11-30', public_work_id: 'na_' + 'b'.repeat(24), order_index: 0, field: 'lead_ru', status: 'applied', before_text: 'a', after_text: 'b' }, { t, esc });
  assert.ok(ov.includes('href="/news.html?view=overview&amp;day=2026-11-30"') && ov.includes('videoQueue.corrOpenOverview') && ov.includes('videoQueue.corrField.lead_ru'));
});

test('corrections journal: a «В контексте (ИИ)» row shows its glosses, not JSON', () => {
  const t = (k, v) => k + (v ? JSON.stringify(v) : ''), esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const before = JSON.stringify({ glosses: [{ gloss: 'старое', wrong_hint: false }], mwe: [] });
  const after = JSON.stringify({ glosses: [{ gloss: 'новое', wrong_hint: false }, { gloss: 'слово', wrong_hint: false }], mwe: [{ from: 0, to: 1, gloss: 'выражение' }] });
  const html = Q.correctionRowHtml({ correction_id: 'g1', slug: 'media-a', public_work_id: 'work-1', order_index: 2, field: 'gloss', status: 'applied', before_text: before, after_text: after }, { t, esc });
  assert.ok(html.includes('<del>старое</del>') && html.includes('<ins>новое · слово | выражение</ins>'));
  assert.ok(html.includes('videoQueue.corrField.gloss') && html.includes('videoQueue.corrRow{"row":3}'));
  const added = Q.correctionRowHtml({ correction_id: 'g2', slug: 'media-a', public_work_id: 'work-1', order_index: 0, field: 'gloss', status: 'applied', before_text: '', after_text: after }, { t, esc });
  assert.ok(added.includes('<del>videoQueue.corrGlossNone</del>'));
});

test('corrections journal: an Engineering atlas row opens the atlas and names the page', () => {
  const t = (k, v) => k + (v ? JSON.stringify(v) : ''), esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const row = Q.correctionRowHtml({ correction_id: 'a1', slug: 'atlas-a97001', public_work_id: 'a97001:p12:b003', order_index: 0, field: 'russian', status: 'applied', before_text: 'a', after_text: 'b' }, { t, esc });
  assert.ok(row.includes('href="/library.html#room=atlas:a97001"') && row.includes('videoQueue.corrOpenAtlas'));
  assert.ok(row.includes('videoQueue.corrAtlasPage{"page":"12"}') && !row.includes('corrRow'));
  const gloss = Q.correctionRowHtml({ correction_id: 'a2', slug: 'atlas-a97001', public_work_id: 'a97001:p12:b003', order_index: 0, field: 'gloss', status: 'applied',
    before_text: JSON.stringify({ glosses: [{ gloss: 'x' }], mwe: [] }), after_text: JSON.stringify({ glosses: [{ gloss: 'y' }], mwe: [] }) }, { t, esc });
  assert.ok(gloss.includes('videoQueue.corrField.gloss') && gloss.includes('<ins>y</ins>'));
});

test('candidate keeps the translation visible and reveals only a valid escaped preview', () => {
  const esc = s => String(s).replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const ctx = { t: k => k, esc };
  const candidate = { video_id: 'aaaaaaaaaaa', title: 'כותרת', title_ru: 'Перевод' };
  const html = Q.candidateRowHtml({ ...candidate, preview_ru: 'Текст <b>как есть</b>', preview_state: 'ready' }, ctx);
  assert.ok(html.indexOf('כותרת') < html.indexOf('Перевод') && html.indexOf('Перевод') < html.indexOf('<details'));
  assert.match(html, /lang="ru" dir="ltr">Перевод/);
  assert.match(html, /data-vq-preview="aaaaaaaaaaa"><summary>/);
  assert.match(html, /Текст &lt;b&gt;как есть&lt;\/b&gt;/);
  assert.match(Q.candidateRowHtml({ ...candidate, preview_ru: 'Текст', preview_state: 'ready' }, ctx, true), /data-vq-preview="aaaaaaaaaaa" open>/);
  assert.doesNotMatch(Q.candidateRowHtml({ ...candidate, preview_state: 'unavailable' }, ctx), /<details/);
});

test('ASR repair panel is owner-capability gated, localised in RU/EN/HE and not a raw download surface',()=>{
 const esc=s=>String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
 const sha='a'.repeat(64),candidate='b'.repeat(64);
 let seen=[];
 for(const lang of ['ru','en','he']){
  const ctx={window:{I18N_LOCALES:{}}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/i18n/locales/'+lang+'.js'),'utf8'),ctx);
  const dict=ctx.window.I18N_LOCALES[lang].mediatheque.videoQueue;
  const t=(key,p={})=>key.replace(/^videoQueue\./,'').split('.').reduce((v,k)=>v?.[k],dict)?.replace(/\{(\w+)\}/g,(_,k)=>p[k]??'')||key;
  const initial={job_id:'mj_test-1234567890',title:'<script>safe</script>',current_asr_sha256:sha,can_request:true};
  const first=Q.repairPanelHtml(initial,{t,esc});
  assert.ok(first.includes(sha));assert.ok(first.includes(esc(dict.repair.scope)));
  assert.ok(first.includes(dict.repair.requestButton));assert.ok(!first.includes('<script>'));assert.ok(!first.includes('href=')&&!first.includes('download'));
  assert.equal(Q.repairMutation('confirm',initial),null);
  assert.ok(!first.includes('data-vq-repair-action="confirm"'));
  const requested={...initial,can_request:false,repair:{status:'requested',request_id:'repair-1234567890',owner_token:'one',previous_asr_sha256:sha,reason:'<img id="fake">'}};
  assert.ok(!Q.repairPanelHtml(requested,{t,esc}).includes('<img'));
  assert.equal(Q.repairMutation('confirm',requested),null);
  const staged={...requested,can_confirm:true,repair:{...requested.repair,status:'staged',owner_token:'two',new_asr_sha256:candidate,evidence:{before:{segments:7,gaps:5},after:{segments:10,gaps:1}}}};
  const panel=Q.repairPanelHtml(staged,{t,esc});
  assert.ok(panel.includes(sha)&&panel.includes(candidate)&&panel.includes(dict.repair.confirmButton));
  assert.ok(panel.includes(dict.repair.notVerified));
  assert.deepEqual(Q.repairMutation('confirm',staged)[1],{owner_token:'two',expected_asr_sha256:sha,candidate_asr_sha256:candidate});
  assert.deepEqual(Q.repairMutation('cancel',staged)[1],{owner_token:'two'});
  assert.equal(Q.repairMutation('confirm',{...staged,can_confirm:false}),null);
  const job={job_id:'mj_test-1234567890',video_id:'01234567890',url:'https://youtu.be/01234567890',status:'asr_ready'};
  assert.ok(!Q.rowHtml(job,{t,esc}).includes('data-vq-repair='));
  assert.ok(Q.rowHtml({...job,owner_asr_repair:{}},{t,esc}).includes('data-vq-repair='));
  assert.ok(!Q.rowHtml({...job,status:'published',owner_asr_repair:{}},{t,esc}).includes('data-vq-repair='));
  seen.push(dict.repair.open);
 }
 assert.equal(new Set(seen).size,3);
});

test('targeted owner requests require capability, exact selected rows and explicit issue',()=>{
 const sha='a'.repeat(64), state={job_id:'mj_0123456789abcdef',current_asr_sha256:sha,current_revision:0,can_request:true,targeted_enabled:true,
   source_rows:[{parent_row_index:2,before_row_sha256:'b'.repeat(64),text:'שלום',start_ms:250,end_ms:500},{parent_row_index:0,before_row_sha256:'c'.repeat(64),text:'א',start_ms:0,end_ms:100}]};
 const choices=[{parent_row_index:2,issue_code:'lexical'},{parent_row_index:0,issue_code:'timing'}];
 const [url,body]=Q.repairMutation('targetRequest',state,{requestId:'request-123',reason:'Check',choices});
 assert.equal(url,'/api/media-queue/jobs/mj_0123456789abcdef/asr-repairs');
 assert.deepEqual(body,{request_id:'request-123',expected_asr_sha256:sha,expected_revision:0,reason:'Check',mode:'targeted_v1',source_rows:[{parent_row_index:0,before_row_sha256:'c'.repeat(64),issue_code:'timing'},{parent_row_index:2,before_row_sha256:'b'.repeat(64),issue_code:'lexical'}]});
 for(const invalid of [[],[choices[0],choices[0]],[{parent_row_index:3,issue_code:'lexical'}],[{parent_row_index:0,issue_code:'unknown'}]])
   assert.equal(Q.repairMutation('targetRequest',state,{requestId:'r',reason:'Check',choices:invalid}),null);
 assert.equal(Q.repairMutation('targetRequest',{...state,targeted_enabled:false},{requestId:'r',reason:'Check',choices}),null);
 assert.equal(Q.repairMutation('targetRequest',{...state,current_revision:undefined},{requestId:'r',reason:'Check',choices}),null);
 assert.equal(Q.repairMutation('request',{...state,targeted_enabled:false},{requestId:'r',reason:'Check'})[1].mode,undefined);
});

function targetFixture(){
 const parent='a'.repeat(64), candidate='b'.repeat(64), evidence='c'.repeat(64), review='d'.repeat(64);
 return {job_id:'mj_0123456789abcdef',video_id:'01234567890',title:'<img src=x onerror=evil>',status:'asr_ready',
  current_asr_sha256:parent,current_revision:0,targeted_enabled:true,can_confirm:true,
  repair:{mode:'targeted_v1',status:'staged',request_id:'repair-1234567890',owner_token:'owner-token',previous_asr_sha256:parent,new_asr_sha256:candidate,
    evidence_sha256:evidence,review_sha256:review,review_status:'pass',review:{verdict:'pass',candidate_asr_sha256:candidate,evidence_sha256:evidence,checked_change_ids:['fix-a','fix-b'],evidence_type:'human_audio',human_audio_verified:true},
    evidence:{review_gate:'human_audio',changes:[{operation_id:'fix-a',kind:'replace',reason:'<script>evil</script>',before:[{text:'א',start_ms:100,end_ms:500,words:[]}],after:[{text:'ב',start_ms:100,end_ms:500,words:[{word:'ב',start_ms:100,end_ms:500}]}]},
    {operation_id:'fix-b',kind:'duplicate',before:[{text:'כן',start_ms:1000,end_ms:1500}],after:[],evidence_refs:['<img src=x>']}]}}};
}
test('targeted preview is before/after, exact clocks, escaped metadata; review needs all items and actual listening',()=>{
 const state=targetFixture();state.repair.review_status='pending';delete state.repair.review_sha256;
 const esc=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
 for(const lang of ['ru','en','he']){
  const C={window:{I18N_LOCALES:{}}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/i18n/locales/'+lang+'.js'),'utf8'),C);
  const dict=C.window.I18N_LOCALES[lang].mediatheque.videoQueue;
  const t=(key,p={})=>{const x=key.replace(/^videoQueue\./,'').split('.').reduce((v,k)=>v?.[k],dict);assert.equal(typeof x,'string','Missing '+lang+' '+key);return x.replace(/\{(\w+)\}/g,(_,k)=>p[k]??'');};
  const html=Q.repairPanelHtml(state,{t,esc});
  assert.ok(html.includes('0:00.100'));assert.ok(html.includes('data-vq-target-human'));assert.ok(html.includes(dict.repair.targeted.before));assert.ok(html.includes(dict.repair.targeted.after));
  assert.ok(!html.includes('<script>')&&!html.includes('<img src=x')&&!html.includes('data-vq-repair-action="confirm"'));
  const off=Q.repairPanelHtml({...state,targeted_enabled:false},{t,esc});
  assert.ok(!off.includes('data-vq-target-human')&&!off.includes('data-vq-repair-action="confirm"'));
 }
 const options={requestId:'req-review',checkedIds:['fix-a','fix-b'],human:true,findings:'Checked both by listening'};
 assert.equal(Q.repairMutation('confirm',state),null);
 assert.equal(Q.batchEntry(state),null);
 for(const checkedIds of [[],['fix-a'],['fix-a','fix-a'],['fix-a','extra']])
  assert.equal(Q.repairMutation('targetPass',state,{...options,checkedIds}),null);
 assert.equal(Q.repairMutation('targetPass',state,{...options,human:false}),null);
 assert.equal(Q.repairMutation('targetPass',state,{...options,findings:''}),null);
 assert.deepEqual(Q.repairMutation('targetPass',state,options)[1],{request_id:'req-review',expected_asr_sha256:'a'.repeat(64),candidate_asr_sha256:'b'.repeat(64),evidence_sha256:'c'.repeat(64),checked_change_ids:['fix-a','fix-b'],verdict:'pass',evidence_type:'human_audio',findings:options.findings});
 assert.equal(Q.repairMutation('targetHold',state,options)[1].verdict,'hold');
});
test('targeted confirmation freezes exact hashes/revision and list; missing/mismatched proof never confirms; rollback only eligible applied',()=>{
 const state=targetFixture(), entry=Q.batchEntry(state);
 assert.deepEqual(entry.change_ids,['fix-a','fix-b']);
 assert.deepEqual(entry.body,{owner_token:'owner-token',expected_asr_sha256:'a'.repeat(64),candidate_asr_sha256:'b'.repeat(64),expected_revision:0,evidence_sha256:'c'.repeat(64),review_sha256:'d'.repeat(64)});
 for(const patch of [{targeted_enabled:false},{current_revision:null},{current_asr_sha256:'f'.repeat(64)},{can_confirm:false}])
  assert.equal(Q.batchEntry({...state,...patch}),null);
 for(const patch of [{review_status:'pending'},{review_status:'hold'},{review_sha256:null},{evidence_sha256:null},{mode:'targeted_v2'},{evidence:{changes:[]}}])
  assert.equal(Q.batchEntry({...state,repair:{...state.repair,...patch}}),null);
 state.current_revision=1;state.repair.evidence.changes[0].operation_id='new';
 assert.equal(entry.body.expected_revision,0);assert.deepEqual(entry.change_ids,['fix-a','fix-b']);
 assert.equal(Q.repairMutation('confirm',{...state,repair:{...state.repair,mode:'targeted_v2'}}),null);
 assert.equal(Q.repairMutation('rollback',state,{requestId:'rollback'}),null);
 state.repair.status='applied';state.current_asr_sha256=state.repair.new_asr_sha256;state.can_rollback=true;
 assert.deepEqual(Q.repairMutation('rollback',state,{requestId:'rollback-1'})[1],{rollback_request_id:'rollback-1',expected_current_sha256:'b'.repeat(64),expected_revision:1,previous_asr_sha256:'a'.repeat(64),owner_token:'owner-token'});
 assert.equal(Q.repairMutation('rollback',{...state,can_rollback:false},{requestId:'rollback-2'}),null);
});
function ingressFixture(gate='human_audio',ready=false){
 const candidate='b'.repeat(64),evidence='c'.repeat(64),full=['full_source_independent_ctc','full_source_model_review'].includes(gate);
 return {request_id:'first-ingress-00001',device_id:'device-test-000001',status:'staged',owner_token:'fixture-token',standard_ready:ready,
  meta:{title:'<script>proof</script>',video_id:'01234567890',sha256:'a'.repeat(64)},candidate_sha256:candidate,evidence_sha256:evidence,
  review_status:'pass',review_sha256:'d'.repeat(64),review:{verdict:'pass',candidate_sha256:candidate,evidence_sha256:evidence,checked_change_ids:['change1'],
   evidence_type:gate,human_audio_verified:gate==='human_audio',full_source_audio_reviewed:gate==='human_audio',full_source_independent_verified:full,source_review_gate:full?gate:null},
  evidence:{review_gate:full?'independent_ctc':gate,whole_source_audio_review_required:!ready&&!full,full_source_coverage:full?{verified:true,gate}:null,changes:[{kind:'replace',operation_id:'change1',before:[{text:'<img src=x>',start_ms:100,end_ms:800}],after:[{text:'שלום',start_ms:100,end_ms:800}],reason:'source fixture'}]}};
}
test('first ingress registration accepts exact local JSON, rejects hidden fields/credentials, unordered or duplicate scope',()=>{
 const input={request_id:'first-ingress-00001',device_id:'device-test-000001',meta:{video_id:'01234567890',position:1,playlist_id:'PL1234567890',playlist:'Sample',title:'Test',channel:'',url:'https://www.youtube.com/watch?v=01234567890',duration_sec:30,sha256:'a'.repeat(64)},source_rows:[{parent_row_index:0,before_row_sha256:'b'.repeat(64),issue_code:'duplicate'}],reason:'Exact isolated fixture'};
 assert.deepEqual(Q.ingressRegistration(JSON.stringify(input)),input);
 for(const bad of [{...input,token:'not allowed'},{...input,meta:{...input.meta,path:'C:/file.zip'}},{...input,source_rows:[...input.source_rows,...input.source_rows]},{...input,source_rows:[]},{...input,request_id:'short'},{...input,meta:{...input.meta,url:'https://untrusted.test/video'}}])
  assert.equal(Q.ingressRegistration(JSON.stringify(bad)),null);
 assert.equal(Q.ingressRegistration('not JSON'),null);
});
test('first ingress full source review: structural READY is distinctly separate; exact auto and full independent receipt can admit without human listening',()=>{
 assert.ok(Q.ingressReady(ingressFixture('exact_duplicate',true)));
 assert.ok(Q.ingressReady(ingressFixture('independent_ctc',true)));
 assert.ok(Q.ingressReady(ingressFixture('full_source_independent_ctc',false)));
 assert.ok(Q.ingressReady(ingressFixture('full_source_model_review',false)));
 assert.ok(!Q.ingressReady(ingressFixture('exact_duplicate',false)));
 assert.ok(!Q.ingressReady(ingressFixture('independent_ctc',false)));
 const bad=ingressFixture('full_source_independent_ctc',false);bad.review.full_source_independent_verified=false;assert.equal(Q.ingressReady(bad),false);
 const human=ingressFixture('human_audio',false);human.review.full_source_audio_reviewed=false;assert.equal(Q.ingressReady(human),false);
 const wrong=ingressFixture('exact_duplicate',true);wrong.review.checked_change_ids=['another'];assert.equal(Q.ingressReady(wrong),false);
 const ready=ingressFixture('exact_duplicate',true);
 assert.deepEqual(Q.ingressMutation('activate',ready)[1],{candidate_sha256:'b'.repeat(64),evidence_sha256:'c'.repeat(64),review_sha256:'d'.repeat(64),owner_token:'fixture-token'});
 assert.equal(Q.ingressMutation('activate',{...ready,status:'source_stored'}),null);
 assert.equal(Q.ingressMutation('activate',{...ready,review_status:'hold'}),null);
 const pending=ingressFixture('human_audio',false);pending.review_status='pending';pending.review=null;pending.review_sha256=null;
 const options={requestId:'review-ingress-00001',checkedIds:['change1'],human:true,findings:'Fixture check only',full:true};
 assert.equal(Q.ingressMutation('pass',pending,{...options,full:false}),null);
 assert.equal(Q.ingressMutation('pass',pending,{...options,human:false}),null);
 assert.equal(Q.ingressMutation('pass',pending,{...options,checkedIds:[]}),null);
 assert.equal(Q.ingressMutation('pass',pending,options)[1].full_source_audio_reviewed,true);
 assert.equal(Q.ingressMutation('hold',pending,{...options,full:false})[1].verdict,'hold');
});
test('first ingress item display is translated, safe, and no unsafe draft link or premature activation',()=>{
 const esc=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
 const state=ingressFixture('human_audio',false);state.review_status='pending';state.review=null;
 for(const lang of ['ru','en','he']){
  const C={window:{I18N_LOCALES:{}}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/i18n/locales/'+lang+'.js'),'utf8'),C);
  const dict=C.window.I18N_LOCALES[lang].mediatheque.videoQueue;
  const t=(key,p={})=>{const x=key.replace(/^videoQueue\./,'').split('.').reduce((v,k)=>v?.[k],dict);assert.equal(typeof x,'string','Missing '+lang+' '+key);return x.replace(/\{(\w+)\}/g,(_,k)=>p[k]??'');};
  const html=Q.ingressItemHtml(state,{t,esc});
  assert.ok(html.includes('data-vq-ingress-full')&&html.includes(dict.repair.ingress.inertNote));
  assert.ok(!html.includes('<script>')&&!html.includes('<img src=x')&&!html.includes('data-vq-ingress-action="activate"'));
  const auto=Q.ingressItemHtml(ingressFixture('exact_duplicate',true),{t,esc});assert.ok(auto.includes('data-vq-ingress-action="activate"')&&!auto.includes('data-vq-ingress-human'));
 }
 assert.equal(Q.ingressDraftHref('https://bad.example/mediatheque.html?mentor_request=mb_'+'a'.repeat(32)),null);
 assert.equal(Q.ingressDraftHref('/mediatheque.html?mentor_request=mb_'+'a'.repeat(32)+'&evil=x'),null);
 assert.equal(Q.ingressDraftHref('/mediatheque.html?mentor_request=mb_'+'a'.repeat(32)),'/mediatheque.html?mentor_request=mb_'+'a'.repeat(32));
});

test('row-bound editorial correction displays separate before/after and unchanged source clock, never raw word karaoke',()=>{
 const before={text:'שלום <img src=x>',start_ms:1200,end_ms:2300,words:[{word:'שלום',start_ms:1200,end_ms:1500},{word:'<img>',start_ms:1500,end_ms:2300}]};
 const edit={operation_id:'fix-a',kind:'editorial',classification:'lexical_observed',row_only:true,before:[before],after:[structuredClone(before)],display_before:before.text,display_after:'שלמה <script>bad</script>'};
 const state=targetFixture();state.repair.evidence.changes=[edit];state.repair.evidence.review_gate='independent_ctc';state.repair.review.evidence_type='independent_ctc';state.repair.review.human_audio_verified=false;state.repair.review.checked_change_ids=['fix-a'];
 const ingress=ingressFixture('independent_ctc',true);ingress.evidence.changes=[edit];ingress.review.checked_change_ids=['fix-a'];
 assert.ok(Q.targetedReady(state));assert.ok(Q.ingressReady(ingress));
 const esc=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
 for(const lang of ['ru','en','he']){
  const C={window:{I18N_LOCALES:{}}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/i18n/locales/'+lang+'.js'),'utf8'),C);
  const dict=C.window.I18N_LOCALES[lang].mediatheque.videoQueue;
  const t=(key,p={})=>{const x=key.replace(/^videoQueue\./,'').split('.').reduce((v,k)=>v?.[k],dict);assert.equal(typeof x,'string','Missing '+lang+' '+key);return x.replace(/\{(\w+)\}/g,(_,k)=>p[k]??'');};
  for(const html of [Q.repairPanelHtml(state,{t,esc}),Q.ingressItemHtml(ingress,{t,esc})]){
   assert.ok(html.includes(dict.repair.targeted.sourceUnchanged)&&html.includes(dict.repair.targeted.rowOnly)&&html.includes(dict.repair.targeted.editorialClass.lexical_observed));
   assert.ok(html.includes('0:01.200')&&html.includes('0:02.300')&&html.includes('שלמה')&&html.includes('שלום'));
   assert.ok(!html.includes('0:01.500')&&!html.includes('<img src=x>')&&!html.includes('<script>bad</script>'));
   assert.ok(!html.includes('data-vq-target-human')&&!html.includes('data-vq-ingress-human'));
  }
 }
 for(const patch of [{row_only:false},{classification:'unknown'},{after:[{...before,end_ms:2500}]},{display_before:'changed source'},{display_after:before.text}]){
  const malformed={...edit,...patch};
  assert.equal(Q.targetedReady({...state,repair:{...state.repair,evidence:{...state.repair.evidence,changes:[malformed]}}}),false);
  assert.equal(Q.ingressReady({...ingress,evidence:{...ingress.evidence,changes:[malformed]}}),false);
 }
});

test('assigned independent editorial model review: authorizes exact reviewer only, complete immutable ledger, no human claim',()=>{
 const state=targetFixture(),r=state.repair,counts={rows:3,gaps:1,mismatches:1,operations:2},ledger={ledger_sha256:'f'.repeat(64),counts,blockers:[]};
 state.model_review_enabled=true;state.model_reviewers=[{id:'editor:reviewer-1',label:'Independent editor'},{id:'editor:*',label:'Wildcard'}];
 state.can_request=true;state.source_rows=[{parent_row_index:0,before_row_sha256:'a'.repeat(64)}];
 const options={requestId:'test-model-owner',reason:'Model review',choices:[{parent_row_index:0,issue_code:'lexical'}],reviewerId:'editor:reviewer-1'};
 const request=Q.repairMutation('targetRequest',state,options)[1];
 assert.equal(request.review_mode,'editorial_model_review');assert.equal(request.reviewer_id,'editor:reviewer-1');
 assert.equal(Q.repairMutation('targetRequest',state,{...options,reviewerId:'editor:*'}),null);
 assert.equal(Q.repairMutation('targetRequest',state,{...options,reviewerId:'editor:not-active'}),null);
 r.review_mode='editorial_model_review';r.reviewer_id='editor:reviewer-1';r.model_review_status='pending';
 r.evidence.review_gate='human_audio';r.evidence.model_review_ledger=ledger;r.review_status='pending';r.review=null;
 assert.equal(Q.repairMutation('targetPass',state,{requestId:'fake-human',checkedIds:['fix-a','fix-b'],human:true,findings:'Not an actual listening claim'}),null);
 assert.equal(Q.targetedReady(state),false);
 r.model_review_status='pass';r.review_status='pass';r.review={verdict:'pass',reviewer:r.reviewer_id,evidence_type:'editorial_model_review',human_audio_verified:false,full_source_model_reviewed:true,
  candidate_sha256:r.new_asr_sha256,parent_sha256:r.previous_asr_sha256,evidence_sha256:r.evidence_sha256,ledger_sha256:ledger.ledger_sha256,counts,checked_change_ids:['fix-a','fix-b'],checked_item_ids:['r1','r2','r3','g1','m1','o1','o2'],decisions:['r1','r2','r3','g1','m1','o1','o2'].map(id=>({id,item_sha256:'e'.repeat(64),classification:'confirmed_scope'}))};
 assert.ok(Q.targetedReady(state));assert.ok(Q.batchEntry(state));
 assert.equal(Q.targetedReady({...state,model_review_enabled:false}),false);assert.equal(Q.targetedReady({...state,model_reviewers:[]}),false);
 for(const patch of [{reviewer:'editor:wrong'},{human_audio_verified:true},{full_source_model_reviewed:false},{ledger_sha256:'e'.repeat(64)},{checked_item_ids:['r1']},{counts:{...counts,gaps:0}},{decisions:r.review.decisions.map((d,n)=>n===0?{...d,classification:'unresolved'}:d)}])
  assert.equal(Q.targetedReady({...state,repair:{...r,review:{...r.review,...patch}}}),false);
 assert.equal(Q.targetedReady({...state,repair:{...r,model_review_status:'hold'}}),false);
 assert.equal(Q.targetedReady({...state,repair:{...r,evidence:{...r.evidence,model_review_ledger:{...ledger,blockers:['unresolved']}}}}),false);
 const i=ingressFixture('human_audio',false);
 i.review_mode=r.review_mode;i.reviewer_id=r.reviewer_id;i.model_review_status='pass';i.model_review_enabled=true;i.model_reviewer_active=true;i.evidence.model_review_ledger={...ledger,counts:{...counts,operations:1}};
 i.review={...r.review,candidate_sha256:i.candidate_sha256,checked_change_ids:['change1'],checked_item_ids:['r1','r2','r3','g1','m1','o1'],decisions:['r1','r2','r3','g1','m1','o1'].map(id=>({id,item_sha256:'e'.repeat(64),classification:'confirmed_scope'})),counts:i.evidence.model_review_ledger.counts};
 assert.ok(Q.ingressReady(i));assert.equal(Q.ingressReady({...i,model_review_enabled:false}),false);assert.equal(Q.ingressReady({...i,model_reviewer_active:false}),false);
 const pending={...i,model_review_status:'pending',review_status:'pending',review:null};
 assert.equal(Q.ingressMutation('pass',pending,{requestId:'fake-human-pass-1',checkedIds:['change1'],human:true,full:true,findings:'Not listening'}),null);
 assert.equal(Q.ingressMutation('activate',{...i,model_review_status:'hold'}),null);
 const esc=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
 for(const lang of ['ru','en','he']){
  const C={window:{I18N_LOCALES:{}}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/i18n/locales/'+lang+'.js'),'utf8'),C);
  const dict=C.window.I18N_LOCALES[lang].mediatheque.videoQueue;
  const t=(key,p={})=>{const x=key.replace(/^videoQueue\./,'').split('.').reduce((v,k)=>v?.[k],dict);assert.equal(typeof x,'string','Missing '+lang+' '+key);return x.replace(/\{(\w+)\}/g,(_,k)=>p[k]??'');};
  for(const html of [Q.repairPanelHtml(state,{t,esc}),Q.ingressItemHtml(i,{t,esc}),Q.ingressItemHtml(pending,{t,esc})]){
   assert.ok(html.includes(dict.repair.targeted.modelReview.notHuman)&&html.includes('editor:reviewer-1')&&html.includes('f'.repeat(64)));
   assert.ok(!html.includes('data-vq-target-human')&&!html.includes('data-vq-ingress-human'));
  }
 }
});
