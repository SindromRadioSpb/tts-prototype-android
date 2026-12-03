'use strict';
const yaelReturn = new URLSearchParams(location.search).get('return');
if (yaelReturn && /^[A-Za-z0-9_-]{12,90}$/.test(yaelReturn)) {
  const link = document.getElementById('yael-return');
  link.href = '/yael/attempt/' + encodeURIComponent(yaelReturn);
  link.hidden = false;
}
