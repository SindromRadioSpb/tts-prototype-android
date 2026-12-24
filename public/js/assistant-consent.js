// Consent page of the assistant connector (plan 2026-12-10-assistant-connector-probe, Task 3).
// A guest signs in with Google and comes back here; a signed-in person sees what the assistant can and
// cannot do and presses Allow or Deny. The server answers with the URL to send the browser back to.
(function () {
  'use strict';
  var t = function (k, p) { return typeof window.t === 'function' ? window.t(k, p) : k; };
  var $ = function (id) { return document.getElementById(id); };
  var id = new URLSearchParams(location.search).get('i') || '';
  var csrf = '', study = null;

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
      await studyBlock(!!info.known);
    }
    show($('acAllowBox'), true);
  }

  // Study data is offered on the same screen (owner, 2026-12-25). A well-known assistant starts with everything chosen;
  // an address we do not know starts with nothing, so that a lookalike cannot collect the data in one press.
  async function studyBlock(known) {
    var box = $('acStudy');
    if (!box || !window.StudyItems) return;
    var state = await getJson('/api/me/assistant/study-access');
    if (!state || !state.ok) return;
    var say = { will: ['Для занятий увидит', 'For your lessons it will see', 'לצורך הלימוד הוא יראה'],
      none: ['Данные об учёбе не откроются. Их можно выбрать здесь или позже на странице ассистента.', 'No study data will be shared. You can choose it here or later on the assistant page.', 'נתוני הלימוד לא ייחשפו. אפשר לבחור אותם כאן או אחר כך בעמוד העוזר.'],
      until: ['Доступ действует, пока вы его не отзовёте.', 'Access lasts until you revoke it.', 'הגישה בתוקף עד שתבטלו אותה.'] };
    var lang = window.appGetLocale ? window.appGetLocale() : document.documentElement.lang;
    var at = Math.max(0, ['ru', 'en', 'he'].indexOf(lang));
    var title = document.createElement('h2'), note = document.createElement('p');
    note.className = 'ac-muted';
    title.textContent = say.will[at];
    study = window.StudyItems.chooser({ cloud: state.cloud, start: function () { return known; }, changed: function (on) {
      title.hidden = !on.length;
      note.textContent = (on.length ? say.until : say.none)[at];
    } });
    study.refresh();
    study.choose.open = !known;
    box.replaceChildren(title, study.seen, note, study.choose);
    show(box, true);
  }

  async function decide(decision) {
    var data = decision === 'approve' && study ? { study: study.values() } : {};
    var r = await fetch('/assistant-oauth/request/' + encodeURIComponent(id) + '/' + decision, {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'X-LP-CSRF': csrf }, body: JSON.stringify(data) });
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
