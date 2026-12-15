// Одноразовое пояснение перед первым распознаванием речи Google (решение владельца 2026-12-15:
// бесплатный тариф ученика + информационное пояснение, без отдельного согласия; отправка не ждёт).
// Спека: docs/superpowers/specs/2026-12-15-gemini-transcribe-design.md (§3, §6.1).
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.TranscribeNotice = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var STORAGE_KEY = 'linguistpro.transcribe.notice.v1';
  var LIVE_REASONS = { overloaded: 1, time_limit: 1, network: 1, key: 1 };

  function needsNotice(storage) {
    try { return storage.getItem(STORAGE_KEY) !== '1'; } catch (_) { return true; }
  }
  function markShown(storage) {
    try { storage.setItem(STORAGE_KEY, '1'); } catch (_) {}
  }

  function errorMessageKey(code) {
    return LIVE_REASONS[code] ? 'transcribe.live.' + code : 'transcribe.error.' + code;
  }

  function domMount(card) {
    var el = document.createElement('div');
    el.className = 'lp-transcribe-notice';
    el.setAttribute('role', 'status');
    el.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:9999;max-width:560px;margin:0 auto;padding:14px 16px;border-radius:12px;background:var(--surface,#fff);color:var(--text,#222);box-shadow:0 6px 24px rgba(0,0,0,.18);font:inherit';
    var h = document.createElement('strong'); h.textContent = card.title;
    var p = document.createElement('p'); p.textContent = card.body; p.style.margin = '6px 0 10px';
    var b = document.createElement('button'); b.type = 'button'; b.textContent = card.ok;
    b.addEventListener('click', function () { card.onOk(); el.remove(); });
    el.appendChild(h); el.appendChild(p); el.appendChild(b);
    document.body.appendChild(el);
  }

  async function ensureNoticeShown(opts) {
    var o = opts || {};
    var storage = o.storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!storage || !needsNotice(storage)) return;
    var t = o.t || (typeof window !== 'undefined' && window.t) || function (k) { return k; };
    (o.mount || domMount)({
      title: t('transcribe.notice.title'),
      body: t('transcribe.notice.body'),
      ok: t('transcribe.notice.ok'),
      onOk: function () { markShown(storage); },
    });
  }

  return { STORAGE_KEY: STORAGE_KEY, needsNotice: needsNotice, markShown: markShown, errorMessageKey: errorMessageKey, ensureNoticeShown: ensureNoticeShown };
});
