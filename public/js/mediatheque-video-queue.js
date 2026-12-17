// The owner's «Видео: очередь» in the Mediatheque (docs/superpowers/specs/2026-11-27-mediatheque-video-pipeline-design.md §5.6, stage M1).
// A YouTube link goes into the queue; the home PC downloads the audio, runs ASR and the ASR ZIP shows up here.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MediathequeVideoQueue = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const STATUSES = ['queued', 'acquiring', 'asr', 'asr_ready', 'dot_taken', 'publishing', 'published', 'failed_acquire', 'failed_asr', 'failed_upload', 'failed_publish', 'cancelled', 'withdrawn'];
  // The owner may cancel until dot has taken the job (stage M2).
  const CANCELLABLE = ['queued', 'acquiring', 'asr', 'asr_ready'];
  // The ASR ZIP stays downloadable once it exists.
  const HAS_ASR = ['asr_ready', 'dot_taken', 'publishing', 'published', 'failed_publish'];
  // Codes of the publication checks: one hint that names the code.
  const PUBLISH_CODE = /^(MATERIAL_|PACKAGE_|ZIP_|MANIFEST_|CANONICAL_|GRAPH_|SOURCE_|MEDIATHEQUE_|PLAYBACK_|PUBLICATION_)/;
  const DAILY_HREF = '/mediatheque.html?section=catalog&amp;category=m_daily_video';
  const HINT_CODES = ['ACQUIRE_FAILED', 'ASR_FAILED', 'ASR_PARTIAL', 'ASR_BUSY', 'LEASE_EXPIRED', 'UPLOAD_REJECTED',
    'YOUTUBE_SIGN_IN', 'YOUTUBE_PRIVATE', 'YOUTUBE_UNAVAILABLE', 'YOUTUBE_BLOCKED', 'YOUTUBE_LIVE', 'TOOL_MISSING', 'MEDIA_URL_INVALID', 'MEDIA_QUEUE_FULL', 'MEDIA_STORAGE_FULL', 'MEDIA_STORAGE_BUSY', 'DOT_REFUSED', 'PUBLISH_FAILED', 'MEDIA_PUBLISH_RETRY', 'MEDIA_DAILY_DRAFT_BUSY',
    'MEDIA_TOO_LONG', 'MEDIA_DOT_DAILY_LIMIT', 'MEDIA_CHANNEL_URL_INVALID', 'MEDIA_CHANNEL_NOT_FOUND', 'MEDIA_CHANNELS_FULL', 'MEDIA_CHANNEL_FETCH_FAILED'];
  // Stage M3: the candidates and channels tabs.
  const M3_KEYS = ['tabQueue', 'tabCandidates', 'tabChannels', 'channelsIntro', 'channelUrl', 'channelAdd', 'channelAdded', 'channelAlready', 'channelRemove',
    'channelRemoved', 'channelsEmpty', 'channelOk', 'channelError', 'channelNever', 'quota', 'noCandidates', 'byDot', 'candidatesIntro', 'candidateAbout', 'candidateAboutSource',
    // Stage M4: «Поделиться» and the PC line.
    'pcSeen', 'pcAway', 'pcNever', 'shared', 'sharedNoLink', 'shareSignIn'];
  // What a phone's «Поделиться» (share_target in the manifests) and the iPhone shortcut put into the page address.
  const SHARE_KEYS = ['share_url', 'share_text', 'share_title', 'url', 'text'];
  const PC_AWAY_MS = 25 * 60 * 1000;
  const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
  // A candidate whose last job ended this way may be queued again.
  const REQUEUE = ['cancelled', 'withdrawn'];
  const TABS = ['queue', 'candidates', 'channels', 'corrections'];
  // dot-editor corrections (spec 2026-12-01-dot-corrections §6.2): the owner's journal with rollback.
  const CORR_KEYS = ['tabCorrections', 'correctionsIntro', 'correctionsEmpty', 'corrCounts', 'corrRollbackOf', 'corrRollbackBatch', 'corrRollbackOne',
    'corrRolledBack', 'corrRow', 'corrList', 'corrOpen', 'corrByOwner', 'corrStatus.applied', 'corrStatus.rejected', 'corrStatus.noop', 'corrStatus.rolled_back',
    // Wave 2: News articles and «Обзор дня» in the same journal.
    'corrOpenNews', 'corrOpenOverview', 'corrField.title_ru', 'corrField.subtitle_ru', 'corrField.lead_ru',
    // The «В контексте (ИИ)» row of a lesson or article.
    'corrField.gloss', 'corrGlossNone',
    // Live corpora: the engineering atlases 97001, 97001 RC3.2 and 97002 (an item of a page).
    'corrOpenAtlas', 'corrAtlasPage',
    // Live corpora: a Ben-Yehuda work (a row of the work).
    'corrOpenWork',
    // Personal materials (phase 4): a change waits for the owner's device.
    'corrOpenRoom', 'corrStatus.pending'];
  const CORR_FIELDS = ['title_ru', 'subtitle_ru', 'lead_ru'];
  // Where a journal row opens: a Mediatheque lesson, a News article (slug news-<outlet>) or a «Обзор дня» day.
  function correctionLink(c) {
    const atlas = /^atlas-(a[0-9]{5}(?:rc[0-9]+)?)$/.exec(String(c.slug || ''));
    if (atlas) return { href: '/library.html#room=atlas:' + atlas[1], key: 'videoQueue.corrOpenAtlas' };
    if (c.slug === 'personal') return { href: '/library.html', key: 'videoQueue.corrOpenRoom' };
    if (c.slug === 'benyehuda' && /^\d{1,8}$/.test(String(c.public_work_id || ''))) return { href: '/library.html?corpus_work=' + c.public_work_id, key: 'videoQueue.corrOpenWork' };
    const day = /^news-overview-(\d{4}-\d{2}-\d{2})$/.exec(String(c.slug || ''));
    if (day) return { href: '/news.html?view=overview&amp;day=' + day[1], key: 'videoQueue.corrOpenOverview' };
    if (/^news-/.test(String(c.slug || ''))) return { href: '/library.html?news=' + encodeURIComponent(c.public_work_id), key: 'videoQueue.corrOpenNews' };
    return { href: '/library.html?public_corpus=' + encodeURIComponent(c.slug) + '&amp;public_work=' + encodeURIComponent(c.public_work_id), key: 'videoQueue.corrOpen' };
  }
  const CORR_MARK = { applied: '✓', rejected: '✕', noop: '=', rolled_back: '↶', pending: '⏳' };
  // A correction that can still be rolled back: live, or (personal materials) waiting for the owner's device.
  const CORR_LIVE = c => c.status === 'applied' || (c.status === 'pending' && c.slug === 'personal');
  // These codes promise another try; on a failed_* job (attempts used up) the final wording is shown instead.
  const FINAL_HINT_CODES = ['ACQUIRE_FAILED', 'LEASE_EXPIRED', 'YOUTUBE_BLOCKED', 'TOOL_MISSING'];
  const POLL_MS = 15000;
  const MARK = { queued: '⏸', acquiring: '●', asr: '●', asr_ready: '✓', dot_taken: '●', publishing: '●', published: '★', cancelled: '–', withdrawn: '–' };

  const statusLabelKey = job => 'videoQueue.status.' + job.status;
  function hintKey(job) {
    if (!job.error_code) return null;
    if (PUBLISH_CODE.test(job.error_code)) return 'videoQueue.hint.PUBLISH_FAILED';
    if (!HINT_CODES.includes(job.error_code)) return 'videoQueue.hint.unknown';
    const final = /^failed_/.test(job.status) && FINAL_HINT_CODES.includes(job.error_code);
    return 'videoQueue.hint.' + job.error_code + (final ? '_final' : '');
  }
  let current = null; // the open dialog's poll; a reopen stops the old one first
  const canRetry = job => /^failed_/.test(job.status);
  const canCancel = job => CANCELLABLE.includes(job.status);
  const canWithdraw = job => job.status === 'published';

  // «26.11» from an ISO time, as the Mediatheque shows dates in lists.
  const shortDate = iso => { const s = String(iso || ''); return s.length >= 10 ? s.slice(8, 10) + '.' + s.slice(5, 7) : ''; };
  const clock = iso => { try { return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch (_) { return ''; } };

  // One video of youtube.com/watch or youtu.be → its plain address, as the server accepts it; anything else → null.
  function youtubeVideo(s) {
    let u; try { u = new URL(s); } catch (_) { return null; }
    const host = u.hostname.toLowerCase();
    let id = null;
    if (['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(host) && u.pathname === '/watch') id = u.searchParams.get('v');
    else if (host === 'youtu.be') id = u.pathname.slice(1);
    return id && VIDEO_ID.test(id) ? 'https://www.youtube.com/watch?v=' + id : null;
  }
  // → { url } | { raw } | null (not a share). The YouTube app puts the link inside the shared text.
  function sharedLink(params) {
    const values = SHARE_KEYS.map(k => params.get(k)).filter(v => v && String(v).trim());
    if (!values.length) return null;
    for (const v of values) for (const token of String(v).match(/https?:\/\/[^\s"'<>]+/g) || []) {
      const url = youtubeVideo(token.replace(/[.,!?)»]+$/, ''));
      if (url) return { url };
    }
    return { raw: String(values[0]).trim().slice(0, 300) };
  }
  const when = (iso, now) => {
    const d = new Date(iso), n = new Date(now);
    const time = clock(iso);
    return d.toDateString() === n.toDateString() ? time : shortDate(d.toISOString()) + ' ' + time;
  };
  // «ПК на связи: 10:20 · yt-dlp 2026.11.23», or a warning when it has been away 25+ minutes while videos wait.
  function workerLineHtml(worker, jobs, { t, esc, now = Date.now() }) {
    const waiting = (jobs || []).filter(j => j.status === 'queued').length;
    if (!worker || !worker.seen_at) return waiting ? `<span class="ml-vq-pc-away">⏸ ${esc(t('videoQueue.pcNever', { count: waiting }))}</span>` : '';
    if (waiting && now - Date.parse(worker.seen_at) > PC_AWAY_MS)
      return `<span class="ml-vq-pc-away">⏸ ${esc(t('videoQueue.pcAway', { time: when(worker.seen_at, now), count: waiting }))}</span>`;
    return esc(t('videoQueue.pcSeen', { time: when(worker.seen_at, now) }));
  }

  function candidateRowHtml(c, { t, esc }, expanded = false) {
    const url = 'https://www.youtube.com/watch?v=' + c.video_id;
    const byDot = c.job_status && c.job_source === 'dot';
    const meta = [c.channel_title ? `<bdi>${esc(c.channel_title)}</bdi>` : null, shortDate(c.published_at) ? esc(shortDate(c.published_at)) : null].filter(Boolean).join(' · ');
    const open = !c.job_status || REQUEUE.includes(c.job_status);
    const status = open ? '' : `<p class="ml-vq-status">${esc(t('videoQueue.status.' + c.job_status))}${byDot ? ' · ' + esc(t('videoQueue.byDot')) : ''}</p>`;
    const action = open ? `<div class="ml-actions"><button type="button" data-vq-cand="enqueue" data-url="${esc(url)}">${esc(t('videoQueue.add'))}</button></div>` : '';
    return `<li class="ml-vq-row" data-status="${esc(c.job_status || 'candidate')}"><div class="ml-vq-main">`
      + `<span class="ml-vq-mark" aria-hidden="true">${byDot ? '★' : open ? '' : '✓'}</span>`
      + `<div><a class="ml-vq-name" dir="auto" href="${esc(url)}" target="_blank" rel="noopener">${esc(c.title || 'youtu.be/' + c.video_id)}</a>`
      + (c.title_ru ? `<p class="ml-vq-tr" lang="ru" dir="ltr">${esc(c.title_ru)}</p>` : '')
      + (meta ? `<small>${meta}</small>` : '')
      + (c.preview_ru && c.preview_state === 'ready'
        ? `<details class="ml-vq-about" data-vq-preview="${esc(c.video_id)}"${expanded ? ' open' : ''}><summary>${esc(t('videoQueue.candidateAbout'))}</summary><p lang="ru" dir="ltr">${esc(c.preview_ru)}</p><small>${esc(t('videoQueue.candidateAboutSource'))}</small></details>`
        : '') + status + `</div></div>${action}</li>`;
  }

  function channelRowHtml(ch, { t, esc }) {
    const state = ch.last_error ? t('videoQueue.channelError', { code: ch.last_error })
      : ch.last_ok_at ? t('videoQueue.channelOk', { time: clock(ch.last_ok_at) }) : t('videoQueue.channelNever');
    return `<li class="ml-vq-row" data-status="${ch.last_error ? 'failed_channel' : 'channel'}"><div class="ml-vq-main"><span class="ml-vq-mark" aria-hidden="true">${ch.last_error ? '✕' : '✓'}</span>`
      + `<div><a class="ml-vq-name" dir="auto" href="https://www.youtube.com/channel/${esc(ch.channel_id)}" target="_blank" rel="noopener">${esc(ch.title || ch.channel_id)}</a>`
      + (ch.handle ? `<small dir="ltr">@${esc(ch.handle)}</small>` : '')
      + `<p class="${ch.last_error ? 'ml-vq-hint' : 'ml-vq-status'}">${esc(state)}</p></div></div>`
      + `<div class="ml-actions"><button type="button" data-vq-ch="remove" data-id="${esc(ch.channel_id)}">${esc(t('videoQueue.channelRemove'))}</button></div></li>`;
  }

  const mmss = ms => { const s = Math.max(0, Math.floor(Number(ms) / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  // A journal gloss row (canonical JSON) as the owner reads it: the word glosses, then the expressions.
  function glossSummary(json, t) {
    let v = null; try { v = json ? JSON.parse(json) : null; } catch (_) { return String(json || ''); }
    if (!v || !Array.isArray(v.glosses)) return t('videoQueue.corrGlossNone');
    const words = v.glosses.map(g => g && g.gloss).filter(Boolean).join(' · ');
    const mwe = (v.mwe || []).map(m => m && m.gloss).filter(Boolean);
    return mwe.length ? words + ' | ' + mwe.join(' · ') : words;
  }
  // One correction: lesson row, «было» struck through, «стало», its status; a live one can be rolled back alone.
  function correctionRowHtml(c, { t, esc }) {
    const gloss = c.field === 'gloss';
    const page = /^atlas-/.test(String(c.slug || '')) && /:p(\d+):/.exec(String(c.public_work_id || ''));
    const where = [page ? t('videoQueue.corrAtlasPage', { page: page[1] }) : CORR_FIELDS.includes(c.field) ? t('videoQueue.corrField.' + c.field) : t('videoQueue.corrRow', { row: c.order_index + 1 }),
      gloss ? t('videoQueue.corrField.gloss') : null, c.start_ms != null ? mmss(c.start_ms) : null].filter(Boolean).join(' · ');
    const link = correctionLink(c), href = link.href;
    const shown = v => gloss ? glossSummary(v, t) : String(v || '');
    const text = c.status === 'applied' || c.status === 'rolled_back' || c.status === 'pending'
      ? `<p class="ml-corr-text" dir="auto"><del>${esc(shown(c.before_text))}</del></p><p class="ml-corr-text" dir="auto"><ins>${esc(shown(c.after_text))}</ins></p>`
      : `<p class="ml-corr-text" dir="auto">${esc(shown(c.before_text))}</p>`;
    const status = t('videoQueue.corrStatus.' + c.status) + (c.reject_code ? ' · ' + c.reject_code : '');
    const action = CORR_LIVE(c) ? `<div class="ml-actions"><button type="button" data-vq-corr="one" data-id="${esc(c.correction_id)}">${esc(t('videoQueue.corrRollbackOne'))}</button></div>` : '';
    return `<li class="ml-vq-row ml-corr-row" data-status="corr-${esc(c.status)}"><div class="ml-vq-main"><span class="ml-vq-mark" aria-hidden="true">${CORR_MARK[c.status] || '·'}</span>`
      + `<div><small><a href="${href}" target="_blank" rel="noopener">${esc(t(link.key))}</a> · ${esc(where)}</small>${text}`
      + (c.defect ? `<p class="ml-vq-tr" dir="auto">${esc(c.defect)}</p>` : '') + `<p class="ml-vq-status">${esc(status)}</p></div></div>${action}</li>`;
  }
  // One batch: its label, date and counts; the rows open under it.
  function correctionBatchHtml(b, { t, esc }) {
    const live = (b.corrections || []).filter(CORR_LIVE).length;
    const title = b.label;
    const meta = [shortDate(b.created_at) + ' ' + clock(b.created_at), b.source === 'dot' ? 'dot' : t('videoQueue.corrByOwner')].filter(Boolean).join(' · ');
    const counts = t('videoQueue.corrCounts', { applied: b.applied, rejected: b.rejected, rolled: b.rolled_back || 0 });
    const action = live ? `<div class="ml-actions"><button type="button" data-vq-corr="batch" data-id="${esc(b.batch_id)}">${esc(t('videoQueue.corrRollbackBatch'))}</button></div>` : '';
    return `<li class="ml-vq-row ml-corr-batch" data-batch-id="${esc(b.batch_id)}" data-status="${b.rolled_back_of ? 'corr-rollback' : 'corr-batch'}"><div class="ml-vq-main"><span class="ml-vq-mark" aria-hidden="true">${b.rolled_back_of ? '↶' : '✎'}</span>`
      + `<div><span class="ml-vq-name" dir="auto">${esc(title)}</span><small>${esc(meta)}</small><p class="ml-vq-status">${esc(counts)}</p>`
      + `<details><summary>${esc(t('videoQueue.corrList', { n: (b.corrections || []).length }))}</summary>`
      + `<ul class="ml-vq-list">${(b.corrections || []).map(c => correctionRowHtml(c, { t, esc })).join('')}</ul></details></div></div>${action}</li>`;
  }

  function translationReviewHtml(review, { t, esc }) {
    if (!review) return '<p>' + esc(t('videoQueue.reviewEmpty')) + '</p>';
    const msg = review.stale ? 'reviewStale' : review.verdict ? 'reviewVerdict' : 'reviewSignals';
    const rows = new Map((review.rows || []).map(r => [r.order_index,r]));
    const verdict = review.verdict?.issues || [];
    const seconds = x => x == null ? '•' : Math.floor(x / 60000) + ':' + String(Math.floor(x / 1000) % 60).padStart(2,'0');
    const show = (findings, label) => findings.length ? '<h4>' + esc(t('videoQueue.' + label)) + '</h4><ol>' + findings.map(f => {
      const row = rows.get(f.order_index) || {};
      return '<li><strong>' + esc(seconds(row.start_ms)) + ' · ' + esc(t('videoQueue.reviewCode.' + f.code)) +
        '</strong><p dir="auto">' + esc(f.source_quote || row.he || '') + '</p><p dir="ltr">' + esc(row.ru || '') + '</p>' +
        (f.reason ? '<p dir="auto">' + esc(f.reason) + '</p>' : '') +
        (f.replacement ? '<p dir="auto"><strong>' + esc(t('videoQueue.reviewReplacement')) + '</strong> ' + esc(f.replacement) + '</p>' : '') + '</li>';
    }).join('') + '</ol>' : '';
    return '<p>' + esc(t('videoQueue.' + msg)) + '</p>' +
      (review.verdict ? '<p>' + esc(t('videoQueue.reviewEvidence.' + review.verdict.evidence, { n:review.verdict.checked_rows })) + '</p>' : '') +
      show(verdict,'reviewFindings') + show(review.signals || [],'reviewFlags');
  }

  function rowHtml(job, { t, esc }) {
    const id = esc(job.job_id);
    // Without a title yet, the short address names the video.
    const name = job.title || 'youtu.be/' + job.video_id;
    // The channel is isolated (<bdi>) so a Hebrew name does not reorder the duration around it.
    const meta = [job.source === 'dot' ? esc(t('videoQueue.byDot')) : null, job.channel_title ? `<bdi>${esc(job.channel_title)}</bdi>` : null,
      job.duration_sec != null ? esc(t('videoQueue.duration', { min: Math.max(1, Math.round(job.duration_sec / 60)) })) : null].filter(Boolean).join(' · ');
    const hint = hintKey(job);
    const actions = [
      canRetry(job) ? `<button type="button" data-vq="retry" data-id="${id}">${esc(t('videoQueue.retry'))}</button>` : '',
      canCancel(job) ? `<button type="button" data-vq="cancel" data-id="${id}">${esc(t('videoQueue.cancel'))}</button>` : '',
      canWithdraw(job) ? `<a class="ml-primary ml-vq-download" href="${DAILY_HREF}">${esc(t('videoQueue.openMaterial'))}</a>` : '',
      canWithdraw(job) ? `<button type="button" data-vq="withdraw" data-id="${id}">${esc(t('videoQueue.withdraw'))}</button>` : '',
      HAS_ASR.includes(job.status) ? `<a class="${job.status === 'asr_ready' ? 'ml-primary ' : ''}ml-vq-download" href="/api/media-queue/jobs/${id}/asr-zip" download>${esc(t('videoQueue.download'))}</a>` : '',
    ].join('');
    return `<li class="ml-vq-row" data-status="${esc(job.status)}"><div class="ml-vq-main">`
      + `<span class="ml-vq-mark" aria-hidden="true">${MARK[job.status] || '✕'}</span>`
      + `<div><a class="ml-vq-name" dir="auto" href="${esc(job.url)}" target="_blank" rel="noopener">${esc(name)}</a>`
      + (job.title_ru ? `<p class="ml-vq-tr" dir="auto">${esc(job.title_ru)}</p>` : '')
      + (meta ? `<small>${meta}</small>` : '')
      + `<p class="ml-vq-status">${esc(t(statusLabelKey(job)))}</p>`
      + (hint ? `<p class="ml-vq-hint" dir="auto">${esc(t(hint, { code: job.error_code, detail: job.error_detail || '' }))}</p>` : '')
      + (['dot_taken','publishing','published'].includes(job.status) ? `<button type="button" data-vq-review="${id}" aria-expanded="false" aria-controls="vq-review-${id}">${esc(t('videoQueue.reviewOpen'))}</button><section id="vq-review-${id}" class="ml-vq-review" hidden></section>` : '')
      + `</div></div>${actions ? `<div class="ml-actions">${actions}</div>` : ''}</li>`;
  }

  // ctx: { api, t, esc, showDialog, formActions, announce, dialog, body }
  function open(ctx, { prefill = null } = {}) {
    const { api, t, esc } = ctx;
    if (current) current.stop();
    let timer = null, tab = 'queue';
    const q = sel => ctx.body.querySelector(sel);
    const all = sel => (ctx.body.querySelectorAll ? Array.from(ctx.body.querySelectorAll(sel)) : []);
    const LIST = { queue: '#ml-vq-list', candidates: '#ml-vq-cands', channels: '#ml-vq-channels', corrections: '#ml-vq-corr' };
    const views = Object.fromEntries(TABS.map(name => [name, { search: '', filter: 'all', page: 0 }]));
    const records = {};
    let correctionHasMore = false, loadingOlder = false;
    const pageSize = 12;
    const ui = key => t('videoQueue.workspace.' + key);
    function category(row, name) {
      if (name === 'channels') return row.last_error ? 'attention' : 'ready';
      if (name === 'corrections') return row.rolled_back_of ? 'archive' : 'ready';
      const status = row.status || row.job_status;
      if (String(status).startsWith('failed')) return 'attention';
      if (name === 'candidates' && (!status || REQUEUE.includes(status))) return 'ready';
      if (['published', 'cancelled', 'withdrawn'].includes(status)) return 'archive';
      if (status === 'asr_ready') return 'ready';
      return 'active';
    }
    function paint(name) {
      const view = views[name], rows = records[name] || [];
      const needle = view.search.trim().toLocaleLowerCase();
      const filtered = rows.filter(row => (view.filter === 'all' || category(row, name) === view.filter) &&
        (!needle || [row.title, row.title_ru, row.channel_title, row.handle, row.label, row.video_id,
          ...(row.corrections || []).map(c => c.before_text + ' ' + c.after_text)].join(' ').toLocaleLowerCase().includes(needle)));
      view.page = Math.min(view.page, Math.max(0, Math.ceil(filtered.length / pageSize) - 1));
      const start = view.page * pageSize;
      const expanded = new Set(all(LIST[name] + ' details[open][data-vq-preview]').map(d => d.dataset.vqPreview));
      const renderers = { queue: rowHtml, channels: channelRowHtml, corrections: correctionBatchHtml,
        candidates: (row, ctx) => candidateRowHtml(row, ctx, expanded.has(row.video_id)) };
      q(LIST[name]).innerHTML = filtered.slice(start, start + pageSize).map(row => renderers[name](row, {t, esc})).join('') ||
        '<li class="ml-vq-empty">' + esc(ui('empty')) + '</li>';
      const panel = q('[data-vq-panel="' + name + '"]');
      const count = panel.querySelector('[data-vq-count]');
      if (count) count.textContent = filtered.length ? (start + 1) + '–' + Math.min(start + pageSize, filtered.length) + ' / ' + filtered.length : '0';
      for (const button of Array.from(panel.querySelectorAll('[data-vq-page]'))) {
        button.disabled = button.dataset.vqPage === 'prev' ? view.page === 0 : start + pageSize >= filtered.length;
      }
    }
    function onFilter(event) {
      const field = event.target;
      if (event.type === 'keydown') {
        if (event.key === 'Enter' && field.matches('[data-vq-search]')) event.preventDefault();
        return;
      }
      if (!field.matches('[data-vq-search], [data-vq-filter]')) return;
      views[tab][field.hasAttribute('data-vq-search') ? 'search' : 'filter'] = field.value;
      views[tab].page = 0;
      paint(tab);
    }
    // Only the tab on screen is read; a switch reads its tab at once.
    async function refresh(force = false) {
      const shown = tab, el = q(LIST[shown]);
      if (!el || !ctx.dialog.open) { stop(); return; }
      if (!force && shown === 'corrections' && el.querySelector?.('details[open]')) return;
      if (!force && shown === 'queue' && el.querySelector?.('[data-vq-review][aria-expanded="true"]')) return;
      try {
        if (shown === 'queue') {
          const { jobs, worker } = await api('/api/media-queue/jobs');
          const pc = q('#ml-vq-pc'); if (pc) pc.innerHTML = workerLineHtml(worker, jobs, { t, esc });
          records[shown] = jobs;
        } else if (shown === 'candidates') {
          const { candidates, quota } = await api('/api/media-queue/candidates');
          const qEl = q('#ml-vq-quota'); if (qEl && quota) qEl.textContent = t('videoQueue.quota', { used: quota.used, limit: quota.limit });
          records[shown] = candidates;
        } else if (shown === 'corrections') {
          const { batches } = await api('/api/media-queue/editor/corrections?limit=30');
          const older = (records[shown] || []).filter(row => !batches.some(fresh => fresh.batch_id === row.batch_id));
          records[shown] = batches.concat(older);
          if (!older.length) correctionHasMore = batches.length === 30;
          const more = q('[data-vq-older]');
          if (more) more.hidden = !correctionHasMore;
        } else {
          const { channels } = await api('/api/media-queue/channels');
          records[shown] = channels;
        }
        // A tab switched while the answer was on its way keeps its own list.
        if (tab === shown && q(LIST[shown])) paint(shown);
      } catch (e) { if (tab === shown && q(LIST[shown])) q(LIST[shown]).innerHTML = `<li class="ml-form-error">${esc(ctx.errorText(e))}</li>`; }
    }
    function show(next) {
      tab = TABS.includes(next) ? next : 'queue';
      for (const b of all('[data-vq-tab]')) b.setAttribute('aria-selected', String(b.dataset.vqTab === tab));
      for (const p of all('[data-vq-panel]')) p.hidden = p.dataset.vqPanel !== tab;
      return refresh();
    }
    function stop() { if (timer) clearInterval(timer); timer = null; ctx.body.removeEventListener('click', onClick); ctx.body.removeEventListener('input', onFilter); ctx.body.removeEventListener('change', onFilter); ctx.body.removeEventListener('keydown', onFilter); if (current === self) current = null; }
    const self = { stop };
    async function addChannel() {
      const input = q('input[name=channel]'), url = String(input && input.value || '').trim();
      if (!url) throw Object.assign(new Error('MEDIA_CHANNEL_URL_INVALID'), { code: 'MEDIA_CHANNEL_URL_INVALID' });
      const r = await api('/api/media-queue/channels', { url });
      if (input) input.value = '';
      ctx.announce(t(r.existing ? 'videoQueue.channelAlready' : 'videoQueue.channelAdded'));
      await refresh();
    }
    async function onClick(event) {
      const olderButton = event.target.closest('[data-vq-older]');
      if (olderButton) {
        if (loadingOlder) return;
        loadingOlder = true;
        olderButton.disabled = true;
        try {
          const loaded = records.corrections || [];
          const last = loaded[loaded.length - 1];
          if (!last) return;
          const { batches } = await api('/api/media-queue/editor/corrections?limit=30&before=' + encodeURIComponent(last.batch_id));
          const known = new Set(loaded.map(row => row.batch_id));
          records.corrections = loaded.concat(batches.filter(row => !known.has(row.batch_id)));
          correctionHasMore = batches.length === 30;
          olderButton.hidden = !correctionHasMore;
          if (tab === 'corrections') paint(tab);
        } catch (error) { ctx.announce(ctx.errorText(error), true); }
        finally { loadingOlder = false; olderButton.disabled = false; }
        return;
      }
      const pageButton = event.target.closest('[data-vq-page]');
      if (pageButton) {
        views[tab].page += pageButton.dataset.vqPage === 'next' ? 1 : -1;
        paint(tab);
        q(LIST[tab]).scrollTop = 0;
        return;
      }
      const tabBtn = event.target.closest('[data-vq-tab]');
      if (tabBtn) { event.preventDefault(); return show(tabBtn.dataset.vqTab); }
      const review = event.target.closest('[data-vq-review]');
      if (review) {
        const panel = q('#' + review.getAttribute('aria-controls'));
        if (!panel) return;
        const open = review.getAttribute('aria-expanded') !== 'true';
        review.setAttribute('aria-expanded',String(open)); panel.hidden = !open;
        if (!open) return;
        panel.textContent = t('videoQueue.reviewLoading');
        try { const response = await api('/api/media-queue/jobs/' + encodeURIComponent(review.dataset.vqReview) + '/translation-review');
          if (review.isConnected && !panel.hidden) panel.innerHTML = translationReviewHtml(response.review, { t, esc });
        } catch (e) { if (review.isConnected && !panel.hidden) panel.textContent = ctx.errorText(e); }
        return;
      }
      const b = event.target.closest('[data-vq],[data-vq-cand],[data-vq-ch],[data-vq-add-channel],[data-vq-corr]');
      if (!b) return;
      event.preventDefault(); b.disabled = true;
      try {
        if (b.dataset.vqCand) { const r = await api('/api/media-queue/jobs', { url: b.dataset.url }); ctx.announce(t(r.existing ? 'videoQueue.already' : 'videoQueue.added')); }
        else if (b.dataset.vqCh) { await api('/api/media-queue/channels/' + encodeURIComponent(b.dataset.id) + '/remove', {}); ctx.announce(t('videoQueue.channelRemoved')); }
        else if (b.hasAttribute('data-vq-add-channel')) await addChannel();
        else if (b.dataset.vqCorr) {
          const r = await api('/api/media-queue/corrections/rollback', b.dataset.vqCorr === 'batch' ? { batchId: b.dataset.id } : { correctionId: b.dataset.id });
          ctx.announce(t('videoQueue.corrRolledBack', { applied: r.applied, rejected: r.rejected }));
          const batchId = b.closest('[data-batch-id]')?.dataset.batchId;
          if (batchId) {
            const { batches } = await api('/api/media-queue/editor/corrections?batch=' + encodeURIComponent(batchId));
            records.corrections = (records.corrections || []).map(row => batches.find(fresh => fresh.batch_id === row.batch_id) || row);
          }
        }
        else await api('/api/media-queue/jobs/' + encodeURIComponent(b.dataset.id) + '/' + b.dataset.vq, {});
      } catch (e) { ctx.announce(ctx.errorText(e), true); }
      b.disabled = false;
      await refresh(true);
    }
    const tabButton = name => `<button type="button" role="tab" data-vq-tab="${name}" aria-selected="${name === 'queue'}">${esc(t('videoQueue.tab' + name[0].toUpperCase() + name.slice(1)))}</button>`;
    ctx.showDialog(t('videoQueue.title'),
      `<div class="ml-vq-tabs" role="tablist">${TABS.map(tabButton).join('')}</div>`
      + `<section data-vq-panel="queue"><details class="ml-vq-intake"><summary>${esc(t('videoQueue.url'))}</summary><p>${esc(t('videoQueue.intro'))}</p>`
      + `<div class="ml-vq-add"><label>${esc(t('videoQueue.url'))}<input name="url" type="url" inputmode="url" autocomplete="off" dir="ltr" placeholder="https://youtu.be/…"></label>`
      + `<button type="submit" class="ml-primary">${esc(t('videoQueue.add'))}</button></div>`
      + `</details><p class="ml-vq-pc" id="ml-vq-pc"></p><ul class="ml-vq-list" id="ml-vq-list" aria-live="polite"></ul></section>`
      + `<section data-vq-panel="candidates" hidden><details class="ml-vq-help"><summary>${esc(ui('aboutCandidates'))}</summary><p>${esc(t('videoQueue.candidatesIntro'))}</p></details><p class="ml-vq-quota" id="ml-vq-quota"></p>`
      + `<ul class="ml-vq-list" id="ml-vq-cands" aria-live="polite"></ul></section>`
      + `<section data-vq-panel="channels" hidden><details class="ml-vq-intake"><summary>${esc(t('videoQueue.channelAdd'))}</summary><p>${esc(t('videoQueue.channelsIntro'))}</p>`
      + `<div class="ml-vq-add"><label>${esc(t('videoQueue.channelUrl'))}<input name="channel" type="text" inputmode="url" autocomplete="off" dir="ltr" placeholder="https://www.youtube.com/@…"></label>`
      + `<button type="button" class="ml-primary" data-vq-add-channel>${esc(t('videoQueue.channelAdd'))}</button></div>`
      + `</details><ul class="ml-vq-list" id="ml-vq-channels" aria-live="polite"></ul></section>`
      + `<section data-vq-panel="corrections" hidden><details class="ml-vq-help"><summary>${esc(ui('aboutCorrections'))}</summary><p>${esc(t('videoQueue.correctionsIntro'))}</p></details><ul class="ml-vq-list" id="ml-vq-corr" aria-live="polite"></ul></section>`,
      // Enter in either field submits the form: the tab on screen decides what is added.
      async data => {
        if (tab === 'channels') return addChannel();
        if (tab !== 'queue') return;
        const url = String(data.get('url') || '').trim();
        if (!url) throw Object.assign(new Error('MEDIA_URL_INVALID'), { code: 'MEDIA_URL_INVALID' });
        const r = await api('/api/media-queue/jobs', { url });
        const input = q('input[name=url]'); if (input) input.value = '';
        const note = q('.ml-vq-shared'); if (note) note.remove();
        ctx.announce(t(r.existing ? 'videoQueue.already' : 'videoQueue.added'));
        await refresh();
      }, stop);
    for (const name of TABS) {
      const list = q(LIST[name]);
      list.insertAdjacentHTML('beforebegin', '<div class="ml-vq-tools"><label><span class="ml-vq-label">' + esc(ui('search')) +
        '</span><input type="search" data-vq-search autocomplete="off" placeholder="' + esc(ui('shortSearch')) + '"></label><label><span class="ml-vq-label">' + esc(ui('filter')) +
        '</span><select data-vq-filter>' + ['all', 'active', 'ready', 'attention', 'archive'].filter(key =>
          name === 'channels' ? !['active', 'archive'].includes(key) :
          name === 'corrections' ? !['active', 'attention'].includes(key) : true).map(key =>
          '<option value="' + key + '">' + esc(ui(key)) + '</option>').join('') +
        '</select></label></div>');
      list.insertAdjacentHTML('afterend', '<nav class="ml-vq-pages" aria-label="' + esc(ui('pages')) +
        '"><span data-vq-count aria-live="polite"></span><button type="button" data-vq-page="prev">' +
        esc(ui('prev')) + '</button><button type="button" data-vq-page="next">' + esc(ui('next')) + '</button></nav>');
    }
    q('#ml-vq-corr').insertAdjacentHTML('afterend', '<button type="button" data-vq-older hidden>' + esc(ui('older')) + '</button>');
    ctx.body.addEventListener('keydown', onFilter);
    ctx.body.addEventListener('input', onFilter);
    ctx.body.addEventListener('change', onFilter);
    // A link from «Поделиться»: it waits in the field, one tap on «В очередь» sends it (nothing is queued unseen).
    if (prefill) {
      q('[data-vq-panel="queue"] .ml-vq-intake').open = true;
      const input = q('input[name=url]'), add = q('[data-vq-panel="queue"] button[type=submit]');
      if (input) input.value = prefill.url || prefill.raw || '';
      const note = q('.ml-vq-add');
      if (note && note.insertAdjacentHTML) note.insertAdjacentHTML('beforebegin', `<p class="ml-vq-shared${prefill.url ? '' : ' ml-vq-shared-bad'}" dir="auto">${esc(t(prefill.url ? 'videoQueue.shared' : 'videoQueue.sharedNoLink'))}</p>`);
      if (add && add.focus) add.focus();
    }
    ctx.body.addEventListener('click', onClick);
    // Closing the dialog stops the poll however it closes (the form's cancel hook is not called after a successful add).
    ctx.dialog.addEventListener('close', stop, { once: true });
    timer = setInterval(refresh, POLL_MS);
    current = self;
    return refresh();
  }

  return { STATUSES, HINT_CODES, FINAL_HINT_CODES, M3_KEYS, CORR_KEYS, correctionBatchHtml, correctionRowHtml, translationReviewHtml, SHARE_KEYS, sharedLink, workerLineHtml, statusLabelKey, hintKey, canRetry, canCancel, canWithdraw, rowHtml, candidateRowHtml, channelRowHtml, open };
});
