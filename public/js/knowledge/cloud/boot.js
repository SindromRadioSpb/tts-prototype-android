// Language and theme before the first paint: this page allows no inline scripts.
(function () {
  var lang = 'ru', theme = '';
  try { lang = localStorage.getItem('app.locale') || lang; theme = localStorage.getItem('appTheme_v1') || ''; } catch (_) {}
  if (['ru', 'en', 'he'].indexOf(lang) < 0) lang = 'ru';
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
  if (theme === 'dark' || theme === 'light') document.body.classList.add('theme-' + theme);
})();
