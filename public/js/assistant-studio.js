// The person's AI assistant in the Studio (spec 2026-12-10 §7.1, plan 2026-12-10-assistant-studio-stage-b):
// the "AI assistant" provider, the connect dialog, the order dialog and the orders chip. The server side is
// assistant/routes.js. Order statuses and errors reuse the assistantPage locale strings of /assistant.html.
(function () {
  'use strict';
  var t = function (k, p) { return typeof window.t === 'function' ? window.t(k, p) : k; };
  var HINT_AFTER_MS = 2 * 3600 * 1000;
  var CHIP_RECENT_MS = 7 * 24 * 3600 * 1000;
  var MAX_LINES = 1000;
  var OPTIONS = ['niqqud', 'translit', 'en', 'context'];
  // Fields a correction may change (assistant/orderWork.js CORRECTION_FIELDS).
  // 'gloss': the «В контексте (ИИ)» layer of the rows the assistant changes (on by default: a new translation brings its layer).
  // 'title', 'tags': the material's own; offered, but off unless the person asks (the assistant changes only what is allowed).
  // 'hebrew_plain': typo fixes in the row's Hebrew (off unless asked; the server checks they stay typos).
  var FIELDS = ['russian', 'hebrew_niqqud', 'hebrew_plain', 'translit', 'translit_ru', 'gloss', 'title', 'tags'];
  var DEFAULT_FIELDS = ['russian', 'hebrew_niqqud', 'translit', 'translit_ru', 'gloss'];
  // A value as the person reads it: a layer is its words' translations.
  function shown(v) {
    if (v == null) return '';
    if (Array.isArray(v)) return v.map(String).join(', ');
    if (typeof v === 'object') return (Array.isArray(v.glosses) ? v.glosses : []).map(function (g) { return g && g.gloss ? String(g.gloss) : '—'; }).join(' · ');
    return String(v);
  }
  var csrf = '';
  var state = null;
  var inflight = null;
  var chips = [];

  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { if (attrs[k] != null) e.setAttribute(k, attrs[k]); });
    if (text != null) e.textContent = text;
    return e;
  }
  function show(e, on) { if (!e) return; if (on) e.removeAttribute('hidden'); else e.setAttribute('hidden', ''); }
  function minsAgo(iso, now) { return Math.max(0, Math.round(((now || Date.now()) - Date.parse(iso)) / 60000)); }
  function linesOf(text) { return String(text || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean); }

  async function req(method, url, body) {
    try {
      if (method !== 'GET' && !csrf) {
        var m = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
        var mj = null; try { mj = await m.json(); } catch (_) {}
        csrf = (mj && mj.csrf) || '';
      }
      var r = await fetch(url, { method: method, credentials: 'same-origin', cache: 'no-store',
        headers: method !== 'GET' ? { 'content-type': 'application/json', 'X-LP-CSRF': csrf } : {},
        body: body ? JSON.stringify(body) : undefined });
      var j = null; try { j = await r.json(); } catch (_) {}
      if (r.status === 403 && j && j.error === 'BAD_CSRF') csrf = '';
      return { status: r.status, json: j };
    } catch (_) { return { status: 0, json: null }; }
  }

  // ── state ──
  async function load() {
    var r = await req('GET', '/api/me/assistant');
    if (r.status === 401) state = { signedIn: false, connection: null, cloud: false, orders: [], openOrders: 0, mcpUrl: '' };
    else if (r.status === 200 && r.json) state = { signedIn: true, connection: r.json.connection || null, cloud: r.json.cloud,
      orders: r.json.orders || [], openOrders: r.json.open_orders || 0, mcpUrl: r.json.mcp_url || '' };
    // No answer: keep what we knew and say so — never read it as "not connected".
    else state = Object.assign({ signedIn: true, connection: null, cloud: false, orders: [], openOrders: 0, mcpUrl: '' }, state || {}, { offline: true });
    chips.forEach(function (c) { c(); });
    nameProviderOption();
    return state;
  }
  // Spec §7.1 п.1: «ИИ-ассистент: dot» once connected. The i18n pass would reset a data-i18n label, so the
  // attribute goes while the name is shown and comes back when there is no connection.
  function nameProviderOption() {
    var opt = document.querySelector('#providerSelect option[value="assistant"]');
    if (!opt) return;
    var c = state && state.connection;
    var name = c && (c.assistant_name || c.client_name);
    if (name) { opt.removeAttribute('data-i18n'); opt.textContent = t('assistantStudio.providerNamed', { name: name }); }
    else if (state && !state.offline) { opt.setAttribute('data-i18n', 'assistantStudio.provider'); opt.textContent = t('assistantStudio.provider'); }
  }
  function statusText(o, now) {
    if (o.kind === 'correction' && (o.status === 'READY' || o.status === 'RECEIVED')) return t('assistantStudio.correctionReady');
    if (o.status === 'TAKEN') return t('assistantPage.status.TAKEN', { min: o.taken_at ? minsAgo(o.taken_at, now) : 0 });
    if (o.status === 'FAILED') return t('assistantPage.status.FAILED', { n: o.attempts || 3, reason: o.last_error || '' });
    if (o.status === 'DECLINED') return t('assistantPage.status.DECLINED', { reason: o.last_error || '' });
    return t('assistantPage.status.' + o.status);
  }
  function silentTooLong(s, now) {
    if (!s || !s.openOrders) return false;
    var c = s.connection;
    return !c || !c.last_seen_at || (now || Date.now()) - Date.parse(c.last_seen_at) > HINT_AFTER_MS;
  }
  function seenText(s, now) {
    var c = s && s.connection;
    if (!c) return t('assistantPage.waiting');
    var name = c.assistant_name || c.client_name || '';
    return c.last_seen_at ? t('assistantPage.connected', { name: name, min: minsAgo(c.last_seen_at, now) }) : t('assistantPage.connectedNever', { name: name });
  }
  // An order's title as the person reads it: a correction is worded in their language (titles before 3.11.981 carry
  // the Russian prefix «Правка: », dropped here).
  function orderTitle(o) {
    if (!o) return t('assistantPage.untitled');
    if (o.kind === 'correction') return t('assistantStudio.correctionOf', { title: String(o.title || '').replace(/^Правка: /, '') });
    return o.title || t('assistantPage.untitled');
  }
  // A field named for a list of changes (the checkbox label of the layer is a sentence; here it is short).
  function fieldShort(f) { return f === 'gloss' ? t('assistantStudio.fieldShort.gloss') : t('assistantStudio.field.' + f); }
  // A layer change as the person reviews it: only the words whose translation changed (1-based), or else the phrases.
  function glossDiff(before, after) {
    var g = function (v) { return v && Array.isArray(v.glosses) ? v.glosses.map(function (x) { return x && x.gloss ? String(x.gloss) : ''; }) : null; };
    var m = function (v) { return v && Array.isArray(v.mwe) ? v.mwe.map(function (x) { return x && x.gloss ? String(x.gloss) : ''; }) : []; };
    var a = g(before), b = g(after);
    if (!a || !b || a.length !== b.length) return null;
    var idx = [];
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) idx.push(i);
    var ma = m(before), mb = m(after);
    var gone = ma.filter(function (x) { return mb.indexOf(x) < 0; }), came = mb.filter(function (x) { return ma.indexOf(x) < 0; });
    var join = function (p, q) { return p.concat(q).join(' · '); };
    return { words: idx.map(function (i) { return i + 1; }).join(', '), phrases: !!(gone.length || came.length),
      before: join(idx.map(function (i) { return a[i]; }), gone), after: join(idx.map(function (i) { return b[i]; }), came) };
  }
  function errText(code) { return t('assistantPage.error.' + (code || 'NETWORK')); }
  function failure(r) { return r && r.status >= 200 && r.status < 300 ? '' : errText(r && r.json && r.json.error); }

  // One request in flight: a second press returns the same promise.
  function order(o) {
    if (inflight) return inflight;
    var options = {};
    OPTIONS.forEach(function (k) { options[k] = !(o && o.options && o.options[k] === false); });
    inflight = req('POST', '/api/me/assistant/orders', { text: o.text, title: o.title || '', tags: o.tags || [], options: options })
      .then(function (r) {
        if (r.status === 201 && r.json && r.json.ok) { load(); return { ok: true, order: r.json.order }; }
        return { ok: false, status: r.status, error: r.status === 401 ? 'AUTH_REQUIRED' : (r.json && r.json.error) || 'NETWORK' };
      })
      .finally(function () { inflight = null; });
    return inflight;
  }
  async function act(method, url, body) { var r = await req(method, url, body); await load(); return r; }
  function cancel(id) { return act('POST', '/api/me/assistant/orders/' + encodeURIComponent(id) + '/cancel'); }
  function retry(id) { return act('POST', '/api/me/assistant/orders/' + encodeURIComponent(id) + '/retry'); }
  function rename(name) { return act('PATCH', '/api/me/assistant/connection', { assistant_name: name }); }
  function disconnect() { return act('DELETE', '/api/me/assistant/connection'); }

  // ── dialogs ──
  function dialog(cls, title) {
    var old = document.querySelector('dialog.' + cls); if (old) old.remove();
    var d = el('dialog', { class: 'lp-assistant-dialog ' + cls, 'aria-label': title });
    var head = el('div', { class: 'lp-assistant-head' });
    head.appendChild(el('h2', null, title));
    var x = el('button', { type: 'button', class: 'lp-assistant-x', 'aria-label': t('assistantStudio.close') }, '×');
    x.addEventListener('click', function () { close(d); });
    head.appendChild(x);
    d.appendChild(head);
    var body = el('div', { class: 'lp-assistant-body' });
    d.appendChild(body);
    document.body.appendChild(d);
    try { if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', ''); } catch (_) { d.setAttribute('open', ''); }
    return { d: d, body: body };
  }
  function close(d) {
    if (d._timer) clearInterval(d._timer);
    try { if (typeof d.close === 'function') d.close(); } catch (_) {}
    d.remove();
  }
  function copyRow(label, value) {
    var row = el('div', { class: 'lp-assistant-copy' });
    row.appendChild(el('code', null, value));
    var b = el('button', { type: 'button', class: 'btn-secondary' }, label);
    b.addEventListener('click', async function () {
      try { await navigator.clipboard.writeText(value); b.textContent = t('assistantPage.copied'); }
      catch (_) {
        var range = document.createRange();
        range.selectNodeContents(row.querySelector('code'));
        var selection = window.getSelection();
        if (selection) { selection.removeAllRanges(); selection.addRange(range); }
        b.textContent = t('assistantStudio.copyManual');
      }
    });
    row.appendChild(b);
    return row;
  }

  function openSignin() {
    var v = dialog('lp-assistant-signin', t('assistantStudio.signinTitle'));
    v.body.appendChild(el('p', null, t('assistantStudio.signinText')));
    // Straight to Google and back to this page, like the nav's «Войти» (app-nav.js).
    var back = (location.pathname || '/') + (location.search || '');
    v.body.appendChild(el('a', { class: 'btn-success lp-assistant-link', href: '/api/auth/google/start?return=' + encodeURIComponent(back) + '&mode=login' }, t('assistantStudio.signinButton')));
    return v.d;
  }

  function openConnect() {
    var v = dialog('lp-assistant-connect', t('assistantStudio.connectTitle'));
    var s = state || {};
    var steps = el('ol', { class: 'lp-assistant-steps' });
    ['step1', 'step2', 'step3'].forEach(function (k) { steps.appendChild(el('li', null, t('assistantStudio.' + k))); });
    var setup = el('div', { class: 'lp-connect-guide' });
    setup.appendChild(steps);
    setup.appendChild(el('a', { class: 'btn-success lp-assistant-link', target: '_blank', rel: 'noopener noreferrer',
      href: 'https://chatgpt.com/plugins/plugin_asdk_app_6b1c03877ff0819196088765f24a56bc' }, t('assistantStudio.connectChatGPT')));
    v.body.appendChild(setup);
    var links = el('div', { class: 'lp-connect-links' });
    links.appendChild(el('a', { href: '/chatgpt/#tools', target: '_blank', rel: 'noopener noreferrer' }, t('assistantStudio.tools')));
    links.appendChild(el('a', { href: '/assistant.html', target: '_blank', rel: 'noopener noreferrer' }, t('assistantStudio.connections')));
    v.body.appendChild(links);
    var manual = el('details', { class: 'lp-assistant-manual' });
    manual.appendChild(el('summary', null, t('assistantPage.manual')));
    if (s.mcpUrl) manual.appendChild(copyRow(t('assistantPage.copy'), s.mcpUrl));
    manual.hidden = !s.mcpUrl;
    v.body.appendChild(manual);
    var status = el('p', { class: 'lp-assistant-status', role: 'status' }, seenText(s));
    v.body.appendChild(status);
    var nameRow = el('div', { class: 'lp-assistant-name' });
    var input = el('input', { type: 'text', maxlength: '40', 'aria-label': t('assistantStudio.nameLabel'), placeholder: t('assistantStudio.nameLabel') });
    var save = el('button', { type: 'button', class: 'btn-secondary' }, t('assistantStudio.save'));
    nameRow.appendChild(input); nameRow.appendChild(save);
    v.body.appendChild(nameRow);
    var off = el('button', { type: 'button', class: 'btn-secondary lp-assistant-off' }, t('assistantPage.disconnect'));
    v.body.appendChild(off);
    var msg = el('p', { class: 'lp-assistant-msg', role: 'alert' });
    v.body.appendChild(msg);
    function paint() {
      status.textContent = seenText(state);
      var c = state && state.connection;
      show(setup, !c);
      show(nameRow, !!c); show(off, !!c);
      if (c && document.activeElement !== input) input.value = c.assistant_name || c.client_name || '';
    }
    paint();
    save.addEventListener('click', async function () { save.disabled = true; var r = await rename(input.value); save.disabled = false; paint(); msg.textContent = failure(r); });
    off.addEventListener('click', async function () { off.disabled = true; var r = await disconnect(); off.disabled = false; paint(); msg.textContent = failure(r); });
    v.d._timer = setInterval(function () { load().then(paint); }, 15000);
    return v.d;
  }

  function openOrder(o) {
    var s = state || {};
    var lines = linesOf(o && o.text);
    var v = dialog('lp-assistant-order', t('assistantStudio.orderTitle'));
    var name = s.connection ? (s.connection.assistant_name || s.connection.client_name || '') : '';
    v.body.appendChild(el('p', { class: 'lp-assistant-lines' }, t('assistantStudio.lines', { n: lines.length })));
    v.body.appendChild(el('p', null, t('assistantStudio.privacy', { name: name })));
    var opts = el('fieldset', { class: 'lp-assistant-options' });
    var boxes = {};
    OPTIONS.forEach(function (k) {
      var lab = el('label');
      var cb = el('input', { type: 'checkbox', 'data-option': k });
      cb.checked = true;
      boxes[k] = cb;
      lab.appendChild(cb); lab.appendChild(document.createTextNode(' ' + t('assistantStudio.option.' + k)));
      opts.appendChild(lab);
    });
    v.body.appendChild(opts);
    var title = el('input', { type: 'text', class: 'lp-assistant-title', maxlength: '200', placeholder: t('assistantPage.titlePh') });
    title.value = (o && o.title) || '';
    var tags = el('input', { type: 'text', class: 'lp-assistant-tags', placeholder: t('assistantStudio.tagsPh') });
    v.body.appendChild(title); v.body.appendChild(tags);
    var msg = el('p', { class: 'lp-assistant-msg', role: 'alert' });
    v.body.appendChild(msg);
    var send = el('button', { type: 'button', class: 'btn-success lp-assistant-send' }, t('assistantStudio.orderButton'));
    v.body.appendChild(send);
    var blocked = '';
    if (!lines.length) blocked = t('assistantStudio.emptyText');
    else if (lines.length > MAX_LINES) blocked = t('assistantStudio.tooLong', { max: MAX_LINES });
    else if (s.cloud !== true) blocked = s.cloud === 'reconsent' ? errText('CLOUD_RECONSENT_REQUIRED') : t('assistantPage.cloudOff');
    if (blocked) {
      msg.textContent = blocked; send.disabled = true;
      if (lines.length && lines.length <= MAX_LINES) v.body.appendChild(el('a', { class: 'btn-secondary lp-assistant-link', href: '/library.html#cloud' }, t('assistantStudio.openCloud')));
    }
    send.addEventListener('click', async function () {
      if (send.disabled) return;
      send.disabled = true; msg.textContent = '';
      var options = {};
      OPTIONS.forEach(function (k) { options[k] = !!boxes[k].checked; });
      var tagList = tags.value.split(',').map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 20);
      var r = await order({ text: lines.join('\n'), title: title.value.trim(), tags: tagList, options: options });
      if (r.ok) { close(v.d); return; }
      if (r.error === 'AUTH_REQUIRED') { close(v.d); openSignin(); return; }
      msg.textContent = errText(r.error);
      send.disabled = false;
    });
    return v.d;
  }

  // ── corrections (plan 2026-12-11-assistant-corrections) ── The page gives a context for its open material:
  // { text_key, title, rows(): [{ el, order_index }] } — the row elements of its table, for marking.
  var correctSlots = [], endMarking = null;
  function correct(o) {
    return req('POST', '/api/me/assistant/corrections', o).then(function (r) {
      if (r.status === 201 && r.json && r.json.ok) { load(); return { ok: true, order: r.json.order }; }
      return { ok: false, status: r.status, error: r.status === 401 ? 'AUTH_REQUIRED' : (r.json && r.json.error) || 'NETWORK' };
    });
  }
  async function askCorrection(ctx) {
    if (!ctx || !ctx.text_key) return 'none';
    var step = await onProviderChosen();
    if (step === 'ready') openCorrection(ctx, null);
    return step;
  }
  function openCorrection(ctx, marked) {
    var s = state || {};
    var v = dialog('lp-assistant-correct', t('assistantStudio.correctTitle'));
    var name = s.connection ? (s.connection.assistant_name || s.connection.client_name || '') : '';
    v.body.appendChild(el('p', { class: 'lp-assistant-lines' }, ctx.title || ''));
    var note = el('textarea', { class: 'lp-assistant-note', rows: '4', maxlength: '2000', 'aria-label': t('assistantStudio.correctNoteLabel'), placeholder: t('assistantStudio.correctNotePh') });
    note.value = ctx._note || '';
    v.body.appendChild(note);
    var scope = el('fieldset', { class: 'lp-assistant-options lp-assistant-scope' });
    scope.appendChild(el('legend', null, t('assistantStudio.correctScope')));
    function radio(value, label, on) {
      var lab = el('label'); var r = el('input', { type: 'radio', name: 'lp-assistant-scope', value: value });
      r.checked = on; lab.appendChild(r); lab.appendChild(document.createTextNode(' ' + label)); scope.appendChild(lab); return r;
    }
    var whole = radio('all', t('assistantStudio.correctWhole'), !(marked && marked.length));
    var some = radio('marked', marked && marked.length ? t('assistantStudio.correctMarked', { n: marked.length }) : t('assistantStudio.correctMarkRows'), !!(marked && marked.length));
    var markBtn = el('button', { type: 'button', class: 'btn-secondary lp-assistant-markbtn' }, t('assistantStudio.correctRemark'));
    scope.appendChild(markBtn);
    show(markBtn, !!(marked && marked.length));
    v.body.appendChild(scope);
    var fields = el('fieldset', { class: 'lp-assistant-options lp-assistant-fields' });
    fields.appendChild(el('legend', null, t('assistantStudio.correctFields')));
    var boxes = {}, keep = ctx._fields || DEFAULT_FIELDS;
    FIELDS.forEach(function (k) {
      var lab = el('label'); var cb = el('input', { type: 'checkbox', 'data-field': k });
      cb.checked = keep.indexOf(k) >= 0; boxes[k] = cb;
      lab.appendChild(cb); lab.appendChild(document.createTextNode(' ' + t('assistantStudio.field.' + k)));
      fields.appendChild(lab);
    });
    v.body.appendChild(fields);
    var heNote = el('p', { class: 'lp-assistant-hebrew-note' });
    function paintHeNote() { heNote.textContent = boxes.hebrew_plain && boxes.hebrew_plain.checked ? t('assistantStudio.correctHebrewTypos', { name: name }) : t('assistantStudio.correctHebrewKept', { name: name }); }
    paintHeNote();
    if (boxes.hebrew_plain) boxes.hebrew_plain.addEventListener('change', paintHeNote);
    v.body.appendChild(heNote);
    var msg = el('p', { class: 'lp-assistant-msg', role: 'alert' });
    v.body.appendChild(msg);
    var send = el('button', { type: 'button', class: 'btn-success lp-assistant-send' }, t('assistantStudio.correctSend'));
    v.body.appendChild(send);
    if (s.cloud !== true) { msg.textContent = s.cloud === 'reconsent' ? errText('CLOUD_RECONSENT_REQUIRED') : t('assistantPage.cloudOff'); send.disabled = true; }
    function chosen() { return FIELDS.filter(function (k) { return boxes[k].checked; }); }
    function startMarking() { ctx._note = note.value; ctx._fields = chosen(); close(v.d); markRows(ctx, marked); }
    markBtn.addEventListener('click', startMarking);
    some.addEventListener('change', function () { if (some.checked && !(marked && marked.length)) startMarking(); });
    send.addEventListener('click', async function () {
      if (send.disabled) return;
      var f = chosen();
      if (!note.value.trim()) { msg.textContent = errText('NOTE_REQUIRED'); note.focus(); return; }
      if (!f.length) { msg.textContent = errText('FIELDS_REQUIRED'); return; }
      send.disabled = true; msg.textContent = '';
      var rows = some.checked && marked && marked.length ? marked : null, body = { text_key: ctx.text_key, note: note.value.trim(), fields: f, rows: rows };
      // The layer lives on this device: the assistant sees the rows' current layer only if it goes with the order.
      if (f.indexOf('gloss') >= 0 && typeof ctx.layer === 'function') { try { var lay = await ctx.layer(rows); if (lay && lay.length) body.layer = lay; } catch (_) {} }
      var r = await correct(body);
      if (r.ok) {
        ctx._note = ''; ctx._fields = null;
        while (v.body.firstChild) v.body.removeChild(v.body.firstChild);
        v.body.appendChild(el('p', { class: 'lp-assistant-status', role: 'status' }, t('assistantStudio.correctSent', { name: name })));
        var ok = el('button', { type: 'button', class: 'btn-success lp-assistant-send' }, t('assistantStudio.close'));
        ok.addEventListener('click', function () { close(v.d); });
        v.body.appendChild(ok);
        return;
      }
      if (r.error === 'AUTH_REQUIRED') { close(v.d); openSignin(); return; }
      msg.textContent = errText(r.error);
      send.disabled = false;
    });
    whole.focus && note.focus();
    return v.d;
  }
  // Marking rows: a checkbox in every row of the page's table and a bar «Отмечено N — Продолжить».
  function markRows(ctx, marked) {
    var rows = (typeof ctx.rows === 'function' ? ctx.rows() : []) || [];
    var picked = {}; (marked || []).forEach(function (i) { picked[i] = true; });
    var added = [];
    var bar = el('div', { class: 'lp-assistant-markbar', role: 'region', 'aria-label': t('assistantStudio.correctMarkRows') });
    var count = el('span', { class: 'lp-assistant-markcount', 'aria-live': 'polite' });
    var go = el('button', { type: 'button', class: 'btn-success' }, t('assistantStudio.correctContinue'));
    var stop = el('button', { type: 'button', class: 'btn-secondary' }, t('assistantPage.cancel'));
    bar.appendChild(count); bar.appendChild(go); bar.appendChild(stop);
    function paint() { var n = Object.keys(picked).length; count.textContent = t('assistantStudio.correctMarkedCount', { n: n }); go.disabled = !n; }
    rows.forEach(function (r) {
      if (!r || !r.el || r.order_index == null) return;
      // the first cell the person sees (a column may be hidden by the table settings)
      var cells = Array.prototype.slice.call(r.el.querySelectorAll('td'));
      var host = cells.filter(function (td) { return typeof td.getClientRects !== 'function' || td.getClientRects().length > 0; })[0] || cells[0] || r.el;
      var lab = el('label', { class: 'lp-assistant-mark', title: t('assistantStudio.correctMarkRow', { n: r.order_index + 1 }) });
      var cb = el('input', { type: 'checkbox', 'aria-label': t('assistantStudio.correctMarkRow', { n: r.order_index + 1 }) });
      cb.checked = !!picked[r.order_index];
      cb.addEventListener('click', function (e) { e.stopPropagation(); });
      cb.addEventListener('change', function () { if (cb.checked) picked[r.order_index] = true; else delete picked[r.order_index]; r.el.classList.toggle('lp-assistant-marked', cb.checked); paint(); });
      lab.addEventListener('click', function (e) { e.stopPropagation(); });
      lab.appendChild(cb);
      host.insertBefore(lab, host.firstChild);
      r.el.classList.toggle('lp-assistant-marked', cb.checked);
      added.push({ lab: lab, row: r.el });
    });
    function finish() { added.forEach(function (a) { a.lab.remove(); a.row.classList.remove('lp-assistant-marked'); }); bar.remove(); if (endMarking === finish) endMarking = null; }
    if (endMarking) endMarking();
    endMarking = finish;
    go.addEventListener('click', function () {
      var list = Object.keys(picked).map(Number).sort(function (a, b) { return a - b; });
      finish(); openCorrection(ctx, list);
    });
    stop.addEventListener('click', function () { finish(); openCorrection(ctx, marked); });
    document.body.appendChild(bar);
    paint();
    if (!added.length) { finish(); openCorrection(ctx, marked); }
    return bar;
  }
  // The result: «Исправлено N мест», each place «было → стало» with «Отменить», and «Отменить всё».
  var changedHook = null;
  async function openChanges(orderId) {
    var v = dialog('lp-assistant-changes', t('assistantStudio.changesTitle'));
    var task = el('section', { class: 'lp-assistant-task', 'aria-label': t('assistantStudio.taskTitle') });
    var head = el('p', { class: 'lp-assistant-status', role: 'status' });
    var all = el('button', { type: 'button', class: 'btn-secondary lp-assistant-undoall' }, t('assistantStudio.undoAll'));
    v.body.appendChild(task);
    var list = el('ul', { class: 'lp-assistant-list lp-assistant-changelist' });
    var msg = el('p', { class: 'lp-assistant-msg', role: 'alert' });
    v.body.appendChild(head); v.body.appendChild(all); v.body.appendChild(msg); v.body.appendChild(list);
    async function undo(body, b) {
      b.disabled = true; msg.textContent = '';
      var r = await req('POST', '/api/me/assistant/orders/' + encodeURIComponent(orderId) + '/rollback', body);
      if (r.status !== 200) { msg.textContent = failure(r); b.disabled = false; return; }
      try { if (changedHook) await changedHook(); } catch (_) {}
      await paint();
    }
    async function paint() {
      var r = await req('GET', '/api/me/assistant/orders/' + encodeURIComponent(orderId) + '/changes');
      while (list.firstChild) list.removeChild(list.firstChild);
      if (r.status !== 200 || !r.json) { head.textContent = ''; msg.textContent = failure(r); show(all, false); return; }
      paintTask(r.json.request);
      var live = (r.json.changes || []).filter(function (c) { return c.status === 'pending' || c.status === 'applied'; });
      head.textContent = live.length ? t('assistantStudio.changesCount', { n: live.length }) : t('assistantStudio.changesNone');
      show(all, live.length > 1);
      (r.json.changes || []).forEach(function (c) {
        var li = el('li', { class: 'lp-assistant-change' });
        // the material's own fields have no row
        var whole = c.field === 'title' || c.field === 'tags';
        var diff = c.field === 'gloss' ? glossDiff(c.before, c.after) : null;
        var where = whole ? fieldShort(c.field) : t('assistantStudio.changeWhere', { n: c.order_index + 1, field: fieldShort(c.field) });
        if (diff && diff.words) where += ' · ' + t('assistantStudio.changeWords', { list: diff.words });
        if (diff && diff.phrases) where += ' · ' + t('assistantStudio.changePhrases');
        li.appendChild(el('span', { class: 'lp-assistant-change-where' }, where));
        var pair = el('span', { class: 'lp-assistant-change-pair' });
        pair.appendChild(el('del', { dir: 'auto' }, diff ? diff.before : shown(c.before)));
        pair.appendChild(document.createTextNode(' → '));
        pair.appendChild(el('ins', { dir: 'auto' }, diff ? diff.after : shown(c.after)));
        li.appendChild(pair);
        if (c.status === 'pending' || c.status === 'applied') {
          var b = el('button', { type: 'button', class: 'btn-secondary', 'data-undo': c.correction_id }, t('assistantStudio.undoOne'));
          b.addEventListener('click', function () { undo({ correction_id: c.correction_id }, b); });
          li.appendChild(b);
        } else li.appendChild(el('span', { class: 'lp-assistant-gone' }, t('assistantStudio.changeStatus.' + c.status)));
        list.appendChild(li);
      });
    }
    // «Задание»: the person's own words, the rows and the fields the assistant was allowed to change.
    function paintTask(q) {
      while (task.firstChild) task.removeChild(task.firstChild);
      show(task, !!(q && q.note));
      if (!q || !q.note) return;
      task.appendChild(el('h3', null, t('assistantStudio.taskTitle')));
      task.appendChild(el('p', { class: 'lp-assistant-task-note', dir: 'auto' }, String(q.note)));
      var rows = Array.isArray(q.rows) && q.rows.length ? q.rows.map(function (i) { return i + 1; }).join(', ') : '';
      task.appendChild(el('p', { class: 'lp-assistant-task-meta' }, rows ? t('assistantStudio.taskRows', { rows: rows }) : t('assistantStudio.taskWhole')));
      task.appendChild(el('p', { class: 'lp-assistant-task-meta' }, t('assistantStudio.taskFields') + ' ' + (q.fields || []).map(fieldShort).join(', ')));
    }
    all.addEventListener('click', function () { undo({}, all); });
    await paint();
    return v.d;
  }
  // The «✎ Попросить ассистента» button: shown for the page's own open material once the person is signed in.
  // opts.className: the page's own button look (the Studio table toolbar).
  // A material the assistant read from a photo or a document (source_meta.assistant.source.kind) says so.
  function sourceNote(meta) {
    var m = meta;
    if (typeof m === 'string') { try { m = JSON.parse(m); } catch (_) { m = null; } }
    var k = m && m.assistant && m.assistant.source && m.assistant.source.kind;
    return k === 'image' || k === 'document' ? t('assistantStudio.source.' + k) : '';
  }
  // The local catalogue resolves a content hash to the exact version, on this
  // device only. The fragment never goes into an HTTP request or a referrer.
  function knowledgeLink(ctx) {
    if (!/^assistant:ao_[a-f0-9]{24}$/.test(ctx?.text_key || '')) return null;
    var meta = ctx.source_meta;
    if (typeof meta === 'string') { try { meta = JSON.parse(meta); } catch (_) { return null; } }
    var k = meta?.knowledge;
    if (k?.kind !== 'knowledge' || !/^[a-f0-9]{64}$/.test(k.sha256) ||
        !/^(pdf|docx|epub|txt|html)(:\d{1,10}){1,3}$/.test(k.anchor) ||
        !Number.isSafeInteger(k.start) || !Number.isSafeInteger(k.end) || k.start < 0 || k.end <= k.start) return null;
    if (!/^[a-f0-9]{64}$/.test(k.excerptSha256)) return null;
    var reference = [k.sha256, k.anchor, k.start, k.end, k.excerptSha256];
    if (k.endAnchor != null) {
      // Only a lesson cut on the server from the account library joins several PDF pages.
      if (!(k.library === true ? /^(pdf|docx|epub|txt|html)(:\d{1,10}){1,3}$/ : /^(docx|epub|txt|html)(:\d{1,10}){1,3}$/).test(k.endAnchor)) return null;
      reference.push(k.endAnchor);
    }
    var href = '/knowledge.html#' + reference.map(encodeURIComponent).join('/');
    return el('a', { href: href, dir: 'auto' }, t('room.knowledgeLibrary') + ' · ' + [k.anchor, k.endAnchor].filter(Boolean).join(' – '));
  }
  // Half of a lesson from the person's own book has been read: the next part of the book may be ordered.
  var halves = {};
  async function lessonRow(at) {
    var id = /^assistant:(ao_[a-f0-9]{24})$/.exec(at && at.text_key || ''), k = at && at.source_meta && at.source_meta.knowledge;
    if (!id || !k || k.library !== true || halves[id[1]] || !(at.rows > 0) || (at.row + 1) * 2 < at.rows) return;
    halves[id[1]] = true;
    var r = await req('POST', '/api/me/library/lessons/' + id[1] + '/progress', { row: Math.min(at.row + 1, at.rows), rows: at.rows });
    if (r.status !== 200 && r.status !== 404) halves[id[1]] = false;
  }
  function mountCorrect(container, getContext, opts) {
    if (!container) return null;
    var b = el('button', { type: 'button', class: 'lp-assistant-correctbtn' + (opts && opts.className ? ' ' + opts.className : ''), hidden: '' }, t('assistantStudio.correctButton'));
    b.addEventListener('click', async function () { var ctx = await getContext(); if (ctx) askCorrection(ctx); });
    container.appendChild(b);
    var note = el('span', { class: 'lp-assistant-source', hidden: '' });
    container.appendChild(note);
    async function paint() {
      var s = state || {}, ctx = null;
      try { ctx = s.signedIn && !s.offline ? await getContext() : null; } catch (_) { ctx = null; }
      show(b, !!(ctx && ctx.text_key));
      var said = ctx && ctx.text_key ? sourceNote(ctx.source_meta) : '';
      note.textContent = said;
      var link = knowledgeLink(ctx);
      if (link) note.appendChild(link);
      show(note, !!(said || link));
    }
    correctSlots.push(paint);
    chips.push(paint);
    paint();
    return b;
  }
  // Ф1.2c (spec 2026-12-16 Д6): the plaque of a material whose translation is the assistant's order.
  // The assistant never takes orders by itself, so the plaque gives the phrase to write to it in chat.
  // opts.queue: the page's AssistantTranslationQueue (default window.AssistantTranslationQueue).
  function mountTranslationPlaque(container, getTextId, opts) {
    if (!container) return null;
    var p = el('div', { class: 'lp-assistant-translation', role: 'status', hidden: '' });
    container.appendChild(p);
    function queue() { return (opts && opts.queue) || window.AssistantTranslationQueue || null; }
    async function paint() {
      var q = queue(), AT = window.AssistantTranslation, id = null;
      try { id = await getTextId(); } catch (_) { id = null; }
      var record = q && id ? q.forText(id) : null;
      var s = AT && record ? AT.statusFor(record, state || {}) : null;
      while (p.firstChild) p.removeChild(p.firstChild);
      if (!s || s.phase === 'done') { if (s && q.forget) q.forget(id); show(p, false); return; }
      var name = s.name || t('assistantStudio.translation.someone');
      var reason = s.phase === 'blocked' ? errText(s.error) : s.error || '';
      p.appendChild(el('span', null, t('assistantStudio.translation.' + s.phase, { name: name, reason: reason })));
      if (s.phase === 'waiting' || s.phase === 'queued' || s.phase === 'taken') {
        var copy = el('button', { type: 'button', class: 'btn-secondary', 'data-copy-phrase': '' }, t('assistantStudio.translation.copy', { name: name }));
        copy.addEventListener('click', function () {
          var phrase = t('assistantStudio.translation.phrase');
          Promise.resolve(navigator.clipboard && navigator.clipboard.writeText(phrase)).then(function () { copy.textContent = t('assistantStudio.translation.copied'); }, function () { copy.textContent = phrase; });
        });
        p.appendChild(copy);
      }
      if (s.phase === 'failed' && record.order_id) {
        var again = el('button', { type: 'button', class: 'btn-secondary', 'data-retry-translation': '' }, t('assistantStudio.retry'));
        again.addEventListener('click', async function () { again.disabled = true; await retry(record.order_id); paint(); });
        p.appendChild(again);
      }
      show(p, true);
    }
    chips.push(paint);
    correctSlots.push(paint);
    try { window.addEventListener('lp:assistant-translation', paint); } catch (_) {}
    paint();
    return p;
  }

  // The page changed material: a marking in progress belongs to the old one and ends without a dialog.
  function refreshCorrect() { if (endMarking) endMarking(); correctSlots.forEach(function (p) { p(); }); }

  function openOrders() {
    var v = dialog('lp-assistant-orders', t('assistantPage.ordersTitle'));
    var seen = el('p', { class: 'lp-assistant-status', role: 'status' });
    var hint = el('p', { class: 'lp-assistant-hint' }, t('assistantPage.hint'));
    var list = el('ul', { class: 'lp-assistant-list' });
    var msg = el('p', { class: 'lp-assistant-msg', role: 'alert' });
    v.body.appendChild(seen); v.body.appendChild(hint); v.body.appendChild(msg); v.body.appendChild(list);
    function paint() {
      var s = state || {};
      seen.textContent = seenText(s);
      show(hint, silentTooLong(s));
      while (list.firstChild) list.removeChild(list.firstChild);
      if (!(s.orders || []).length) list.appendChild(el('li', null, t('assistantPage.empty')));
      (s.orders || []).forEach(function (o) {
        var li = el('li');
        li.appendChild(el('strong', null, orderTitle(o)));
        li.appendChild(el('span', null, ' · ' + statusText(o)));
        if (o.kind === 'correction' && (o.status === 'READY' || o.status === 'RECEIVED')) {
          var ch = el('button', { type: 'button', class: 'btn-secondary', 'data-changes': o.order_id }, t('assistantStudio.changesOpen'));
          ch.addEventListener('click', function () { close(v.d); openChanges(o.order_id); });
          li.appendChild(ch);
        }
        if (o.status === 'QUEUED') {
          var c = el('button', { type: 'button', class: 'btn-secondary', 'data-cancel': o.order_id }, t('assistantPage.cancel'));
          c.addEventListener('click', async function () { c.disabled = true; var res = await cancel(o.order_id); paint(); msg.textContent = failure(res); });
          li.appendChild(c);
        }
        // Orders closed before 3.11.971 lost their text: nothing to retry, order the text again.
        if ((o.status === 'FAILED' || o.status === 'DECLINED') && o.lines == null) li.appendChild(el('span', { class: 'lp-assistant-gone' }, ' · ' + t('assistantStudio.textGone')));
        else if (o.status === 'FAILED' || o.status === 'DECLINED') {
          var r = el('button', { type: 'button', class: 'btn-secondary', 'data-retry': o.order_id }, t('assistantStudio.retry'));
          r.addEventListener('click', async function () { r.disabled = true; var res = await retry(o.order_id); paint(); msg.textContent = failure(res); });
          li.appendChild(r);
        }
        list.appendChild(li);
      });
    }
    paint();
    v.d._timer = setInterval(function () { load().then(paint); }, 30000);
    return v.d;
  }

  // The "Orders: N" chip: hidden while there is nothing open and nothing from the last 7 days.
  function mountChip(container) {
    if (!container) return null;
    var b = el('button', { type: 'button', class: 'lp-assistant-chip', hidden: '' });
    b.addEventListener('click', openOrders);
    container.appendChild(b);
    function paint() {
      var s = state || {};
      var recent = (s.orders || []).some(function (o) { return Date.now() - Date.parse(o.created_at || 0) < CHIP_RECENT_MS; });
      b.textContent = t('assistantStudio.chip', { n: s.openOrders || 0 });
      b.classList.toggle('lp-assistant-chip-alert', silentTooLong(s));
      var on = !!s.signedIn && (s.openOrders > 0 || recent);
      show(b, on); show(container, on);
    }
    chips.push(paint);
    paint();
    return b;
  }

  // The person picked "AI assistant": sign in first, then connect; 'ready' when an order can go out.
  async function onProviderChosen() {
    var s = await load();
    if (s.offline) { var v = dialog('lp-assistant-offline', t('assistantStudio.orderTitle')); v.body.appendChild(el('p', { role: 'alert' }, errText('NETWORK'))); return 'offline'; }
    if (!s.signedIn) { openSignin(); return 'signin'; }
    if (!s.connection) { openConnect(); return 'connect'; }
    return 'ready';
  }
  // The build button: order when ready, otherwise the step that is missing.
  async function orderFromStudio(o) {
    var step = await onProviderChosen();
    if (step === 'ready') openOrder(o);
    return step;
  }

  // ── delivery ── A READY order lives in the person's cloud copy; this device sees it only after a cloud
  // sync. watch() asks the server while orders are open (every 2 min, visible tab only) and on return to
  // the tab; a newly READY order calls onDelivered (the page's sync) once — a failed sync is retried.
  var SYNCED_KEY = 'lp.assistant.syncedOrders';
  var deliveryHook = null, checking = null;
  function syncedIds() { try { return JSON.parse(localStorage.getItem(SYNCED_KEY) || '[]'); } catch (_) { return []; } }
  function markSynced(ids) {
    var all = syncedIds().concat(ids).filter(function (x, i, a) { return a.indexOf(x) === i; }).slice(-200);
    try { localStorage.setItem(SYNCED_KEY, JSON.stringify(all)); } catch (_) {}
  }
  function checkDeliveries() {
    if (checking) return checking;
    checking = (async function () {
      var s = await load();
      if (!deliveryHook || !s || !s.signedIn || s.offline) return false;
      var done = syncedIds();
      var fresh = (s.orders || []).filter(function (o) { return o.status === 'READY' && done.indexOf(o.order_id) < 0; });
      if (!fresh.length) return false;
      var ok = false;
      try { ok = await deliveryHook(fresh); } catch (_) { ok = false; }
      if (ok) markSynced(fresh.map(function (o) { return o.order_id; }));
      // A finished correction: show what changed, with undo (only one dialog at a time).
      var fix = ok && fresh.filter(function (o) { return o.kind === 'correction'; })[0];
      if (fix && document.visibilityState !== 'hidden' && !document.querySelector('dialog.lp-assistant-dialog')) { try { openChanges(fix.order_id); } catch (_) {} }
      return ok;
    })().finally(function () { checking = null; });
    return checking;
  }
  // Corrections waiting for this device (ordered on another device, undone elsewhere, or left by a closed tab):
  // one light request, at most once a minute; when some wait, the page's sync applies them (watch({ pending: true })).
  var pendingWatch = false, pendingAt = 0;
  async function checkPending(force) {
    if (!pendingWatch || !changedHook) return false;
    if (!force && Date.now() - pendingAt < 60000) return false;
    pendingAt = Date.now();
    var r = await req('GET', '/api/personal-corrections/pending');
    if (r.status !== 200 || !r.json || !Array.isArray(r.json.pending) || !r.json.pending.length) return false;
    try { await changedHook(); } catch (_) { return false; }
    return true;
  }
  function watch(o) {
    deliveryHook = o && o.onDelivered || null;
    changedHook = o && o.onChanged || null;
    pendingWatch = !!(o && o.pending);
    var every = o && o.intervalMs != null ? o.intervalMs : 120000;
    if (every > 0) setInterval(function () {
      if (document.visibilityState === 'hidden') return;
      if (state && state.openOrders > 0) checkDeliveries();
    }, every);
    try { document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') checkDeliveries().then(function () { return checkPending(); }); }); } catch (_) {}
  }

  // The device's «В контексте (ИИ)» layer of the asked rows (all when none are marked), as a correction order carries it:
  // a layer the assistant built lives on the device only. ai: WordGlossAI; orderOf(row) → the row's order_index.
  async function layerOf(ai, rows, want, orderOf) {
    if (!ai || typeof ai.readData !== 'function' || !Array.isArray(rows)) return [];
    var only = Array.isArray(want) && want.length ? want : null, out = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i]; if (!r) continue;
      var idx = Number(orderOf(r));
      if (!Number.isInteger(idx) || (only && only.indexOf(idx) < 0)) continue;
      var d = null;
      try { d = await ai.readData(r); } catch (_) { d = null; }
      if (d && Array.isArray(d.glosses)) out.push({ order_index: idx, context_ai: { glosses: d.glosses, mwe: Array.isArray(d.mwe) ? d.mwe : [] } });
    }
    return out;
  }
  window.AssistantStudio = { knowledgeLink: knowledgeLink, lessonRow: lessonRow, orderTitle: orderTitle, layerOf: layerOf, sourceNote: sourceNote, watch: watch, checkDeliveries: checkDeliveries, checkPending: checkPending, load: load, statusText: statusText, silentTooLong: silentTooLong, order: order, cancel: cancel,
    retry: retry, rename: rename, disconnect: disconnect, openSignin: openSignin, openConnect: openConnect,
    openOrder: openOrder, openOrders: openOrders, mountChip: mountChip, onProviderChosen: onProviderChosen,
    orderFromStudio: orderFromStudio, linesOf: linesOf, askCorrection: askCorrection, openCorrection: openCorrection, markRows: markRows,
    openChanges: openChanges, mountCorrect: mountCorrect, mountTranslationPlaque: mountTranslationPlaque, refreshCorrect: refreshCorrect, correct: correct, get state() { return state; } };
})();
