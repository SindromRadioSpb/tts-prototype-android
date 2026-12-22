// Consent page of the assistant connector (plan 2026-12-10-assistant-connector-probe, Task 3).
// A guest signs in with Google and comes back here; a signed-in person sees what the assistant can and
// cannot do and presses Allow or Deny. The server answers with the URL to send the browser back to.
(function () {
  'use strict';
  var t = function (k, p) { return typeof window.t === 'function' ? window.t(k, p) : k; };
  var $ = function (id) { return document.getElementById(id); };
  var id = new URLSearchParams(location.search).get('i') || '';
  var csrf = '';

  function show(el, on) { if (on) el.removeAttribute('hidden'); else el.setAttribute('hidden', ''); }
  async function getJson(url) {
    try { var r = await fetch(url, { credentials: 'same-origin', cache: 'no-store' }); return r.ok ? await r.json() : null; } catch (_) { return null; }
  }

  async function load() {
    var info = await getJson('/assistant-oauth/request/' + encodeURIComponent(id));
    show($('acStatus'), false);
    if (!info || !info.ok) { show($('acExpired'), true); return; }
    var me = await getJson('/api/auth/me');
    if (!me || !me.ok) {
      $('acSignin').setAttribute('href', '/api/auth/google/start?return=' + encodeURIComponent('/assistant-consent.html?i=' + id) + '&mode=login');
      show($('acSignin'), true);
      // The ChatGPT plugin reviewer has a login and a password instead of Google (only while the server enables it).
      var prov = await getJson('/api/auth/providers');
      if (prov && prov.demo && prov.demo.enabled && $('acReview')) {
        $('acReview').setAttribute('href', '/review-login.html?return=' + encodeURIComponent('/assistant-consent.html?i=' + id));
        show($('acReview'), true);
      }
      return;
    }
    var user = me.user || {};
    var reviewer = user.id === 'u_demo_review';
    var owner = String(user.role || '').toLowerCase() === 'owner';
    var label = reviewer ? 'reviewAccount' : owner ? 'ownerAccount' : 'personalAccount';
    var profile = $('acAccount');
    if (profile) {
      profile.textContent = t('assistantConsent.' + label);
      if (!reviewer && user.displayName) {
        var name = document.createElement('bdi');
        name.textContent = user.displayName;
        profile.append(' — ', name);
      }
    }
    csrf = me.csrf || '';
    var who = { client: info.client_name || info.redirect_host, host: info.redirect_host };
    // The editor connector (scope "editor") is the owner's only: anyone else sees why and can only deny in the assistant.
    if (info.scope === 'editor') {
      if (!me.user || String(me.user.role || '').toLowerCase() !== 'owner') { show($('acOwnerOnly'), true); return; }
      $('acClient').textContent = t('assistantConsent.editorClient', who);
      $('acCan').textContent = t('assistantConsent.editorCan');
      $('acCannot').textContent = t('assistantConsent.editorCannot');
    } else {
      $('acClient').textContent = t('assistantConsent.client', who);
    }
    show($('acAllowBox'), true);
  }

  async function decide(decision) {
    var r = await fetch('/assistant-oauth/request/' + encodeURIComponent(id) + '/' + decision, {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'X-LP-CSRF': csrf }, body: '{}' });
    var body = null; try { body = await r.json(); } catch (_) {}
    if (body && body.redirect) { location.replace(body.redirect); return; }
    show($('acAllowBox'), false); show($('acExpired'), true);
  }

  var ready = load();
  var allow = $('acAllow'), deny = $('acDeny');
  if (allow) allow.addEventListener('click', function () { allow.disabled = true; decide('approve'); });
  if (deny) deny.addEventListener('click', function () { deny.disabled = true; decide('deny'); });
  window.AssistantConsent = { ready: ready, decide: decide };
})();
