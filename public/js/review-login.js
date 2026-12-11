// Sign-in page for the ChatGPT plugin reviewer (spec 2026-12-11-openai-catalog-prep §1). Login and password,
// no codes; the server enables it only while its environment holds the credentials. ru/en by browser language.
(function () {
  'use strict';
  var en = !/^ru|^he|^uk|^be/i.test(String((navigator && navigator.language) || 'ru'));
  var T = en ? {
    title: 'Reviewer sign-in', intro: 'For ChatGPT plugin directory reviewers only. Everyone else signs in with Google.',
    login: 'Login', password: 'Password', submit: 'Sign in',
    BAD_CREDENTIALS: 'Wrong login or password.', DEMO_DISABLED: 'Reviewer sign-in is not available right now.',
    TOO_MANY_AUTH_FAILURES: 'Too many attempts. Try again in 15 minutes.', other: 'Sign-in failed. Try again.'
  } : {
    title: 'Вход для проверки', intro: 'Только для проверяющих каталога плагинов ChatGPT. Обычный вход — через Google.',
    login: 'Логин', password: 'Пароль', submit: 'Войти',
    BAD_CREDENTIALS: 'Неверный логин или пароль.', DEMO_DISABLED: 'Вход для проверки сейчас выключен.',
    TOO_MANY_AUTH_FAILURES: 'Слишком много попыток. Попробуйте через 15 минут.', other: 'Не удалось войти. Попробуйте ещё раз.'
  };
  var $ = function (id) { return document.getElementById(id); };
  var set = function (id, text) { var e = $(id); if (e) e.textContent = text; };
  set('rlTitle', T.title); set('rlIntro', T.intro); set('rlLoginLabel', T.login); set('rlPasswordLabel', T.password); set('rlSubmit', T.submit);
  if (en) { document.documentElement.setAttribute('lang', 'en'); document.title = 'LinguistPro — ' + T.title; }
  var back = new URLSearchParams(location.search).get('return') || '';

  async function submit() {
    var err = $('rlError'), btn = $('rlSubmit');
    err.hidden = true; btn.disabled = true;
    try {
      var r = await fetch('/api/auth/demo-login', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ login: $('rlLogin').value, password: $('rlPassword').value, return: back }) });
      var body = null; try { body = await r.json(); } catch (_) {}
      if (r.status === 200 && body && body.ok) { location.replace(body.return || '/library.html#cloud'); return; }
      err.textContent = T[(body && body.error) || ''] || T.other;
    } catch (_) { err.textContent = T.other; }
    err.hidden = false; btn.disabled = false;
  }
  var form = $('rlForm');
  if (form) form.addEventListener('submit', function (e) { e.preventDefault(); submit(); });
  window.ReviewLogin = { submit: submit };
})();
