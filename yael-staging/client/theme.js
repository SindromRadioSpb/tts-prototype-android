'use strict';
// YAEL look: the app's own settings, not a separate theme. Light/dark/auto is localStorage.appTheme_v1, shared
// with Studio and the Reading Room; «Гуашь» is on unless lp_look_v1 = "classic" (app-nav.js). Runs in <head>
// before paint, so the page never flashes the wrong theme. Pages: the trainer and the lessons.
(() => {
  const root = document.documentElement, KEY = 'appTheme_v1', ORDER = ['auto', 'light', 'dark'];
  const ICON = { auto: '🌗', light: '☀️', dark: '🌙' }, NAME = { auto: 'как в системе', light: 'светлая', dark: 'тёмная' };
  const read = () => { try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'auto'; } catch { return 'auto'; } };
  let mode = read();
  try { if (localStorage.getItem('lp_look_v1') !== 'classic') root.setAttribute('data-look', 'gouache'); } catch { root.setAttribute('data-look', 'gouache'); }
  const dark = () => mode === 'dark' || (mode === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  function apply() {
    root.classList.toggle('theme-light', mode === 'light');
    root.classList.toggle('theme-dark', mode === 'dark');
    root.classList.toggle('is-dark', dark());
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark() ? '#0f1715' : '#125849');
    const b = document.getElementById('theme-btn');
    if (b) { b.textContent = ICON[mode]; b.title = 'Тема: ' + NAME[mode]; b.setAttribute('aria-label', 'Тема оформления: ' + NAME[mode] + '. Нажмите, чтобы сменить'); }
  }
  window.YaelTheme = {
    mode: () => mode,
    cycle() {
      mode = ORDER[(ORDER.indexOf(mode) + 1) % ORDER.length];
      try { if (mode === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, mode); } catch { /* private mode: this page only */ }
      apply();
    },
  };
  apply();
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', apply);
  // Another tab (the Room, Studio) changed the theme: follow it.
  addEventListener('storage', e => { if (e.key === KEY || e.key === null) { mode = read(); apply(); } });
  document.addEventListener('DOMContentLoaded', () => {
    const b = document.getElementById('theme-btn');
    if (b) { b.hidden = false; b.addEventListener('click', () => window.YaelTheme.cycle()); }
    apply();
  });
})();
