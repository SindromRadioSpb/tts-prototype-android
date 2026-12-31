// The study books of «Моя библиотека» as a section: the same shelf in the Reading Room and in the Studio,
// the marks of corrected rows and the bar between parts.
(function (root) {
  'use strict';
  var GROUP = 50, PAGE = 40;
  function el(tag, attrs) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'text') e.textContent = v; else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) [].concat(arguments[i]).forEach(function (c) { if (c) e.append(c); });
    return e;
  }
  var lang = function () { return document.documentElement.lang || 'ru'; };
  var num = function (n) { return Number(n || 0).toLocaleString(lang() === 'he' ? 'he-IL' : lang() === 'en' ? 'en-GB' : 'ru-RU'); };
  var t = function (k, p) { return typeof root.t === 'function' ? root.t('studyBooks.' + k, p) : k; };
  var titleOf = function (b) { return (lang() === 'he' ? b.title || b.titleRu : b.titleRu || b.title) || ''; };
  var pagesOf = function (p) { return p.from == null ? '' : p.to == null || p.to === p.from ? t('page', { n: num(p.from) }) : t('pages', { from: num(p.from), to: num(p.to) }); };
  var dots = function (a) { return a.filter(Boolean).join(' · '); };

  // opts: sha - the book open first; go(sha|null) - the place changed; open(orderId, sha) - a promise.
  function section(opts) {
    var box = el('section', { class: 'study-books', 'aria-live': 'polite' }), sha = opts.sha || null, turn = 0, group = null, limit = PAGE, query = '', sort = 'recent', books = [];
    function go(next) { sha = next; group = null; if (opts.go) opts.go(sha); return show(); }
    async function show() {
      var mine = ++turn;
      box.replaceChildren(el('p', { class: 'study-note', text: t('loading') }));
      var got = sha ? await root.StudyBooks.contents(sha) : await root.StudyBooks.list();
      if (mine !== turn) return;
      if (sha) drawBook(got); else { books = got.books; drawList(got.ok); }
    }
    function drawList(online) {
      var rows = el('div', { class: 'study-list' }), find = el('input', { type: 'search', class: 'study-find', value: query, placeholder: t('find'), 'aria-label': t('find'), oninput: function () { query = find.value; limit = PAGE; fill(); } });
      var order = el('select', { 'aria-label': t('sort'), onchange: function () { sort = order.value; limit = PAGE; fill(); } }, el('option', { value: 'recent', text: t('sortRecent') }), el('option', { value: 'title', text: t('sortTitle') }));
      order.value = sort;
      function fill() {
        var words = query.toLowerCase().split(/\s+/).filter(Boolean);
        var found = books.filter(function (b) { var s = [b.title, b.titleRu, b.author, b.authorRu].join(' ').toLowerCase(); return words.every(function (w) { return s.includes(w); }); });
        if (sort === 'title') found.sort(function (a, b) { return titleOf(a).localeCompare(titleOf(b), lang()); });
        rows.replaceChildren.apply(rows, found.slice(0, limit).map(function (b) {
          var author = lang() === 'he' ? b.author : b.authorRu || b.author;
          return el('button', { type: 'button', class: 'study-row', 'data-book': b.sha, onclick: function () { go(b.sha); } },
            el('span', { class: 'study-row-text' }, el('bdi', { class: 'study-title', text: titleOf(b) }), el('small', { text: dots([author, t('partsReady', { n: num(b.ready) }), b.reading && b.reading.progress > 0 && t('onPart', { n: num(b.reading.number) })]) })),
            b.percent != null && el('span', { class: 'study-tag', text: num(b.percent) + ' %' }));
        }));
        if (found.length > limit) rows.append(el('button', { type: 'button', class: 'study-more', text: t('more', { n: num(found.length - limit) }), onclick: function () { limit += PAGE; fill(); } }));
        if (!found.length) rows.append(el('p', { class: 'study-note', text: t('notFound') }));
      }
      if (!books.length) return box.replaceChildren(el('p', { class: 'study-note', text: t(online ? 'empty' : 'offline') }), el('a', { class: 'study-link', href: '/knowledge.html', text: t('library') }));
      fill();
      box.replaceChildren(el('div', { class: 'study-tools' }, find, order), online ? '' : el('p', { class: 'study-note', text: t('offlineList') }), rows);
    }
    function drawBook(c) {
      var on = c.parts.find(function (p) { return c.reading && p.orderId === c.reading.orderId; }), ready = c.parts.filter(function (p) { return p.status === 'ready'; });
      var next = on && on.progress >= 98 ? ready.find(function (p) { return p.number > on.number; }) || on : on || ready[0], rows = el('div', { class: 'study-list' });
      function open(p, e) {
        var b = e.currentTarget, note = b.querySelector('small') || b, was = note.textContent;
        if (b.disabled) return;
        b.disabled = true; note.textContent = t('opening');
        Promise.resolve(opts.open(p.orderId, sha)).catch(function () { was = t('openFailed'); }).finally(function () { b.disabled = false; note.textContent = was; });
      }
      function row(p) {
        var tag = p.status === 'ready' ? p.progress >= 98 ? t('read') : p.progress ? num(p.progress) + ' %' : '' : t('state.' + p.status), here = !c.ok || p.here;
        return el('button', { type: 'button', class: 'study-row', 'data-part': p.orderId, disabled: p.status !== 'ready', onclick: function (e) { open(p, e); } }, el('span', { class: 'study-n', text: num(p.number) }),
          el('span', { class: 'study-row-text' }, el('bdi', { class: 'study-title', text: p.chapter || t('part', { n: num(p.number) }) }), el('small', { text: dots([pagesOf(p), p.rows && t('rows', { n: num(p.rows) }), p.status === 'ready' && here && t('here')]) })),
          tag && el('span', { class: 'study-tag', text: tag }));
      }
      function fill() {
        if (c.parts.length <= GROUP + 10) return rows.replaceChildren.apply(rows, c.parts.map(row));
        var groups = [];
        for (var i = 0; i < c.parts.length; i += GROUP) groups.push(c.parts.slice(i, i + GROUP));
        if (group === null) group = Math.max(0, groups.findIndex(function (g) { return g.includes(next); }));
        rows.replaceChildren.apply(rows, groups.map(function (g, i) {
          return el('div', {}, el('button', { type: 'button', class: 'study-group', 'aria-expanded': String(i === group), text: t('partsRange', { from: num(g[0].number), to: num(g[g.length - 1].number) }),
            onclick: function () { group = group === i ? -1 : i; fill(); var head = rows.children[i].firstChild; head.scrollIntoView({ block: 'nearest' }); head.focus({ preventScroll: true }); } }), i === group ? g.map(row) : []);
        }));
      }
      fill();
      box.replaceChildren(el('div', { class: 'study-head' }, el('button', { type: 'button', class: 'study-back', text: t('allBooks'), onclick: function () { go(null); } }), el('h3', { dir: 'auto', text: c.title }), el('p', { class: 'study-note', text: dots([c.author, c.percent != null && t('done', { n: num(c.percent) }), !c.ok && t('offlineList')]) })),
        next ? el('button', { type: 'button', class: 'study-go', onclick: function (e) { open(next, e); }, text: t(on && c.reading.row > 0 ? 'goOn' : 'start', { n: num(next.number) }) }) : '', rows,
        c.here === false ? '' : el('a', { class: 'study-link', href: '/knowledge.html#c/' + sha, text: t('manage') }));
    }
    box.ready = show();
    box.back = function () { return sha ? (go(null), true) : false; };
    return box;
  }

  // ---- a row dot corrected, a heading, a note under the page ----
  function layerOf(row) {
    var m = row && row.translation_meta_json;
    if (typeof m === 'string') try { m = JSON.parse(m); } catch (_) { m = null; }
    return m && m.book || null;
  }
  function decorate(mount, rows, sha) {
    mount.querySelectorAll('tr[data-row-idx]').forEach(function (tr) {
      var b = layerOf(rows[Number(tr.dataset.rowIdx)]);
      if (!b || tr.querySelector('.study-mark')) return;
      if (b.kind === 'heading' || b.kind === 'note') tr.classList.add('study-row-' + b.kind);
      if (!b.fixed && !b.was) return;   // read from a picture as it is: nothing was corrected
      var cell = tr.querySelector('.col-action-cell') || tr.lastElementChild;
      cell.append(el('button', { type: 'button', class: 'study-mark', text: '✎', title: t('fixedRow'), 'aria-label': t('fixedRow'),
        onclick: function (e) { e.preventDefault(); e.stopPropagation(); showMark(b, sha); } }));
    });
  }
  function showMark(b, sha) {
    var d = el('dialog', { class: 'study-dialog', 'aria-label': t('fixedRow') }), line = function (name, value) { return value ? el('p', {}, el('b', { text: t(name) }), el('bdi', { text: value })) : ''; };
    var page = b.page ? el('div', { class: 'study-page' }) : '', img = b.page && el('img', { alt: t('page', { n: num(b.page) }), src: '/api/me/library/books/' + sha + '/image/' + (b.page - 1) });
    if (img) { img.addEventListener('error', function () { page.replaceChildren(el('p', { class: 'study-note', text: t(navigator.onLine === false ? 'needNet' : 'noPicture') })); }); page.append(img); }
    d.append(el('div', { class: 'study-dialog-head' }, el('h3', { text: t('fixedRow') }), el('button', { type: 'button', class: 'study-back', text: t('close'), onclick: function () { d.close(); } })),
      line('was', b.was), line('whatFixed', b.fixed), page,
      b.page ? el('a', { class: 'study-link', href: '/knowledge.html#b/' + sha + '/' + (b.page - 1), text: t('openInBook') }) : '');
    d.addEventListener('close', function () { d.remove(); });
    d.addEventListener('click', function (e) { if (e.target === d) d.close(); });
    document.body.append(d); d.showModal();
  }
  root.StudyBooksUI = { section: section, decorate: decorate, layerOf: layerOf };
})(window);
