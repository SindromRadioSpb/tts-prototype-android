// dot corpora — the owner's «Управление» (docs/superpowers/specs/2026-12-02-dot-corpora-design.md §8.1, K2).
// Only the owner sees it (Room home). Lists every dot corpus with its state (hidden/deleted marked), and per corpus:
// hide/return, delete/restore the corpus, and a materials panel with checkboxes: hide, return, delete, and the
// «Удалённые» bin (restore; erased for good 30 days after deletion). Two-step confirm in the page, no browser dialogs.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.DotCorporaOwner = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';
  const PURGE_DAYS = 30;
  const BASE = '/api/corpora/dot/owner/corpora';

  function mount(host, deps) {
    const d = deps || {};
    const tt = d.tt || ((k, f) => f);
    const num = d.number || (n => String(n));
    const call = d.call || (async (method, url, body) => {
      const r = await window.CloudSync.jfetch(method, url, body);
      if (!r.json || r.json.ok === false || r.status >= 400) throw Object.assign(new Error((r.json && r.json.error) || 'HTTP_' + r.status), { code: (r.json && r.json.error) || 'HTTP_' + r.status });
      return r.json;
    });
    const doc = host.ownerDocument;
    const el = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
    const btn = (text, cls, onClick) => { const b = el('button', 'group-action ' + (cls || 'quiet'), text); b.type = 'button'; b.addEventListener('click', onClick); return b; };
    // Two-step confirm: the first click asks, the second within 6 s does it.
    const confirmBtn = (text, ask, onConfirm) => {
      let armed = null;
      const b = btn(text, 'quiet dco-danger', async () => {
        if (!armed) { const keep = b.textContent; b.textContent = ask(); b.classList.add('is-armed'); armed = setTimeout(() => { armed = null; b.textContent = keep; b.classList.remove('is-armed'); }, 6000); return; }
        clearTimeout(armed); armed = null; b.disabled = true; try { await onConfirm(); } finally { b.disabled = false; }
      });
      return b;
    };
    const section = el('section', 'dco');
    section.setAttribute('aria-label', tt('room.dotOwner.title', 'Корпуса dot · управление'));
    const head = el('div', 'learning-home-section-head');
    head.appendChild(el('h2', 'learning-home-section-title', tt('room.dotOwner.title', 'Корпуса dot · управление')));
    section.appendChild(head);
    const status = el('p', 'dco-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const list = el('div', 'dco-list');
    section.append(status, list);
    host.appendChild(section);
    const say = t => { status.textContent = t || ''; };
    const fail = e => say(tt('room.dotOwner.failed', 'Не получилось') + ': ' + (e && e.code || e && e.message || ''));
    const badge = s => s === 'hidden' ? tt('room.dotOwner.hidden', 'Скрыт') : s === 'deleted' ? tt('room.dotOwner.deleted', 'Удалён') : '';
    const until = at => { const t = Date.parse(at || ''); return Number.isFinite(t) ? new Date(t + PURGE_DAYS * 86400000).toLocaleDateString() : ''; };

    async function refresh() {
      let r;
      try { r = await call('GET', BASE); } catch (e) { fail(e); return; }
      list.replaceChildren();
      if (!r.corpora.length) { list.appendChild(el('p', 'dco-empty', tt('room.dotOwner.empty', 'dot ещё не создал ни одного корпуса.'))); return; }
      for (const c of r.corpora) list.appendChild(corpusRow(c));
    }
    function corpusRow(c) {
      const row = el('div', 'dco-corpus is-' + c.status);
      const top = el('div', 'dco-corpus-top');
      const title = el('strong', 'dco-corpus-title', c.title); title.dir = 'auto';
      top.appendChild(title);
      if (badge(c.status)) top.appendChild(el('span', 'dco-badge', badge(c.status)));
      top.appendChild(el('span', 'dco-meta', [c.category, num(c.material_count) + ' ' + tt('room.hub.textsN', 'текст(ов)')].filter(Boolean).join(' · ')));
      row.appendChild(top);
      if (c.status === 'deleted') row.appendChild(el('p', 'dco-note', tt('room.dotOwner.erasedOn', 'Удалится навсегда') + ' ' + until(c.deleted_at)));
      const actions = el('div', 'dco-actions');
      const act = async (fn, done) => { try { await fn(); say(done); await refresh(); if (d.onChange) d.onChange(); } catch (e) { fail(e); } };
      if (c.status === 'deleted') {
        actions.appendChild(btn(tt('room.dotOwner.restoreCorpus', 'Восстановить корпус'), 'primary', () => act(() => call('POST', BASE + '/' + c.corpus_id + '/restore', {}), tt('room.dotOwner.restored', 'Восстановлен (скрыт — верните на сайт, когда нужно)'))));
      } else {
        const next = c.status === 'hidden' ? 'live' : 'hidden';
        actions.appendChild(btn(next === 'live' ? tt('room.dotOwner.show', 'Вернуть на сайт') : tt('room.dotOwner.hide', 'Скрыть'), 'quiet',
          () => act(() => call('PATCH', BASE + '/' + c.corpus_id, { status: next }), next === 'live' ? tt('room.dotOwner.shown', 'Корпус снова на сайте') : tt('room.dotOwner.hiddenDone', 'Корпус скрыт'))));
        actions.appendChild(btn(tt('room.dotOwner.materials', 'Материалы'), 'quiet', () => toggleMaterials(row, c)));
        actions.appendChild(confirmBtn(tt('room.dotOwner.deleteCorpus', 'Удалить корпус'),
          () => tt('room.dotOwner.confirmCorpus', 'Удалить корпус и') + ' ' + num(c.material_count) + ' ' + tt('room.dotOwner.confirmTail', 'материал(ов)? Ещё раз'),
          () => act(() => call('POST', BASE + '/' + c.corpus_id + '/delete', {}), tt('room.dotOwner.deletedDone', 'Корпус удалён; 30 дней его можно восстановить'))));
      }
      row.appendChild(actions);
      return row;
    }
    function toggleMaterials(row, c) {
      const open = row.querySelector('.dco-materials');
      if (open) { open.remove(); return; }
      const panel = el('div', 'dco-materials');
      row.appendChild(panel);
      paintMaterials(panel, c, 'active', 0);
    }
    async function paintMaterials(panel, c, view, offset) {
      panel.replaceChildren();
      const tabs = el('div', 'dco-tabs');
      for (const [v, label] of [['active', tt('room.dotOwner.tabActive', 'На сайте и скрытые')], ['deleted', tt('room.dotOwner.tabBin', 'Удалённые')]]) {
        const b = btn(label, v === view ? 'primary' : 'quiet', () => paintMaterials(panel, c, v, 0)); b.setAttribute('aria-pressed', String(v === view)); tabs.appendChild(b);
      }
      panel.appendChild(tabs);
      let r;
      try { r = await call('GET', BASE + '/' + c.corpus_id + '/materials?limit=100&offset=' + offset + (view === 'deleted' ? '&status=deleted' : '')); }
      catch (e) { fail(e); return; }
      const items = view === 'deleted' ? r.materials : r.materials.filter(m => m.status === 'live' || m.status === 'hidden');
      const chosen = new Set();
      const bar = el('div', 'dco-bar');
      const count = el('span', 'dco-count');
      const paintCount = () => { count.textContent = tt('room.dotOwner.selected', 'Выбрано') + ': ' + num(chosen.size); };
      const run = async (action, done) => {
        if (!chosen.size) { say(tt('room.dotOwner.pickFirst', 'Сначала отметьте материалы')); return; }
        try {
          const res = await call('POST', BASE + '/' + c.corpus_id + '/materials/' + action, { material_ids: [...chosen] });
          say(done + ': ' + num(res.changed.length) + (res.skipped.length ? ' · ' + tt('room.dotOwner.skipped', 'пропущено') + ' ' + num(res.skipped.length) : ''));
          await paintMaterials(panel, c, view, offset); if (d.onChange) d.onChange();
        } catch (e) { fail(e); }
      };
      const all = el('label', 'dco-all'); const allBox = el('input'); allBox.type = 'checkbox';
      all.append(allBox, doc.createTextNode(' ' + tt('room.dotOwner.all', 'Все на странице')));
      bar.append(all, count);
      if (view === 'deleted') bar.appendChild(btn(tt('room.dotOwner.restore', 'Восстановить'), 'primary', () => run('restore', tt('room.dotOwner.restoredN', 'Восстановлено'))));
      else {
        bar.appendChild(btn(tt('room.dotOwner.hide', 'Скрыть'), 'quiet', () => run('hide', tt('room.dotOwner.hiddenN', 'Скрыто'))));
        bar.appendChild(btn(tt('room.dotOwner.show', 'Вернуть на сайт'), 'quiet', () => run('unhide', tt('room.dotOwner.shownN', 'Возвращено'))));
        bar.appendChild(confirmBtn(tt('room.dotOwner.delete', 'Удалить'), () => tt('room.dotOwner.confirmDelete', 'Удалить') + ' ' + num(chosen.size) + '? ' + tt('room.dotOwner.again', 'Ещё раз'), () => run('delete', tt('room.dotOwner.deletedN', 'Удалено (30 дней в «Удалённых»)'))));
      }
      panel.appendChild(bar);
      const ul = el('ul', 'dco-items');
      const boxes = [];
      for (const m of items) {
        const li = el('li', 'dco-item is-' + m.status);
        const lab = el('label'); const box = el('input'); box.type = 'checkbox';
        box.addEventListener('change', () => { box.checked ? chosen.add(m.material_id) : chosen.delete(m.material_id); paintCount(); });
        boxes.push([box, m.material_id]);
        const t = el('span', 'dco-item-title', m.title); t.dir = 'auto';
        lab.append(box, t); li.appendChild(lab);
        const meta = [m.status === 'hidden' ? tt('room.dotOwner.hidden', 'Скрыт') : '', m.generated ? tt('room.dotCorpus.generated', 'Текст создан ИИ') : '',
          m.taxonomy_path && m.taxonomy_path.join(' › '), view === 'deleted' ? tt('room.dotOwner.erasedOn', 'Удалится навсегда') + ' ' + until(m.deleted_at) : ''].filter(Boolean).join(' · ');
        if (meta) li.appendChild(el('span', 'dco-item-meta', meta));
        if (m.source && /^https?:\/\//i.test(m.source.url || '')) { const a = el('a', 'dco-item-src', tt('room.dotCorpus.source', 'Источник')); a.href = m.source.url; a.target = '_blank'; a.rel = 'noopener'; li.appendChild(a); }
        ul.appendChild(li);
      }
      allBox.addEventListener('change', () => { for (const [b, id] of boxes) { b.checked = allBox.checked; allBox.checked ? chosen.add(id) : chosen.delete(id); } paintCount(); });
      paintCount();
      if (!items.length) panel.appendChild(el('p', 'dco-empty', view === 'deleted' ? tt('room.dotOwner.binEmpty', 'Удалённых нет') : tt('room.dotOwner.noMaterials', 'Материалов нет')));
      else panel.appendChild(ul);
      const pager = el('div', 'dco-pager');
      if (offset > 0) pager.appendChild(btn('‹ ' + tt('room.dotOwner.prev', 'Назад'), 'quiet', () => paintMaterials(panel, c, view, Math.max(0, offset - 100))));
      if (r.materials.length === 100) pager.appendChild(btn(tt('room.dotOwner.next', 'Дальше') + ' ›', 'quiet', () => paintMaterials(panel, c, view, offset + 100)));
      if (pager.childNodes.length) panel.appendChild(pager);
    }
    refresh();
    return { refresh, element: section };
  }
  return { mount };
});
