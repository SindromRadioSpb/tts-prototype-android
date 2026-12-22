// The owner's «Видео: очередь» in the Mediatheque (docs/superpowers/specs/2026-11-27-mediatheque-video-pipeline-design.md §5.6, stage M1).
// A YouTube link goes into the queue; the home PC downloads the audio, runs ASR and the ASR ZIP shows up here.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MediathequeVideoQueue = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const STATUSES = ['queued', 'acquiring', 'asr', 'asr_ready', 'dot_taken', 'publishing', 'published', 'failed_acquire', 'failed_asr', 'failed_upload', 'failed_publish', 'cancelled', 'withdrawn', 'owner_deleted'];
  // The owner may cancel until dot has taken the job (stage M2).
  const CANCELLABLE = ['queued', 'acquiring', 'asr', 'asr_ready'];
  // The ASR ZIP stays downloadable once it exists.
  const HAS_ASR = ['asr_ready', 'dot_taken', 'needs_review', 'publishing', 'published', 'failed_publish'];
  // Codes of the publication checks: one hint that names the code.
  const PUBLISH_CODE = /^(MATERIAL_|PACKAGE_|ZIP_|MANIFEST_|CANONICAL_|GRAPH_|SOURCE_|MEDIATHEQUE_|PLAYBACK_|PUBLICATION_)/;
  const DAILY_HREF = '/mediatheque.html?section=catalog&amp;category=m_daily_video';
  const HINT_CODES = ['ACQUIRE_FAILED', 'ASR_FAILED', 'ASR_PARTIAL', 'ASR_BUSY', 'ASR_PREFLIGHT_REVIEW', 'ASR_PREFLIGHT_INVALID', 'ASR_PREFLIGHT_NO_SIGNAL', 'ASR_PREFLIGHT_NO_CAPTIONS', 'ASR_PREFLIGHT_ORIGINAL_UNAVAILABLE', 'ASR_PREFLIGHT_ALTERNATE_HEBREW', 'ASR_PREFLIGHT_INVENTORY_UNKNOWN', 'ASR_PREFLIGHT_PAUSED', 'ASR_PREFLIGHT_CANCELLED', 'LEASE_EXPIRED', 'UPLOAD_REJECTED',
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
  const MARK = { queued: '⏸', acquiring: '●', asr: '●', asr_ready: '✓', dot_taken: '●', publishing: '●', published: '★', cancelled: '–', withdrawn: '–', owner_deleted: '–' };

  const statusLabelKey = job => job.status === 'asr' && /^ASR_PREFLIGHT_(?:RUNNING|VERIFIED)$/.test(job.step_detail || '')
    ? 'videoQueue.status.preflight' : 'videoQueue.status.' + job.status;
  const ownerDeletedLabel = () => {
    const lang = String(globalThis.document?.documentElement?.lang || '').toLowerCase();
    return lang.startsWith('he') ? 'נמחק על ידי הבעלים' : lang.startsWith('en') ? 'Deleted by owner' : 'Удалён владельцем';
  };
  const localizedJobStatus = (job,t) => job.status==='owner_deleted' ? ownerDeletedLabel() : t(statusLabelKey(job));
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
  const shortDate = iso => { const s = dayKey(iso); return s === 'unknown' ? '' : s.slice(8, 10) + '.' + s.slice(5, 7); };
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
  function playlistLink(text) {
    let u;
    try { u = new URL(text); } catch { return null; }
    const ids = u.searchParams.getAll('list');
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.port ||
        !['www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'].includes(u.hostname) ||
        !(u.hostname === 'youtu.be' ? VIDEO_ID.test(u.pathname.slice(1)) : ['/playlist', '/watch'].includes(u.pathname)) ||
        ids.length !== 1 || !/^(PL|UU|OLAK5uy_)[\w-]{8,80}$/.test(ids[0])) return null;
    return 'https://www.youtube.com/playlist?list=' + ids[0];
  }
  function runtime(seconds) {
    if (seconds == null) return '—';
    const two = n => String(n).padStart(2, '0');
    return (seconds >= 3600 ? Math.floor(seconds / 3600) + ':' : '') + two(Math.floor(seconds / 60) % 60) + ':' + two(seconds % 60);
  }
  const PL_ACTIVE = ['queued', 'acquiring', 'asr'];
  const PL_EXISTING = [...PL_ACTIVE, 'asr_ready', 'dot_taken', 'needs_review', 'publishing', 'published'];
  const PL_SORTS = ['index', 'title', 'duration', 'status'];
  function playlistState(x) {
    if (x.reason) return 'blocked';
    const status = x.job?.status;
    if (PL_ACTIVE.includes(status)) return 'working';
    if (status?.startsWith('failed_')) return 'problem';
    if (x.existing || HAS_ASR.includes(status)) return 'ready';
    return 'available';
  }
  function sortPlaylist(rows, key, direction, locale) {
    const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base', ignorePunctuation: true });
    const order = ['working', 'ready', 'problem', 'available', 'blocked'];
    const value = x => key === 'duration' ? x.duration_sec : key === 'title' ? x.title || null :
      key === 'status' ? order.indexOf(playlistState(x)) : x.index;
    return [...rows].sort((a, b) => {
      const x = value(a), y = value(b);
      if (x == null || y == null) return (x == null) - (y == null) || a.index - b.index;
      return direction * (key === 'title' ? collator.compare(x, y) : x - y) || a.index - b.index;
    });
  }

  // The ordinary queue poll omits older publications. Keep those snapshot statuses until there is newer evidence.
  function syncPlaylist(data, jobs, selected) {
    const byId = new Map();
    let free = data.limit;
    for (const job of jobs) {
      if (job.source === 'owner' && PL_ACTIVE.includes(job.status)) free--;
      const prior = byId.get(job.video_id);
      if (!prior || (!PL_EXISTING.includes(prior.status) && PL_EXISTING.includes(job.status))) byId.set(job.video_id, job);
    }
    let changed = false;
    if (Number.isFinite(free) && data.slots !== Math.max(0, free)) {
      data.slots = Math.max(0, free); changed = true;
    }
    for (const x of data.items) {
      const job = byId.get(x.video_id);
      if (!job || (x.job?.job_id === job.job_id && x.job?.status === job.status)) continue;
      x.job = { job_id: job.job_id, status: job.status };
      x.existing = PL_EXISTING.includes(job.status);
      if (x.existing) selected.delete(x.video_id);
      changed = true;
    }
    return changed;
  }
  // → { url } | { raw } | null (not a share). The YouTube app puts the link inside the shared text.
  function sharedLink(params) {
    const values = SHARE_KEYS.map(k => params.get(k)).filter(v => v && String(v).trim());
    if (!values.length) return null;
    for (const v of values) for (const token of String(v).match(/https?:\/\/[^\s"'<>]+/g) || []) {
      const clean = token.replace(/[.,!?)»]+$/, '');
      const url = playlistLink(clean) ? clean : youtubeVideo(clean);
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
    const status = open ? '' : `<p class="ml-vq-status">${esc(localizedJobStatus({status:c.job_status},t))}${byDot ? ' · ' + esc(t('videoQueue.byDot')) : ''}</p>`;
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

  const TARGETED_MODE='targeted_v1';
  const EDITORIAL_MODEL_REVIEW='editorial_model_review';
  const modelReviewMode=item=>item?.review_mode===EDITORIAL_MODEL_REVIEW;
  const exactReviewerId=id=>typeof id==='string'&&/^editor:[a-zA-Z0-9_-]{1,96}$/.test(id);
  const reviewerOptions=items=>Array.isArray(items)?items.filter(x=>exactReviewerId(x?.id)):[];
  const REVIEW_GATES=['exact_duplicate','independent_ctc','human_audio'];
  const FULL_SOURCE_GATES=['full_source_independent_ctc','full_source_model_review'];
  const sourceCoverageVerified=e=>e?.full_source_coverage?.verified===true&&FULL_SOURCE_GATES.includes(e.full_source_coverage.gate);
  const ingressFullRequired=item=>item?.evidence?.whole_source_audio_review_required!==false||!(item?.standard_ready===true||sourceCoverageVerified(item?.evidence));
  const supportedRepairMode=r=>!r?.mode||r.mode==='standard'||r.mode===TARGETED_MODE;
  const TARGETED_ISSUES=['omission','lexical','timing','duplicate','segmentation','non_speech','other'];
  const sha256=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
  const revision=value=>Number.isSafeInteger(value)&&value>=0;
  const idValue=value=>typeof value==='string'&&value.length>0&&value.length<=200;
  const targetedState=state=>state?.targeted_enabled===true&&revision(state.current_revision)&&sha256(state.current_asr_sha256)&&!['published','withdrawn','cancelled','owner_deleted'].includes(state.status);
  const targetChanges=state=>Array.isArray(state?.repair?.evidence?.changes)?state.repair.evidence.changes:[];
  const EDITORIAL_CLASSES=['spelling','spacing','lexical_observed',EDITORIAL_MODEL_REVIEW];
  const EDITORIAL_MODEL_KINDS=['minor_filler','word_join','phonetic_spelling','name_representation'];
  function validEditorialChange(change){
    if(change?.kind!=='editorial')return true;
    const before=change.before?.[0],after=change.after?.[0];
    return change.row_only===true&&EDITORIAL_CLASSES.includes(change.classification)&&
      (change.classification!==EDITORIAL_MODEL_REVIEW||(change.model_review_eligible===true&&EDITORIAL_MODEL_KINDS.includes(change.editorial_kind)))&&
      change.before?.length===1&&change.after?.length===1&&before&&after&&
      Number.isSafeInteger(before.start_ms)&&Number.isSafeInteger(before.end_ms)&&before.end_ms>before.start_ms&&
      before.start_ms===after.start_ms&&before.end_ms===after.end_ms&&before.text===after.text&&
      typeof change.display_before==='string'&&change.display_before===before.text&&
      typeof change.display_after==='string'&&change.display_after.trim()&&change.display_after!==change.display_before;
  }

  function changeIds(state) {
    const changes=targetChanges(state);
    const ids=changes.map(c=>c?.operation_id);
    return ids.length&&ids.every(idValue)&&new Set(ids).size===ids.length&&changes.every(c=>validEditorialChange(c)&&(c.classification!==EDITORIAL_MODEL_REVIEW||modelReviewMode(state.repair)))?ids:null;
  }
  function exactModelReceipt(item,receipt,ids){
    const c=receipt?.counts,ledger=item?.evidence?.model_review_ledger,keys=['rows','gaps','mismatches','operations'],checked=receipt?.checked_item_ids,decisions=receipt?.decisions;
    return modelReviewMode(item)&&item.model_review_status==='pass'&&exactReviewerId(item.reviewer_id)&&receipt?.reviewer===item.reviewer_id&&
      receipt.evidence_type===EDITORIAL_MODEL_REVIEW&&receipt.human_audio_verified===false&&receipt.full_source_model_reviewed===true&&
      sha256(receipt.ledger_sha256)&&receipt.ledger_sha256===ledger?.ledger_sha256&&Array.isArray(ledger.blockers)&&ledger.blockers.length===0&&
      c&&keys.every(k=>Number.isSafeInteger(c[k])&&c[k]>=0&&c[k]===ledger.counts?.[k])&&c.rows>0&&c.operations===ids.length&&
      Array.isArray(checked)&&checked.length===keys.reduce((n,k)=>n+c[k],0)&&checked.every(idValue)&&new Set(checked).size===checked.length&&
      Array.isArray(decisions)&&decisions.length===checked.length&&new Set(decisions.map(d=>d?.id)).size===checked.length&&
      decisions.every(d=>checked.includes(d.id)&&sha256(d.item_sha256)&&idValue(d.classification)&&d.classification!=='unresolved');
  }
  function verifiedRepairReceipt(state){
    const r=state?.repair, ids=changeIds(state), receipt=r?.review, gate=r?.evidence?.review_gate;
    return Boolean(ids&&receipt?.verdict==='pass'&&(modelReviewMode(r)?receipt.candidate_sha256===r.new_asr_sha256&&receipt.parent_sha256===r.previous_asr_sha256:receipt.candidate_asr_sha256===r.new_asr_sha256)&&receipt.evidence_sha256===r.evidence_sha256&&
      Array.isArray(receipt.checked_change_ids)&&receipt.checked_change_ids.length===ids.length&&new Set(receipt.checked_change_ids).size===ids.length&&ids.every(id=>receipt.checked_change_ids.includes(id))&&
      (modelReviewMode(r)?state.model_review_enabled===true&&reviewerOptions(state.model_reviewers).some(x=>x.id===r.reviewer_id)&&exactModelReceipt(r,receipt,ids):gate==='human_audio'?receipt.evidence_type==='human_audio'&&receipt.human_audio_verified===true:
        ['exact_duplicate','independent_ctc'].includes(gate)&&receipt.evidence_type===gate&&receipt.human_audio_verified===false));
  }
  function targetedReady(state) {
    const r=state?.repair;
    return Boolean(targetedState(state)&&r?.mode===TARGETED_MODE&&r.status==='staged'&&state.can_confirm===true&&
      r.review_status==='pass'&&REVIEW_GATES.includes(r.evidence?.review_gate)&&sha256(r.evidence_sha256)&&sha256(r.review_sha256)&&
      sha256(r.new_asr_sha256)&&r.previous_asr_sha256===state.current_asr_sha256&&idValue(r.request_id)&&idValue(r.owner_token)&&
      verifiedRepairReceipt(state));
  }
  function targetedScope(state,choices) {
    if(!targetedState(state)||!Array.isArray(state.source_rows)||!Array.isArray(choices)||!choices.length||choices.length>6)return null;
    const seen=new Set(), rows=[];
    for(const item of choices) {
      const row=state.source_rows.find(r=>r.parent_row_index===item.parent_row_index);
      if(!row||seen.has(row.parent_row_index)||!Number.isSafeInteger(row.parent_row_index)||row.parent_row_index<0||
        !sha256(row.before_row_sha256)||!TARGETED_ISSUES.includes(item.issue_code))return null;
      seen.add(row.parent_row_index);rows.push({parent_row_index:row.parent_row_index,before_row_sha256:row.before_row_sha256,issue_code:item.issue_code});
    }
    return rows.sort((a,b)=>a.parent_row_index-b.parent_row_index);
  }
  // Exact snapshots, never a live query or an auto-expanded selection. The server must
  // still check owner/lease/revision and the evidence/review hashes for every confirmation.
  function batchEntry(state) {
    if(!targetedReady(state))return null;
    const request=repairMutation('confirm',state);
    if(!request)return null;
    return {job_id:state.job_id,title:state.title||state.video_id,request_id:state.repair.request_id,
      change_ids:changeIds(state),path:request[0],body:request[1]};
  }
  function editorialChangeHtml(change,showRows,tr,esc,videoId){
    if(change.kind!=='editorial')return '<div class="ml-vq-target-compare"><section><h5>'+tr('before')+'</h5>'+showRows(change.before)+'</section><section><h5>'+tr('after')+'</h5>'+showRows(change.after)+'</section></div>';
    if(!validEditorialChange(change))return '<p role="alert">'+tr('editorialInvalid')+'</p>';
    const row=change.before[0],clock=esc(targetTime(row.start_ms)+' – '+targetTime(row.end_ms));
    const listen=VIDEO_ID.test(videoId||'')?'<a target="_blank" rel="noopener noreferrer" href="https://www.youtube.com/watch?v='+esc(videoId)+'&amp;t='+Math.floor(row.start_ms/1000)+'s">'+tr('listen')+'</a>':'';
    return '<section class="ml-vq-target-row"><h5>'+tr('editorialClass.'+change.classification)+(change.classification===EDITORIAL_MODEL_REVIEW?' · '+tr('editorialKind.'+change.editorial_kind):'')+'</h5>'+
      '<p>'+tr('sourceUnchanged')+' <bdi dir="ltr">'+clock+'</bdi> '+listen+'</p>'+
      '<div class="ml-vq-target-compare"><section><h5>'+tr('displayBefore')+'</h5><p dir="auto">'+esc(change.display_before)+'</p></section>'+
      '<section><h5>'+tr('displayAfter')+'</h5><p dir="auto">'+esc(change.display_after)+'</p></section></div>'+
      '<p>'+tr('rowOnly')+'</p></section>';
  }
  function targetTime(ms) {
    if(!Number.isSafeInteger(ms)||ms<0)return '?';
    return Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0')+'.'+String(ms%1000).padStart(3,'0');
  }
  function modelReviewSummaryHtml(item,{t,esc}){
    if(!modelReviewMode(item))return '';
    const tr=(k,p)=>esc(t('videoQueue.repair.targeted.modelReview.'+k,p));
    const reported=item.model_review_status||item.review_status||(item.status==='requested'?'requested':null), receipt=item.review,ledger=item.evidence?.model_review_ledger;
    const ids=item.evidence?.changes?.map(c=>c.operation_id)||[];
    const status=reported==='pass'&&!exactModelReceipt(item,receipt,ids)?'unknown':reported;
    const counts=ledger?.counts;
    const validCounts=counts&&['rows','gaps','mismatches','operations'].every(k=>Number.isSafeInteger(counts[k])&&counts[k]>=0);
    return '<section class="ml-vq-target-row"><h5>'+tr('title')+'</h5><p>'+tr('notHuman')+'</p>'+
      '<p>'+tr('reviewer')+': <bdi dir="ltr">'+esc(item.reviewer_id||'')+'</bdi></p>'+
      '<p role="status">'+tr('status.'+(['pending','pass','hold','requested','reviewing'].includes(status)?status:'unknown'))+'</p>'+
      (validCounts?'<p>'+tr('coverage',counts)+'</p>':'')+
      (sha256(ledger?.ledger_sha256)?'<p>'+tr('ledgerHash')+': <bdi dir="ltr">'+esc(ledger.ledger_sha256)+'</bdi></p>':'')+
      (Array.isArray(ledger?.blockers)&&ledger.blockers.length?'<details open><summary>'+tr('blockers',{n:ledger.blockers.length})+'</summary><pre dir="auto">'+esc(JSON.stringify(ledger.blockers,null,2))+'</pre></details>':'')+
      (receipt?.evidence_type===EDITORIAL_MODEL_REVIEW?'<p>'+tr('changes',{n:Array.isArray(receipt.checked_change_ids)?receipt.checked_change_ids.length:0})+'</p><p>'+tr('items',{n:Array.isArray(receipt.checked_item_ids)?receipt.checked_item_ids.length:0})+'</p>':'')+'</section>';
  }
  function reviewerSelectorHtml(items,{t,esc},attribute){
    const reviewers=reviewerOptions(items);
    if(!reviewers.length)return '';
    const tr=k=>esc(t('videoQueue.repair.targeted.modelReview.'+k));
    return '<label>'+tr('select')+' <select '+attribute+'><option value="">'+tr('default')+'</option>'+
      reviewers.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.label||x.id)+' · '+esc(x.id)+'</option>').join('')+'</select></label><p>'+tr('selectHint')+'</p>';
  }
  function targetedPanelHtml(state,{t,esc}) {
    const r=state.repair;
    const tr=(k,p)=>esc(t('videoQueue.repair.targeted.'+k,p));
    const btn=(action,k)=>'<button type="button" data-vq-repair-action="'+action+'">'+tr(k)+'</button>';
    const showRows=rows=>Array.isArray(rows)&&rows.length?rows.map(row=>'<div class="ml-vq-target-row"><bdi dir="ltr">'+esc(targetTime(row.start_ms)+' – '+targetTime(row.end_ms))+'</bdi>'+((VIDEO_ID.test(state.video_id||'')&&Number.isSafeInteger(row.start_ms)&&row.start_ms>=0)?' <a target="_blank" rel="noopener noreferrer" href="https://www.youtube.com/watch?v='+esc(state.video_id)+'&amp;t='+Math.floor(row.start_ms/1000)+'s">'+tr('listen')+'</a>':'')+'<p dir="auto">'+esc(row.text||'')+'</p>'+
      (Array.isArray(row.words)&&row.words.length?'<details><summary>'+tr('words',{n:row.words.length})+'</summary><ul>'+row.words.map(w=>'<li><bdi dir="auto">'+esc(w.word||'')+'</bdi> <bdi dir="ltr">'+esc(targetTime(w.start_ms)+' – '+targetTime(w.end_ms))+'</bdi></li>').join('')+'</ul></details>':'<small>'+tr('noWords')+'</small>')+'</div>').join(''):'<p>'+tr('emptyRows')+'</p>';
    if(!targetedState(state))return r?.mode===TARGETED_MODE?'<p role="status">'+tr('unavailable')+'</p>':'';
    let html='<div class="ml-vq-targeted"><h4>'+tr('title')+'</h4><p>'+tr('note')+'</p>';
    if(state.can_request&&Array.isArray(state.source_rows)&&state.source_rows.length) {
      html+='<details><summary>'+tr('chooseRows',{n:state.source_rows.length})+'</summary><p>'+tr('chooseHint')+'</p><div class="ml-vq-target-scope">'+
        state.source_rows.map(row=>Number.isSafeInteger(row.parent_row_index)&&row.parent_row_index>=0&&sha256(row.before_row_sha256)?
          '<label class="ml-vq-target-row"><span><bdi dir="ltr">#'+esc(row.parent_row_index+1)+' · '+esc(targetTime(row.start_ms)+' – '+targetTime(row.end_ms))+'</bdi> <span dir="auto">'+esc(row.text||'')+'</span></span><select data-vq-target-row="'+esc(row.parent_row_index)+'"><option value="">'+tr('notSelected')+'</option>'+TARGETED_ISSUES.map(issue=>'<option value="'+issue+'">'+tr('issue.'+issue)+'</option>').join('')+'</select></label>':'').join('')+
        '</div>'+reviewerSelectorHtml(state.model_review_enabled===true?state.model_reviewers:[],{t,esc},'data-vq-target-reviewer')+btn('targetRequest','request')+'</details>';
    }
    if(r?.mode===TARGETED_MODE) {
      const changes=targetChanges(state), ids=changeIds(state);
      html+='<p role="status">'+esc(t(r.status==='staged'?'videoQueue.repair.targeted.staged':'videoQueue.repair.status.'+r.status))+'</p>'+(!modelReviewMode(r)?'<p role="status">'+tr('reviewState.'+(['pending','pass','hold'].includes(r.review_status)?r.review_status:'unknown'))+'</p>':'')+
        '<dl class="ml-vq-repair-ids"><dt>'+tr('revision')+'</dt><dd>'+esc(state.current_revision)+'</dd>'+
        (sha256(r.evidence_sha256)?'<dt>'+tr('evidenceHash')+'</dt><dd><bdi dir="ltr">'+esc(r.evidence_sha256)+'</bdi></dd>':'')+
        (sha256(r.review_sha256)?'<dt>'+tr('reviewHash')+'</dt><dd><bdi dir="ltr">'+esc(r.review_sha256)+'</bdi></dd>':'')+'</dl>';
      if(changes.length) html+='<ol class="ml-vq-target-changes">'+changes.map(c=>'<li><strong dir="auto">'+esc(c.kind||'')+' · '+esc(c.operation_id||'')+'</strong><p dir="auto">'+esc(c.reason||'')+'</p>'+
        editorialChangeHtml(c,showRows,tr,esc,state.video_id)+
        (c.evidence_refs||c.observations?'<details><summary>'+tr('evidence')+'</summary><pre dir="auto">'+esc(JSON.stringify({refs:c.evidence_refs,observations:c.observations||(r.evidence?.observations||[]).filter(o=>Array.isArray(c.evidence_refs)&&c.evidence_refs.includes(o.id))},null,2))+'</pre></details>':'')+
        (r.status==='staged'&&r.review_status==='pending'&&!modelReviewMode(r)&&r.evidence?.review_gate==='human_audio'&&ids?'<label><input type="checkbox" data-vq-target-checked="'+esc(c.operation_id)+'"> '+tr('checked')+'</label>':'')+'</li>').join('')+'</ol>';
      html+=modelReviewSummaryHtml(r,{t,esc});
      if(r.review)html+='<details><summary>'+tr('reviewHash')+'</summary><pre dir="auto">'+esc(JSON.stringify(r.review,null,2))+'</pre></details>';
      if(r.evidence?.review_gate)html+='<p>'+tr('gate')+': '+tr('gateType.'+(REVIEW_GATES.includes(r.evidence.review_gate)?r.evidence.review_gate:'unknown'))+'</p>';
      if(r.status==='staged'&&r.review_status==='pending'&&!modelReviewMode(r)&&r.evidence?.review_gate==='human_audio'&&ids&&sha256(r.evidence_sha256))html+='<p>'+tr('humanOnly')+'</p><label><input type="checkbox" data-vq-target-human> '+tr('humanAck')+'</label><label>'+tr('findings')+' <textarea data-vq-target-findings maxlength="500" rows="3" required></textarea></label>'+
        '<div class="ml-actions">'+btn('targetPass','pass')+btn('targetHold','hold')+'</div>';
      if(targetedReady(state))html+='<p>'+tr('readyHint')+'</p><div class="ml-actions">'+btn('confirm','confirm')+btn('batchAdd','batchAdd')+'</div>';
      if(state.can_rollback===true&&r.status==='applied'&&sha256(r.previous_asr_sha256)&&r.new_asr_sha256===state.current_asr_sha256&&idValue(r.owner_token))html+='<p>'+tr('rollbackHint')+'</p>'+btn('rollback','rollback');
    }
    return html+'</div>';
  }

  const INGRESS='/api/mentor-archive/targeted-ingress';
  const ingressId=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,96}$/.test(v);
  const ingressRequestId=v=>ingressId(v)&&v.length>=16;
  function ingressRegistration(value) {
    if(typeof value!=='string'||value.length>24000)return null;
    let x;try{x=JSON.parse(value);}catch{return null;}
    const keys=(v,allowed)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>allowed.includes(k));
    const str=(v,max,min=1)=>typeof v==='string'&&v.trim().length>=min&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
    if(!keys(x,['request_id','device_id','meta','source_rows','reason','review_mode','reviewer_id'])||!ingressRequestId(x.request_id)||!ingressRequestId(x.device_id)||!str(x.reason,240))return null;
    if(x.review_mode!==undefined||x.reviewer_id!==undefined){
      if(x.review_mode===EDITORIAL_MODEL_REVIEW){if(!exactReviewerId(x.reviewer_id))return null;}
      else if(![undefined,'standard'].includes(x.review_mode)||x.reviewer_id!=null)return null;
    }
    const m=x.meta;
    if(!keys(m,['video_id','position','playlist_id','playlist','title','url','duration_sec','sha256','channel'])||
      !VIDEO_ID.test(m.video_id||'')||m.url!=='https://www.youtube.com/watch?v='+m.video_id||!sha256(m.sha256)||
      !/^[\w-]{8,96}$/.test(m.playlist_id||'')||!str(m.playlist,240,0)||!str(m.title,500)||!str(m.channel,240,0)||
      !Number.isSafeInteger(m.position)||m.position<=0||!Number.isFinite(m.duration_sec)||m.duration_sec<=0||m.duration_sec>43200)return null;
    const scope=x.source_rows;
    if(!Array.isArray(scope)||!scope.length||scope.length>12)return null;
    let previous=-1;
    for(const row of scope){
      if(!keys(row,['parent_row_index','before_row_sha256','issue_code'])||!Number.isSafeInteger(row.parent_row_index)||row.parent_row_index<=previous||
        !sha256(row.before_row_sha256)||!TARGETED_ISSUES.includes(row.issue_code))return null;
      previous=row.parent_row_index;
    }
    return x;
  }
  function ingressIds(item) {
    const changes=item?.evidence?.changes;
    if(!Array.isArray(changes)||!changes.length)return null;
    const ids=changes.map(c=>c.operation_id);
    return ids.every(ingressId)&&new Set(ids).size===ids.length&&changes.every(c=>validEditorialChange(c)&&(c.classification!==EDITORIAL_MODEL_REVIEW||modelReviewMode(item)))?ids:null;
  }
  function ingressReady(item){
    const ids=ingressIds(item), gate=item?.evidence?.review_gate, review=item?.review;
    if(!item||item.status!=='staged'||item.review_status!=='pass'||!ingressRequestId(item.request_id)||!idValue(item.owner_token)||
      !sha256(item.candidate_sha256)||!sha256(item.evidence_sha256)||!sha256(item.review_sha256)||!ids||
      !REVIEW_GATES.includes(gate)||review?.verdict!=='pass'||review.candidate_sha256!==item.candidate_sha256||review.evidence_sha256!==item.evidence_sha256||
      !Array.isArray(review.checked_change_ids)||review.checked_change_ids.length!==ids.length||new Set(review.checked_change_ids).size!==ids.length||!ids.every(id=>review.checked_change_ids.includes(id)))return false;
    if(modelReviewMode(item))return item.model_review_enabled===true&&item.model_reviewer_active===true&&review.parent_sha256===item.meta?.sha256&&exactModelReceipt(item,review,ids);
    const fullRequired=ingressFullRequired(item);
    if(['exact_duplicate','independent_ctc'].includes(gate)&&!fullRequired){
      if(sourceCoverageVerified(item.evidence))return review.evidence_type===item.evidence.full_source_coverage.gate&&review.source_review_gate===item.evidence.full_source_coverage.gate&&review.human_audio_verified===false&&review.full_source_independent_verified===true;
      return item.standard_ready===true&&review.evidence_type===gate&&review.human_audio_verified===false;
    }
    return review?.evidence_type==='human_audio'&&review.human_audio_verified===true&&(!fullRequired||review.full_source_audio_reviewed===true);
  }
  function ingressMutation(action,item,{requestId,checkedIds,human=false,full=false,findings}={}){
    if(!ingressRequestId(item?.request_id))return null;
    const route=INGRESS+'/'+encodeURIComponent(item.request_id);
    if(action==='activate'&&ingressReady(item))return [route+'/confirm',{candidate_sha256:item.candidate_sha256,evidence_sha256:item.evidence_sha256,review_sha256:item.review_sha256,owner_token:item.owner_token}];
    if(action==='cancel'&&['requested','source_stored','staged'].includes(item.status)&&idValue(item.owner_token))return [route+'/cancel',{owner_token:item.owner_token}];
    if(['pass','hold'].includes(action)&&item.status==='staged'&&item.review_status==='pending'&&!modelReviewMode(item)&&sha256(item.candidate_sha256)&&sha256(item.evidence_sha256)&&
       ingressRequestId(requestId)&&human===true&&typeof findings==='string'&&findings.trim()&&findings.trim().length<=500){
      const ids=ingressIds(item), fullRequired=ingressFullRequired(item);
      if(!ids||!Array.isArray(checkedIds)||checkedIds.length!==ids.length||new Set(checkedIds).size!==ids.length||!ids.every(id=>checkedIds.includes(id))||action==='pass'&&fullRequired&&!full)return null;
      return [route+'/review',{request_id:requestId,candidate_sha256:item.candidate_sha256,evidence_sha256:item.evidence_sha256,
        checked_change_ids:ids,verdict:action,evidence_type:'human_audio',findings:findings.trim(),full_source_audio_reviewed:full===true}];
    }
    return null;
  }
  function ingressDraftHref(url){
    if(typeof url!=='string'||url.length>2000)return null;
    try{const parsed=new URL(url,'https://linguistpro.kolosei.com');
      return parsed.origin==='https://linguistpro.kolosei.com'&&parsed.pathname==='/mediatheque.html'&&/^mb_[a-f0-9]{32}$/.test(parsed.searchParams.get('mentor_request')||'')&&[...parsed.searchParams].length===1&&!parsed.hash?parsed.pathname+parsed.search:null;
    }catch{return null;}
  }
  function ingressItemHtml(item,{t,esc}){
    const it=(k,p)=>esc(t('videoQueue.repair.ingress.'+k,p)), tr=(k,p)=>esc(t('videoQueue.repair.targeted.'+k,p));
    const btn=(action,key)=>'<button type="button" data-vq-ingress-action="'+action+'">'+it(key)+'</button>';
    const m=item.meta||{}, ids=ingressIds(item), gate=item.evidence?.review_gate;
    const fullRequired=ingressFullRequired(item);
    const showRows=rows=>Array.isArray(rows)&&rows.length?rows.map(row=>'<div class="ml-vq-target-row"><bdi dir="ltr">'+esc(targetTime(row.start_ms)+' – '+targetTime(row.end_ms))+'</bdi>'+
      ((VIDEO_ID.test(m.video_id||'')&&Number.isSafeInteger(row.start_ms)&&row.start_ms>=0)?' <a target="_blank" rel="noopener noreferrer" href="https://www.youtube.com/watch?v='+esc(m.video_id)+'&amp;t='+Math.floor(row.start_ms/1000)+'s">'+tr('listen')+'</a>':'')+
      '<p dir="auto">'+esc(row.text||'')+'</p>'+(Array.isArray(row.words)&&row.words.length?'<details><summary>'+tr('words',{n:row.words.length})+'</summary><ul>'+row.words.map(w=>'<li><bdi dir="auto">'+esc(w.word||'')+'</bdi> <bdi dir="ltr">'+esc(targetTime(w.start_ms)+' – '+targetTime(w.end_ms))+'</bdi></li>').join('')+'</ul></details>':'<small>'+tr('noWords')+'</small>')+'</div>').join(''):'<p>'+tr('emptyRows')+'</p>';
    const field=(label,v)=>v?'<dt>'+label+'</dt><dd><bdi dir="ltr">'+esc(v)+'</bdi></dd>':'';
    let html='<h4 dir="auto">'+esc(m.title||m.video_id||item.request_id)+'</h4><p role="status">'+it('status.'+(['requested','source_stored','staged','admitted','cancelled'].includes(item.status)?item.status:'unknown'))+'</p>'+
      '<p>'+it('inertNote')+'</p><dl class="ml-vq-repair-ids">'+field(it('requestId'),item.request_id)+field(it('device'),item.device_id)+field(it('sourceHash'),m.sha256)+field(it('candidateHash'),item.candidate_sha256)+field(tr('evidenceHash'),item.evidence_sha256)+field(tr('reviewHash'),item.review_sha256)+field(it('asset'),item.asset_id)+field(it('draft'),item.batch_id)+'</dl>';
    if(Array.isArray(item.scope))html+='<details><summary>'+it('scope',{n:item.scope.length})+'</summary><ul>'+item.scope.map(r=>'<li><bdi dir="ltr">#'+esc(r.parent_row_index+1)+'</bdi> '+tr('issue.'+(TARGETED_ISSUES.includes(r.issue_code)?r.issue_code:'other'))+' <small dir="ltr">'+esc(r.before_row_sha256)+'</small></li>').join('')+'</ul></details>';
    if(item.parent)html+='<details><summary>'+it('parentPins')+'</summary><pre dir="auto">'+esc(JSON.stringify(item.parent,null,2))+'</pre></details>';
    html+=modelReviewSummaryHtml(item,{t,esc});
    if(item.evidence){
      html+='<p>'+it(modelReviewMode(item)&&ids&&exactModelReceipt(item,item.review,ids)?'parentEditorialReviewed':sourceCoverageVerified(item.evidence)?'parentIndependent':item.standard_ready===true?'parentReady':'parentUnverified')+'</p><p>'+tr('gate')+': '+tr('gateType.'+(REVIEW_GATES.includes(gate)?gate:'unknown'))+'</p>'+
        (!modelReviewMode(item)?'<p role="status">'+tr('reviewState.'+(['pending','pass','hold'].includes(item.review_status)?item.review_status:'unknown'))+'</p>':'');
      if(item.evidence.full_source_coverage)html+='<details><summary>'+it('coverage')+(sourceCoverageVerified(item.evidence)?' · '+tr('gateType.'+item.evidence.full_source_coverage.gate):'')+'</summary><pre dir="auto">'+esc(JSON.stringify(item.evidence.full_source_coverage,null,2))+'</pre></details>';
      if(ids)html+='<ol class="ml-vq-target-changes">'+item.evidence.changes.map(c=>'<li><strong>'+esc(c.kind||'')+' · '+esc(c.operation_id)+'</strong><p dir="auto">'+esc(c.reason||'')+'</p>'+editorialChangeHtml(c,showRows,tr,esc,m.video_id)+
        '<details><summary>'+tr('evidence')+'</summary><pre dir="auto">'+esc(JSON.stringify({refs:c.evidence_refs,observations:(item.evidence.observations||[]).filter(o=>(c.evidence_refs||[]).includes(o.id))},null,2))+'</pre></details>'+
        (item.status==='staged'&&item.review_status==='pending'&&!modelReviewMode(item)?'<label><input type="checkbox" data-vq-ingress-checked="'+esc(c.operation_id)+'"> '+tr('checked')+'</label>':'')+'</li>').join('')+'</ol>';
      if(item.review)html+='<details><summary>'+tr('reviewHash')+'</summary><pre dir="auto">'+esc(JSON.stringify(item.review,null,2))+'</pre></details>';
      if(item.status==='staged'&&item.review_status==='pending'&&!modelReviewMode(item)&&ids&&sha256(item.evidence_sha256)){
        html+='<p>'+tr('humanOnly')+'</p><label><input type="checkbox" data-vq-ingress-human> '+tr('humanAck')+'</label>'+
          (fullRequired?'<p>'+it('fullRequired')+'</p><label><input type="checkbox" data-vq-ingress-full> '+it('fullAck')+'</label>':'')+
          '<label>'+tr('findings')+' <textarea data-vq-ingress-findings maxlength="500" rows="3"></textarea></label><div class="ml-actions">'+btn('pass','pass')+btn('hold','hold')+'</div>';
      }
    }
    if(ingressReady(item))html+='<p>'+it('activationNote')+'</p>'+btn('activate','activate')+' '+btn('select','select');
    if(['requested','source_stored','staged'].includes(item.status)&&item.owner_token)html+=' '+btn('cancel','cancel');
    const href=item.status==='admitted'&&ingressDraftHref(item.url);
    if(href)html+='<p><a target="_blank" rel="noopener noreferrer" href="'+esc(href)+'">'+it('openDraft')+'</a></p>';
    return html;
  }
  function repairPanelHtml(state, {t,esc}) {
    const label=(k,p)=>esc(t('videoQueue.repair.'+k,p));
    const field=(k,v)=>v?'<dt>'+label(k)+'</dt><dd><bdi dir="ltr">'+esc(v)+'</bdi></dd>':'';
    const btn=(action,k)=>'<button type="button" data-vq-repair-action="'+action+'">'+label(k)+'</button>';
    const r=state.repair, status=r?.status;
    if(!supportedRepairMode(r))return '<p role="status">'+label('targeted.unavailable')+'</p>'+btn('refresh','refresh');
    const active=['requested','staged'].includes(status);
    const targeted=r?.mode===TARGETED_MODE;
    const old=r?.previous_asr_sha256||state.current_asr_sha256;
    const before=r?.evidence?.before, after=r?.evidence?.after;
    return '<strong dir="auto">'+esc(state.title||state.video_id)+'</strong><p>'+label('scope')+'</p><dl class="ml-vq-repair-ids">'+
      field('job',state.job_id)+field('old',old)+field('candidate',r?.new_asr_sha256)+field('request',r?.request_id)+
      field('archive',state.can_resume?state.archive_sha256:null)+'</dl>'+
      (status&&!targeted?'<p role="status">'+label('status.'+status)+'</p>':'')+
      (r?.reason?'<p>'+label('reason')+': <span dir="auto">'+esc(r.reason)+'</span></p>':'')+
      (before&&after?'<p>'+label('compare',{old:before.segments,new:after.segments,oldGaps:before.gaps,newGaps:after.gaps})+' '+label('notVerified')+'</p>':'')+
      (status==='requested'?'<p>'+label('worker')+'</p>':'')+
      (state.can_request?'<label>'+label('reason')+' <textarea maxlength="240" rows="2" required data-vq-repair-reason></textarea></label><p>'+label('requestMeaning')+'</p>':'')+
      (status==='staged'&&!targeted?'<p>'+label('confirmMeaning')+'</p>':'')+
      (state.can_resume?'<p>'+label('resumeMeaning')+'</p>':'')+
      '<div class="ml-actions">'+btn('refresh','refresh')+(state.can_request?(targetedState(state)?btn('request','targeted.standardRequest'):btn('request','requestButton')):'')+
      (state.can_confirm&&status==='staged'&&r?.owner_token&&!targeted?btn('confirm','confirmButton'):'')+(active&&r?.owner_token?btn('cancel','cancelButton'):'')+
      (state.can_resume?btn('resume','resumeButton'):'')+'</div>'+targetedPanelHtml(state,{t,esc});
  }

  function repairMutation(action,state,{requestId,reason,choices,checkedIds,human=false,findings,reviewerId=''}={}) {
    const job='/api/media-queue/jobs/'+encodeURIComponent(state.job_id), base=job+'/asr-repairs';
    const r=state.repair, rid=r&&base+'/'+encodeURIComponent(r.request_id);
    if(!supportedRepairMode(r))return null;
    if(action==='targetRequest'&&state.can_request&&requestId&&typeof reason==='string'&&reason.trim()&&reason.trim().length<=240){
      const scope=targetedScope(state,choices);
      if(scope){
        if(reviewerId&&(state.model_review_enabled!==true||!exactReviewerId(reviewerId)||!reviewerOptions(state.model_reviewers).some(x=>x.id===reviewerId)))return null;
        return [base,{request_id:requestId,expected_asr_sha256:state.current_asr_sha256,expected_revision:state.current_revision,reason:reason.trim(),mode:TARGETED_MODE,source_rows:scope,...(reviewerId?{review_mode:EDITORIAL_MODEL_REVIEW,reviewer_id:reviewerId}:{})}];
      }
    }
    if(r?.mode===TARGETED_MODE){
      if(action==='confirm'&&targetedReady(state))
        return [rid+'/confirm',{owner_token:r.owner_token,expected_asr_sha256:r.previous_asr_sha256,candidate_asr_sha256:r.new_asr_sha256,expected_revision:state.current_revision,evidence_sha256:r.evidence_sha256,review_sha256:r.review_sha256}];
      if(['targetPass','targetHold'].includes(action)&&targetedState(state)&&r.status==='staged'&&r.review_status==='pending'&&!modelReviewMode(r)&&r.evidence?.review_gate==='human_audio'&&sha256(r.evidence_sha256)&&sha256(r.new_asr_sha256)&&r.previous_asr_sha256===state.current_asr_sha256&&requestId&&human===true&&typeof findings==='string'&&findings.trim()&&findings.trim().length<=500){
        const ids=changeIds(state);
        if(ids&&Array.isArray(checkedIds)&&checkedIds.length===ids.length&&new Set(checkedIds).size===ids.length&&ids.every(id=>checkedIds.includes(id)))
          return [rid+'/review',{request_id:requestId,expected_asr_sha256:r.previous_asr_sha256,candidate_asr_sha256:r.new_asr_sha256,evidence_sha256:r.evidence_sha256,checked_change_ids:ids,verdict:action==='targetPass'?'pass':'hold',evidence_type:'human_audio',findings:findings.trim()}];
      }
      if(action==='rollback'&&targetedState(state)&&state.can_rollback===true&&r.status==='applied'&&r.new_asr_sha256===state.current_asr_sha256&&sha256(r.previous_asr_sha256)&&r.owner_token&&requestId)
        return [rid+'/rollback',{rollback_request_id:requestId,expected_current_sha256:state.current_asr_sha256,expected_revision:state.current_revision,previous_asr_sha256:r.previous_asr_sha256,owner_token:r.owner_token}];
      if(action!=='cancel'&&action!=='resume'&&!(action==='request'&&state.can_request&&['applied','cancelled'].includes(r.status)))return null;
    }
    if(action==='request'&&state.can_request&&requestId&&typeof reason==='string'&&reason.trim()&&reason.trim().length<=240)
      return [base,{request_id:requestId,expected_asr_sha256:state.current_asr_sha256,reason:reason.trim()}];
    if(action==='confirm'&&state.can_confirm&&r?.status==='staged'&&r.owner_token&&r.new_asr_sha256)
      return [rid+'/confirm',{owner_token:r.owner_token,expected_asr_sha256:r.previous_asr_sha256,candidate_asr_sha256:r.new_asr_sha256}];
    if(action==='cancel'&&['requested','staged'].includes(r?.status)&&r.owner_token)
      return [rid+'/cancel',{owner_token:r.owner_token}];
    if(action==='resume'&&state.can_resume&&state.archive_sha256)
      return [job+'/asr-repair-resume',{expected_asr_sha256:state.current_asr_sha256,expected_archive_sha256:state.archive_sha256}];
    return null;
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
      canWithdraw(job) ? `<a class="ml-primary ml-vq-download" href="${job.mentor && job.published_slug ? '/library.html?public_corpus=' + encodeURIComponent(job.published_slug) + '&amp;public_work=' + encodeURIComponent(job.published_work_id) : DAILY_HREF}">${esc(t('videoQueue.openMaterial'))}</a>` : '',
      job.status === 'needs_review' ? '<button type="button" data-vq-mentor="orders">'+esc(globalThis.LpMentor.orders())+'</button>' : '',
      canWithdraw(job) ? `<button type="button" data-vq="withdraw" data-id="${id}">${esc(t('videoQueue.withdraw'))}</button>` : '',
      HAS_ASR.includes(job.status) ? `<a class="${job.status === 'asr_ready' ? 'ml-primary ' : ''}ml-vq-download" href="/api/media-queue/jobs/${id}/asr-zip" download>${esc(t('videoQueue.download'))}</a>` : '',
    ].join('');
    return `<li class="ml-vq-row" data-status="${esc(job.status)}"><div class="ml-vq-main">`
      + `<span class="ml-vq-mark" aria-hidden="true">${MARK[job.status] || '✕'}</span>`
      + `<div><a class="ml-vq-name" dir="auto" href="${esc(job.url)}" target="_blank" rel="noopener">${esc(name)}</a>`
      + (job.title_ru ? `<p class="ml-vq-tr" dir="auto">${esc(job.title_ru)}</p>` : '')
      + (meta ? `<small>${meta}</small>` : '')
      + `<p class="ml-vq-status">${esc(job.status==='needs_review'?globalThis.LpMentor.review():localizedJobStatus(job,t))}</p>`
      + (hint ? `<p class="ml-vq-hint" dir="auto">${esc(t(hint, { code: job.error_code, detail: job.error_detail || '' }))}</p>` : '')
      + (['dot_taken','publishing','published'].includes(job.status) ? `<button type="button" data-vq-review="${id}" aria-expanded="false" aria-controls="vq-review-${id}">${esc(t('videoQueue.reviewOpen'))}</button><section id="vq-review-${id}" class="ml-vq-review" hidden></section>` : '')
      + (job.owner_asr_repair&&!['published','withdrawn','cancelled','owner_deleted'].includes(job.status)?`<button type="button" data-vq-repair="${id}" aria-expanded="false" aria-controls="vq-repair-${id}">${esc(t('videoQueue.repair.open'))}</button><section id="vq-repair-${id}" class="ml-vq-repair ml-vq-review" hidden></section>`:'')
      + `</div></div>${actions ? `<div class="ml-actions">${actions}</div>` : ''}</li>`;
  }

  // Calendar days use the reader's local timezone, just like the displayed clock.
  function dayKey(value) {
    if (!value) return 'unknown';
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? 'unknown' : [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
  }
  const historyJob = row => ['published', 'cancelled', 'withdrawn', 'owner_deleted'].includes(row.status);
  function calendarGroups(rows, name) {
    const groups = new Map();
    for (const row of rows) {
      const key = name === 'queue' && !historyJob(row) ? 'now' : dayKey(name === 'candidates' ? row.published_at : row.created_at);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    return [...groups].sort(([a], [b]) => a === b ? 0 : a === 'now' || b === 'unknown' ? -1 : b === 'now' || a === 'unknown' ? 1 : b.localeCompare(a))
      .map(([key, items]) => ({ key, rows: items }));
  }
  function dayLabel(key, reference, locale, ui) {
    if (key === 'now' || key === 'unknown') return ui(key);
    const d = new Date(key + 'T12:00:00'), today = new Date(reference), yesterday = new Date(reference);
    yesterday.setDate(yesterday.getDate() - 1);
    const prefix = key === dayKey(today) ? ui('today') : key === dayKey(yesterday) ? ui('yesterday') : '';
    const text = d.toLocaleDateString(locale, { day: 'numeric', month: 'long', ...(!prefix ? { weekday: 'short' } : {}), ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) });
    return prefix ? prefix + ', ' + text : text;
  }
  const VIEW_KEY = 'lp.videoQueue.calendar.v1';
  const DAY_SIZE = 4;
  let rememberedView = null;
  function readView() {
    try { return JSON.parse(sessionStorage.getItem(VIEW_KEY)) || rememberedView; } catch (_) { return rememberedView; }
  }
  function writeView(value) {
    rememberedView = value;
    try { sessionStorage.setItem(VIEW_KEY, JSON.stringify(value)); } catch (_) { /* Session-only fallback when storage is unavailable. */ }
  }

  // ctx: { api, t, esc, showDialog, formActions, announce, dialog, body }
  function open(ctx, { prefill = null } = {}) {
    const { api, t, esc } = ctx;
    if (current) current.stop();
    const saved = readView();
    // Freeze relative headings while the dialog is open: midnight never rearranges reading.
    const referenceDay = Date.now();
    const locale = typeof document !== 'undefined' ? document.documentElement.lang || 'ru' : 'ru';
    let timer = null, tab = !prefill && TABS.includes(saved?.tab) ? saved.tab : 'queue', stopped = false;
    const q = sel => ctx.body.querySelector(sel);
    const all = sel => (ctx.body.querySelectorAll ? Array.from(ctx.body.querySelectorAll(sel)) : []);
    const LIST = { queue: '#ml-vq-list', candidates: '#ml-vq-cands', channels: '#ml-vq-channels', corrections: '#ml-vq-corr' };
    const views = Object.fromEntries(TABS.map(name => [name, { search: '', filter: 'all', page: 0, days: 7, opened: {}, limits: {}, scroll: 0, anchor: null, ...saved?.views?.[name], matchClosed: {} }]));
    if (saved?.referenceDay !== dayKey(referenceDay)) for (const view of Object.values(views)) view.initialized = false;
    const records = {}, painted = {}, repairPanels = new WeakMap(), repairLoads = new WeakMap();
    const exactBatch=new Map();
    let batchBusy=false;
    const batchLabel=(k,p)=>esc(t('videoQueue.repair.targeted.'+k,p));
    function paintExactBatch() {
      const area=q('[data-vq-target-batch]');
      if(!area)return;
      area.hidden=!exactBatch.size;
      area.innerHTML=exactBatch.size?'<h4>'+batchLabel('batchTitle',{n:exactBatch.size})+'</h4><p>'+batchLabel('batchNote')+'</p><ul>'+
        [...exactBatch.values()].map(entry=>'<li><strong dir="auto">'+esc(entry.title)+'</strong> <bdi>'+esc(entry.job_id)+'</bdi><small>'+batchLabel('batchHashes')+' <bdi dir="ltr">'+esc(entry.body.expected_asr_sha256)+' → '+esc(entry.body.candidate_asr_sha256)+'</bdi></small><small>'+batchLabel('revision')+' '+esc(entry.body.expected_revision)+' · '+batchLabel('evidenceHash')+' <bdi dir="ltr">'+esc(entry.body.evidence_sha256)+'</bdi> · '+batchLabel('reviewHash')+' <bdi dir="ltr">'+esc(entry.body.review_sha256)+'</bdi></small><small>'+batchLabel('batchChanges')+' <bdi dir="ltr">'+esc(entry.change_ids.join(', '))+'</bdi></small><button type="button" data-vq-target-remove="'+esc(entry.job_id)+'"'+(batchBusy?' disabled':'')+'>'+batchLabel('remove')+'</button></li>').join('')+
        '</ul><button type="button" data-vq-target-submit'+(batchBusy?' disabled':'')+'>'+batchLabel('batchConfirm',{n:exactBatch.size})+'</button>':'';
    }
    async function applyExactBatch(){
      if(batchBusy||!exactBatch.size||stopped)return;
      const fixed=[...exactBatch.values()];batchBusy=true;paintExactBatch();
      let applied=0;
      try{
        for(const entry of fixed){
          if(stopped)break;
          // Re-read solely to compare to the exact owner-selected snapshot. Never replace it
          // with a newly fetched candidate, generation, token, or new changes.
          const {status}=await api(repairBase(entry.job_id));
          const latest=batchEntry(status);
          if(stopped)break;
          if(!latest||JSON.stringify(latest)!==JSON.stringify(entry))throw Object.assign(new Error('MEDIA_ASR_REPAIR_STALE'),{code:'MEDIA_ASR_REPAIR_STALE'});
          await api(entry.path,entry.body);
          exactBatch.delete(entry.job_id);applied++;
        }
        if(!stopped)ctx.announce(t('videoQueue.repair.targeted.batchDone',{n:applied}));
      }catch(e){
        if(!stopped)ctx.announce(t('videoQueue.repair.targeted.batchStopped',{n:applied})+' '+ctx.errorText(e),true);
      }finally{
        batchBusy=false;
        if(!stopped){paintExactBatch();await refresh(true);}
      }
    }
    // Evidence-only first ingress: separate from the job queue, no auto-registration or publish.
    const ingressItems=new Map(), ingressSelected=new Map();
    let ingressBusy=false, pendingRegistration=null, ingressLoaded=false, ingressReqKey=null, ingressReviewers=[];
    const il=(k,p)=>esc(t('videoQueue.repair.ingress.'+k,p));
    function decorateIngress(item){
      if(!modelReviewMode(item))return item;
      const active=ingressReviewers.some(x=>x.id===item.reviewer_id)&&item.model_reviewer_active!==false;
      return {...item,model_review_enabled:item.model_review_enabled!==false&&ingressReviewers.length>0,model_reviewer_active:active};
    }
    function paintIngressBatch(){
      const area=q('[data-vq-ingress-batch]');if(!area)return;
      area.hidden=!ingressSelected.size;
      area.innerHTML=ingressSelected.size?'<h4>'+il('batchTitle',{n:ingressSelected.size})+'</h4><p>'+il('batchNote')+'</p><ul>'+
        [...ingressSelected.values()].map(e=>'<li><strong dir="auto">'+esc(e.title)+'</strong><small dir="ltr">'+esc(e.id)+'</small><small>'+il('candidateHash')+' '+esc(e.request[1].candidate_sha256)+'</small><small>'+batchLabel('evidenceHash')+' '+esc(e.request[1].evidence_sha256)+'</small><small>'+batchLabel('reviewHash')+' '+esc(e.request[1].review_sha256)+'</small><small>'+batchLabel('batchChanges')+' '+esc(e.ids.join(', '))+'</small><button type="button" data-vq-ingress-remove="'+esc(e.id)+'"'+(ingressBusy?' disabled':'')+'>'+il('remove')+'</button></li>').join('')+
        '</ul><button type="button" data-vq-ingress-submit-batch'+(ingressBusy?' disabled':'')+'>'+il('activateBatch',{n:ingressSelected.size})+'</button>':'';
    }
    function paintIngressItems(){
      const area=q('[data-vq-ingress-items]');if(!area)return;
      const expanded=new Set([...area.querySelectorAll('[data-vq-ingress-entry][open]')].map(x=>x.dataset.vqIngressEntry));
      area.innerHTML=ingressItems.size?[...ingressItems.values()].map(item=>'<details class="ml-vq-target-row" data-vq-ingress-entry="'+esc(item.request_id)+'"'+(expanded.has(item.request_id)?' open':'')+'><summary data-vq-ingress-open><bdi dir="auto">'+esc(item.meta?.title||item.meta?.video_id||item.request_id)+'</bdi> · '+il('status.'+(['requested','source_stored','staged','admitted','cancelled'].includes(item.status)?item.status:'unknown'))+'</summary><div data-vq-ingress-detail>'+(expanded.has(item.request_id)?ingressItemHtml(item,{t,esc}):'')+'</div></details>').join(''):'<p>'+il('empty')+'</p>';
      paintIngressBatch();
    }
    async function loadIngress({first=false}={}){
      const area=q('[data-vq-first-ingress]');if(!area||stopped)return;
      try{
        const {items,model_reviewers}=await api(INGRESS);
        if(stopped||!area.isConnected)return;
        if(!Array.isArray(items))throw new Error('MENTOR_TARGETED_DISABLED');
        ingressReviewers=reviewerOptions(model_reviewers);
        if(!ingressLoaded){
          area.innerHTML='<summary>'+il('title')+'</summary><p>'+il('intro')+'</p><label>'+il('paste')+' <textarea maxlength="24000" rows="5" data-vq-ingress-json dir="ltr"></textarea></label><div data-vq-ingress-reviewers></div><button type="button" data-vq-ingress-preview>'+il('preview')+'</button><div data-vq-ingress-registration hidden></div><p><button type="button" data-vq-ingress-refresh>'+il('refresh')+'</button></p><div data-vq-ingress-batch class="ml-vq-target-batch" hidden></div><div data-vq-ingress-items></div>';
          ingressLoaded=true;
        }
        const reviewArea=q('[data-vq-ingress-reviewers]'),oldReviewer=q('[data-vq-ingress-reviewer]')?.value||'';
        if(reviewArea){reviewArea.innerHTML=reviewerSelectorHtml(ingressReviewers,{t,esc},'data-vq-ingress-reviewer');const box=q('[data-vq-ingress-reviewer]');if(box&&ingressReviewers.some(x=>x.id===oldReviewer))box.value=oldReviewer;}
        ingressItems.clear();for(const item of items)if(ingressRequestId(item.request_id))ingressItems.set(item.request_id,decorateIngress(item));
        area.hidden=false;paintIngressItems();
      }catch(e){
        if(stopped)return;
        if(first||e?.code==='MENTOR_TARGETED_DISABLED'){area.hidden=true;ingressItems.clear();ingressSelected.clear();pendingRegistration=null;}
        else ctx.announce(ctx.errorText(e),true);
      }
    }
    function ingressEntry(item){
      const request=ingressMutation('activate',item);
      return request?{id:item.request_id,title:item.meta?.title||item.request_id,ids:ingressIds(item),request}:null;
    }
    async function applyIngressBatch(){
      if(ingressBusy||!ingressSelected.size||stopped)return;
      ingressBusy=true;paintIngressBatch();let admitted=0;
      try{
        for(const entry of [...ingressSelected.values()]){
          if(stopped)break;
          const {ingress}=await api(INGRESS+'/'+encodeURIComponent(entry.id));
          const current=ingressEntry(decorateIngress(ingress));
          if(stopped)break;
          if(!current||JSON.stringify(current)!==JSON.stringify(entry))throw new Error('MENTOR_TARGETED_STALE');
          // This action admits an asset and handoff draft, not a queue job or a lesson.
          await api(...entry.request);
          admitted++;ingressSelected.delete(entry.id);
        }
        if(!stopped)ctx.announce(t('videoQueue.repair.ingress.batchDone',{n:admitted}));
      }catch(e){if(!stopped)ctx.announce(t('videoQueue.repair.ingress.batchStopped',{n:admitted})+' '+ctx.errorText(e),true);}
      finally{ingressBusy=false;if(!stopped){await loadIngress();paintIngressBatch();}}
    }
    const repairBase = job=>'/api/media-queue/jobs/'+encodeURIComponent(job)+'/asr-repairs';
    async function loadRepair(panel,jobId,{preserveReason=false}={}) {
      const reason=preserveReason?panel.querySelector('[data-vq-repair-reason]')?.value:null;
      const token={};repairLoads.set(panel,token);
      try {
        const {status:state}=await api(repairBase(jobId));
        if(!panel.isConnected||panel.hidden||repairLoads.get(panel)!==token)return;
        if(state?.job_id!==jobId)throw Object.assign(new Error('MEDIA_ASR_REPAIR_STALE'),{code:'MEDIA_ASR_REPAIR_STALE'});
        const last=repairPanels.get(panel);
        repairPanels.set(panel,{state,requestId:last?.requestId,requestKind:last?.requestKind});
        panel.innerHTML=repairPanelHtml(state,{t,esc});
        const field=panel.querySelector('[data-vq-repair-reason]');
        if(field&&reason)field.value=reason;
      } catch(e) {
        if(panel.isConnected&&!panel.hidden&&repairLoads.get(panel)===token){repairPanels.delete(panel);panel.textContent=ctx.errorText(e);}
      }
    }
    let correctionHasMore = false, loadingOlder = false;
    const pageSize = 12;
    const ui = key => t('videoQueue.workspace.' + key);
    function remember() { writeView({ tab, views, referenceDay: dayKey(referenceDay), correctionDepth: (records.corrections || []).length || saved?.correctionDepth || 30 }); }
    function capture(name) {
      const list = q(LIST[name]), view = views[name];
      if (!list?.getBoundingClientRect || !list.children.length || list.clientHeight === 0) return;
      const top = list.getBoundingClientRect().top;
      const nodes = Array.from(list.querySelectorAll('[data-vq-key]'));
      const anchor = nodes.find(node => node.getBoundingClientRect().bottom > top && node.getBoundingClientRect().top >= top) || nodes.find(node => node.getBoundingClientRect().bottom > top);
      view.scroll = list.scrollTop;
      view.anchor = anchor ? { key: anchor.dataset.vqKey, offset: anchor.getBoundingClientRect().top - top } : null;
    }
    function restore(name) {
      const list = q(LIST[name]), view = views[name];
      if (!list?.getBoundingClientRect) return;
      list.scrollTop = view.scroll;
      const anchor = Array.from(list.querySelectorAll('[data-vq-key]')).find(node => node.dataset.vqKey === view.anchor?.key);
      if (anchor) list.scrollTop += anchor.getBoundingClientRect().top - list.getBoundingClientRect().top - view.anchor.offset;
    }
    function onScroll(event) {
      if (event.target === q(LIST[tab])) { capture(tab); remember(); }
    }
    function category(row, name) {
      if (name === 'channels') return row.last_error ? 'attention' : 'ready';
      if (name === 'corrections') return row.rolled_back_of ? 'archive' : 'ready';
      const status = row.status || row.job_status;
      if (String(status).startsWith('failed')) return 'attention';
      if (name === 'candidates' && (!status || REQUEUE.includes(status))) return 'ready';
      if (['published', 'cancelled', 'withdrawn', 'owner_deleted'].includes(status)) return 'archive';
      if (status === 'asr_ready') return 'ready';
      return 'active';
    }
    function paint(name, preserve = true) {
      if (preserve) capture(name);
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
      const list = q(LIST[name]);
      const render = row => renderers[name](row, { t, esc }).replace('<li ', '<li data-vq-key="' + esc(name + ':' + (row.job_id || row.video_id || row.batch_id || row.channel_id)) + '" ');
      let html;
      if (name === 'channels') html = filtered.slice(start, start + pageSize).map(render).join('');
      else {
        const groups = calendarGroups(filtered, name), matching = !!needle || view.filter !== 'all';
        const dated = groups.filter(group => group.key !== 'now');
        if (!view.initialized && dated.length) { view.opened[dated[0].key] = true; view.initialized = true; }
        const shown = matching ? groups : groups.filter(group => group.key === 'now' || dated.indexOf(group) < view.days);
        const more = (key, remaining) => '<button type="button" class="ml-vq-day-more" data-vq-more="' + esc(key) + '">' + esc(ui(key === 'now' ? 'moreNow' : 'moreDay')) + ' · ' + remaining + '</button>';
        html = shown.map(group => {
          const key = group.key, limit = view.limits[key] || DAY_SIZE;
          const rowsHtml = '<ul class="ml-vq-day-rows">' + group.rows.slice(0, limit).map(render).join('') + '</ul>' + (group.rows.length > limit ? more(key, group.rows.length - limit) : '');
          const heading = '<span class="ml-vq-day-label">' + esc(dayLabel(key, referenceDay, locale, ui)) + '</span><span class="ml-vq-day-count">' + esc(t('videoQueue.workspace.' + (name === 'corrections' ? 'batchCount' : 'videoCount'), { n: group.rows.length })) + '</span>';
          if (key === 'now') return '<li class="ml-vq-current"><div class="ml-vq-day-heading" data-vq-key="day:now">' + heading + '</div>' + rowsHtml + '</li>';
          const isOpen = matching ? !view.matchClosed[key] : !!view.opened[key];
          return '<li class="ml-vq-day"><details data-vq-day="' + esc(key) + '"' + (isOpen ? ' open' : '') + '><summary data-vq-key="day:' + esc(key) + '">' + heading + '</summary>' + rowsHtml + '</details></li>';
        }).join('');
        if (!matching && dated.length > view.days) html += '<li><button type="button" class="ml-vq-day-more" data-vq-dates>' + esc(ui('moreDates')) + '</button></li>';
      }
      html ||= '<li class="ml-vq-empty">' + esc(ui('empty')) + '</li>';
      // Unchanged polls leave focus and expanded inner previews alone.
      if (painted[name] !== html) {
        const expandedBatches = new Set(all(LIST[name] + ' .ml-corr-batch').filter(el => el.querySelector('details')?.open).map(el => el.dataset.batchId));
        const focused = typeof document !== 'undefined' && list.contains?.(document.activeElement) ? document.activeElement : null;
        const focusKey = focused?.closest('[data-vq-key]')?.dataset.vqKey;
        const focusHtml = focused?.outerHTML;
        list.innerHTML = html;
        painted[name] = html;
        for (const el of all(LIST[name] + ' .ml-corr-batch')) if (expandedBatches.has(el.dataset.batchId)) el.querySelector('details').open = true;
        if (focused) {
          const node = Array.from(list.querySelectorAll('[data-vq-key]')).find(el => el.dataset.vqKey === focusKey);
          const target = node && [node, ...node.querySelectorAll('button,a,summary')].find(el => el.outerHTML === focusHtml);
          target?.focus({ preventScroll: true });
        }
      }
      restore(name);
      const panel = q('[data-vq-panel="' + name + '"]');
      const count = panel.querySelector('[data-vq-count]');
      if (count) count.textContent = name === 'channels' ? (filtered.length ? (start + 1) + '–' + Math.min(start + pageSize, filtered.length) + ' / ' + filtered.length : '0') : ui(name === 'queue' ? 'queueDates' : name === 'candidates' ? 'candidateDates' : 'correctionDates');
      for (const button of Array.from(panel.querySelectorAll('[data-vq-page]'))) {
        button.hidden = name !== 'channels';
        button.disabled = button.dataset.vqPage === 'prev' ? view.page === 0 : start + pageSize >= filtered.length;
      }
      remember();
    }
    const pl = (key, args) => t('videoQueue.playlist.' + key, args);
    const selected = new Set();
    let playlist = null, visible = [], saving = false, sortKey = 'index', direction = 1;
    function urlMode() {
      const value = q('input[name=url]').value || '';
      const link = playlistLink(value);
      q('[data-vq-panel="queue"] button[type=submit]').textContent = link && !youtubeVideo(value) ? pl('preview') : t('videoQueue.add');
      q('[data-pl-also]').hidden = !(link && youtubeVideo(value));
    }
    function selection() {
      const rows = playlist.items.filter(x => selected.has(x.video_id) && !x.reason);
      const duration = rows.reduce((sum, x) => sum + (x.duration_sec || 0), 0);
      q('[data-pl-total]').textContent = pl('total', { n: rows.length, max: playlist.slots }) + ' · ' +
        runtime(duration) + (rows.some(x => !x.duration_sec) ? ' + ?' : '');
      q('[data-pl-send]').disabled = saving || !rows.length || rows.length > playlist.slots;
      q('[data-pl-count]').textContent = pl('shown', { n: visible.length });
      q('[data-pl-hint]').textContent = !playlist.slots ? t('videoQueue.hint.MEDIA_QUEUE_FULL') :
        rows.length > playlist.slots ? pl('capacity') : pl('hint');
      q('[data-pl-clear]').disabled = saving || !rows.length;
      const count = Math.min(playlist.slots - rows.length, visible.filter(x => !x.reason && !x.existing && !selected.has(x.video_id)).length);
      q('[data-pl-pick]').textContent = pl('pick', { n: Math.max(0, count) });
      q('[data-pl-pick]').disabled = saving || count <= 0;
      for (const box of all('[data-pl-id]')) {
        box.checked = selected.has(box.dataset.plId);
        box.disabled = saving || (!box.checked && rows.length >= playlist.slots);
      }
    }
    function playlistRow(x) {
      const state = playlistState(x);
      const video = !x.reason && VIDEO_ID.test(x.video_id || '');
      const title = esc(x.title || pl('unavailable'));
      const label = x.reason ? pl(x.reason) : x.job?.status==='needs_review' ? globalThis.LpMentor.review() : x.job ? localizedJobStatus(x.job,t) : pl(x.existing ? 'existing' : 'available');
      const archive = !x.reason && HAS_ASR.includes(x.job?.status) && /^mj_[a-f0-9]{16}$/.test(x.job.job_id);
      const link = video ? '<a dir="auto" target="_blank" rel="noopener noreferrer" href="https://www.youtube.com/watch?v=' +
        esc(x.video_id) + '" title="' + esc(pl('youtube')) + '">' + title +
        '<span class="ml-vq-label"> ' + esc(pl('youtube')) + '</span></a>' : '<bdi>' + title + '</bdi>';
      const mark = !video || x.existing ? '<span aria-hidden="true">–</span>' :
        '<input type="checkbox" aria-label="' + esc(x.index + ' · ' + x.title) + '" data-pl-id="' + esc(x.video_id) + '">';
      const status = archive ? '<a href="/api/media-queue/jobs/' + x.job.job_id + '/asr-zip" download title="' +
        esc(t('videoQueue.download')) + '">' + esc(label) + ' ↓<span class="ml-vq-label"> ' +
        esc(t('videoQueue.download')) + '</span></a>' : esc(label);
      return '<div class="ml-pl-item" data-index="' + x.index + '" data-state="' + state + '">' +
        '<label class="ml-pl-check"><span>' + x.index + '</span>' + mark + '</label>' +
        '<div class="ml-pl-name">' + link + '</div><bdi dir="ltr" class="ml-pl-time">' + runtime(x.duration_sec) +
        '</bdi><small class="ml-pl-state">' + status + '</small></div>';
    }
    function filterPlaylist(keep = false) {
      const list = q('[data-pl-rows]');
      const scroll = keep ? list.scrollTop : 0;
      const focused = keep && list.contains(document.activeElement) ? document.activeElement : null;
      const row = focused?.closest('.ml-pl-item')?.dataset.index;
      const needle = q('[data-pl-search]').value.trim().toLowerCase();
      const range = q('[data-pl-range]').value;
      const status = q('[data-pl-state]').value;
      visible = sortPlaylist(playlist.items.filter(x => {
        const s = x.duration_sec;
        return (status === 'any' || playlistState(x) === status) &&
          (!needle || (x.index + ' ' + x.title + ' ' + x.video_id).toLowerCase().includes(needle)) &&
          (range === 'all' || (range === 'selected' && !x.reason && selected.has(x.video_id)) ||
           (s && (range === 'short' ? s <= 60 : range === 'medium' ? s > 60 && s <= 600 : range === 'long' && s > 600)));
      }), sortKey, direction, locale);
      for (const button of all('[data-pl-sort]')) {
        const key = button.dataset.plSort, active = key === sortKey;
        button.setAttribute('aria-pressed', String(active));
        button.setAttribute('aria-label', pl(key) + (active ? ' · ' + pl(direction > 0 ? 'ascending' : 'descending') : ''));
        button.querySelector('span').textContent = !active ? '↕' : direction > 0 ? '↑' : '↓';
      }
      list.innerHTML = visible.map(playlistRow).join('') || '<p>' + esc(ui('empty')) + '</p>';
      list.scrollTop = scroll;
      selection();
      if (row) list.querySelector('[data-index="' + row + '"] ' + (focused.matches('input') ? 'input' : focused.matches('[download]') ? 'a[download]' : '.ml-pl-name a'))?.focus({ preventScroll: true });
    }
    function leavePlaylist() {
      playlist = null; selected.clear();
      q('.ml-pl').hidden = true; q('.ml-pl').innerHTML = '';
      q('[data-vq-panel="queue"]').classList.remove('ml-selecting');
      q('input[name=url]').focus();
    }
    async function previewPlaylist(url) {
      const area = q('.ml-pl');
      if (!area || stopped || !area.hidden) return;
      selected.clear();
      area.hidden = false;
      area.innerHTML = '<p role="status">' + esc(pl('loading')) + '</p>';
      q('[data-vq-panel="queue"]').classList.add('ml-selecting');
      try {
        const result = await api('/api/media-queue/playlists/preview', { url });
        if (stopped) return;
        playlist = result; sortKey = 'index'; direction = 1;
        area.innerHTML = '<div class="ml-pl-head"><button type="button" data-pl-back>' + esc(pl('back')) +
          '</button><strong dir="auto">' + esc(result.title) + '</strong><span>' + result.items.length + ' · <bdi>' +
          runtime(result.items.reduce((n,x) => n + (x.duration_sec || 0), 0)) + '</bdi></span></div>' +
          '<div class="ml-vq-tools"><input type="search" data-pl-search autocomplete="off" aria-label="' + esc(pl('search')) + '" placeholder="' +
          esc(ui('shortSearch')) + '"><select data-pl-range aria-label="' + esc(ui('filter')) + '">' +
          ['all', 'short', 'medium', 'long', 'selected'].map(k => '<option value="' + k + '">' + esc(pl(k)) + '</option>').join('') +
          '</select><select data-pl-state aria-label="' + esc(pl('status')) + '">' +
          ['any', 'available', 'working', 'ready', 'problem', 'blocked'].map(k => '<option value="' + k + '">' + esc(pl(k)) + '</option>').join('') +
          '</select></div><div class="ml-pl-actions"><button type="button" data-pl-pick></button><button type="button" data-pl-clear>' +
          esc(pl('clear')) + '</button><small data-pl-count></small></div><div class="ml-pl-sort" role="group" aria-label="' + esc(pl('sort')) + '">' +
          PL_SORTS.map(k => '<button type="button" data-pl-sort="' + k + '">' + esc(pl(k)) + ' <span aria-hidden="true"></span></button>').join('') +
          '</div><div data-pl-rows></div><div class="ml-pl-footer"><span data-pl-total role="status"></span>' +
          '<button type="button" data-pl-send class="ml-primary">' + esc(pl('send')) + '</button></div><small data-pl-hint></small>' +
          '<p data-pl-result role="status" hidden></p><p data-pl-error role="alert" hidden></p>';
        filterPlaylist();
        if (tab === 'queue') q('[data-pl-back]').focus();
      } catch (error) {
        if (stopped) return;
        leavePlaylist();
        q('[data-pl-note]').textContent = ctx.errorText(error);
      }
    }
    async function submitSelection() {
      if (!playlist || saving || !selected.size) return;
      saving = true; selection();
      q('[data-pl-error]').hidden = true;
      q('[data-pl-result]').hidden = true;
      q('[data-pl-back]').disabled = true;
      try {
        const result = await api('/api/media-queue/playlists/enqueue', { token: playlist.token, video_ids: Array.from(selected) });
        if (stopped) return;
        for (const x of playlist.items) if (!x.reason && selected.has(x.video_id)) {
          x.existing = true; x.job = null;
        }
        playlist.slots = Math.max(0, playlist.slots - result.added);
        selected.clear();
        if (q('[data-pl-range]').value === 'selected') q('[data-pl-range]').value = 'all';
        filterPlaylist(true);
        const message = pl('done', { n: result.added, skipped: result.skipped });
        q('[data-pl-result]').hidden = false;
        q('[data-pl-result]').textContent = message;
        ctx.announce(message);
        await refresh(true);
      } catch (error) {
        if (!stopped) {
          q('[data-pl-error]').hidden = false;
          q('[data-pl-error]').textContent = error.code === 'MEDIA_QUEUE_FULL' ? pl('capacity') : ctx.errorText(error);
        }
      } finally {
        saving = false;
        if (playlist && !stopped) { selection(); q('[data-pl-back]').disabled = false; }
      }
    }
    function onFilter(event) {
      const field = event.target;
      if (event.type === 'keydown') {
        if (event.key === 'Enter' && field.matches('[data-vq-search],[data-pl-search]')) event.preventDefault();
        return;
      }
      // Replacing the button or rows again on blur cancels the pending click in WebKit.
      if (event.type === 'input' && field.matches('input[name=url]')) {
        q('.ml-vq-shared')?.remove();
        urlMode(); q('[data-pl-note]').textContent = ''; return;
      }
      if (playlist && ((event.type === 'input' && field.matches('[data-pl-search]')) ||
          (event.type === 'change' && field.matches('[data-pl-range],[data-pl-state]')))) { filterPlaylist(); return; }
      if (playlist && field.matches('[data-pl-id]') && event.type === 'change') {
        if (field.checked) selected.add(field.dataset.plId);
        else selected.delete(field.dataset.plId);
        if (q('[data-pl-range]').value === 'selected') filterPlaylist();
        else selection();
        return;
      }
      if (!field.matches('[data-vq-search], [data-vq-filter]')) return;
      views[tab][field.hasAttribute('data-vq-search') ? 'search' : 'filter'] = field.value;
      views[tab].page = 0;
      views[tab].matchClosed = {};
      views[tab].anchor = null; views[tab].scroll = 0;
      paint(tab, false);
    }
    // Only the tab on screen is read; a switch reads its tab at once.
    async function refresh(force = false) {
      const shown = tab, el = q(LIST[shown]);
      if (stopped || !el || !ctx.dialog.open) { stop(); return; }
      if (!force && shown === 'corrections' && el.querySelector?.('.ml-corr-batch details[open]')) return;
      if (!force && shown === 'queue' && el.querySelector?.('[data-vq-review][aria-expanded="true"],[data-vq-repair][aria-expanded="true"]')) return;
      try {
        if (shown === 'queue') {
          const { jobs, worker } = await api('/api/media-queue/jobs');
          if (stopped) return;
          const pc = q('#ml-vq-pc'); if (pc) pc.innerHTML = workerLineHtml(worker, jobs, { t, esc });
          records[shown] = jobs;
          if (playlist && (!saving || force) && syncPlaylist(playlist, jobs, selected)) filterPlaylist(true);
        } else if (shown === 'candidates') {
          const { candidates, quota } = await api('/api/media-queue/candidates');
          if (stopped) return;
          const qEl = q('#ml-vq-quota'); if (qEl && quota) qEl.textContent = t('videoQueue.quota', { used: quota.used, limit: quota.limit });
          records[shown] = candidates;
        } else if (shown === 'corrections') {
          const { batches } = await api('/api/media-queue/editor/corrections?limit=30');
          if (stopped) return;
          const restoring = !records[shown];
          const older = (records[shown] || []).filter(row => !batches.some(fresh => fresh.batch_id === row.batch_id));
          records[shown] = batches.concat(older);
          if (!older.length) correctionHasMore = batches.length === 30;
          // A return from an older correction restores its loaded window before scrolling.
          while (restoring && correctionHasMore && records[shown].length < Math.min(saved?.correctionDepth || 30, 3000)) {
            const loaded = records[shown], last = loaded[loaded.length - 1];
            const response = await api('/api/media-queue/editor/corrections?limit=30&before=' + encodeURIComponent(last.batch_id));
            if (stopped) return;
            const next = response.batches.filter(row => !loaded.some(existing => existing.batch_id === row.batch_id));
            records[shown] = loaded.concat(next);
            correctionHasMore = response.batches.length === 30 && next.length > 0;
          }
          const more = q('[data-vq-older]');
          if (more) more.hidden = !correctionHasMore;
        } else {
          const { channels } = await api('/api/media-queue/channels');
          if (stopped) return;
          records[shown] = channels;
        }
        // A tab switched while the answer was on its way keeps its own list.
        if (!stopped && tab === shown && q(LIST[shown])) paint(shown);
      } catch (e) {
        if (!stopped && tab === shown && q(LIST[shown])) {
          if (!records[shown]) q(LIST[shown]).innerHTML = '<li class="ml-form-error">' + esc(ctx.errorText(e)) + '</li>';
          ctx.announce(ctx.errorText(e), true);
        }
      }
    }
    function show(next) {
      capture(tab);
      tab = TABS.includes(next) ? next : 'queue';
      for (const b of all('[data-vq-tab]')) b.setAttribute('aria-selected', String(b.dataset.vqTab === tab));
      for (const p of all('[data-vq-panel]')) p.hidden = p.dataset.vqPanel !== tab;
      remember();
      return refresh();
    }
    function stop() { if (stopped) return; capture(tab); remember(); stopped = true; if (timer) clearInterval(timer); timer = null; ctx.body.removeEventListener('click', onClick); ctx.body.removeEventListener('input', onFilter); ctx.body.removeEventListener('change', onFilter); ctx.body.removeEventListener('keydown', onFilter); ctx.body.removeEventListener('scroll', onScroll, true); ctx.dialog.removeEventListener?.('close', stop); if (current === self) current = null; }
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
      const lessonRevisions = event.target.closest('[data-vq-lesson-revisions]');
      if (lessonRevisions) {
        lessonRevisions.disabled = true;
        try {
          await import('/js/mediatheque-lesson-revisions.js?v=1');
          if (stopped || !lessonRevisions.isConnected) return;
          stop();
          await globalThis.LpLessonRevisions.open({ ...ctx, back: () => open(ctx) });
        } catch (e) { ctx.announce(ctx.errorText(e), true); }
        finally { lessonRevisions.disabled = false; }
        return;
      }
      const mentorButton = event.target.closest('[data-vq-mentor]');
      if (mentorButton && globalThis.LpMentor) {
        stop();
        return globalThis.LpMentor.open({ ...ctx, back: () => open(ctx) }, {tab:mentorButton.dataset.vqMentor});
      }
      const sorter = event.target.closest('[data-pl-sort]');
      if (playlist && sorter) {
        const key = sorter.dataset.plSort;
        direction = sortKey === key ? -direction : 1; sortKey = key;
        filterPlaylist();
        return;
      }
      if (event.target.closest('[data-pl-also]')) return previewPlaylist(q('input[name=url]').value);
      if (playlist && event.target.closest('[data-pl-back]') && !saving) return leavePlaylist();
      if (playlist && event.target.closest('[data-pl-send]')) return submitSelection();
      if (playlist && event.target.closest('[data-pl-pick],[data-pl-clear]') && !saving) {
        if (event.target.closest('[data-pl-clear]')) selected.clear();
        else for (const item of visible) {
          if (selected.size >= playlist.slots) break;
          if (!item.reason && !item.existing) selected.add(item.video_id);
        }
        if (q('[data-pl-range]').value === 'selected') filterPlaylist();
        else selection();
        return;
      }
      const summary = event.target.closest('[data-vq-day] > summary');
      if (summary) {
        event.preventDefault();
        const details = summary.parentElement, view = views[tab], key = details.dataset.vqDay;
        details.open = !details.open;
        if (view.search.trim() || view.filter !== 'all') view.matchClosed[key] = !details.open;
        else view.opened[key] = details.open;
        capture(tab); remember();
        return;
      }
      const moreDay = event.target.closest('[data-vq-more]');
      if (moreDay) {
        const key = moreDay.dataset.vqMore, list = q(LIST[tab]);
        const before = new Set(Array.from(list.querySelectorAll('[data-vq-key]')).map(el => el.dataset.vqKey));
        views[tab].limits[key] = (views[tab].limits[key] || DAY_SIZE) + DAY_SIZE;
        paint(tab);
        const added = Array.from(list.querySelectorAll('[data-vq-key]')).find(el => !before.has(el.dataset.vqKey));
        const link = added?.querySelector('a,button,summary');
        link?.focus({ preventScroll: true });
        return;
      }
      if (event.target.closest('[data-vq-dates]')) {
        const before = new Set(all(LIST[tab] + ' [data-vq-day]').map(el => el.dataset.vqDay));
        views[tab].days += 7; paint(tab);
        all(LIST[tab] + ' [data-vq-day]').find(el => !before.has(el.dataset.vqDay))?.querySelector('summary').focus({ preventScroll: true });
        return;
      }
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
      const repair = event.target.closest('[data-vq-repair]');
      if(repair) {
        const panel=q('#'+repair.getAttribute('aria-controls'));
        if(!panel)return;
        const opened=repair.getAttribute('aria-expanded')!=='true';
        repair.setAttribute('aria-expanded',String(opened)); panel.hidden=!opened;
        if(opened){panel.textContent=t('videoQueue.repair.loading');await loadRepair(panel,repair.dataset.vqRepair);}
        return;
      }
      const ingressOpen=event.target.closest('[data-vq-ingress-open]');
      if(ingressOpen){
        event.preventDefault();
        const panel=ingressOpen.closest('[data-vq-ingress-entry]'),id=panel.dataset.vqIngressEntry,detail=panel.querySelector('[data-vq-ingress-detail]');
        panel.open=!panel.open;if(!panel.open)return;
        detail.textContent=t('videoQueue.repair.loading');
        try{const {ingress}=await api(INGRESS+'/'+encodeURIComponent(id));if(ingress?.request_id!==id)throw new Error('MENTOR_TARGETED_STALE');if(stopped||!panel.isConnected||!panel.open)return;
          const current=decorateIngress(ingress);ingressItems.set(id,current);detail.innerHTML=ingressItemHtml(current,{t,esc});
        }catch(e){if(!stopped&&panel.isConnected){ingressItems.delete(id);detail.textContent=ctx.errorText(e);}}
        return;
      }
      const ingressRemove=event.target.closest('[data-vq-ingress-remove]');
      if(ingressRemove){if(!ingressBusy){ingressSelected.delete(ingressRemove.dataset.vqIngressRemove);paintIngressBatch();}return;}
      if(event.target.closest('[data-vq-ingress-submit-batch]'))return applyIngressBatch();
      if(event.target.closest('[data-vq-ingress-refresh]')){if(!ingressBusy)await loadIngress();return;}
      if(event.target.closest('[data-vq-ingress-preview]')){
        if(ingressBusy)return;
        const raw=q('[data-vq-ingress-json]').value, area=q('[data-vq-ingress-registration]'),box=q('[data-vq-ingress-reviewer]');
        let preview=ingressRegistration(raw),reviewerId=box?.value||'';
        if(preview){
          if(preview.reviewer_id){
            if(!ingressReviewers.some(x=>x.id===preview.reviewer_id)||(reviewerId&&reviewerId!==preview.reviewer_id))preview=null;
            else {reviewerId=preview.reviewer_id;if(box)box.value=reviewerId;}
          }else if(reviewerId){
            if(!ingressReviewers.some(x=>x.id===reviewerId))preview=null;
            else preview={...preview,review_mode:EDITORIAL_MODEL_REVIEW,reviewer_id:reviewerId};
          }
        }
        pendingRegistration=preview?{raw,body:preview,reviewerId}:null;
        area.hidden=false;area.innerHTML=preview?'<p>'+il('registrationNote')+'</p><pre dir="ltr">'+esc(JSON.stringify(preview,null,2))+'</pre><button type="button" data-vq-ingress-register>'+il('register')+'</button>':'<p role="alert">'+il('invalid')+'</p>';
        return;
      }
      if(event.target.closest('[data-vq-ingress-register]')){
        if(ingressBusy)return;
        if(!pendingRegistration||q('[data-vq-ingress-json]').value!==pendingRegistration.raw||(q('[data-vq-ingress-reviewer]')?.value||'')!==pendingRegistration.reviewerId){ctx.announce(t('videoQueue.repair.ingress.invalid'),true);return;}
        ingressBusy=true;const button=event.target.closest('[data-vq-ingress-register]');button.disabled=true;
        try{
          const {ingress}=await api(INGRESS,pendingRegistration.body);
          if(!ingress||ingress.request_id!==pendingRegistration.body.request_id)throw new Error('MENTOR_TARGETED_STALE');
          pendingRegistration=null;q('[data-vq-ingress-json]').value='';q('[data-vq-ingress-registration]').hidden=true;
          await loadIngress();ctx.announce(t('videoQueue.repair.ingress.registered',{id:ingress.request_id}));
        }catch(e){if(!stopped)ctx.announce(ctx.errorText(e),true);}
        finally{ingressBusy=false;button.disabled=false;}return;
      }
      const ingressAction=event.target.closest('[data-vq-ingress-action]');
      if(ingressAction){
        if(ingressBusy)return;
        const panel=ingressAction.closest('[data-vq-ingress-entry]'),item=ingressItems.get(panel?.dataset.vqIngressEntry),action=ingressAction.dataset.vqIngressAction;
        if(!item)return;
        if(action==='select'){
          const entry=ingressEntry(item);
          if(!entry){ctx.announce(t('videoQueue.repair.ingress.invalid'),true);return;}
          ingressSelected.set(entry.id,entry);paintIngressBatch();return;
        }
        const checkedIds=[...panel.querySelectorAll('[data-vq-ingress-checked]:checked')].map(x=>x.dataset.vqIngressChecked);
        const human=panel.querySelector('[data-vq-ingress-human]')?.checked===true, full=panel.querySelector('[data-vq-ingress-full]')?.checked===true, findings=panel.querySelector('[data-vq-ingress-findings]')?.value;
        const key=JSON.stringify([item.request_id,action,checkedIds,human,full,findings]);
        if(!ingressReqKey||ingressReqKey.key!==key)ingressReqKey={key,id:globalThis.crypto.randomUUID()};
        const request=ingressMutation(action,item,{requestId:ingressReqKey.id,checkedIds,human,full,findings});
        if(!request){ctx.announce(t('videoQueue.repair.ingress.invalid'),true);return;}
        ingressBusy=true;ingressAction.disabled=true;
        try{
          await api(...request);ingressReqKey=null;ingressSelected.delete(item.request_id);
          await loadIngress();ctx.announce(t('videoQueue.repair.ingress.done.'+action));
        }catch(e){if(!stopped)ctx.announce(ctx.errorText(e),true);}
        finally{ingressBusy=false;ingressAction.disabled=false;paintIngressBatch();}
        return;
      }
      const removeTarget=event.target.closest('[data-vq-target-remove]');
      if(removeTarget){if(!batchBusy){exactBatch.delete(removeTarget.dataset.vqTargetRemove);paintExactBatch();}return;}
      if(event.target.closest('[data-vq-target-submit]'))return applyExactBatch();
      const action=event.target.closest('[data-vq-repair-action]');
      if(action) {
        const panel=action.closest('.ml-vq-repair'), entry=panel&&repairPanels.get(panel);
        if(!entry||action.disabled||batchBusy)return;
        action.disabled=true;
        const kind=action.dataset.vqRepairAction, state=entry.state;
        try{
          if(kind==='refresh')await loadRepair(panel,state.job_id,{preserveReason:true});
          else{
            let requestId=entry.requestId;
            if(kind==='batchAdd'){
              const item=batchEntry(state);
              if(!item){ctx.announce(t('videoQueue.repair.input'),true);return;}
              exactBatch.set(item.job_id,item);paintExactBatch();
              ctx.announce(t('videoQueue.repair.targeted.batchAdded'));
              return;
            }
            // Repeated request of identical action retains ID; a different verb cannot reuse it.
            if(['request','targetRequest','targetPass','targetHold','rollback'].includes(kind)&&(!requestId||entry.requestKind!==kind)){
              entry.requestId=requestId=globalThis.crypto.randomUUID();entry.requestKind=kind;
            }
            const reason=panel.querySelector('[data-vq-repair-reason]')?.value;
            const choices=[...panel.querySelectorAll('[data-vq-target-row]')].filter(el=>el.value).map(el=>({parent_row_index:Number(el.dataset.vqTargetRow),issue_code:el.value}));
            const checkedIds=[...panel.querySelectorAll('[data-vq-target-checked]:checked')].map(el=>el.dataset.vqTargetChecked);
            const human=panel.querySelector('[data-vq-target-human]')?.checked===true;
            const findings=panel.querySelector('[data-vq-target-findings]')?.value;
            const reviewerId=panel.querySelector('[data-vq-target-reviewer]')?.value||'';
            const request=repairMutation(kind,state,{requestId,reason,choices,checkedIds,human,findings,reviewerId});
            if(!request){ctx.announce(t('videoQueue.repair.input'),true);return;}
            // Only the explicit button click makes a write. Showing this panel, polling, and opening a video never do.
            await api(...request);
            const targetedDone={targetRequest:'requestedDone',targetPass:'reviewDone',targetHold:'reviewDone',rollback:'rollbackDone'};
            ctx.announce(t(targetedDone[kind]?'videoQueue.repair.targeted.'+targetedDone[kind]:'videoQueue.repair.done.'+kind));
            if(exactBatch.has(state.job_id)){exactBatch.delete(state.job_id);paintExactBatch();}
            if(kind==='resume'){panel.hidden=true;await refresh(true);}
            else {entry.requestId=null;await loadRepair(panel,state.job_id);}
          }
        }catch(e){ctx.announce(e?.code==='MEDIA_ASR_REPAIR_STALE'?t('videoQueue.repair.stale'):ctx.errorText(e),true);}
        finally{action.disabled=false;}
        return;
      }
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
    const tabButton = name => `<button type="button" role="tab" data-vq-tab="${name}" aria-selected="${name === tab}">${esc(t('videoQueue.tab' + name[0].toUpperCase() + name.slice(1)))}</button>`;
    ctx.showDialog(t('videoQueue.title'),
      `<div class="ml-vq-tabs" role="tablist">${TABS.map(tabButton).join('')}` +
      (globalThis.LpMentor ? '<button type="button" data-vq-mentor="archive">'+esc(globalThis.LpMentor.name())+'</button>' +
        '<button type="button" data-vq-mentor="orders">'+esc(globalThis.LpMentor.orders())+'</button>' : '') +
      '<button type="button" data-vq-lesson-revisions>'+esc(({ru:'Редакции уроков', en:'Lesson revisions', he:'גרסאות שיעור'})[locale.split('-')[0]]||'Lesson revisions')+'</button></div>'
      + `<section data-vq-panel="queue"><details class="ml-vq-intake"><summary>${esc(t('videoQueue.url'))}</summary><p>${esc(t('videoQueue.intro'))}</p>`
      + `<div class="ml-vq-add"><label>${esc(t('videoQueue.url'))}<input name="url" type="url" inputmode="url" autocomplete="off" dir="ltr" placeholder="https://youtu.be/…"></label>`
      + `<button type="submit" class="ml-primary">${esc(t('videoQueue.add'))}</button></div>`
      + '<button type="button" data-pl-also hidden>' + esc(pl('preview')) + '</button><p data-pl-note role="status"></p>'
      + '</details><div class="ml-pl" hidden></div><p class="ml-vq-pc" id="ml-vq-pc"></p><details class="ml-vq-targeted" data-vq-first-ingress hidden></details><div class="ml-vq-target-batch" data-vq-target-batch hidden></div><ul class="ml-vq-list" id="ml-vq-list" aria-live="polite"></ul></section>'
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
        if (playlist || !q('.ml-pl').hidden) return;
        if (playlistLink(url) && !youtubeVideo(url)) return previewPlaylist(url);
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
    ctx.body.addEventListener('scroll', onScroll, true);
    for (const name of TABS) {
      const panel = q('[data-vq-panel="' + name + '"]');
      panel.hidden = name !== tab;
      const search = panel.querySelector('[data-vq-search]'), filter = panel.querySelector('[data-vq-filter]');
      if (search) search.value = views[name].search;
      if (filter) filter.value = views[name].filter;
    }
    // A shared playlist needs a preview. Only a single-video share gets the direct enqueue hint.
    if (prefill) {
      q('[data-vq-panel="queue"] .ml-vq-intake').open = true;
      const input = q('input[name=url]'), add = q('[data-vq-panel="queue"] button[type=submit]');
      if (input) input.value = prefill.url || prefill.raw || '';
      const note = playlistLink(prefill.url) ? null : q('.ml-vq-add');
      if (note && note.insertAdjacentHTML) note.insertAdjacentHTML('beforebegin', `<p class="ml-vq-shared${prefill.url ? '' : ' ml-vq-shared-bad'}" dir="auto">${esc(t(prefill.url ? 'videoQueue.shared' : 'videoQueue.sharedNoLink'))}</p>`);
      urlMode();
      if (add && add.focus) add.focus();
    }
    ctx.body.addEventListener('click', onClick);
    // Closing the dialog stops the poll however it closes (the form's cancel hook is not called after a successful add).
    ctx.dialog.addEventListener('close', stop, { once: true });
    timer = setInterval(refresh, POLL_MS);
    current = self;
    if(typeof document!=='undefined')void loadIngress({first:true});
    return refresh();
  }

  return { dayKey, dayLabel, calendarGroups, STATUSES, HINT_CODES, FINAL_HINT_CODES, M3_KEYS, CORR_KEYS, correctionBatchHtml, correctionRowHtml, translationReviewHtml, repairPanelHtml, repairMutation, targetedScope, targetedReady, batchEntry, targetedPanelHtml, ingressRegistration, ingressReady, ingressMutation, ingressItemHtml, ingressDraftHref, SHARE_KEYS, sharedLink, playlistLink, runtime, sortPlaylist, syncPlaylist, playlistState, workerLineHtml, statusLabelKey, hintKey, canRetry, canCancel, canWithdraw, rowHtml, candidateRowHtml, channelRowHtml, open };
});
