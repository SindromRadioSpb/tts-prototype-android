let localDb, localDbLoading, leavingForReader = false;
function loadDatabaseModule() {
  if (!localDbLoading) {
    localDbLoading = import('/db/local-db.js?v=1160').then(module => {
      localDb = module;
      return module;
    }).catch(error => { localDbLoading = null; throw error; });
  }
  return localDbLoading;
}
import './mediatheque-core.js';
import './mediatheque-editorial-core.js';
import './mentor-library.js?v=1086';
import './mediatheque-video-queue.js?v=1086';
import './mediatheque-placement.js?v=928';
import { readPublicationResponse } from './mediatheque-api.js?v=802';
const C = globalThis.MediathequeCore;
const P = globalThis.MediathequePlacement;
const $ = id => document.getElementById(id);
const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const t = (key, vars) => window.t('mediatheque.' + key, vars);
const uid = () => 'm_' + crypto.randomUUID().replaceAll('-', '');
const clone = value => JSON.parse(JSON.stringify(value));
const state = { space: 'public', section: 'home', filters: C.filters(), personal: { revision: 0, structure: C.empty(), canUndo: false },
  published: { revision: 0, structure: C.empty(), items: [] }, draft: null, local: [], localReady: false, publicReady: false,
  localError: '', publicError: '', owner: false, editing: false, preview: false, selected: new Set(), page: 1, busy: false,
  filterOpen: false, topicSearch: '', expanded: new Set(), viewId: '', publicItems: [], localItems: [], prepared: C.prepare(C.empty(), []), publicKnown: false, loading: true };
let toastTimer, searchTimer, lastDialogFocus = null, loadEpoch = 0, dialogAction = null, dialogRevision = null, dialogCancel = null;
// Stage M4: a link the phone shared (manifest share_target, or the iPhone shortcut) waits for the owner check.
let pendingShare = globalThis.MediathequeVideoQueue ? globalThis.MediathequeVideoQueue.sharedLink(new URLSearchParams(location.search)) : null;
let searchRouteStarted = false;
let tutorEnabled = false;
let filterDraft = null, topicParent = '', topicQuery = '';
let projectionInputs = [], topicCounts = new Map(), topicSamples = new Map();
let updateWorker = null, updateRequired = false, updateRequested = false, updateReloading = false;
// O-016: on a first visit the first worker claims the page; only a later controller change is a release.
let hadController = !!navigator.serviceWorker?.controller;
function focusSelector(node) {
  if (!node || !node.closest?.('#ml-root')) return '';
  if (node.id) return '#' + CSS.escape(node.id);
  if (node.dataset.select) return '[data-select="' + CSS.escape(node.dataset.select) + '"]';
  if (node.dataset.action) return ['action','id','key','section','space','field','layout','orderType'].filter(k => node.dataset[k] !== undefined)
    .map(k => '[data-' + k.replace(/[A-Z]/g, c => '-' + c.toLowerCase()) + '="' + CSS.escape(node.dataset[k]) + '"]').join('');
  const article = node.closest('.ml-item[data-key]');
  if (article && node.matches('a')) return '.ml-item[data-key="' + CSS.escape(article.dataset.key) + '"] a' + (node.classList.contains('ml-open') ? '.ml-open' : '');
  return '';
}
function rememberLocation(node = document.activeElement) {
  const anchor = node?.closest?.('.ml-item[data-key]');
  const position = { scroll: scrollY, focus: focusSelector(node), key: anchor?.dataset.key || '', top: anchor?.getBoundingClientRect().top || 0 };
  history.replaceState({ ...history.state, ml: position }, '', location.href);
  return position;
}
function restoreLocation(position) {
  if (!position) return;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    let node; try { node = position.focus && document.querySelector(position.focus); } catch (_) {}
    node?.focus?.({ preventScroll: true });
    const anchor = position.key && document.querySelector('.ml-item[data-key="' + CSS.escape(position.key) + '"]');
    const y = anchor ? scrollY + anchor.getBoundingClientRect().top - Number(position.top || 0) : Number(position.scroll || 0);
    scrollTo({ top: Math.max(0, y), behavior: 'instant' });
  }));
}
function returnPosition() {
  try {
    const saved = JSON.parse(sessionStorage.getItem('mediatheque.readerReturn'));
    if (saved?.url === location.pathname + location.search) { sessionStorage.removeItem('mediatheque.readerReturn'); return saved.position; }
  } catch (_) {}
  return history.state?.ml;
}
let pendingPosition = returnPosition();
history.scrollRestoration = 'manual';

function announce(message, error = false) {
  clearTimeout(toastTimer); $('ml-status').textContent = message; $('ml-status').dataset.error = String(error);
  toastTimer = setTimeout(() => { $('ml-status').textContent = ''; }, error ? 12000 : 5500);
}
// A code the page does not know still reaches the owner instead of a bare "check the fields".
function withCode(code) { return /^[A-Z][A-Z0-9_]{2,80}$/.test(code) ? ' (' + code + ')' : ''; }
function errorText(error) {
  if (['TimeoutError', 'AbortError'].includes(error?.name)) return t('requestInterrupted');
  const code = String(error && (error.code || error.message) || '');
  if (code === 'PUBLICATION_RESPONSE_INVALID') return t('responseInvalid');
  if (/DRAFT_VERSION_CONFLICT/.test(code)) return t('draftConflict');
  if (/CONFLICT/.test(code)) return t('conflict');
  if (/UNAVAILABLE|REFERENCE_MISSING/.test(code)) return t('referenceUnavailable');
  if (/CYCLE|DEPTH|PARENT/.test(code)) return t('invalidTree');
  if (code === 'DESTINATION_REQUIRED') return t('destinationRequired');
  if (code === 'SOURCE_ALREADY_COPIED') return t('archiveAlreadyAdded');
  if (/MATERIAL_SOURCE_MISMATCH/.test(code)) return t('archiveSourceMismatch');
  if (/MATERIAL_MEDIA_MISMATCH/.test(code)) return t('archiveMediaMismatch');
  if (/MATERIAL_MEDIA_REQUIRED/.test(code)) return t('archiveMediaRequired');
  if (/MATERIAL_TOPIC_MISMATCH/.test(code)) return t('archiveTopicMismatch');
  if (/MATERIAL_NOT_MANAGED/.test(code)) return t('materialNotManaged', { corpus: '' });
  if (/MATERIAL_NOT_FOUND/.test(code)) return t('materialNotFound');
  if (/MATERIAL_CHANGED/.test(code)) return t('materialChanged');
  if (/MATERIAL_ARCHIVE_UNAVAILABLE/.test(code)) return t('archiveUnavailable');
  if (/EDITION_PURGED/.test(code)) return t('editionPurged');
  if (/MATERIAL_ARCHIVE_NO_MATERIAL/.test(code)) return t('archiveNoMaterial');
  // The package verifier's own codes (GRAPH_EDGE_DUPLICATE, MANIFEST_…) name the defect: show it.
  if (/MATERIAL_ARCHIVE|PACKAGE_|ZIP_|GRAPH_|MANIFEST_|CANONICAL_|PLAYBACK_SOURCE_INVALID/.test(code)) return t('archiveInvalid') + withCode(code);
  if (/^MEDIA_PLAYLIST_(INVALID|FAILED|LIMIT|SELECTION|EXPIRED|BUSY)$/.test(code)) return t('videoQueue.hint.' + code);
  if (/^MEDIA_(URL_INVALID|QUEUE_FULL|CHANNEL_URL_INVALID|CHANNEL_NOT_FOUND|CHANNELS_FULL|CHANNEL_FETCH_FAILED|STORAGE_FULL|STORAGE_BUSY)$/.test(code)) return t('videoQueue.hint.' + code);
  if (/^MEDIATHEQUE_PLACE_(UNKNOWN|INVALID)$/.test(code)) return t('place.error.' + code);
  if (/UNAUTHENTICATED|PUBLISHER_FORBIDDEN|BAD_CSRF|OWNER_ONLY/.test(code)) return t('signInOwner');
  // A server-side failure is not the owner's input: «Проверьте поля» only for what the owner typed.
  if (/_INTERNAL$|^HTTP_5\d\d$/.test(code)) return t('serverFailed') + withCode(code);
  return t('failed') + withCode(code);
}
async function api(path, body, idempotencyKey) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'; headers['X-Idempotency-Key'] = idempotencyKey || uid();
    try { headers['X-LP-CSRF'] = localStorage.getItem('cloud.csrf') || ''; } catch (_) {}
  }
  const timeout = (path.endsWith('/playlists/preview') || path.startsWith('/api/mentor-archive/')) ? 90000 : /asr-repair-resume$/.test(path) ? 300000 : /:publish|materials:/.test(path) ? 300000 : 30000;
  const controller = typeof AbortSignal.timeout === 'function' ? null : new AbortController();
  const timer = controller && setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(path, { signal: controller ? controller.signal : AbortSignal.timeout(timeout), method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', headers,
      body: body === undefined ? undefined : JSON.stringify(body) });
    return await readPublicationResponse(response);
  } finally {
    if (controller) clearTimeout(timer);
  }
}
function documentState() { return state.space === 'personal' ? state.personal : state.editing && state.draft ? state.draft : state.published; }
function structure() { return documentState().structure; }
function canEdit() { return !state.preview && (state.space === 'personal' ? state.localReady : state.owner && state.editing && !!state.draft); }
function organizeMode() { return state.editing && canEdit(); }
function catalogTvParam(params, userAgent) {
  const requested = params.get('tv');
  if (requested === '1' || requested === '0') return requested;
  return /\b(?:MiTV|Android TV|Google TV|SMART-TV|SmartTV|HbbTV|Tizen|Web0S|webOS)\b|\bTV Safari\//i.test(userAgent) ? '1' : '';
}
const catalogUrl = new URL(location.href);
const tvParam = catalogTvParam(catalogUrl.searchParams, navigator.userAgent);
const tvCatalog = tvParam === '1';
if (tvCatalog && catalogUrl.searchParams.get('tv') !== '1') {
  catalogUrl.searchParams.set('tv', '1');
  history.replaceState(history.state, '', catalogUrl.href);
}
function structureActions(type, id) {
  if (!canEdit()) return '';
  return button('edit-' + type, t('edit'), `data-id="${esc(id)}"`)
    + button('delete-' + type, t('delete'), `data-id="${esc(id)}"`, 'ml-quiet');
}
function makeHref(next = {}) {
  const params = new URLSearchParams();
  if (tvParam) params.set('tv', tvParam);
  params.set('space', next.space || state.space); params.set('section', next.section || state.section);
  const f = next.filters || state.filters;
  params.set('filters', JSON.stringify(f));
  if (f.category) params.set('category', f.category); if (f.collection) params.set('collection', f.collection);
  if (next.viewId) params.set('view', next.viewId);
  if (Number.isSafeInteger(next.page) && next.page > 1) params.set('page', next.page);
  return '/mediatheque.html?' + params.toString();
}
function persist(mode = 'replace') {
  try { localStorage.setItem('mediatheque.presentation.' + state.space, JSON.stringify({ filters: state.filters, section: state.section, viewId: state.viewId })); } catch (_) {}
  const href = makeHref({ viewId: state.viewId, page: state.page });
  if (mode === 'push' && href !== location.pathname + location.search) history.pushState({ ml: { scroll: 0, focus: '' } }, '', href);
  else history.replaceState(history.state, '', href);
}
function restorePresentation(space, useUrl = false) {
  state.space = space; state.filters = C.filters(); state.section = 'home'; state.viewId = ''; state.page = 1; state.selected.clear();
  try {
    const saved = JSON.parse(localStorage.getItem('mediatheque.presentation.' + space));
    if (saved) { state.filters = C.filters(saved.filters); if (['home', 'catalog', 'topics', 'collections'].includes(saved.section)) state.section = saved.section; state.viewId = saved.viewId || ''; }
  } catch (_) {}
  if (useUrl) {
    const p = new URLSearchParams(location.search);
    if (['home', 'catalog', 'topics', 'collections'].includes(p.get('section'))) state.section = p.get('section');
    if (p.has('section')) {
      try { state.filters = C.filters(p.has('filters') ? JSON.parse(p.get('filters')) : {}); } catch (_) { state.filters = C.filters(); }
      state.filters.category = p.get('category') || state.filters.category; state.filters.collection = p.get('collection') || state.filters.collection; state.viewId = p.get('view') || '';
      const page = Number(p.get('page')); if (Number.isSafeInteger(page) && page > 0 && page <= 100000) state.page = page;
    }
  }
}
function navigate(section, filters = {}, options = {}) {
  rememberLocation(); searchRouteStarted = false;
  state.section = section; state.page = 1; state.selected.clear(); state.topicSearch = '';
  state.filters = C.filters({ ...state.filters, ...filters }); state.viewId = options.viewId || '';
  persist('push'); render(); if (options.scroll !== false) { $('ml-content')?.focus({ preventScroll: true }); $('ml-content')?.scrollIntoView({ block: 'start', behavior: 'instant' }); }
}
function personalMaterial(row) {
  let ref;
  if (row.public_slug) ref = { kind: 'public', slug: row.public_slug, workId: row.public_work_id, snapshotHash: row.public_snapshot };
  else ref = { kind: 'personal', textKey: row.text_key };
  try { C.reference(ref); } catch (_) { return null; }
  let tags; try { tags = JSON.parse(row.tags_json); } catch (_) {}
  return { ref, localId: row.id, title: row.title || t('untitled'), description: row.topic || '', tags: Array.isArray(tags) ? tags : [],
    ...row.media, source: row.media.source || (row.source && !/^https?:\/\//i.test(row.source) ? row.source : '') || row.public_slug || '',
    addedAt: row.created_at, openedAt: row.last_opened_at, progress: row.finished_at ? 'finished' : (row.last_row_idx > 0 || row.last_opened_at) ? 'in_progress' : 'not_started',
    progressKnown: true, hasTranslation: !!row.has_translation, available: true };
}
function rebuild() {
  const inputs = [structure(), state.localItems, state.published.items, state.space, state.preview, state.editing, state.localReady, state.filters.hidden];
  if (inputs.every((v,i) => v === projectionInputs[i])) return;
  projectionInputs = inputs;
  const localByKey = new Map(state.localItems.map(i => [C.refKey(i.ref), i]));
  // Правка карточки меняет snapshotHash; прогресс ученика принадлежит slug+workId.
  const localByWork = new Map(state.localItems.filter(i => i.ref.kind === 'public').map(i => [i.ref.slug + '\u0000' + i.ref.workId, i]));
  state.publicItems = (state.published.items || []).map(row => {
    const local = state.preview ? null : localByWork.get(row.ref.slug + '\u0000' + row.ref.workId);
    return { ref: row.ref, title: row.title, description: row.topic || '', tags: row.tags || [], ...row.media,
      source: row.media?.source || row.creator || row.corpus_title || row.slug, corpusTitle: row.corpus_title,
      addedAt: row.published_at, position: row.position_no, hasTranslation: !!row.has_translation,
      progress: local?.progress || 'not_started', progressKnown: state.localReady, openedAt: local?.openedAt || null,
      localId: local?.localId || null, available: true };
  });
  const pubByKey = new Map(state.publicItems.map(i => [C.refKey(i.ref), i]));
  let items = state.space === 'public' ? state.publicItems.slice() : state.localItems.filter(i => i.ref.kind === 'personal');
  if (state.space === 'personal') {
    const hidden = new Set(structure().hidden || []);
    items = items.filter(i => state.filters.hidden ? hidden.has(C.refKey(i.ref)) : !hidden.has(C.refKey(i.ref)));
  }
  const d = structure(), included = new Set(items.map(i => C.refKey(i.ref)));
  const needed = state.space === 'personal' ? new Set([...d.saved, ...d.categories.flatMap(c => c.items), ...d.collections.flatMap(c => c.items), ...d.annotations.map(a => a.key), ...(d.home.featured ? [d.home.featured] : [])])
    : state.editing ? new Set(d.references.map(C.refKey)) : new Set();
  const refs = new Map(d.references.map(r => [C.refKey(r), r]));
  for (const key of needed) {
    if (included.has(key)) continue;
    const ref = refs.get(key); if (!ref) continue;
    const item = pubByKey.get(key) || (state.space === 'personal' ? localByKey.get(key) : null);
    // Personal membership is a portable link, not proof that its text is on this device.
    // Archived/deleted texts leave the active catalogue; keep their links for restore/import.
    // Public withdrawals remain visible as unavailable editions with their access boundary.
    if (ref.kind === 'personal' && !item) continue;
    items.push(item || { ref, title: t(ref.kind === 'personal' ? 'missingPersonal' : 'missingPublic'), source: ref.slug || '', kind: 'text',
      available: false, progressKnown: false, tags: [], durationSeconds: null }); included.add(key);
  }
  state.prepared = C.prepare(d, items);
  const keysByTopic = new Map(d.categories.map(c=>[c.id,new Set()])), parents = new Map(d.categories.map(c=>[c.id,c.parentId]));
  for (const category of [...d.categories, ...d.collections.filter(c=>c.categoryId).map(c=>({id:c.categoryId,items:c.items}))]) for (const key of category.items) {
    if (!state.prepared.byKey.get(key)?.available) continue;
    let id = category.id;
    while (id && keysByTopic.has(id)) { keysByTopic.get(id).add(key); id = parents.get(id); }
  }
  topicCounts = new Map(Array.from(keysByTopic,([id,keys])=>[id,keys.size]));
  topicSamples = new Map(Array.from(keysByTopic,([id,keys])=>[id,state.prepared.byKey.get(keys.values().next().value)]));
}
let localLoadEpoch = 0, publicLoadEpoch = 0;
async function loadLocal(isCurrent = () => true) {
  const epoch = ++localLoadEpoch;
  try {
    await loadDatabaseModule();
    if (leavingForReader || !isCurrent()) return;
    await localDb.initLocalDB();
    if (localDb.vfsBackendChanged()) throw new Error('STORAGE_CHANGED');
    const personal = await localDb.getMediathequeStructure(), rows = []; let after = '';
    for (;;) {
      const batch = await localDb.listMediathequeMaterials({ after, limit: 500 }); rows.push(...batch);
      if (batch.length < 500) break; after = batch[batch.length - 1].id;
    }
    if (!isCurrent() || epoch !== localLoadEpoch) return;
    state.personal = personal; state.localItems = rows.map(personalMaterial).filter(Boolean); state.localReady = true; state.localError = '';
  } catch (e) { if (!isCurrent() || epoch !== localLoadEpoch) return; state.localError = /STORAGE_CHANGED/.test(e.message) ? t('storageChanged') : /DB_PREFERRED_STORAGE_UNAVAILABLE/.test(e.message) ? t('storageUnavailable') : t('localFailed'); state.localReady = false; }
}
async function loadPublic(isCurrent = () => true) {
  const epoch = ++publicLoadEpoch;
  try { const payload = await api('/api/mediatheque'); payload.structure = C.validate(payload.structure, { publicOnly: true });
    if (!isCurrent() || epoch !== publicLoadEpoch) return;
    state.published = payload; state.publicReady = true; state.publicKnown = true; state.publicError = ''; }
  catch (_) { if (!isCurrent() || epoch !== publicLoadEpoch) return; state.publicError = t('publicFailed'); state.publicReady = false; }
}
async function loadAll() {
  const epoch = ++loadEpoch, isCurrent = () => epoch === loadEpoch;
  let publicDone = false, localDone = false;
  state.loading = true;
  const started = performance.now();
  const paint = () => {
    if (!isCurrent()) return;
    state.loading = !(state.space === 'personal' ? localDone : publicDone);
    // Background results must not disrupt a dialog or an active edit.
    if (state.busy || $('ml-dialog').open) { externalRefreshDirty = true; return; }
    render();
    if (!state.loading && pendingPosition) { restoreLocation(pendingPosition); pendingPosition = null; }
  };
  const publicTask = loadPublic(isCurrent).finally(() => {
    publicDone = true; paint();
    if (isCurrent() && state.publicReady) performance.measure('mediatheque.public-ready', { start: started, end: performance.now() });
  });
  // Public browsing can paint its first cards before opening the personal library.
  const localStart = state.space === 'personal' ? loadLocal(isCurrent)
    : Promise.race([publicTask, new Promise(resolve => setTimeout(resolve, 150))])
      .then(() => isCurrent() && loadLocal(isCurrent));
  const localTask = localStart.finally(() => { localDone = true; paint(); });
  const tutorTask = api('/api/tutor/capabilities').then(cap => {
    if (isCurrent()) { tutorEnabled = !!cap.enabled; paint(); }
  }).catch(() => { if (isCurrent()) tutorEnabled = false; });
  const ownerTask = api('/api/auth/me').then(async result => {
    if (!isCurrent()) return;
    state.owner = result.user?.role === 'owner';
    state.mentorAccount = !!result.user;
    try { if (result.csrf) localStorage.setItem('cloud.csrf', result.csrf); } catch (_) {}
    paint();
    offerShare();
    // Owner's unpublished-changes banner is useful, but never gates public reading.
    if (state.owner) {
      const draft = await api('/api/publication/mediatheque').catch(() => null);
      if (!isCurrent()) return;
      if (draft && !state.editing && !state.busy && !$('ml-dialog').open) state.draft = draft;
      paint();
    }
  }).catch(() => { if (isCurrent()) { state.owner = false; state.mentorAccount = false; paint(); offerShare(); } });
  await Promise.allSettled([publicTask, localTask]);
  if (!isCurrent()) return;
  if (state.localReady && state.publicReady && !state.editing && !state.busy && !$('ml-dialog').open) {
    try {
      const next = C.followCurrent(state.personal.structure, (state.published.items || []).map(i => i.ref));
      if (JSON.stringify(next) !== JSON.stringify(state.personal.structure)) {
        const personal = await localDb.saveMediathequeStructure(next, state.personal.revision);
        if (!isCurrent()) return;
        state.personal = personal;
      }
    } catch (_) {}
  }
  // Keep optional tasks observed without putting them on the first-content path.
  await Promise.allSettled([ownerTask, tutorTask]);
  if (!isCurrent()) return;
  if (externalRefreshDirty) refreshVisibleLibrary();
}

async function save(next) {
  if (!canEdit()) throw new Error('PUBLISHER_FORBIDDEN');
  const revision = $('ml-dialog').open && dialogRevision !== null ? dialogRevision : documentState().revision;
  if (state.space === 'personal') state.personal = await localDb.saveMediathequeStructure(next, revision);
  else { const result = await api('/api/publication/mediatheque/draft', { structure: next, expectedVersion: revision }); state.draft = { ...state.draft, ...result }; }
}
async function mutate(command, success = t('saved')) {
  if (state.busy) return; state.busy = true;
  try { const next = typeof command === 'function' ? command(structure()) : C.command(structure(), command, { publicOnly: state.space === 'public' });
    await save(next); state.selected.clear(); render(); announce(success); }
  catch (e) { announce(errorText(e), true); if (/CONFLICT/.test(e.message)) await refreshStructure(); }
  finally { state.busy = false; if (externalRefreshDirty) queueMicrotask(refreshVisibleLibrary); }
}
async function refreshStructure() {
  if (state.space === 'personal') state.personal = await localDb.getMediathequeStructure();
  else if (state.editing) state.draft = await api('/api/publication/mediatheque');
  render();
}
const managed = item => item?.ref?.kind === 'public' && /^media-[a-f0-9]{20}$/.test(item.ref.slug);
function placesOf(item) {
  const d = state.editing && state.draft ? state.draft.structure : state.published.structure, same = k => k === item.key;
  const places = [...d.categories.filter(c => c.items.some(same)).map(c => C.categoryPath(d, c.id).map(x => x.title).join(' / ')),
    ...d.collections.filter(c => c.items.some(same)).map(c => c.title), ...(d.home.featured === item.key ? [t('section.pinned')] : [])];
  return places.length ? places.join(', ') : t('none');
}
const hasMediaFile = item => !!state.published.items.find(i => i.ref.slug === item.ref.slug && i.ref.workId === item.ref.workId)?.has_media_file;
function archiveHref(item, part = 'package') {
  return '/api/publication/mediatheque/materials/archive?' + new URLSearchParams({ slug: item.ref.slug, workId: item.ref.workId, part });
}
// Каталог отдаёт описание и теги усечёнными; отправляем только то, что владелец изменил.
function changedFields(row, item, data) {
  const tags = value => (value || []).join(', '), out = {};
  const title = String(data.get('title') || '').trim(), description = String(data.get('description') || '').trim(), creator = String(data.get('creator') || '').trim();
  if (title !== (row.title || item.title)) out.title = title;
  if (description !== (row.topic || '').trim()) out.description = description;
  if (creator !== (row.creator || '')) out.creator = creator;
  if (String(data.get('tags') || '').trim() !== tags(row.tags)) out.tags = String(data.get('tags') || '').split(',').map(s => s.trim()).filter(Boolean);
  if (data.has('download') !== (row.download_allowed !== 0)) out.download = data.has('download');
  if (!Object.keys(out).length) out.title = title;
  return out;
}
async function reloadAfterMaterialChange() {
  await loadPublic(); if (state.editing) state.draft = await api('/api/publication/mediatheque');
  projectionInputs = []; rebuild(); render();
}
async function deleteMaterials(items) {
  const result = await api('/api/publication/mediatheque/materials:delete', { items: items.map(i => ({ slug: i.ref.slug, workId: i.ref.workId })) });
  const titles = new Map(items.map(i => [i.ref.workId, i.title]));
  closeDialog(); for (const done of result.deleted) for (const key of Array.from(state.selected)) if (key.includes('/' + encodeURIComponent(done.workId) + '/')) state.selected.delete(key);
  await reloadAfterMaterialChange();
  const failures = result.failed.map(f => (titles.get(f.workId) || f.workId) + ' — ' + errorText({ code: f.code })).join('; ');
  announce(t('deleteReport', { deleted: result.deleted.length, failed: result.failed.length }) + (failures ? ' ' + failures : '')
    + (result.cleanup_pending.length ? ' ' + t('deleteCleanupPending') : ''), result.failed.length > 0);
}
function selectedMaterials() { return Array.from(state.selected).map(k => state.prepared.byKey.get(k)).filter(Boolean); }
function duration(value) {
  if (value == null || !Number.isFinite(value)) return t('durationUnknown');
  const seconds = Math.round(value), h = Math.floor(seconds / 3600), m = Math.floor(seconds % 3600 / 60), s = seconds % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
function materialHref(item) {
  if (!item.available) return '';
  // The isolated reader would immediately replace itself on WebKit.
  const needsCompatiblePlayer = item.videoId && typeof HTMLIFrameElement !== 'undefined'
    && !('credentialless' in HTMLIFrameElement.prototype);
  const reader = tvCatalog || needsCompatiblePlayer ? '/study-library.html?' : '/library.html?';
  const back = (tvCatalog ? '&tv=1' : '') + '&from=mediatheque&return_to=' + encodeURIComponent(makeHref({ viewId: state.viewId, page: state.page }));
  if (state.space === 'personal' && item.localId) return reader + 'my_text=' + encodeURIComponent(item.localId) + back;
  const r = item.ref;
  return reader + 'public_corpus=' + encodeURIComponent(r.slug) + '&public_work=' + encodeURIComponent(r.workId)
    + '&public_snapshot=' + r.snapshotHash + back;
}
function publicMaterialLink(item) {
  const ref = item && item.ref;
  if (!item?.available || ref?.kind !== 'public') return '';
  return new URL('/library.html?public_corpus=' + encodeURIComponent(ref.slug) + '&public_work=' + encodeURIComponent(ref.workId), location.origin).href;
}
function cover(item, time = true) {
  return `<div class="ml-cover" data-kind="${esc(item.kind)}"><div class="ml-cover-type" aria-hidden="true"><span>${esc(t('kind.' + item.kind))}${item.language ? ' / ' + esc(item.language) : ''}</span><strong dir="auto">${esc(item.title || '')}</strong><small dir="auto">${esc(item.source || '')}</small></div>
    ${item.videoId ? `<img src="https://i.ytimg.com/vi/${esc(item.videoId)}/hqdefault.jpg" alt="" loading="lazy" decoding="async" crossorigin="anonymous" referrerpolicy="no-referrer">` : ''}
    ${time && item.durationSeconds != null ? `<span class="ml-cover-time">${esc(duration(item.durationSeconds))}</span>` : ''}</div>`;
}
function button(action, label, extra = '', cls = '') { return `<button type="button" data-action="${action}" class="${cls}" ${extra}>${esc(label)}</button>`; }
// The owner sorts dot's «Видео дня» into collections: the category gets its own tab beside «Все материалы»
// (owner, public showcase, not the preview). Inside it, that tab is the current one.
const DAILY_VIDEO_ID = 'm_daily_video';
function sectionTabsHtml() {
  const daily = state.space === 'public' && state.owner && !state.preview ? structure().categories.find(c => c.id === DAILY_VIDEO_ID) : null;
  const onDaily = !!daily && state.section === 'catalog' && state.filters.category === DAILY_VIDEO_ID;
  return ['home', 'catalog', 'topics', 'collections'].map(s => button('section', t(s === 'catalog' ? 'allMaterials' : s),
    `data-section="${s}" ${state.section === s && !(onDaily && s === 'catalog') ? 'aria-current="page"' : ''}`)).join('')
    + (daily ? button('daily-video', daily.title, `dir="auto" ${onDaily ? 'aria-current="page"' : ''}`) : '');
}
function orderButtons(type, id, canUp, canDown, extra = '') {
  return `<span class="ml-order-buttons">${button('up', '↑', `data-order-type="${type}" data-id="${esc(id)}" aria-label="${esc(t('up'))}" ${canUp ? '' : 'disabled'} ${extra}`)}
    ${button('down', '↓', `data-order-type="${type}" data-id="${esc(id)}" aria-label="${esc(t('down'))}" ${canDown ? '' : 'disabled'} ${extra}`)}</span>`;
}
function itemHtml(item) {
  const selected = state.selected.has(item.key), href = materialHref(item), manage = organizeMode();
  const target = state.filters.collection ? structure().collections.find(c => c.id === state.filters.collection) : structure().categories.find(c => c.id === state.filters.category);
  const index = target?.items.indexOf(item.key) ?? -1;
  const order = manage && state.filters.sort === 'position' && index >= 0;
  const action = item.progressKnown && item.progress === 'in_progress' ? t('continueAction') : t('study');
  return `<article class="ml-item" data-key="${esc(item.key)}" data-selected="${selected}" ${order ? `draggable="true" data-drag-type="item" data-drag-id="${esc(item.key)}"` : ''}>
    ${manage ? `<label class="ml-selection"><input type="checkbox" data-select="${esc(item.key)}" ${selected ? 'checked' : ''} aria-label="${esc(t('selectMaterial', { title: item.title }))}">${esc(t('select'))}</label>` : ''}
    ${href ? `<a href="${esc(href)}" aria-label="${esc(item.title)}">${cover(item)}</a>` : cover(item)}
    <div class="ml-item-copy"><h3 dir="auto">${href ? `<a href="${esc(href)}" data-orig-video="${esc(item.videoId || '')}">${esc(item.title)}</a>` : `<span data-orig-video="${esc(item.videoId || '')}">${esc(item.title)}</span>`}</h3>
      <div class="ml-item-meta"><span dir="auto">${esc(item.source || t('sourceUnknown'))}</span>${!item.videoId && item.kind !== 'text' ? `<span>${esc(duration(item.durationSeconds))}</span>` : ''}</div>
      <div class="ml-item-status"><span>${esc(item.available ? t('kind.' + item.kind) : t('unavailable'))}</span>
      ${item.kind === 'video' && item.language ? `<span dir="auto">${esc(item.language)}</span>` : ''}
      ${item.hasTranslation ? `<span>${esc(t('withTranslation'))}</span>` : ''}${item.progressKnown && item.progress === 'finished' ? `<span>${esc(t('progress.finished'))}</span>` : ''}</div>
      ${placeBadgeHtml(item)}
    </div>
    <div class="ml-item-footer">${href ? `<a class="ml-open" href="${esc(href)}">${esc(action)}</a>` : ''}
      ${manage ? itemCommandsHtml(item, href) : quietCommandsHtml(item, href)}
      ${manage && state.space === 'personal' && item.ref.kind === 'public' ? button('forget-reference', t('forgetReference'), `data-key="${esc(item.key)}"`) : ''}
      ${manage && state.space === 'public' && item.ref.kind === 'public' ? (managed(item)
        ? button('edit-material', t('editMaterial'), `data-key="${esc(item.key)}"`) + button('download-material', t('downloadArchive'), `data-key="${esc(item.key)}" data-part="package"`)
          + (hasMediaFile(item) ? button('download-material', t('downloadMedia'), `data-key="${esc(item.key)}" data-part="media"`) : '')
          + button('delete-material', t('deleteMaterial'), `data-key="${esc(item.key)}"`, 'ml-danger')
        : `<span class="ml-hint" dir="auto">${esc(t('materialNotManaged', { corpus: item.corpusTitle || item.ref.slug }))}</span>`) : ''}
      ${manage && state.space === 'personal' && item.ref.kind === 'personal' ? ((structure().hidden || []).includes(item.key)
        ? button('unhide-item', t('unhide'), `data-key="${esc(item.key)}"`) : button('hide-item', t('hideFromMediatheque'), `data-key="${esc(item.key)}"`, 'ml-quiet')) : ''}
      ${order ? orderButtons('item', item.key, index > 0, index < target.items.length - 1) : ''}
    </div></article>`;
}
// Outside the editor a card shows «Изучать» (and the owner's «Разложить»); the rest waits behind «⋯».
function itemCommandsHtml(item, href) {
  return `${href && tutorEnabled && !organizeMode() ? `<a href="${esc(href+'&tutor=choose')}" class="ml-tutor" title="${esc(t('tutorHint'))}">${esc(t('tutorRead'))}</a>` : ''}
      ${publicMaterialLink(item) ? button('share-link', t('shareLink'), `data-key="${esc(item.key)}"`) : ''}
      ${canPlace() && item.ref.kind === 'public' ? button('place-item', t('place.action'), `data-key="${esc(item.key)}"`, 'ml-place-action')
        : !state.preview && (state.space === 'personal' || item.ref.kind === 'public') ? button('add-item', t('addToCollection'), `data-key="${esc(item.key)}"`) : ''}`;
}
// «⋯» opens upward unless there is no room above and enough below.
function menuOpensDown(spaceAbove, menuHeight, spaceBelow) { return spaceAbove < menuHeight + 8 && spaceBelow >= menuHeight + 8; }
function quietCommandsHtml(item, href) {
  const place = canPlace() && item.ref.kind === 'public';
  const menu = (href && tutorEnabled ? `<a href="${esc(href+'&tutor=choose')}" class="ml-tutor" title="${esc(t('tutorHint'))}">${esc(t('tutorRead'))}</a>` : '')
    + (publicMaterialLink(item) ? button('share-link', t('shareLink'), `data-key="${esc(item.key)}"`) : '')
    + (!place && !state.preview && (state.space === 'personal' || item.ref.kind === 'public') ? button('add-item', t('addToCollection'), `data-key="${esc(item.key)}"`) : '');
  return (place ? button('place-item', t('place.action'), `data-key="${esc(item.key)}"`, 'ml-place-action') : '')
    + (menu ? `<details class="ml-more"><summary aria-label="${esc(t('moreActions'))}" title="${esc(t('moreActions'))}">⋯</summary><div class="ml-more-menu">${menu}</div></details>` : '');
}
function materialsHtml(items, layout = 'cards') { return `<div class="ml-materials" data-layout="${layout}">${items.map(itemHtml).join('')}</div>`; }
function sectionHead(title, section, filters = {}) {
  return `<div class="ml-section-head"><h2>${esc(title)}</h2><a data-nav href="${esc(makeHref({ section, filters: C.filters(filters) }))}">${esc(t('seeAll'))}</a></div>`;
}
function descriptionHtml(description) {
  if (!description) return '';
  try {
    const url=new URL(description.trim());
    if(url.protocol==='https:'&&['www.youtube.com','youtube.com','youtu.be'].includes(url.hostname)) return `<p class="ml-source-link"><a href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">${esc(t('youtubeOriginal'))}<span aria-hidden="true"> ↗</span></a></p>`;
  } catch (_) {}
  return `<p class="ml-tree-description" dir="auto">${esc(description)}</p>`;
}
function collectionHtml(c, index) {
  const items = c.items.map(k => state.prepared.byKey.get(k)).filter(Boolean), available = items.filter(i => i.available);
  const summary = C.durationSummary(items), resume = available.filter(i=>i.progressKnown && i.progress === 'in_progress').sort((a,b)=>(Date.parse(b.openedAt)||0)-(Date.parse(a.openedAt)||0))[0];
  const parts = available.slice(0, 3);
  return `<article class="ml-collection" data-ready="${available.length > 0}" ${organizeMode() ? `draggable="true" data-drag-type="collection" data-drag-id="${esc(c.id)}"` : ''}>
    <a data-nav href="${esc(makeHref({ section: 'catalog', filters: C.filters({ collection: c.id }) }))}"><div class="ml-collection-art" data-parts="${parts.length}">${parts.length ? parts.map(i => cover(i, false)).join('') : '<span class="ml-collection-empty" aria-hidden="true">▤</span>'}</div>
    <h3 dir="auto">${esc(c.title)}</h3><small>${esc(t('materialCount', { count: items.length }))}${state.space === 'public' && !items.length ? ' · ' + esc(t('noPublishedEpisodes')) : summary.known ? ' · ' + esc(duration(summary.seconds)) + (summary.unknown || summary.unavailable ? ' + ' + esc(t('unknownDurationPart')) : '') : ' · ' + esc(t('durationUnknown'))}</small></a>
    ${c.categoryId ? `<a class="ml-series-source" data-nav dir="auto" href="${esc(makeHref({section:'catalog',filters:C.filters({category:c.categoryId})}))}">${esc(structure().categories.find(x=>x.id===c.categoryId)?.title || '')}</a>` : ''}
    ${descriptionHtml(c.description)}
    ${resume ? `<div class="ml-collection-resume"><a class="ml-textlink" href="${esc(materialHref(resume))}">${esc(t('continueAction'))}</a><span dir="auto">${esc(resume.title)}</span></div>` : ''}
    ${canEdit() ? `<div class="ml-actions">${structureActions('collection', c.id)}${organizeMode() ? orderButtons('collection', c.id, index > 0, index < structure().collections.length - 1) : ''}</div>` : ''}</article>`;
}
function categoryCount(id) {
  return topicCounts.get(id) || 0;
}
// Published structure is browsable before its first episode is published.
function channelCollections(category) {
  if (!category) return '';
  const ids = C.descendants(structure(), category.id);
  const series = browseOrder(structure().collections.filter(c=>ids.has(c.categoryId)), collectionReady);
  return series.length ? `<section class="ml-channel-rail" aria-label="${esc(t('channelSeries'))}"><div class="ml-section-head"><h2>${esc(t('channelSeries'))}</h2><a data-nav href="${esc(makeHref({ section: 'collections', filters: C.filters({ category: category.id }) }))}">${esc(t('allSeries',{count:series.length}))}</a></div><div class="ml-rail" data-wrap="${organizeMode()}">${series.map(c=>collectionHtml(c,structure().collections.indexOf(c))).join('')}</div></section>` : '';
}
function collectionContextHtml(collection) {
  const items = collection.items.map(key=>state.prepared.byKey.get(key)).filter(Boolean), summary=C.durationSummary(items);
  const resume = items.filter(i=>i.available && i.progressKnown && i.progress==='in_progress').sort((a,b)=>(Date.parse(b.openedAt)||0)-(Date.parse(a.openedAt)||0))[0];
  return `<div class="ml-collection-context"><p>${esc(t('currentCollection'))}: ${esc(t('materialCount',{count:summary.total}))}${summary.known ? ' · ' + esc(duration(summary.seconds)) + (summary.unknown ? ' + ' + esc(t('unknownDurationPart')) : '') : ' · ' + esc(t('durationUnknown'))}${summary.unavailable ? ' · ' + esc(t('unavailableCount',{count:summary.unavailable})) : ''}</p>
    ${resume ? `<a class="ml-textlink" href="${esc(materialHref(resume))}">${esc(t('continueAction'))}: <span dir="auto">${esc(resume.title)}</span></a>` : ''}</div>`;
}
function topicsOverview() {
  const roots = browseOrder(structure().categories.filter(c => !c.parentId), c => categoryCount(c.id) > 0);
  return state.space==='public' ? channelGrid(roots.slice(0,12)) : `<div class="ml-topics-grid">${roots.map(c => `<a class="ml-topic-link" data-nav href="${esc(makeHref({ section: 'catalog', filters: C.filters({ category: c.id }) }))}"><span dir="auto">${esc(c.title)}</span><small>${categoryCount(c.id)}</small></a>`).join('')}</div>`;
}
function collectionReady(c) { return c.items.some(k=>state.prepared.byKey.get(k)?.available); }
function browseOrder(items, ready) { return state.space === 'public' && !organizeMode() ? items.slice().sort((a,b)=>Number(ready(b))-Number(ready(a))) : items; }
function browseGroups(items, ready, renderGroup) {
  if (state.space !== 'public' || organizeMode()) return renderGroup(items);
  return [true,false].map(available=>{
    const group=items.filter(i=>ready(i)===available);
    return group.length ? `<div class="ml-browse-group" data-ready="${available}"><h3 class="ml-group-title">${esc(t(available?'readyToStudy':'awaitingEpisodes'))}<span>${group.length}</span></h3>${renderGroup(group)}</div>` : '';
  }).join('');
}
function channelGrid(channels) {
  return browseGroups(channels, c=>categoryCount(c.id)>0, group=>`<div class="ml-channel-grid">${group.map(c=>{
    const sample=topicSamples.get(c.id);
    const series=structure().collections.filter(s=>s.categoryId===c.id);
    return `<a class="ml-channel-card" data-ready="${categoryCount(c.id)>0}" data-nav href="${esc(makeHref({section:'catalog',filters:C.filters({category:c.id})}))}">
      ${sample?cover(sample,false):''}<div class="ml-channel-copy"><h3 dir="auto">${esc(c.title)}</h3><p>${esc(t('materialCount',{count:categoryCount(c.id)}))} · ${esc(t('seriesCount',{count:series.length}))}</p>${series.length?`<span dir="auto">${esc(series.slice(0,3).map(s=>s.title).join(' · '))}</span>`:''}</div></a>`;
  }).join('')}</div>`);
}
function homeHtml() {
  const d = structure(), p = state.prepared, all = p.items.filter(i => i.available);
  let html = '';
  const feature = d.home.featured && p.byKey.get(d.home.featured);
  if (feature && feature.available) html += `<section class="ml-feature">${cover(feature)}<div class="ml-feature-copy"><span class="ml-muted">${esc(t('featured'))}</span><h2 dir="auto">${esc(feature.title)}</h2>
    <p>${esc(feature.description || feature.source)}</p><a class="ml-primary" href="${esc(materialHref(feature))}">${esc(feature.progress === 'in_progress' ? t('continueAction') : t('study'))}</a></div></section>`;
  for (const section of d.home.sections) {
    if (section === 'continue') {
      const items = C.query(d, p, { progress: 'in_progress', sort: 'opened_desc' }).filter(i => i.available && i.key !== feature?.key).slice(0, 3);
      if (items.length) html += `<section class="ml-section ml-continue">${sectionHead(t('continueHeading'), 'catalog', { progress: 'in_progress', sort: 'opened_desc' })}<p class="ml-section-note">${esc(t('continueHelp'))}</p>${materialsHtml(items)}</section>`;
    } else if (section === 'pinned') {
      const pinned = d.collections.filter(c => c.pinned);
      if (pinned.length) html += `<section class="ml-section">${sectionHead(t('pinnedHeading'), 'collections')}<div class="ml-collections">${pinned.slice(0, 6).map(c => collectionHtml(c, d.collections.indexOf(c))).join('')}</div></section>`;
    } else if (section === 'recent' && all.length) {
      const items = C.query(d, p, { sort: 'added_desc' }).filter(i => i.available && i.key !== feature?.key).slice(0, 6);
      if (items.length) html += `<section class="ml-section">${sectionHead(t('recentHeading'), 'catalog', { sort: 'added_desc' })}${materialsHtml(items)}</section>`;
    } else if (section === 'topics' && d.categories.length) html += `<section class="ml-section">${sectionHead(t('topicsHeading'), 'topics')}${topicsOverview()}</section>`;
  }
  if (state.space === 'personal' && all.length) {
    const count = C.query(d,p,{uncategorized:true}).filter(i=>i.available).length;
    if (count) html += `<section class="ml-unfiled"><div><h2>${esc(t('uncategorized'))}</h2><p>${esc(t('unfiledHelp',{count}))}</p></div><a data-nav class="ml-textlink" href="${esc(makeHref({section:'catalog',filters:C.filters({uncategorized:true})}))}">${esc(t('organize'))}</a></section>`;
  }
  if (!html) html = `<section class="ml-empty"><h2>${esc(t(all.length ? 'homeHiddenTitle' : 'emptyTitle'))}</h2><p>${esc(t(all.length ? 'homeHiddenBody' : state.space === 'personal' ? 'emptyPersonal' : 'emptyPublic'))}</p>
    ${all.length ? `<a data-nav href="${esc(makeHref({ section: 'catalog', filters: C.filters() }))}" class="ml-primary">${esc(t('allMaterials'))}</a>` : state.space === 'personal' ? `<a href="/" class="ml-primary">${esc(t('addMaterial'))}</a>` : ''}</section>`;
  return html;
}
function option(value, label, current) { return `<option value="${esc(value)}" ${String(current) === String(value) ? 'selected' : ''}>${esc(label)}</option>`; }
function filterSelect(name, label, values) {
  if (name === 'source') return `<label>${esc(label)}<input type="search" data-filter="source" id="ml-filter-source" list="ml-sources" value="${esc(state.filters.source)}" placeholder="${esc(t('findSource'))}" autocomplete="off"><datalist id="ml-sources">${values.slice(0,80).map(([v]) => `<option value="${esc(v)}"></option>`).join('')}</datalist></label>`;
  return `<label>${esc(label)}<select data-filter="${name}" id="ml-filter-${name}">${option('', t('any'), state.filters[name])}${values.map(([v, l]) => option(v, l, state.filters[name])).join('')}</select></label>`;
}
function filtersHtml(panel = false) {
  const f = state.filters, items = state.prepared.items;
  const topic = structure().categories.find(c => c.id === (f.category || structure().collections.find(x => x.id === f.collection)?.categoryId));
  const values = field => Array.from(new Set(items.map(i => i[field]).filter(Boolean))).sort((a, b) => a.localeCompare(b)).map(v => [v, v]);
  const fields = `<div class="ml-filter-fields">
    ${panel ? '' : filterSelect('category', t('category'), structure().categories.map(c => [c.id, C.categoryPath(structure(), c.id).map(x => x.title).join(' / ')]))}
    ${filterSelect('kind', t('format'), ['video', 'audio', 'text'].map(k => [k, t('kind.' + k)]))}
    ${filterSelect('source', t('source'), values('source'))}${filterSelect('genre', t('genre'), values('genre'))}${filterSelect('language', t('language'), values('language'))}
    <label>${esc(t('duration'))}<select id="ml-filter-duration" data-filter="maxDuration">${option('', t('any'), f.maxDuration ?? '')}${[300,600,1200,3600].map(n => option(n, t('upToMinutes', { count: n / 60 }), f.maxDuration)).join('')}</select></label>
    ${filterSelect('progress', t('studyStatus'), ['not_started', 'in_progress', 'finished'].map(p => [p, t('progress.' + p)]))}
    <label>${esc(t('tags'))}<input id="ml-filter-tags" data-filter="tags" value="${esc(f.tags.join(', '))}" placeholder="${esc(t('tagsHint'))}"></label>
    <div>${[['translation', 'withTranslation'], ['captions', 'withCaptions'], ['uncategorized', 'uncategorized'], ...(state.space === 'personal' ? [['hidden', 'hiddenFilter']] : [])].map(([key,label]) => `<label class="ml-checkbox"><input type="checkbox" data-filter="${key}" ${f[key] ? 'checked' : ''}>${esc(t(label))}</label>`).join('')}</div>
    </div>`;
  return panel ? fields.replaceAll('id="ml-filter-','id="ml-panel-filter-').replaceAll('id="ml-sources"','id="ml-panel-sources"').replaceAll('list="ml-sources"','list="ml-panel-sources"') : `<div class="ml-mobile-filters">${button('open-filters',topic ? t('topicButton',{title:topic.title}) : t('topicsAndFilters'))}</div><details class="ml-filters" id="ml-filters" ${state.filterOpen ? 'open' : ''}><summary>${esc(t('filters'))}</summary>${fields}</details>`;
}
function filterSummary(raw, d = structure()) {
  const f = C.filters(raw), parts = [];
  if (f.category) parts.push(C.categoryPath(d,f.category).map(c => c.title).join(' / '));
  if (f.collection) parts.push(d.collections.find(c => c.id === f.collection)?.title || t('collection'));
  if (f.q) parts.push(t('search') + ': ' + f.q);
  for (const key of ['kind','source','genre','language','progress']) if (f[key]) parts.push(key === 'kind' ? t('kind.' + f[key]) : key === 'progress' ? t('progress.' + f[key]) : f[key]);
  if (f.maxDuration) parts.push(t('upToMinutes',{count:f.maxDuration/60}));
  for (const [key,label] of [['translation','withTranslation'],['captions','withCaptions'],['uncategorized','uncategorized']]) if (f[key]) parts.push(t(label));
  if (f.tags.length) parts.push(t('tags') + ': ' + f.tags.join(', '));
  return [...parts, t('sort.' + f.sort), t(f.layout)].join(' · ');
}
function topicPickerHtml() {
  const d = structure(), path = C.categoryPath(d,topicParent), query = C.normalize(topicQuery);
  const topics = d.categories.filter(c => query ? C.normalize(C.categoryPath(d,c.id).map(x=>x.title).join(' ')).includes(query) : c.parentId === (topicParent || null));
  return `<div class="ml-picker-path">${button('filter-topic',t('allMaterials'),'data-id=""')}${path.map(c=>button('filter-topic',c.title,`data-id="${esc(c.id)}"`)).join('')}</div>
    <p class="ml-picker-scope" dir="auto">${esc(t('selectedTopic'))}: ${esc(path.map(c=>c.title).join(' / ') || t('allMaterials'))}</p>
    <div class="ml-picker-options">${topics.slice(0,100).map(c=>button('filter-topic',query ? C.categoryPath(d,c.id).map(x=>x.title).join(' / ') : c.title,`data-id="${esc(c.id)}" dir="auto"`)).join('') || `<p>${esc(t(query ? 'noTopics' : 'noSubtopics'))}</p>`}</div>${topics.length>100 ? `<p>${esc(t('refineTopicSearch'))}</p>` : ''}`;
}
function openFilters() {
  filterDraft = C.filters(state.filters); topicParent = filterDraft.category; topicQuery = '';
  showDialog(t('topicsAndFilters'), `<label>${esc(t('findTopic'))}<input type="search" id="ml-picker-search" autocomplete="off"></label><div id="ml-topic-picker">${topicPickerHtml()}</div>${filtersHtml(true)}${formActions(t('showResults'))}`, data => {
    for (const node of $('ml-form').querySelectorAll('[data-filter]')) {
      const key = node.dataset.filter; filterDraft[key] = node.type === 'checkbox' ? node.checked : key === 'maxDuration' ? node.value ? Number(node.value) : null : key === 'tags' ? node.value.split(',').map(v=>v.trim()).filter(Boolean) : node.value;
    }
    filterDraft.category = topicParent; const next = C.filters(filterDraft), viewId = state.viewId; closeDialog(); navigate('catalog',next,{viewId});
  });
  $('ml-dialog').classList.add('ml-filter-dialog');
}
function activeFiltersHtml() {
  const f = state.filters, chips = [];
  for (const field of ['q','kind','source','genre','language','maxDuration','progress','translation','captions','uncategorized','hidden','tags']) {
    const value = f[field]; if (!value || (Array.isArray(value) && !value.length)) continue;
    const label = field === 'kind' ? t('kind.' + value) : field === 'progress' ? t('progress.' + value) : field === 'maxDuration' ? t('upToMinutes', { count: value / 60 })
      : typeof value === 'boolean' ? t(field === 'translation' ? 'withTranslation' : field === 'captions' ? 'withCaptions' : field === 'hidden' ? 'hiddenFilter' : 'uncategorized') : Array.isArray(value) ? value.join(', ') : value;
    chips.push(button('clear-filter', label + ' ×', `data-field="${field}" aria-label="${esc(t('removeFilter', { value: label }))}"`));
  }
  return chips.length ? `<div class="ml-active-filters">${chips.join('')}${button('reset-filters', t('reset'), '', 'ml-quiet')}</div>` : '';
}
function bulkHtml(items) {
  if (!organizeMode()) return '';
  const n = state.selected.size;
  return `<div class="ml-bulk" data-has-selection="${n>0}" aria-label="${esc(t('selectedCount',{count:n}))}"><label class="ml-checkbox"><input id="ml-select-page" type="checkbox" ${items.length && items.every(i => state.selected.has(i.key)) ? 'checked' : ''}>${esc(t('selectPage'))}</label>
    <strong>${esc(t('selectedCount', { count: n }))}</strong>${button('assign', t('distribute'), n ? '' : 'disabled')}${button('tags', t('tags'), n ? '' : 'disabled')}
    ${button('feature', t('featureAction'), n === 1 ? '' : 'disabled')}
    ${state.filters.category || state.filters.collection ? button('remove-items', t('removeFromHere'), n ? '' : 'disabled') : ''}
    ${state.space === 'public' ? button('delete-selected', t('deleteSelected'), n ? '' : 'disabled', 'ml-danger') : button('hide-selected', t('hideFromMediatheque'), n ? '' : 'disabled')}
    ${n ? button('clear-selection', t('clearSelection'), '', 'ml-quiet') : ''}</div>`;
}
function catalogHtml() {
  const d = structure(), f = state.filters, size = 36, inbox = placeInbox();
  const results = C.query(d, state.prepared, f).filter(i => !(inbox && state.unplacedOnly) || !P.placesOf(d, i.key).length);
  const pages = Math.max(1, Math.ceil(results.length / size)); state.page = Math.min(state.page, pages);
  const items = results.slice((state.page - 1) * size, state.page * size), collection = d.collections.find(c => c.id === f.collection), category = d.categories.find(c => c.id === f.category);
  const context = collection || category;
  const home = category || (collection?.categoryId ? d.categories.find(c => c.id === collection.categoryId) : null);
  const path = home ? C.categoryPath(d, home.id) : [];
  const matches = C.navigationMatches(d, f.q).slice(0, 6);
  const navMatches = matches.length ? `<div class="ml-navmatches">${matches.map(m => `<a data-nav href="${esc(makeHref({ section: 'catalog', filters: C.filters({ [m.type]: m.id }) }))}"><small>${esc(t(m.type))}</small><span dir="auto">${esc(m.path)}</span></a>`).join('')}</div>` : '';
  return `<div class="ml-catalog-layout">${sideHtml(d, path, collection)}
    <section class="ml-catalog-results"><nav class="ml-breadcrumbs" aria-label="${esc(t('searchScope'))}"><a data-nav href="${esc(makeHref({ section: 'catalog', filters: C.filters() }))}">${esc(t('allMaterials'))}</a>
      ${path.map(c => `<span aria-hidden="true">/</span><a data-nav href="${esc(makeHref({ section: 'catalog', filters: C.filters({ category: c.id }) }))}" dir="auto">${esc(c.title)}</a>`).join('')}
      ${collection ? `<span aria-hidden="true">/</span><span dir="auto">${esc(collection.title)}</span>` : ''}</nav>
      <div class="ml-result-head"><div><h2 dir="auto">${esc(context?.title || t('allMaterials'))}</h2><small>${esc(t('materialCount', { count: results.length }))}${category ? ' · ' + esc(t('includesSubcategories')) : ''}</small></div>
        <div class="ml-result-controls"><select id="ml-sort" aria-label="${esc(t('sortLabel'))}">${C.SORTS.map(s => option(s, t('sort.' + s), f.sort)).join('')}</select>
        <div class="ml-layout-toggle" role="group" aria-label="${esc(t('layout'))}">${['cards','list'].map(l => button('layout', t(l), `data-layout="${l}" aria-pressed="${f.layout === l}"`)).join('')}</div></div></div>
      ${descriptionHtml(context?.description)}
      ${inbox ? `<div class="ml-place-bar">${button('place-unplaced', t('place.onlyUnplaced'), `aria-pressed="${!!state.unplacedOnly}"`)}<p>${esc(t(f.category === P.DAILY_ID ? 'place.keepHint' : 'place.unsortedHint'))}</p></div>` : ''}
      ${collection ? collectionContextHtml(collection) : channelCollections(category)}
      ${canEdit() && context ? `<div class="ml-toolbar">${structureActions(collection ? 'collection' : 'category', context.id)}${organizeMode() ? button('assign', t('addSelectedHere'), state.selected.size ? '' : 'disabled') : ''}</div>` : ''}
      ${filtersHtml()}${activeFiltersHtml()}
      <div class="ml-view-controls">${d.views.length ? `<label class="ml-view-select"><span>${esc(t('savedViews'))}</span><select id="ml-view-select" aria-label="${esc(t('savedViews'))}">${option('', t('currentView'), state.viewId)}${d.views.map(v => option(v.id, v.title, state.viewId)).join('')}</select></label>` : ''}
      ${canEdit() ? button('save-view', t('saveView')) : ''}</div>
      ${state.viewId && d.views.some(v=>v.id === state.viewId) ? `<div class="ml-view-state"><span>${esc(t(C.sameFilters(d.views.find(v=>v.id===state.viewId).filters,f) ? 'viewUnchanged' : 'viewModified'))}</span>${button('view-rules',t('viewRules'),`data-id="${esc(state.viewId)}"`)}${!C.sameFilters(d.views.find(v=>v.id===state.viewId).filters,f) ? button('use-view',t('resetView'),`data-id="${esc(state.viewId)}"`) : ''}</div>` : ''}
      ${context ? '' : navMatches}
      <section class="ml-results" id="ml-results" tabindex="-1" aria-label="${esc(context?.title || t('allMaterials'))}">${context ? `<div class="ml-scope"><input type="search" id="ml-scope-search" class="ml-scope-search" value="${esc(f.q)}" placeholder="${esc(t('searchIn',{title:context.title}))}" aria-label="${esc(t('searchIn',{title:context.title}))}" dir="auto">${f.q && results.length ? button('search-all', t('searchAll'), '', 'ml-quiet') : ''}</div>${navMatches}` : ''}${category && !collection || pages > 1 ? `<div class="ml-results-head">${category && !collection ? `<h2>${esc(t('topicMaterials'))}</h2>` : ''}${pager(pages, results.length, size)}</div>` : ''}
      ${bulkHtml(items)}${results.length ? materialsHtml(items, f.layout) : emptyCatalogHtml(context)}
      ${pager(pages, 0, 0, t('pagesBottom'))}</section>
    </section></div>`;
}
// PC side panel: channels apart from topics, counts everywhere, the open topic unfolds into subtopics and collections.
function sideHtml(d, path, collection) {
  const href = filters => esc(makeHref({ section: 'catalog', filters: C.filters(filters) }));
  const link = (filters, title, count, current) => `<a data-nav href="${href(filters)}" ${current ? 'aria-current="page"' : ''}><span dir="auto">${esc(title)}</span><small>${count}</small></a>`;
  const open = path[0];
  const sub = root => {
    const ids = C.descendants(d, root.id);
    const topics = d.categories.filter(c => c.parentId === root.id && (organizeMode() || state.space !== 'public' || categoryCount(c.id) > 0));
    const series = d.collections.filter(c => ids.has(c.categoryId));
    const ready = c => c.items.filter(k => state.prepared.byKey.has(k)).length;
    return topics.length || series.length ? `<div class="ml-side-sub">${topics.map(c => link({ category: c.id }, c.title, categoryCount(c.id), path.some(x => x.id === c.id) && !collection)).join('')}${series.map(c => link({ collection: c.id }, c.title, ready(c), collection?.id === c.id)).join('')}</div>` : '';
  };
  const entry = c => link({ category: c.id }, c.title, categoryCount(c.id), open?.id === c.id && path.length === 1 && !collection) + (open?.id === c.id ? sub(c) : '');
  const roots = d.categories.filter(c => !c.parentId && (organizeMode() || state.space !== 'public' || categoryCount(c.id) > 0 || open?.id === c.id));
  const group = (title, list) => list.length ? `<h3 class="ml-side-group">${esc(t(title))}</h3>${list.map(entry).join('')}` : '';
  const body = state.space === 'public' ? group('sideChannels', roots.filter(c => c.id.startsWith('yt_'))) + group('sideTopics', roots.filter(c => !c.id.startsWith('yt_'))) : roots.map(entry).join('');
  return `<aside class="ml-side"><h2>${esc(t('topicsHeading'))}</h2>
    <a data-nav href="${href({})}" ${!path.length && !collection ? 'aria-current="page"' : ''}>${esc(t('allMaterials'))}</a>
    ${body}
    <a class="ml-side-map" data-nav href="${esc(makeHref({ section: 'topics', filters: C.filters() }))}">${esc(t('topicMap'))}</a>
    ${d.views.length ? `<div class="ml-side-views"><h2>${esc(t('savedViews'))}</h2>${d.views.map(v => `<a data-action="use-view" data-id="${esc(v.id)}" href="${esc(makeHref({ section: 'catalog', filters: v.filters, viewId: v.id }))}" ${state.viewId === v.id ? 'aria-current="page"' : ''}>${esc(v.title)}</a>`).join('')}</div>` : ''}</aside>`;
}
function emptyCatalogHtml(context) {
  const scoped = C.query(structure(), state.prepared, C.filters({category:state.filters.category,collection:state.filters.collection}));
  if (state.space === 'public' && scoped.length === 0) return `<div class="ml-empty"><h2>${esc(t('noPublishedEpisodes'))}</h2><p>${esc(t('noPublishedEpisodesHelp'))}</p>${state.owner && !state.preview ? button('video-queue',t('videoQueue.open')) + button('publish-material',t('addPublicMaterial'),'','ml-primary') : ''}${context ? button('search-all',t('searchAll')) : ''}</div>`;
  return `<div class="ml-empty"><h2>${esc(t('noResults'))}</h2><p>${esc(t('noResultsBody'))}</p>${button('search-all',t('searchAll'))}${button('reset-filters',t('reset'),'','ml-quiet')}</div>`;
}
function pageRange(page, size, total) { return { from: Math.min(total, (page - 1) * size + 1), to: Math.min(total, page * size) }; }
function pager(pages, total, size, label = t('pages')) {
  const range = total ? pageRange(state.page, size, total) : null;
  return pages>1?`<nav class="ml-pager" aria-label="${esc(label)}">${range ? `<span class="ml-pager-range">${esc(t('pageRange',{ ...range, total }))}</span>` : ''}${button('previous-page',t('previous'),state.page>1?'':'disabled')}<span>${state.page} / ${pages}</span>${button('next-page',t('next'),state.page<pages?'':'disabled')}</nav>`:'';
}
function topicsHtml() {
  const d = structure(), tokens = C.normalize(state.topicSearch).split(/\s+/).filter(Boolean), visibleIds = new Set();
  for (const c of d.categories) if (tokens.every(x => C.normalize(c.title + ' ' + c.description).includes(x))) C.categoryPath(d,c.id).forEach(p => visibleIds.add(p.id));
  if(state.space==='public'&&!organizeMode()) {
    const channels=browseOrder(d.categories.filter(c=>visibleIds.has(c.id)&&(!c.parentId||tokens.length)),c=>categoryCount(c.id)>0);
    const pages=Math.max(1,Math.ceil(channels.length/36));state.page=Math.max(1,Math.min(state.page,pages));
    return `<section><div class="ml-section-head"><div><h2>${esc(t('publicChannels'))}</h2><p>${esc(t('publicChannelsHelp'))}</p></div></div><input class="ml-topic-search" id="ml-topic-search" value="${esc(state.topicSearch)}" placeholder="${esc(t('findTopic'))}" aria-label="${esc(t('findTopic'))}">${channels.length?channelGrid(channels.slice((state.page-1)*36,state.page*36)):`<div class="ml-empty"><p>${esc(t('noTopics'))}</p></div>`}${pager(pages)}</section>`;
  }
  const level = parentId => d.categories.filter(c => c.parentId === parentId && visibleIds.has(c.id)).map((c) => {
    const siblings = d.categories.filter(x => x.parentId === parentId), index = siblings.indexOf(c), children = d.categories.filter(x => x.parentId === c.id);
    const count = categoryCount(c.id);
    if (state.space === 'public' && !organizeMode() && count === 0 && !tokens.length) return '';
    return `<div class="ml-tree-item" ${organizeMode() ? `draggable="true" data-drag-type="category" data-drag-id="${esc(c.id)}"` : ''}><div class="ml-tree-line">
      <a data-nav href="${esc(makeHref({ section: 'catalog', filters: C.filters({ category: c.id }) }))}" dir="auto">${esc(c.title)}</a><small>${esc(t('materialCount', { count }))}</small>
      ${canEdit() ? `<div class="ml-actions">${organizeMode() ? orderButtons('category', c.id, index > 0, index < siblings.length - 1) : ''}${structureActions('category', c.id)}${button('new-category', '+', `data-parent="${esc(c.id)}" aria-label="${esc(t('newSubcategory'))}"`)}</div>` : ''}</div>
      ${c.description ? `<p class="ml-tree-description" dir="auto">${esc(c.description)}</p>` : ''}
      ${children.length ? `<details data-expand="${esc(c.id)}" ${state.expanded.has(c.id) || tokens.length ? 'open' : ''}><summary>${esc(t('subcategoryCount', { count: children.length }))}</summary>${level(c.id)}</details>` : ''}</div>`;
  }).join('');
  return `<section><div class="ml-section-head"><div><h2>${esc(t('topicMap'))}</h2><p>${esc(t('topicMapHelp'))}</p></div>${canEdit() && d.categories.length ? button('new-category', t('newCategory')) : ''}</div>
    <input class="ml-topic-search" id="ml-topic-search" value="${esc(state.topicSearch)}" placeholder="${esc(t('findTopic'))}" aria-label="${esc(t('findTopic'))}">
    <div class="ml-tree">${level(null) || `<div class="ml-empty"><p>${esc(t('noTopics'))}</p>${canEdit() ? button('new-category', t('newCategory'), '', 'ml-primary') : ''}</div>`}</div></section>`;
}
function collectionsHtml() {
  const d = structure();
  if(state.space==='public'&&!organizeMode()) {
    const ids=state.filters.category?C.descendants(d,state.filters.category):null;
    const tokens=C.normalize(state.topicSearch).split(/\s+/).filter(Boolean);
    const series=browseOrder(d.collections.filter(c=>(!ids||ids.has(c.categoryId))&&tokens.every(w=>C.normalize(c.title+' '+c.description+' '+(d.categories.find(t=>t.id===c.categoryId)?.title||'')).includes(w))),collectionReady);
    const pages=Math.max(1,Math.ceil(series.length/24));state.page=Math.max(1,Math.min(state.page,pages));
    return `<section><div class="ml-section-head"><h2 dir="auto">${esc(d.categories.find(c=>c.id===state.filters.category)?.title||t('collections'))}</h2></div><input class="ml-topic-search" id="ml-collection-search" value="${esc(state.topicSearch)}" placeholder="${esc(t('search'))}" aria-label="${esc(t('search'))}">${browseGroups(series.slice((state.page-1)*24,state.page*24),collectionReady,group=>`<div class="ml-collections">${group.map(c=>collectionHtml(c,d.collections.indexOf(c))).join('')}</div>`)}${!series.length?`<div class="ml-empty"><p>${esc(t('noCollections'))}</p></div>`:''}${pager(pages)}</section>`;
  }
  return `<section class="ml-section"><div class="ml-section-head"><div><h2>${esc(t('collections'))}</h2><p>${esc(t('collectionsHelp'))}</p></div>${canEdit() ? button('new-collection', t('newCollection')) : ''}</div>
    <div class="ml-collections">${d.collections.map(c=>collectionHtml(c,d.collections.indexOf(c))).join('')}</div>
    ${d.collections.length ? '' : `<div class="ml-empty"><p>${esc(t('noCollections'))}</p></div>`}</section>
    ${d.views.length ? `<section><h2>${esc(t('savedViews'))}</h2>${d.views.map(v => `<div class="ml-view-row"><div><a href="${esc(makeHref({ section: 'catalog', filters: v.filters, viewId: v.id }))}" data-action="use-view" data-id="${esc(v.id)}">${esc(v.title)}</a><p>${esc(t('dynamicView'))}</p></div>
      <div class="ml-actions">${button('view-rules',t('viewRules'),`data-id="${esc(v.id)}"`)}${canEdit() ? button('delete-view', t('delete'), `data-id="${esc(v.id)}"`, 'ml-quiet') : ''}</div></div>`).join('')}</section>` : ''}`;
}
function toolbarHtml() {
  if (!organizeMode()) return '';
  return `<div class="ml-toolbar">${button('new-category', t('newCategory'))}${button('new-collection', t('newCollection'))}${button('edit-home', t('editHome'))}
    ${state.space === 'public' ? `<details class="ml-editor-tools"><summary>${esc(t('editorTools'))}</summary><div class="ml-actions">${button('template',t('template'))}${button('editorial-template',t('editorialTemplate'))}${button('research-reserve',t('researchReserve'))}${button('history',t('history'))}</div></details>` : button('template',t('template'))}${button('undo', t('undo'), documentState().canUndo ? '' : 'disabled')}
    ${state.space === 'personal' ? button('export', t('export')) + button('import', t('import')) : ''}</div>`;
}
function render() {
  const focus = document.activeElement, selector = focusSelector(focus), start = focus?.selectionStart, end = focus?.selectionEnd;
  rebuild(); const d = structure();
  const active = state.space === 'personal' ? state.localReady : state.publicReady;
  $('ml-root').setAttribute('aria-busy', String(state.loading));
  $('ml-root').dataset.space=state.space;
  $('ml-root').classList.toggle('ml-has-selection', organizeMode() && state.selected.size > 0);
  $('ml-root').innerHTML = `<div class="ml-heading"><div class="ml-heading-copy"><h1>${esc(t('title'))}</h1><p>${esc(d.home.title || t(state.space === 'public' ? 'publicSubtitle' : 'personalSubtitle'))}</p></div>
    <div class="ml-actions">${state.space === 'public' && !organizeMode() ? '<a class="ml-textlink" href="/speaking.html">' + esc(({ru:'Аудиословарь',en:'Audio dictionary',he:'מילון קולי'})[window.appGetLocale()] || 'Audio dictionary') + '</a>' : ''}${canEdit() && !organizeMode() && documentState().canUndo ? button('undo', t('undo')) : ''}${state.preview ? '' : state.space === 'personal' && state.localReady ? button('organize', t(state.editing ? 'finishEditing' : 'organize'))
      : state.owner ? button('organize', t(state.editing ? 'closeEditor' : 'editPublic')) : ''}
      ${state.space === 'personal' ? (state.mentorAccount ? button('mentor-archive',globalThis.LpMentor.name()) : '') + `<a class="ml-textlink" href="/">${esc(t('addMaterial'))}</a>` : state.owner && !state.preview ? button('video-queue',t('videoQueue.open')) + button('publish-material',t('addPublicMaterial'),'','ml-primary') : ''}</div></div>

    ${state.preview ? `<div class="ml-banner"><div><strong>${esc(t('previewTitle'))}</strong><p>${esc(t('previewHelp'))}</p></div><div class="ml-actions">${button('publish', t('publish'), '', 'ml-primary')}${button('exit-preview', t('backToDraft'))}</div></div>`
      : state.editing && state.space === 'public' ? `<div class="ml-banner"><span>${esc(t('draftNotice'))} · ${esc(t('revision', { count: state.draft?.revision || 0 }))}</span><div class="ml-actions">${pendingShowcaseChanges() ? button('publish-pending', t('publishNow'), '', 'ml-primary') : ''}${button('preview', t('preview'))}</div></div>`
      : state.space === 'public' && pendingShowcaseChanges() ? (pending => `<div class="ml-banner"><span>${esc(t('pendingChanges', { count: pending }))}</span><div class="ml-actions">${button('publish-pending', t('publishNow'), '', 'ml-primary')}${button('organize', t('continueEditing'))}</div></div>`)(pendingShowcaseChanges()) : ''}
    ${state.publicError ? `<div class="ml-banner ml-banner-error"><span>${esc(state.publicError)}</span>${button('retry', t('retry'))}</div>` : ''}
    ${state.localError ? `<div class="ml-banner ml-banner-error"><span>${esc(state.localError)}</span>${button('retry-local', t('retry'))}</div>` : ''}
    ${updateWorker || updateRequired ? `<div class="ml-banner"><span>${esc(t('updateAvailable'))}</span>${button('update-app',t('updateNow'))}</div>` : ''}
    <div class="ml-discovery"><div class="ml-space" role="group" aria-label="${esc(t('space'))}">${button('space', t('public'), 'data-space="public" aria-pressed="' + (state.space === 'public') + '"')}${button('space', t('personal'), 'data-space="personal" aria-pressed="' + (state.space === 'personal') + '"')}</div><div class="ml-searchbar"><label class="ml-search"><span class="sr-only">${esc(t('search'))}</span><input type="search" id="ml-search" value="${esc(state.filters.q)}" placeholder="${esc(t('searchPlaceholder'))}"></label>
    ${state.section !== 'catalog' ? button('search-submit', t('search')) : ''}</div></div>
    <nav class="ml-tabs" aria-label="${esc(t('navigation'))}">${sectionTabsHtml()}</nav>
    ${toolbarHtml()}<div id="ml-content" tabindex="-1">${!active ? `<p class="ml-loading">${esc(t(state.localError || state.publicError ? 'retryHelp' : 'loading'))}</p>`
      : state.section === 'home' ? `${d.home.description ? `<p class="ml-home-description">${esc(d.home.description)}</p>` : ''}${homeHtml()}`
      : state.section === 'catalog' ? catalogHtml() : state.section === 'topics' ? topicsHtml() : collectionsHtml()}</div>
    <p class="ml-storage">${esc(t(state.space === 'personal' ? 'localStorageNote' : 'videoOnlineNote'))}</p>`;
  // O-021: the HE interface shows a YouTube material's original title.
  try { const root = $('ml-root'); window.LpOriginalTitle && window.LpOriginalTitle.paint(root); } catch (_) {}
  $('ml-root').querySelectorAll('.ml-cover img').forEach(img => {
    const loaded = () => { if (img.naturalWidth) img.parentElement.dataset.loaded = 'true'; };
    if (img.complete) loaded(); else img.addEventListener('load',loaded,{once:true});
    img.addEventListener('error', () => img.remove(), { once: true });
  });
  $('ml-filters')?.addEventListener('toggle', event => { state.filterOpen = event.target.open; });
  $('ml-root').querySelectorAll('[data-expand]').forEach(details => details.addEventListener('toggle', () => { if (details.open) state.expanded.add(details.dataset.expand); else state.expanded.delete(details.dataset.expand); }));
  if (selector) { const next = document.querySelector(selector); if (next) { next.focus({ preventScroll: true }); if (typeof start === 'number' && next.setSelectionRange) try { next.setSelectionRange(start, end); } catch (_) {} } }
}

// Отмена (кнопка, крестик, Esc) — не то же, что успешная отправка: только она зовёт onCancel.
function closeDialog() { const cancel = dialogCancel; dialogCancel = null; placeDraft = null; $('ml-dialog').close(); dialogAction = null; dialogRevision = null; if (cancel) Promise.resolve().then(cancel).catch(() => {}); $('ml-dialog').classList.remove('ml-filter-dialog'); lastDialogFocus?.focus?.({ preventScroll: true }); }
function showDialog(title, html, action, onCancel) {
  if (!$('ml-dialog').open) lastDialogFocus = document.activeElement;
  $('ml-dialog-title').textContent = title;
  $('ml-dialog-body').innerHTML = `<form class="ml-form" id="ml-form">${html}<p id="ml-form-error" class="ml-form-error" role="alert" hidden></p></form>`;
  dialogAction = action; dialogCancel = typeof onCancel === 'function' ? onCancel : null;
  dialogRevision = documentState().revision;
  if (!$('ml-dialog').open) $('ml-dialog').showModal();
  $('ml-dialog').querySelector('input:not([type=hidden]),select,textarea,button[type=submit]')?.focus();
  $('ml-dialog').scrollTop = 0;
  $('ml-dialog-body').scrollTop = 0;
}
function changePreviewHtml(before, after) {
  const changes = C.structureChanges(before, after);
  if (!changes.length) return `<p>${esc(t('noChanges'))}</p>`;
  const titleFor = key => state.prepared.byKey.get(key)?.title || t('referenceUnavailable');
  const valueFor = (field, value, document) => {
    if (field === 'parentId' || field === 'categoryId') return document.categories.find(c => c.id === value)?.title || t('rootCategory');
    if (field === 'featured') return value ? titleFor(value) : t('none');
    if (field === 'filters') return filterSummary(value, document);
    if (field === 'sections') return value.map(s => t('section.' + s)).join(', ');
    return typeof value === 'boolean' ? t(value ? 'yes' : 'no') : Array.isArray(value) ? value.join(', ') : String(value || t('none'));
  };
  return `<div class="ml-change-preview"><p>${esc(t('changesCount', {count:changes.length}))}</p><ul class="ml-change-list">${changes.map(c => {
    const members = (keys, label) => keys.length ? `<details><summary>${esc(t(label, {count:keys.length}))}</summary><ul>${keys.map(k => `<li dir="auto">${esc(titleFor(k))}</li>`).join('')}</ul></details>` : '';
    return `<li><strong dir="auto">${esc(t('changeTypes.' + c.type))}${c.title ? ': ' + esc(c.type === 'annotations' ? titleFor(c.id) : c.title) : ''}</strong><span class="ml-change-kind">${esc(t('changeKinds.' + c.kind))}</span>
      ${c.fields.length ? `<dl>${c.fields.map(f => `<dt>${esc(t('changeFields.' + f))}</dt><dd><span dir="auto">${esc(valueFor(f,c.before[f],before))}</span><span aria-hidden="true"> → </span><span dir="auto">${esc(valueFor(f,c.after[f],after))}</span></dd>`).join('')}</dl>` : ''}
      ${members(c.added,'linksAdded')}${members(c.removed,'linksRemoved')}${c.reordered ? `<p>${esc(t('orderChanged'))}</p>` : ''}</li>`;
  }).join('')}</ul><p>${esc(t('organizationOnly'))}</p></div>`;
}
function previewStructure(next, title, applyLabel = t('applyChanges'), success = t('saved')) {
  const base = structure(), revision = dialogRevision ?? documentState().revision;
  showDialog(title, changePreviewHtml(base,next) + formActions(applyLabel), () => formSave(next,success));
  dialogRevision = revision;
}
function formActions(label = t('save'), danger = false) {
  return `<div class="ml-form-actions">${button('cancel-dialog', t('cancel'))}<button type="submit" class="${danger ? 'ml-danger' : 'ml-primary'}">${esc(label)}</button></div>`;
}
async function formSave(next, message = t('saved')) {
  await save(next);
  // Repair only references removed by this write; unrelated search/filter state survives.
  const d = structure(); let changed = false;
  for (const [field, entries] of [['category', d.categories], ['collection', d.collections]]) {
    if (state.filters[field] && !entries.some(c => c.id === state.filters[field])) { state.filters[field] = ''; changed = true; }
  }
  if (state.viewId && !d.views.some(v => v.id === state.viewId)) { state.viewId = ''; changed = true; }
  if (changed) { state.page = 1; persist(); }
  closeDialog(); state.selected.clear(); render(); announce(message);
}
function categoryOptions(current, exclude = new Set(), d = structure()) {
  return option('', t('rootCategory'), current || '') + d.categories.filter(c => !exclude.has(c.id))
    .map(c => option(c.id, C.categoryPath(d, c.id).map(x => x.title).join(' / '), current)).join('');
}
function editCategory(id, parentId) {
  const c = structure().categories.find(x => x.id === id), excluded = c ? C.descendants(structure(), c.id) : new Set();
  showDialog(t(c ? 'editCategory' : 'newCategory'), `<label>${esc(t('name'))}<input name="title" maxlength="200" required value="${esc(c?.title || '')}"></label>
    <label>${esc(t('description'))}<textarea name="description" maxlength="2000">${esc(c?.description || '')}</textarea></label>
    <label>${esc(t('parentCategory'))}<select name="parentId">${categoryOptions(c?.parentId || parentId, excluded)}</select></label>
    ${c ? `<div class="ml-actions">${button('merge-category', t('merge'), `data-id="${esc(c.id)}"`)}${button('delete-category', t('delete'), `data-id="${esc(c.id)}"`, 'ml-danger')}</div>` : ''}${formActions()}`,
  async data => {
    let d = C.command(structure(), { type: c ? 'category.update' : 'category.create', id: c?.id || uid(), title: data.get('title').trim(), description: data.get('description').trim(), parentId: data.get('parentId') || null });
    if (c && c.parentId !== (data.get('parentId') || null)) d = C.command(d, { type: 'category.move', id: c.id, parentId: data.get('parentId') || null });
    await formSave(d);
  });
}
function editCollection(id) {
  const c = structure().collections.find(x => x.id === id);
  showDialog(t(c ? 'editCollection' : 'newCollection'), `<label>${esc(t('name'))}<input name="title" maxlength="200" required value="${esc(c?.title || '')}"></label>
    <label>${esc(t('description'))}<textarea name="description" maxlength="2000">${esc(c?.description || '')}</textarea></label>
    <label>${esc(t('collectionTopic'))}<select name="categoryId">${categoryOptions(c?.categoryId || state.filters.category)}</select></label>
    <label class="ml-checkbox"><input type="checkbox" name="pinned" ${c?.pinned ? 'checked' : ''}>${esc(t('pinHome'))}</label>
    ${c ? button('delete-collection', t('delete'), `data-id="${esc(c.id)}"`, 'ml-danger') : ''}${formActions()}`,
  async data => {
    const id = c?.id || uid(); let d = structure();
    if (!c) d = C.command(d, { type: 'collection.create', id, title: data.get('title').trim(), description: data.get('description').trim() });
    d = C.command(d, { type: 'collection.update', id, title: data.get('title').trim(), description: data.get('description').trim(), pinned: data.has('pinned'), categoryId: data.get('categoryId') || null });
    await formSave(d);
  });
}
function deleteCategory(id) {
  const c = structure().categories.find(x => x.id === id); if (!c) return;
  showDialog(t('deleteCategory'), `<p>${esc(t('deleteCategoryHelp', { title: c.title }))}</p><label>${esc(t('childrenAction'))}<select name="children"><option value="lift">${esc(t('liftChildren'))}</option><option value="subtree">${esc(t('removeSubtree'))}</option></select></label>${formActions(t('deleteCategory'), true)}`,
    async data => { await formSave(C.command(structure(), { type: 'category.remove', id, children: data.get('children') }), t('categoryRemoved')); if (state.filters.category === id) { state.filters.category = ''; persist(); render(); } });
}
function mergeCategory(id) {
  const c = structure().categories.find(x => x.id === id); if (!c) return;
  const excluded = C.descendants(structure(), id), targets = structure().categories.filter(x => !excluded.has(x.id));
  if (!targets.length) { announce(t('mergeNoTarget')); return; }
  showDialog(t('merge'), `<p>${esc(t('mergeHelp', { title: c.title }))}</p><label>${esc(t('mergeTarget'))}<select name="targetId">${targets.map(x => option(x.id, C.categoryPath(structure(), x.id).map(y => y.title).join(' / '), '')).join('')}</select></label>${formActions(t('reviewChanges'))}`,
    data => previewStructure(C.command(structure(), { type: 'category.merge', id, targetId: data.get('targetId') }), t('merge'), t('merge')));
}
function destinationFields(d, saveOnly = false) {
  const values = [...d.categories.map(c => ['category:' + c.id, t('category') + ': ' + C.categoryPath(d,c.id).map(x => x.title).join(' / ')]),
    ...d.collections.map(c => ['collection:' + c.id, t('collection') + ': ' + c.title])];
  return `<label>${esc(t('destination'))}<select name="target">${option('', t(saveOnly ? 'saveToMineOnly' : 'chooseDestination'), '')}${values.map(([v,l]) => option(v,l,'')).join('')}</select></label>
    <fieldset><legend>${esc(t('orCreateDestination'))}</legend>
    <label>${esc(t('destinationType'))}<select name="newType">${option('collection', t('collection'), 'collection')}${option('category', t('category'), 'collection')}</select></label>
    <label>${esc(t('name'))}<input name="newTitle" maxlength="200"></label>
    <label id="ml-new-parent" hidden>${esc(t('parentCategory'))}<select name="newParentId">${categoryOptions('', new Set(), d)}</select></label></fieldset>`;
}
function resolveDestination(d, data) {
  const title = data.get('newTitle').trim(); let target = data.get('target');
  if (title) {
    const type = data.get('newType') === 'category' ? 'category' : 'collection', id = uid();
    d = C.command(d, { type: type + '.create', id, title, parentId: data.get('newParentId') || null }); target = type + ':' + id;
  }
  return { next: d, target };
}
async function addToCollection(key) {
  const item = state.prepared.byKey.get(key); if (!item) return;
  if (state.space === 'public' && !organizeMode()) {
    if (!state.localReady) { announce(t('localFailed'), true); return; }
    const d = state.personal.structure, personalRevision = state.personal.revision;
    showDialog(t('addToMyCollection'), `<p dir="auto">${esc(item.title)}</p>${destinationFields(d, true)}${formActions(t('add'))}`, async data => {
      let { next, target } = resolveDestination(d, data); const [type, id] = (target || '').split(':');
      next = C.command(next, id ? { type: 'items.add', target: type, id, references: [item.ref] } : { type: 'reference.save', references: [item.ref] });
      state.personal = await localDb.saveMediathequeStructure(next, personalRevision); closeDialog(); render(); announce(t('savedToMine'));
    }); return;
  }
  state.selected = new Set([key]); assignmentDialog();
}
// «Разложить» (docs/superpowers/specs/2026-11-28-mediatheque-daily-sorting-design.md): the owner, outside the editor,
// places one material at once — «Общедоступные» publishes immediately (narrow edition), «Мои материалы» saves locally.
const canPlace = () => state.space === 'public' && state.owner && !state.preview && !state.editing;
const placeInbox = () => canPlace() && state.section === 'catalog' && P.INBOX_IDS.includes(state.filters.category);
let placeDraft = null;
function placeBadgeHtml(item) {
  if (!placeInbox()) return '';
  const label = P.placeLabel(structure(), item.key);
  return label ? `<p class="ml-place-badge" data-placed="true" dir="auto">${esc(t('place.placed', { places: label }))}</p>`
    : `<p class="ml-place-badge" data-placed="false">${esc(t('place.unplaced'))}</p>`;
}
// Topics with their collections nested; collections without a topic last. query narrows by title, checked stay visible.
function placeTreeHtml(d, draft) {
  const q = C.normalize(draft.query || ''), hit = s => !q || C.normalize(s).includes(q), id = (type, x) => type + ':' + x;
  const box = (type, x, title, cls = '') => `<label class="ml-place-row ${cls}"><input type="checkbox" data-place="${esc(id(type, x))}" ${draft.checked.has(id(type, x)) ? 'checked' : ''}><span dir="auto">${esc(title)}</span></label>`;
  const freshRow = c => { const name = t(c.type === 'category' ? 'place.newTopicName' : 'place.newCollectionName');
    return `<label class="ml-place-row ml-place-new ${c.type === 'collection' ? 'ml-place-child' : 'ml-place-topic'}"><input type="checkbox" data-place="${esc(id(c.type, c.tempId))}" ${draft.checked.has(id(c.type, c.tempId)) ? 'checked' : ''}><input name="new-${esc(c.tempId)}" maxlength="200" value="${esc(c.title)}" placeholder="${esc(name)}" aria-label="${esc(name)}" dir="auto"></label>`; };
  const fresh = (type, topic) => draft.create.filter(c => c.type === 'collection' && (c.categoryId || '') === (topic || '')).map(freshRow).join('');
  const colls = d.collections, topics = d.categories.filter(c => !P.INBOX_IDS.includes(c.id));
  const groups = topics.map(topic => {
    const own = colls.filter(c => c.categoryId === topic.id), path = C.categoryPath(d, topic.id).map(x => x.title).join(' / ');
    const topicHit = hit(path), shown = own.filter(c => topicHit || hit(c.title) || draft.checked.has(id('collection', c.id)));
    if (!topicHit && !shown.length && !draft.checked.has(id('category', topic.id))) return '';
    return `<div class="ml-place-group">${box('category', topic.id, path, 'ml-place-topic')}${shown.map(c => box('collection', c.id, c.title, 'ml-place-child')).join('')}
      ${fresh('collection', topic.id)}${button('place-new', t('place.newCollectionIn', { topic: topic.title }), `data-type="collection" data-topic="${esc(topic.id)}"`, 'ml-place-add')}</div>`;
  }).join('');
  const loose = colls.filter(c => !c.categoryId || !topics.some(x => x.id === c.categoryId)).filter(c => hit(c.title) || draft.checked.has(id('collection', c.id)));
  const freshTopics = draft.create.filter(c => c.type === 'category').map(c => `<div class="ml-place-group">${freshRow(c)}
    ${fresh('collection', c.tempId)}${button('place-new', t('place.newCollectionIn', { topic: c.title || t('place.newTopicName') }), `data-type="collection" data-topic="${esc(c.tempId)}"`, 'ml-place-add')}</div>`).join('');
  return groups + freshTopics + (loose.length ? `<div class="ml-place-group"><p class="ml-place-loose">${esc(t('place.noTopic'))}</p>${loose.map(c => box('collection', c.id, c.title, 'ml-place-child')).join('')}</div>` : '')
    + (!groups && !loose.length && !draft.create.length ? `<p class="ml-place-empty">${esc(t(q ? 'place.nothingFound' : 'place.noPlaces'))}</p>` : '')
    + button('place-new', t('place.newTopic'), 'data-type="category"', 'ml-place-add');
}
const placeStructure = target => target === 'public' ? structure() : state.personal.structure;
function placeTreeRefresh() {
  const tree = $('ml-place-tree'); if (!tree || !placeDraft) return;
  for (const c of placeDraft.create) { const input = tree.querySelector(`[name="new-${CSS.escape(c.tempId)}"]`); if (input) c.title = input.value; }
  tree.innerHTML = placeTreeHtml(placeStructure(placeDraft.target), placeDraft);
}
function openPlaceDialog(key, target = 'public') {
  const item = state.prepared.byKey.get(key); if (!item || item.ref.kind !== 'public') return;
  if (target === 'mine' && !state.localReady) { announce(t('localFailed'), true); return; }
  const d = placeStructure(target);
  placeDraft = { key, target, query: '', create: [], checked: new Set(P.placesOf(d, key).map(p => p.type + ':' + p.id)) };
  const choice = v => `<label class="ml-place-target"><input type="radio" name="place-target" value="${v}" ${target === v ? 'checked' : ''}><span>${esc(t(v === 'public' ? 'place.public' : 'place.mine'))}</span></label>`;
  showDialog(t('place.dialogTitle', { title: item.title }), `<fieldset class="ml-place-where"><legend>${esc(t('place.where'))}</legend>${choice('public')}${choice('mine')}</fieldset>
    <p class="ml-place-note">${esc(t(target === 'public' ? 'place.publicNote' : 'place.mineNote'))}</p>
    <input type="search" id="ml-place-search" class="ml-place-search" placeholder="${esc(t('place.search'))}" aria-label="${esc(t('place.search'))}">
    <div class="ml-place-tree" id="ml-place-tree">${placeTreeHtml(d, placeDraft)}</div>${formActions(t('place.submit'))}`,
  async data => {
    const draft = placeDraft;
    const create = draft.create.map(c => ({ ...c, title: String(data.get('new-' + c.tempId) || '').trim() })).filter(c => c.title);
    const made = new Set(create.map(c => c.tempId));
    const places = [...draft.checked].map(s => { const i = s.indexOf(':'); return { type: s.slice(0, i), id: s.slice(i + 1) }; })
      .filter(p => !draft.create.some(c => c.tempId === p.id) || made.has(p.id));
    const valid = create.filter(c => c.type === 'category' || !c.categoryId || made.has(c.categoryId) || !draft.create.some(x => x.tempId === c.categoryId));
    if (draft.target === 'public') {
      const r = await api('/api/publication/mediatheque/place', { ref: item.ref, places, create: valid });
      await loadPublic();
      if (state.draft) state.draft = await api('/api/publication/mediatheque').catch(() => state.draft);
      closeDialog(); render(); announce(r.label ? t('place.published', { places: r.label }) : t('place.cleared'));
    } else {
      let next = P.place(state.personal.structure, item.ref, { places, create: valid }, C, { newId: () => uid() });
      if (!places.length) next = C.command(next, { type: 'reference.save', references: [item.ref] });
      state.personal = await localDb.saveMediathequeStructure(next, state.personal.revision);
      const label = P.placeLabel(state.personal.structure, key);
      closeDialog(); render(); announce(t('place.savedMine', { places: label || t('place.mineOnly') }));
    }
  });
}
function onPlaceDialogEvent(event) {
  const node = event.target; if (!placeDraft || !node.closest('#ml-form')) return;
  if (node.name === 'place-target' && event.type === 'change') {
    if (node.value === 'mine' && !state.localReady) { node.checked = false; announce(t('localFailed'), true); return; }
    placeDraft.target = node.value; placeDraft.create = []; placeDraft.checked = new Set(P.placesOf(placeStructure(node.value), placeDraft.key).map(p => p.type + ':' + p.id));
    const note = $('ml-form').querySelector('.ml-place-note'); if (note) note.textContent = t(node.value === 'public' ? 'place.publicNote' : 'place.mineNote');
    placeTreeRefresh(); return;
  }
  if (node.id === 'ml-place-search' && event.type === 'input') { placeDraft.query = node.value; placeTreeRefresh(); return; }
  if (node.dataset.place && event.type === 'change') {
    const value = node.dataset.place;
    if (node.checked) {
      placeDraft.checked.add(value);
      // A collection brings its topic along (it can be unchecked again).
      const [type, cid] = [value.slice(0, value.indexOf(':')), value.slice(value.indexOf(':') + 1)];
      const topic = type === 'collection' ? (placeStructure(placeDraft.target).collections.find(c => c.id === cid)?.categoryId || placeDraft.create.find(c => c.tempId === cid)?.categoryId) : null;
      if (topic && !P.INBOX_IDS.includes(topic) && !placeDraft.checked.has('category:' + topic)) { placeDraft.checked.add('category:' + topic); placeTreeRefresh(); }
    } else placeDraft.checked.delete(value);
  }
}
document.addEventListener('change', onPlaceDialogEvent);
document.addEventListener('input', onPlaceDialogEvent);
function addPlaceRow(type, topic) {
  if (!placeDraft) return;
  const tempId = 'new' + (placeDraft.create.length + 1) + '_' + Math.random().toString(36).slice(2, 8);
  placeTreeRefresh();
  placeDraft.create.push({ tempId, type, title: '', ...(type === 'collection' ? { categoryId: topic || null } : {}) });
  placeDraft.checked.add(type + ':' + tempId);
  if (type === 'collection' && topic) placeDraft.checked.add('category:' + topic);
  placeTreeRefresh();
  $('ml-place-tree')?.querySelector(`[name="new-${CSS.escape(tempId)}"]`)?.focus();
}
function assignmentDialog() {
  const items = selectedMaterials(); if (!items.length) return;
  const d = structure();
  const fromId = state.filters.collection || state.filters.category, fromType = state.filters.collection ? 'collection' : 'category';
  showDialog(t('distribute'), `<p>${esc(t('selectedCount', { count: items.length }))}</p>
    ${destinationFields(d)}
    ${fromId ? `<label class="ml-checkbox"><input type="checkbox" name="move">${esc(t('moveFromCurrent'))}</label>` : ''}${formActions(t('add'))}`,
  async data => {
    let { next, target } = resolveDestination(d, data);
    if (!target) throw new Error('DESTINATION_REQUIRED');
    const [type,id] = target.split(':');
    next = C.command(next, { type: 'items.add', target: type, id, references: items.map(i => i.ref) }, { publicOnly: state.space === 'public' });
    if (data.has('move') && !(type === fromType && id === fromId)) next = C.command(next,{type:'items.remove',target:fromType,id:fromId,keys:items.map(i=>i.key)},{publicOnly:state.space==='public'});
    if (data.has('move')) previewStructure(next,t('distribute')); else await formSave(next);
  });
}
function tagsDialog() {
  const items = selectedMaterials(); if (!items.length) return;
  const single = items.length === 1 ? structure().annotations.find(a => a.key === items[0].key) : null;
  showDialog(t('addTags'), `<p>${esc(t('tagsHelp'))}</p><label>${esc(t('additionalTags'))}<input name="tags" maxlength="1000" value="${esc(single?.tags.join(', ') || '')}" placeholder="${esc(t('tagsHint'))}"></label>
    <label>${esc(t('genre'))}<input name="genre" maxlength="100" value="${esc(single?.genre || '')}" placeholder="${esc(t('genreHint'))}"></label><label>${esc(t('language'))}<input name="language" maxlength="40" value="${esc(single?.language || '')}" placeholder="he"></label><label class="ml-checkbox"><input type="checkbox" name="clear">${esc(t('clearProperties'))}</label>${formActions()}`,
  async data => {
    let next = structure(); const added = data.get('tags').split(',').map(t => t.trim()).filter(Boolean);
    for (const item of items) {
      const a = next.annotations.find(a => a.key === item.key);
      next = C.command(next, { type: 'annotation.set', references: [item.ref], tags: data.has('clear') ? [] : items.length === 1 ? added : Array.from(new Set([...(a?.tags || []), ...added])),
        genre: data.has('clear') ? '' : data.get('genre').trim() || (items.length === 1 ? '' : undefined), language: data.has('clear') ? '' : data.get('language').trim() || (items.length === 1 ? '' : undefined) });
    }
    await formSave(next);
  });
}
function saveViewDialog() {
  const current = structure().views.find(v => v.id === state.viewId);
  showDialog(t('saveView'), `<p>${esc(t('saveViewHelp'))}</p><p class="ml-rules-summary" dir="auto">${esc(filterSummary(state.filters))}</p><label>${esc(t('name'))}<input name="title" maxlength="200" required value="${esc(current?.title || '')}"></label>
    ${current ? `<label class="ml-checkbox"><input type="checkbox" name="replace" checked>${esc(t('replaceView'))}</label>` : ''}${formActions()}`,
  async data => { const id = current && data.has('replace') ? current.id : uid(); await formSave(C.command(structure(), { type: 'view.save', id, title: data.get('title').trim(), filters: state.filters })); state.viewId = id; persist(); render(); });
}
function editHome(selectedReference) {
  const d = structure(), h = d.home, feature = selectedReference || d.references.find(r => C.refKey(r) === h.featured);
  const order = [...h.sections, ...C.SECTIONS.filter(s => !h.sections.includes(s))];
  showDialog(t('editHome'), `<label>${esc(t('homeTitle'))}<input name="title" maxlength="200" value="${esc(h.title)}"></label>
    <label>${esc(t('description'))}<textarea name="description" maxlength="2000">${esc(h.description)}</textarea></label>
    <p>${esc(t('featureHelp'))}</p>${feature ? `<label class="ml-checkbox"><input type="checkbox" name="feature" checked>${esc(t('keepFeatured'))}</label>` : ''}
    <div class="ml-home-order" id="ml-home-order">${order.map(s => `<div data-section="${s}"><label class="ml-checkbox"><input type="checkbox" name="section" value="${s}" ${h.sections.includes(s) ? 'checked' : ''}>${esc(t('section.' + s))}</label>${button('home-up','↑',`aria-label="${esc(t('up'))}"`)}${button('home-down','↓',`aria-label="${esc(t('down'))}"`)}</div>`).join('')}</div>${formActions()}`,
    data => formSave(C.command(structure(), { type: 'home.update', title: data.get('title').trim(), description: data.get('description').trim(), reference: data.has('feature') ? feature : null,
      sections: Array.from($('ml-home-order').children).filter(row => row.querySelector('input').checked).map(row => row.dataset.section) })));
}
function templateDialog() {
  showDialog(t('template'), `<p>${esc(t('templateHelp'))}</p>${formActions(t('addTemplate'))}`, async () => {
    let d = structure();
    for (const [key, children] of [['israel',['everyday','work','culture']], ['news',['newsBrief','interviews']], ['science',['space','nature','technology']], ['historyCulture',['history','art','traditions']], ['travel',[]],['humor',[]],['music',[]],['languageStudy',[]]]) {
      const title = t('templateTopics.' + key), existing = d.categories.find(c => c.parentId === null && C.normalize(c.title) === C.normalize(title));
      const id = existing?.id || uid(); if (!existing) d = C.command(d, { type:'category.create', id, title });
      for (const child of children) { const childTitle = t('templateTopics.' + child); if (!d.categories.some(c => c.parentId === id && C.normalize(c.title) === C.normalize(childTitle))) d = C.command(d, { type:'category.create', id: uid(), title: childTitle, parentId: id }); }
    }
    await formSave(d); state.section = 'topics'; persist(); render();
  });
}
function importDialog() {
  showDialog(t('import'), `<p>${esc(t('importHelp'))}</p><label>${esc(t('chooseFile'))}<input name="file" type="file" accept="application/json,.json" required></label>${formActions(t('reviewChanges'))}`, async data => {
    const file = data.get('file'); if (!file || file.size > C.LIMITS.bytes) throw new Error('MEDIATHEQUE_INVALID');
    const next = C.importStructure(JSON.parse(await file.text())); previewStructure(next,t('restore'),t('restore'),t('restored'));
  });
}
async function historyDialog() {
  state.draft = await api('/api/publication/mediatheque');
  const editions = state.draft.editions || [];
  showDialog(t('history'), `<p>${esc(t('historyHelp'))}</p><label>${esc(t('edition'))}<select name="editionId" required>${editions.map(e => option(e.edition_id, t('revision', { count: e.revision }) + ' · ' + new Date(e.published_at).toLocaleString(), state.draft.edition_id)).join('')}</select></label>${formActions(t('restoreEdition'))}`, async data => {
    await api('/api/publication/mediatheque/rollback', { editionId: data.get('editionId'), expectedVersion: state.draft.revision, expectedEdition: state.draft.edition_id }); await loadPublic(); state.draft = await api('/api/publication/mediatheque'); closeDialog(); render(); announce(t('editionRestored'));
  });
}
// Правки витрины ложатся в черновик; зрители видят опубликованную редакцию. Считается как в
// предпросмотре публикации; служебные неиспользуемые ссылки публикация всё равно отбрасывает.
function pendingShowcaseChanges() {
  if (!state.owner || !state.publicReady || !state.draft || !state.draft.structure || !state.published || !state.published.structure) return 0;
  try { return C.structureChanges(state.published.structure, state.draft.structure).filter(c => c.type !== 'references').length; }
  catch (_) { return 0; }
}
function publishDialog(intro = '') {
  const d = state.draft.structure, expectedVersion = state.draft.revision, expectedEdition = state.draft.edition_id;
  const unavailable = state.draft.unavailable || [];
  if (unavailable.length) {
    const locations = unavailable.flatMap(link => link.locations || []).map(name => name === 'home' ? t('home') : name);
    showDialog(t('publishTitle'), `<p>${esc(t('referenceUnavailable'))}</p><p>${esc(t('unavailableLinksCount', { count: unavailable.length }))}</p><ul>${[...new Set(locations)].map(name => `<li dir="auto">${esc(name)}</li>`).join('')}</ul>${formActions(t('removeUnavailableLinks'))}`, async () => {
      await api('/api/publication/mediatheque/repair', { expectedVersion, expectedEdition });
      state.draft = await api('/api/publication/mediatheque');
      publishDialog(intro);
    });
    return;
  }
  showDialog(t('publishTitle'), `${intro}<p>${esc(t('publishHelp'))}</p>${changePreviewHtml(state.published.structure,d)}${formActions(t('publish'))}`, async () => {
    await api('/api/publication/mediatheque/publish', { expectedVersion, expectedEdition }); await loadPublic(); state.preview = false; state.editing = false; state.draft = null; closeDialog(); render(); announce(t('published'));
  });
}
async function reorder(type, id, direction, targetId) {
  const d = structure(); let ids, command;
  if (type === 'category') { const c = d.categories.find(c => c.id === id); if (!c) return;
    ids = d.categories.filter(x => x.parentId === c.parentId).map(x => x.id); command = { type: 'category.order', parentId: c.parentId }; }
  else if (type === 'collection') { ids = d.collections.map(c => c.id); command = { type: 'collection.order' }; }
  else {
    const target = state.filters.collection ? 'collection' : 'category', id = state.filters.collection || state.filters.category;
    const c = (target === 'collection' ? d.collections : d.categories).find(x => x.id === id); if (!c) return;
    ids = c.items.slice(); command = { type: 'items.order', target, id };
  }
  const from = ids.indexOf(id), to = targetId ? ids.indexOf(targetId) : from + direction;
  if (from < 0 || to < 0 || to >= ids.length || to === from) return;
  ids.splice(to, 0, ids.splice(from, 1)[0]); command[command.type === 'items.order' ? 'keys' : 'ids'] = ids; await mutate(command, t('orderSaved'));
}
// The owner gets the queue with the shared link in the field (one tap sends it); anyone else is asked to sign in,
// and the address keeps the link so it can be opened again after signing in.
function offerShare() {
  if (!pendingShare) {
    if (state.mentorAccount && !$('ml-dialog').open) offerMentor();
    return;
  }
  if (!state.owner) { announce(t('videoQueue.shareSignIn'), true); return; }
  if ($('ml-dialog').open) return;
  const prefill = pendingShare; pendingShare = null;
  try {
    const u = new URL(location.href);
    for (const k of globalThis.MediathequeVideoQueue.SHARE_KEYS) u.searchParams.delete(k);
    history.replaceState(history.state, '', u.pathname + u.search + u.hash);
  } catch (_) {}
  return globalThis.MediathequeVideoQueue.open({ api, t, esc, showDialog, announce, errorText, dialog: $('ml-dialog'), body: $('ml-dialog-body') }, { prefill });
}
function openMentor(opts={}) {
  const ctx={api,t,esc,showDialog,announce,errorText,dialog:$('ml-dialog'),body:$('ml-dialog-body')};
  return globalThis.LpMentor.open({...ctx,back:()=>globalThis.MediathequeVideoQueue.open(ctx)},opts);
}
let mentorOffered=false;
function offerMentor() {
  if(mentorOffered)return;
  const params=new URLSearchParams(location.search),pair=params.get('mentor_pair'),request=params.get('mentor_request');
  if(!/^[a-f0-9]{64}$/.test(pair||'') && !/^mb_[a-f0-9]{32}$/.test(request||'') && !params.has('mentor'))return;
  mentorOffered=true;
  openMentor({pair:/^[a-f0-9]{64}$/.test(pair||'')?pair:null,request,tab:params.get('mentor')});
}
async function onAction(action, node) {
  if (state.busy && action !== 'cancel-dialog') return;
  const id = node.dataset.id;
  if (action === 'cancel-dialog') return closeDialog();
  if (action === 'mentor-archive' && state.mentorAccount) return openMentor();
  // Spec 2026-11-27 §5.6: YouTube link → home PC → ASR ZIP, owner only.
  if (action === 'video-queue' && state.owner) {
    return globalThis.MediathequeVideoQueue.open({ api, t, esc, showDialog, announce, errorText, dialog: $('ml-dialog'), body: $('ml-dialog-body') });
  }
  if (action === 'publish-material' && state.owner && state.space === 'public') {
    state.draft = await api('/api/publication/mediatheque'); state.editing = true; render();
    const { openPublisher, publisherStep } = await import('./mediatheque-publisher.js');
    return openPublisher({api,t,esc,showDialog,formActions,C,structure,save,
      reloadPublic:async()=>{await loadPublic();rebuild();},publicItems:()=>state.publicItems,
      reloadDraft:async()=>{state.draft=await api('/api/publication/mediatheque');},
      finish:()=>{closeDialog();render();publishDialog(publisherStep(t,esc,4));}});
  }
  if (action === 'update-app') {
    if ($('ml-dialog').open || state.busy) return;
    rememberLocation();
    // Decide from the registration as it is NOW (smoke:sw-update scenario A): the banner's worker
    // may have activated on its own since it was shown. Waiting → SKIP_WAITING, re-sent once if
    // controllerchange does not come; nothing waiting → the new worker already controls the page,
    // so a reload is what brings its shell.
    const reg = await navigator.serviceWorker?.getRegistration('/').catch(() => null);
    if (reg?.waiting) {
      updateRequested = true;
      reg.waiting.postMessage({type:'SKIP_WAITING'});
      setTimeout(async () => {
        if (updateReloading) return;
        const again = await navigator.serviceWorker.getRegistration('/').catch(() => null);
        if (again?.waiting) again.waiting.postMessage({type:'SKIP_WAITING'});
        else if (!updateReloading) { updateReloading = true; location.reload(); }
      }, 3500);
    } else if (!updateReloading) { updateReloading = true; location.reload(); }
    return;
  }
  if (action === 'copy-input') {
    const values = Array.from(new FormData($('ml-form')).entries()).filter(([,v])=>typeof v === 'string').map(([k,v])=>`${k}: ${v}`).join('\n');
    try { await navigator.clipboard.writeText(values); announce(t('inputCopied')); }
    catch (_) { const box = document.createElement('textarea'); box.value=values; box.readOnly=true; $('ml-form-error').append(box); box.focus(); box.select(); }
    return;
  }
  if (action === 'refresh-structure') { closeDialog(); await refreshStructure(); return; }
  if (action === 'open-filters') return openFilters();
  if (action === 'filter-topic') { topicParent = id || ''; topicQuery = ''; $('ml-picker-search').value = ''; $('ml-topic-picker').innerHTML = topicPickerHtml(); $('ml-picker-search').focus({preventScroll:true}); $('ml-dialog').scrollTop = 0; $('ml-dialog-body').scrollTop = 0; return; }
  if (action === 'view-rules') { const view = structure().views.find(v=>v.id === id); if (!view) return;
    return showDialog(view.title,`<p>${esc(t('dynamicView'))}</p><p dir="auto">${esc(filterSummary(view.filters))}</p>${formActions(t(canEdit() ? 'editRules' : 'showResults'))}`,()=>{ closeDialog(); navigate('catalog',view.filters,{viewId:id}); if(canEdit())openFilters(); }); }
  if (action === 'space') { rememberLocation(); persist(); state.editing = false; state.preview = false; restorePresentation(node.dataset.space); persist('push'); render(); return; }
  if (action === 'section') return navigate(node.dataset.section, { q: '', category: '', collection: '' });
  if (action === 'daily-video') return navigate('catalog', { q: '', category: DAILY_VIDEO_ID, collection: '' });
  if (action === 'organize') {
    if (state.space === 'public' && !state.editing) state.draft = await api('/api/publication/mediatheque');
    state.editing = !state.editing; state.preview = false; state.selected.clear(); render(); return;
  }
  if (action === 'layout') { rememberLocation(); state.filters.layout = node.dataset.layout; persist('push'); render(); return; }
  if (action === 'search-submit') return navigate('catalog', { q: $('ml-search').value }, { scroll: false });
  if (action === 'search-all') return navigate('catalog', { category: '', collection: '' });
  if (action === 'reset-filters') return navigate('catalog', C.filters({ layout: state.filters.layout }));
  if (action === 'clear-filter') { rememberLocation(); const f = node.dataset.field; state.filters[f] = C.filters()[f]; state.page = 1; persist('push'); render(); return; }
  if (action === 'clear-selection') { state.selected.clear(); render(); return; }
  if (action === 'previous-page' || action === 'next-page') { rememberLocation(); state.page += action === 'next-page' ? 1 : -1; persist('push'); render(); const list = $('ml-results') || $('ml-content'); list.focus({preventScroll:true}); list.scrollIntoView({ block:'start' }); return; }
  if (action === 'retry') return loadAll();
  if (action === 'retry-local') { await loadDatabaseModule(); await localDb.recoverLocalDB(); await loadLocal(); render(); return; }
  if (action === 'add-item') return addToCollection(node.dataset.key);
  if (action === 'place-item') return openPlaceDialog(node.dataset.key);
  if (action === 'place-new') return addPlaceRow(node.dataset.type, node.dataset.topic);
  if (action === 'place-unplaced') { state.unplacedOnly = !state.unplacedOnly; state.page = 1; render(); return; }
  if (action === 'share-link') {
    const item = state.prepared.byKey.get(node.dataset.key);
    const url = publicMaterialLink(item);
    if (!url) return;
    if (navigator.share) {
      try { await navigator.share({ title: item.title, url }); return; }
      catch (error) { if (error?.name === 'AbortError') return; }
    }
    try { await navigator.clipboard.writeText(url); announce(t('linkCopied')); }
    catch (_) { showDialog(t('shareLink'), `<p><a href="${esc(url)}">${esc(url)}</a></p>${formActions(t('close'))}`, closeDialog); }
    return;
  }
  if (action === 'use-view') { const v = structure().views.find(v => v.id === id); if (v) return navigate('catalog', v.filters, { viewId:id }); return; }
  if (action === 'exit-preview') { state.preview = false; render(); return; }
  if (action === 'publish-pending' && state.owner) { state.draft = await api('/api/publication/mediatheque'); return publishDialog(); }
  if (action === 'publish' && state.owner && state.preview) return publishDialog();
  if (!canEdit()) return;
  if (action === 'delete-material') {
    const item = state.prepared.byKey.get(node.dataset.key); if (!managed(item)) return;
    return showDialog(t('deleteMaterial'), `<p dir="auto">${esc(t('deleteMaterialHelp', { title: item.title }))}</p>
      <p dir="auto">${esc(t('deleteMaterialPlaces', { places: placesOf(item) }))}</p><p>${esc(t('deleteMaterialDevices'))}</p>
      <p><a class="ml-textlink" href="${esc(archiveHref(item))}" download>${esc(t('downloadBeforeDelete'))}</a></p>
      ${hasMediaFile(item) ? `<p><a class="ml-textlink" href="${esc(archiveHref(item, 'media'))}" download>${esc(t('downloadMediaBeforeDelete'))}</a></p>` : ''}${formActions(t('deleteForever'), true)}`,
      () => deleteMaterials([item]));
  }
  if (action === 'delete-selected') {
    const items = selectedMaterials(), ok = items.filter(managed), skip = items.filter(i => !managed(i));
    return showDialog(t('deleteSelected'), `<p>${esc(t('deleteSelectedHelp', { count: ok.length }))}</p><ul>${ok.map(i => `<li dir="auto">${esc(i.title)}</li>`).join('')}</ul>
      ${skip.length ? `<p>${esc(t('deleteSkipped'))}</p><ul>${skip.map(i => `<li dir="auto">${esc(i.title)}</li>`).join('')}</ul>` : ''}
      <p>${esc(t('deleteMaterialDevices'))}</p>${formActions(t('deleteForever'), true)}`, () => ok.length ? deleteMaterials(ok) : closeDialog());
  }
  if (action === 'download-material') {
    const item = state.prepared.byKey.get(node.dataset.key); if (!managed(item)) return;
    const part = node.dataset.part === 'media' ? 'media' : 'package';
    const probe = await fetch(archiveHref(item, part), { method: 'HEAD', credentials: 'same-origin', cache: 'no-store' }).catch(() => null);
    if (!probe || !probe.ok) return announce(t('archiveUnavailable'), true);
    location.assign(archiveHref(item, part)); return;
  }
  if (action === 'edit-material') {
    const item = state.prepared.byKey.get(node.dataset.key); if (!managed(item)) return;
    const row = state.published.items.find(i => i.ref.slug === item.ref.slug && i.ref.workId === item.ref.workId) || {};
    return showDialog(t('editMaterial'), `<label>${esc(t('materialTitle'))}<input name="title" maxlength="500" required value="${esc(row.title || item.title)}"></label>
      <label>${esc(t('materialDescription'))}<textarea name="description" maxlength="4000">${esc(row.topic || '')}</textarea></label>
      <label>${esc(t('materialCreator'))}<input name="creator" maxlength="200" value="${esc(row.creator || '')}"></label>
      <label>${esc(t('materialTags'))}<input name="tags" value="${esc((row.tags || []).join(', '))}"></label>
      <label class="ml-checkbox"><input type="checkbox" name="download" ${row.download_allowed === 0 ? '' : 'checked'}>${esc(t('materialDownload'))}</label>${formActions(t('save'))}`,
      async data => {
        await api('/api/publication/mediatheque/materials:update', { slug: item.ref.slug, workId: item.ref.workId, expectedSnapshotHash: row.ref ? row.ref.snapshotHash : item.ref.snapshotHash,
          fields: changedFields(row, item, data) });
        closeDialog(); await reloadAfterMaterialChange(); announce(t('saved'));
      });
  }
  if (action === 'hide-item') return showDialog(t('hideFromMediatheque'), `<p>${esc(t('hideHelp'))}</p>${formActions(t('hideFromMediatheque'))}`,
    () => formSave(C.command(structure(), { type: 'items.hide', keys: [node.dataset.key] }), t('hiddenDone')));
  if (action === 'hide-selected') {
    const keys = Array.from(state.selected).filter(k => k.startsWith('my/')); if (!keys.length) return;
    return showDialog(t('hideFromMediatheque'), `<p>${esc(t('hideHelp'))}</p>${formActions(t('hideFromMediatheque'))}`,
      () => formSave(C.command(structure(), { type: 'items.hide', keys }), t('hiddenDone')));
  }
  if (action === 'unhide-item') return mutate({ type: 'items.unhide', keys: [node.dataset.key] }, t('unhiddenDone'));
  if (action === 'new-category' || action === 'edit-category') return editCategory(id, node.dataset.parent);
  if (action === 'delete-category') return deleteCategory(id);
  if (action === 'merge-category') return mergeCategory(id);
  if (action === 'new-collection' || action === 'edit-collection') return editCollection(id);
  if (action === 'delete-collection') return showDialog(t('deleteCollection'), `<p>${esc(t('deleteCollectionHelp'))}</p>${formActions(t('delete'),true)}`, () => formSave(C.command(structure(), { type: 'collection.remove', id })));
  if (action === 'delete-view') return showDialog(t('deleteView'), `<p>${esc(t('deleteViewHelp'))}</p>${formActions(t('delete'),true)}`, () => formSave(C.command(structure(), { type:'view.remove', id })));
  if (action === 'assign') return assignmentDialog();
  if (action === 'tags') return tagsDialog();
  if (action === 'forget-reference' && state.space === 'personal') return showDialog(t('forgetReference'), `<p>${esc(t('forgetReferenceHelp'))}</p>${formActions(t('remove'))}`, () => formSave(C.command(structure(), { type: 'reference.forget', keys: [node.dataset.key] })));
  if (action === 'save-view') return saveViewDialog();
  if (action === 'edit-home') return editHome();
  if (action === 'feature') { const items = selectedMaterials(); if (items.length === 1) return editHome(items[0].ref); return; }
  if (action === 'template') return templateDialog();
  if(action==='research-reserve'&&state.space==='public') {
    const response=await fetch('/data/mediatheque/research-reserve-v1.json');if(!response.ok)throw new Error('MEDIATHEQUE_INVALID');
    const {candidates}=await response.json();
    const choices=q=>candidates.map((c,index)=>({c,index})).filter(({c})=>!q?c.order:C.normalize(c.name+' '+c.category+' '+c.fit).includes(C.normalize(q))).slice(0,100).map(({c,index})=>`<option value="${index}" dir="auto">${esc(c.name+' — '+c.category)}</option>`).join('');
    showDialog(t('researchReserve'),`<p>${esc(t('researchReserveHelp'))}</p><label>${esc(t('search'))}<input id="ml-research-search" type="search"></label><label>${esc(t('collectionTopic'))}<select name="candidate" id="ml-research-candidate" size="8" required>${choices('')}</select></label><a id="ml-research-source" target="_blank" rel="noopener noreferrer">${esc(t('openResearchSource'))}</a>${formActions(t('newCategory'))}`,async data=>{
      const candidate=candidates[Number(data.get('candidate'))];if(!candidate)throw new Error('MEDIATHEQUE_INVALID');
      const d=structure();if(d.categories.some(c=>C.normalize(c.title)===C.normalize(candidate.name)))return closeDialog();
      await formSave(C.command(d,{type:'category.create',id:uid(),title:candidate.name,description:''}));
    });
    const select=$('ml-research-candidate'),update=()=>{$('ml-research-source').href=candidates[Number(select.value)]?.url||'https://www.youtube.com/';};
    $('ml-research-search').addEventListener('input',event=>{select.innerHTML=choices(event.target.value);select.selectedIndex=0;update();});select.addEventListener('change',update);select.selectedIndex=0;update();return;
  }
  if (action === 'editorial-template' && state.space === 'public') {
    const response = await fetch('/data/mediatheque/editorial-seed-v1.json');
    if (!response.ok) throw new Error('MEDIATHEQUE_INVALID');
    const seed = await response.json();
    return previewStructure(globalThis.MediathequeEditorial.applySeed(structure(),seed,state.publicItems),t('editorialTemplate'),t('applyChanges'));
  }
  if (action === 'import' && state.space === 'personal') return importDialog();
  if (action === 'export' && state.space === 'personal') {
    const blob = new Blob([JSON.stringify(C.exportStructure(structure()), null, 2)], { type: 'application/json' }), url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = 'linguistpro-mediatheque-' + new Date().toISOString().slice(0,10) + '.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); return;
  }
  if (action === 'undo') { state.busy = true; try {
    if (state.space === 'personal') state.personal = await localDb.undoMediathequeStructure(state.personal.revision);
    else state.draft = { ...state.draft, ...await api('/api/publication/mediatheque/undo', { expectedVersion: state.draft.revision }) };
    render(); announce(t('undone')); } finally { state.busy = false; if (externalRefreshDirty) queueMicrotask(refreshVisibleLibrary); } return;
  }
  if (action === 'up' || action === 'down') return reorder(node.dataset.orderType, id, action === 'up' ? -1 : 1);
  if (action === 'remove-items') return showDialog(t('removeFromHere'), `<p>${esc(t('removeItemsHelp', { count:state.selected.size }))}</p>${formActions(t('remove'))}`, () => formSave(C.command(structure(), { type:'items.remove', target: state.filters.collection ? 'collection' : 'category', id:state.filters.collection || state.filters.category, keys:Array.from(state.selected) })));
  if (action === 'preview') { state.preview = true; state.selected.clear(); render(); return; }
  if (action === 'history') return historyDialog();
  if (action === 'home-up' || action === 'home-down') { const row = node.closest('[data-section]'), parent = row.parentElement;
    if (action === 'home-up' && row.previousElementSibling) parent.insertBefore(row,row.previousElementSibling);
    if (action === 'home-down' && row.nextElementSibling) parent.insertBefore(row.nextElementSibling,row); }
}

// «⋯» on a card: one menu open at a time; a click elsewhere, a command or Escape closes it.
document.addEventListener('toggle', event => {
  const menu = event.target;
  if (!menu.matches?.('details.ml-more') || !menu.open) return;
  const box = menu.querySelector('summary').getBoundingClientRect(), list = menu.querySelector('.ml-more-menu');
  menu.toggleAttribute('data-down', menuOpensDown(box.top, list.offsetHeight, innerHeight - box.bottom));
}, true);
function closeMoreMenus(except) {
  for (const menu of document.querySelectorAll('details.ml-more[open]')) if (menu !== except) { if (menu.contains(document.activeElement)) menu.querySelector('summary')?.focus(); menu.open = false; }
}
document.addEventListener('pointerdown', event => { if (!event.target.closest?.('details.ml-more')) closeMoreMenus(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape' && document.querySelector('details.ml-more[open]')) { const open = document.querySelector('details.ml-more[open]'); closeMoreMenus(); open.querySelector('summary')?.focus(); } });
document.addEventListener('click', event => {
  closeMoreMenus(event.target.closest('summary') ? event.target.closest('details.ml-more') : null);
  const reader = event.target.closest('a[href*="from=mediatheque"]');
  if (reader) { const position = rememberLocation(reader); try { sessionStorage.setItem('mediatheque.readerReturn', JSON.stringify({ url:location.pathname + location.search, position })); } catch (_) {} }
  const action = event.target.closest('[data-action]');
  if (action?.matches('a') && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) return;
  if (action) { event.preventDefault(); Promise.resolve(onAction(action.dataset.action, action)).catch(e => announce(errorText(e), true)); return; }
  const link = event.target.closest('a[data-nav]');
  if (link && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
    event.preventDefault(); const p = new URL(link.href).searchParams;
    let filters; try { filters = C.filters(p.has('filters') ? JSON.parse(p.get('filters')) : { category:p.get('category') || '', collection:p.get('collection') || '' }); } catch (_) { filters = C.filters(); }
    navigate(p.get('section') || 'catalog', filters);
    return;
  }
  const outbound = event.target.closest('a[href]');
  if (!event.defaultPrevented && outbound && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && !outbound.download && (!outbound.target || outbound.target === '_self')) {
    const url = new URL(outbound.href, location.href);
    if (url.origin === location.origin && ['/', '/index.html', '/library.html'].includes(url.pathname)) {
      event.preventDefault();
      leavingForReader = true;
      (async () => {
        if (localDb) await localDb.closeLocalDB();
        location.href = url.href;
      })().catch(e => { leavingForReader = false; announce(errorText(e), true); });
    }
  }
});
document.addEventListener('input', event => {
  if (event.target.closest('#ml-form') && $('ml-form').dataset.conflict !== 'true') $('ml-form-error').hidden = true;
  if (event.target.id === 'ml-picker-search') { topicQuery = event.target.value; $('ml-topic-picker').innerHTML = topicPickerHtml(); }
  if (event.target.dataset.filter === 'source') { const q = C.normalize(event.target.value); $(event.target.getAttribute('list')).innerHTML = Array.from(new Set(state.prepared.items.map(i=>i.source).filter(Boolean))).filter(s=>C.normalize(s).includes(q)).slice(0,80).map(s=>`<option value="${esc(s)}"></option>`).join(''); }
  if (event.target.id === 'ml-search' || event.target.id === 'ml-scope-search') { const field = event.target.id; clearTimeout(searchTimer); searchTimer = setTimeout(() => { rememberLocation(); state.filters.q = $(field).value; state.section = 'catalog'; state.page = 1; state.selected.clear(); persist(searchRouteStarted ? 'replace' : 'push'); searchRouteStarted = true; render(); }, 200); }
  if (['ml-topic-search','ml-collection-search'].includes(event.target.id)) { state.topicSearch = event.target.value; state.page=1; render(); }
});
document.addEventListener('change', event => {
  const node = event.target;
  if (node.closest('#ml-form') && $('ml-form').dataset.conflict !== 'true') $('ml-form-error').hidden = true;
  if (node.name === 'newType') $('ml-new-parent').hidden = node.value !== 'category';
  if (node.dataset.filter && !node.closest('.ml-filter-dialog')) {
    rememberLocation(); searchRouteStarted = false;
    const key = node.dataset.filter; state.filters[key] = node.type === 'checkbox' ? node.checked : key === 'maxDuration' ? node.value ? Number(node.value) : null : key === 'tags' ? node.value.split(',').map(v => v.trim()).filter(Boolean) : node.value;
    state.page = 1; state.selected.clear(); persist('push'); render();
  }
  if (node.id === 'ml-sort') { rememberLocation(); state.filters.sort = node.value; state.page = 1; persist('push'); render(); }
  if (node.id === 'ml-view-select' && node.value) { const v = structure().views.find(v => v.id === node.value); if (v) navigate('catalog',v.filters,{viewId:v.id}); }
  if (node.dataset.select) { if (node.checked) state.selected.add(node.dataset.select); else state.selected.delete(node.dataset.select); render(); }
  if (node.id === 'ml-select-page') { const items = C.query(structure(),state.prepared,state.filters).slice((state.page - 1)*36,state.page*36); items.forEach(i => node.checked ? state.selected.add(i.key) : state.selected.delete(i.key)); render(); }
});
let drag = null;
$('ml-root').addEventListener('dragstart', event => { const item = event.target.closest('[data-drag-type]'); if (!item || !organizeMode()) return;
  drag = { type:item.dataset.dragType, id:item.dataset.dragId }; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain',drag.id); });
$('ml-root').addEventListener('dragover', event => { const item = event.target.closest('[data-drag-type]'); if (drag && item?.dataset.dragType === drag.type) { event.preventDefault(); item.classList.add('ml-drag-over'); } });
$('ml-root').addEventListener('dragleave', event => event.target.closest('[data-drag-type]')?.classList.remove('ml-drag-over'));
$('ml-root').addEventListener('drop', event => { event.preventDefault(); const item = event.target.closest('[data-drag-type]'); if (drag && item?.dataset.dragType === drag.type) reorder(drag.type, drag.id, 0, item.dataset.dragId).catch(e => announce(errorText(e),true)); drag = null; });
$('ml-root').addEventListener('dragend', () => { drag = null; $('ml-root').querySelectorAll('.ml-drag-over').forEach(n => n.classList.remove('ml-drag-over')); });
$('ml-dialog-close').addEventListener('click', closeDialog);
$('ml-dialog').addEventListener('keydown', event => {
  if (event.key !== 'Tab') return;
  const focusable = Array.from($('ml-dialog').querySelectorAll('button,input,select,textarea,a[href],[tabindex]'))
    .filter(node => !node.disabled && node.tabIndex >= 0 && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
  const first = focusable[0], last = focusable[focusable.length-1];
  if (!first) { event.preventDefault(); return; }
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});
$('ml-dialog').addEventListener('cancel', event => { event.preventDefault(); if (!state.busy) closeDialog(); });
$('ml-dialog').addEventListener('submit', async event => {
  event.preventDefault(); if (!dialogAction || state.busy) return;
  const action = dialogAction, data = new FormData(event.target); state.busy = true;
  const submit = event.target.querySelector('button[type=submit]'), label = submit?.textContent;
  if (submit) { submit.disabled = true; submit.textContent = t('working'); }
  event.target.setAttribute('aria-busy', 'true');
  const priorError = event.target.querySelector('#ml-form-error'); if (priorError) priorError.hidden = true;
  const cancelHook = dialogCancel; dialogCancel = null;
  try { await action(data); }
  catch (e) {
    if (!dialogCancel && $('ml-dialog').open) dialogCancel = cancelHook;
    if (/CONFLICT/.test(e.message) && !/DRAFT_VERSION_CONFLICT/.test(e.message)) {
      const error = $('ml-form-error'); error.hidden = false; event.target.dataset.conflict = 'true';
      error.innerHTML = `${esc(t('conflictKeep'))}<span class="ml-actions">${button('copy-input',t('copyInput'))}${button('refresh-structure',t('refreshStructure'))}</span>`;
      error.setAttribute('tabindex','-1'); error.focus();
    }
    else { const error = $('ml-form-error'); if (error) { error.hidden = false; error.textContent = errorText(e); } }
  }
  finally {
    state.busy = false; event.target.removeAttribute('aria-busy');
    if (externalRefreshDirty) queueMicrotask(refreshVisibleLibrary);
    if (submit?.isConnected) { submit.disabled = event.target.dataset.conflict === 'true'; submit.textContent = label; }
  }
});
function applyTheme() {
  let theme; try { theme = localStorage.getItem('appTheme_v1'); } catch (_) {}
  document.body.classList.toggle('ml-dark', theme === 'dark' || (theme !== 'light' && matchMedia('(prefers-color-scheme:dark)').matches));
}
$('ml-theme').addEventListener('click', () => { try { localStorage.setItem('appTheme_v1',document.body.classList.contains('ml-dark') ? 'light' : 'dark'); } catch (_) {} applyTheme(); });
$('ml-language').value = window.appGetLocale();
$('ml-language').addEventListener('change', event => window.appSetLocale(event.target.value));
document.addEventListener('i18n:changed', () => { $('ml-language').value = window.appGetLocale(); document.title = t('title') + ' · LinguistPro'; render(); });
window.addEventListener('pagehide', () => rememberLocation());
window.addEventListener('pageshow', event => { if (event.persisted) { leavingForReader = false; refreshVisibleLibrary(); } });
window.addEventListener('online', () => loadAll());
let localRefresh = null, externalRefreshDirty = false, externalChanges = null;
async function refreshLocalChanges(scope) {
  if (!state.localReady || localDb.changesAffect(scope, 'mediathequeItems')) {
    await loadLocal(); return true;
  }
  let changed = false;
  if (localDb.changesAffect(scope, 'mediathequeStructure')) {
    state.personal = await localDb.getMediathequeStructure(); changed = true;
  }
  if (localDb.changesAffect(scope, 'progress')) {
    const rows = await localDb.dbQuery('SELECT text_id,last_row_idx,finished_at FROM text_progress');
    const progress = new Map(rows.map(row => [String(row.text_id), row]));
    const items = state.localItems.map(item => {
      const row = progress.get(String(item.localId));
      const value = row?.finished_at ? 'finished' : (row?.last_row_idx > 0 || item.openedAt) ? 'in_progress' : 'not_started';
      if (value === item.progress) return item;
      changed = true; return { ...item, progress: value };
    });
    if (changed) state.localItems = items;
  }
  return changed;
}
function refreshVisibleLibrary(event) {
  if (['focus', 'visibilitychange'].includes(event?.type) && !externalRefreshDirty) return;
  if (document.visibilityState !== 'visible' || state.loading || state.busy || $('ml-dialog').open || localRefresh) return;
  const scope = externalChanges;
  externalRefreshDirty = false; externalChanges = null;
  let succeeded = false;
  localRefresh = refreshLocalChanges(scope).then(changed => { succeeded = true; if (changed) render(); }).catch(() => {
    // Retry on the next focus/visibility change; do not spin on unavailable storage.
    externalRefreshDirty = true; externalChanges = localDb.mergeChanges(externalChanges || scope, scope);
  }).finally(() => { localRefresh = null; if (succeeded && externalRefreshDirty) queueMicrotask(refreshVisibleLibrary); });
}
window.addEventListener('focus', refreshVisibleLibrary);
window.addEventListener('localdb:changed', event => {
  if (!localDb) return; // The first full local read will include this revision.
  if (!['mediathequeItems', 'mediathequeStructure', 'progress'].some(domain => localDb.changesAffect(event.detail, domain))) return;
  externalChanges = externalRefreshDirty ? localDb.mergeChanges(externalChanges, event.detail) : event.detail;
  externalRefreshDirty = true; refreshVisibleLibrary();
});
window.addEventListener('localdb:refresh', refreshVisibleLibrary);
$('ml-dialog').addEventListener('close', () => { if (externalRefreshDirty) refreshVisibleLibrary(); });
document.addEventListener('visibilitychange', refreshVisibleLibrary);
window.addEventListener('popstate', () => { clearTimeout(searchTimer); searchRouteStarted = false; state.editing = false; state.preview = false; restorePresentation(new URLSearchParams(location.search).get('space') === 'personal' ? 'personal' : 'public', true); render(); restoreLocation(history.state?.ml); });
if (tvCatalog) {
  document.body.classList.add('ml-tv');
  document.addEventListener('keydown', (event) => {
    const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const direction = directions[event.key];
    if (!direction || event.defaultPrevented || event.target.closest?.('input, select, textarea, [contenteditable]')) return;
    const scope = $('ml-dialog').open ? $('ml-dialog') : $('ml-root');
    const current = document.activeElement;
    const targets = [...scope.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled)')]
      .filter(node => node !== current && node.tabIndex >= 0 && node.getClientRects().length);
    let next = targets[0];
    if (scope.contains(current) && current.matches('a, button')) {
      const origin = current.getBoundingClientRect();
      const [dx, dy] = direction;
      let best = Infinity;
      next = null;
      for (const node of targets) {
        const rect = node.getBoundingClientRect();
        const x = (rect.left + rect.right - origin.left - origin.right) / 2;
        const y = (rect.top + rect.bottom - origin.top - origin.bottom) / 2;
        const forward = x * dx + y * dy;
        const score = forward + 3 * Math.abs(x * dy + y * dx);
        if (forward > 4 && score < best) { best = score; next = node; }
      }
    }
    if (!next) return;
    event.preventDefault();
    next.focus();
  });
}
applyTheme(); restorePresentation(new URLSearchParams(location.search).get('space') === 'personal' ? 'personal' : 'public', true);
loadAll();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
    if (!hadController && !updateRequested) { hadController = true; updateWorker = null; render(); return; }
    updateWorker = null; updateRequired = true;
    if (updateRequested && !state.busy && !$('ml-dialog').open && !updateReloading) { updateReloading = true; rememberLocation(); location.reload(); }
    else render();
  });
  navigator.serviceWorker.register('/sw.js').then(registration=>{
    // A first install also passes through `waiting`; it is not an update until a worker controls the page.
    const show = () => { if (registration.waiting && navigator.serviceWorker.controller) { updateWorker = registration.waiting; render(); } };
    show(); registration.addEventListener('updatefound',()=>{ const worker=registration.installing;worker?.addEventListener('statechange',()=>{if(worker.state==='installed')show();}); });
    // Like the Studio and the Room: look for a new release now, on tab return and every 30 min.
    const check = async () => { try { await registration.update(); show(); } catch (_) {} };
    check(); setInterval(check, 30 * 60 * 1000);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  }).catch(() => {});
}
