// The person's AI assistant in the Studio (spec 2026-12-10 §7.1, plan 2026-12-10-assistant-studio-stage-b):
// the "AI assistant" provider, the connect dialog, the order dialog and the orders chip. The server side is
// assistant/routes.js. Order statuses and errors reuse the assistantPage locale strings of /assistant.html.
(function () {
  'use strict';
  var t = function (k, p) { return typeof window.t === 'function' ? window.t(k, p) : k; };
  var HINT_AFTER_MS = 2 * 3600 * 1000;
  var CHIP_RECENT_MS = 7 * 24 * 3600 * 1000;
  var MAX_LINES = 400;
  var OPTIONS = ['niqqud', 'translit', 'en', 'context'];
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
    b.addEventListener('click', function () {
      try { navigator.clipboard.writeText(value); b.textContent = t('assistantPage.copied'); } catch (_) {}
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
    v.body.appendChild(steps);
    v.body.appendChild(copyRow(t('assistantPage.copy'), s.mcpUrl || ''));
    v.body.appendChild(el('p', null, t('assistantStudio.scheduleLead')));
    v.body.appendChild(copyRow(t('assistantPage.copy'), t('assistantStudio.schedulePhrase')));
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
        li.appendChild(el('strong', null, o.title || t('assistantPage.untitled')));
        li.appendChild(el('span', null, ' · ' + statusText(o)));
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
      return ok;
    })().finally(function () { checking = null; });
    return checking;
  }
  function watch(o) {
    deliveryHook = o && o.onDelivered || null;
    var every = o && o.intervalMs != null ? o.intervalMs : 120000;
    if (every > 0) setInterval(function () {
      if (document.visibilityState === 'hidden') return;
      if (state && state.openOrders > 0) checkDeliveries();
    }, every);
    try { document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') checkDeliveries(); }); } catch (_) {}
  }

  window.AssistantStudio = { watch: watch, checkDeliveries: checkDeliveries, load: load, statusText: statusText, silentTooLong: silentTooLong, order: order, cancel: cancel,
    retry: retry, rename: rename, disconnect: disconnect, openSignin: openSignin, openConnect: openConnect,
    openOrder: openOrder, openOrders: openOrders, mountChip: mountChip, onProviderChosen: onProviderChosen,
    orderFromStudio: orderFromStudio, linesOf: linesOf, get state() { return state; } };
})();
