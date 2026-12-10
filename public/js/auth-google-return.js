// Return page of "Sign in with Google" (auth/googleSignInRoutes.js). Google puts the id_token in the
// URL fragment; take it out of the address at once, post it same-origin, then go back to where the
// person started with ?signin=ok or ?signin_error=CODE (the query goes before the #fragment).
(function () {
  'use strict';
  var h = new URLSearchParams(location.hash.slice(1));
  try { history.replaceState(null, '', location.pathname); } catch (_) {}
  var token = h.get('id_token'), state = h.get('state'), error = h.get('error');
  function go(ret, query) {
    var at = ret.indexOf('#'), p = at < 0 ? ret : ret.slice(0, at), f = at < 0 ? '' : ret.slice(at);
    location.replace(p + (p.indexOf('?') < 0 ? '?' : '&') + query + f);
  }
  var fallback = '/library.html#cloud';
  if (!token || !state) { go(fallback, 'signin_error=' + (error ? 'GOOGLE_CANCELLED' : 'GOOGLE_NO_TOKEN')); return; }
  fetch('/api/auth/google/finish', {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id_token: token, state: state }),
  }).then(function (r) { return r.json(); }).then(function (j) {
    var ret = (j && typeof j.return === 'string' && j.return.charAt(0) === '/' && j.return.charAt(1) !== '/') ? j.return : fallback;
    go(ret, j && j.ok ? 'signin=ok' : 'signin_error=' + encodeURIComponent((j && j.error) || 'GOOGLE_SIGNIN_FAILED'));
  }).catch(function () { go(fallback, 'signin_error=GOOGLE_SIGNIN_FAILED'); });
})();
