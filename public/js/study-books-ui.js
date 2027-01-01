// The study books of «Моя библиотека» as a section: the same shelf in the Reading Room and in the Studio,
// the marks of corrected rows and the bar between parts.
(function (root) {
  'use strict';
  var GROUP = 50, PAGE = 40, STAR = '★', FEW = 5;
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
  var authorOf = function (b) { return (lang() === 'he' ? b.author : b.authorRu || b.author) || ''; };
  var pagesOf = function (p) { return p.from == null ? '' : p.to == null || p.to === p.from ? t('page', { n: num(p.from) }) : t('pages', { from: num(p.from), to: num(p.to) }); };
  var dots = function (a) { return a.filter(Boolean).join(' · '); };

  // Which books are shown, and in what order. Without an order they stay as the server gave them: the last ones first.
  function pick(books, about) {
    about = about || {};
    var words = String(about.query || '').toLowerCase().split(/\s+/).filter(Boolean), tags = about.tags || [], by = function (a, b) { return titleOf(a).localeCompare(titleOf(b), lang()); };
    var fits = { opened: function (b) { return !!b.opened; }, whole: function (b) { return b.status === 'done' && b.percent === 100; }, making: function (b) { return b.status === 'active'; } }[about.state];
    var order = { title: by, opened: function (a, b) { return String(b.opened || '').localeCompare(String(a.opened || '')); }, ready: function (a, b) { return (b.percent == null ? -1 : b.percent) - (a.percent == null ? -1 : a.percent); },
      author: function (a, b) { var x = authorOf(a), y = authorOf(b); return !x - !y || x.localeCompare(y, lang()) || by(a, b); } }[about.sort];
    var found = books.filter(function (b) {
      var s = [b.title, b.titleRu, b.author, b.authorRu].join(' ').toLowerCase();
      return words.every(function (w) { return s.includes(w); }) && tags.every(function (x) { return x === STAR ? b.star : (b.tags || []).includes(x); }) && (!fits || fits(b));
    });
    return order ? found.sort(order) : found;
  }
  // ★ and tags. Without a network nothing changes here, and the place beside the button says so.
  var why = function (e) { return t(!e.status ? 'marksNeedNet' : { TAG_INVALID: 'tagBad', TAGS_FULL: 'tagsFull' }[e.message] || 'marksFailed'); };
  function starOf(b, say) {
    var key = el('button', { type: 'button', class: 'study-star', onclick: function () {
      if (key.disabled) return;
      key.disabled = true; b.star = !b.star; draw();
      root.StudyBooks.setTag(b.sha, STAR, b.star).then(function () { say(''); }, function (e) { b.star = !b.star; say(why(e)); }).finally(function () { key.disabled = false; draw(); });
    } });
    function draw() { key.textContent = b.star ? '★' : '☆'; key.setAttribute('aria-pressed', String(!!b.star)); key.setAttribute('aria-label', t(b.star ? 'starOff' : 'starOn')); key.title = t(b.star ? 'starOff' : 'starOn'); }
    draw();
    return key;
  }
  function tagsDialog(b, changed) {
    var all = [], list = el('div', { class: 'study-chips' }), note = el('p', { class: 'study-note', role: 'status' }), input = el('input', { type: 'text', class: 'study-find', dir: 'auto', maxlength: 60, autocomplete: 'off', placeholder: t('tagNew'), 'aria-label': t('tagNew') });
    var form = el('form', { class: 'study-tag-new', onsubmit: function (e) { e.preventDefault(); if (input.value.trim()) put(input.value, true); } }, input, el('button', { type: 'submit', class: 'study-chip', text: t('tagAdd') }));
    function put(label, on) {
      note.textContent = '';
      return root.StudyBooks.setTag(b.sha, label, on).then(function (books) { var x = books.find(function (y) { return y.sha === b.sha; }); if (x) b.tags = x.tags; if (on) input.value = ''; draw(); changed(); }, function (e) { note.textContent = why(e); });
    }
    function draw() { list.replaceChildren.apply(list, Array.from(new Set((b.tags || []).concat(all))).map(function (x) { var on = (b.tags || []).includes(x); return el('button', { type: 'button', class: 'study-chip', 'aria-pressed': String(on), onclick: function () { put(x, !on); } }, el('bdi', { text: '#' + x })); })); }
    dialog('tags', [form, list, note]); draw();
    root.StudyBooks.allTags().then(function (x) { all = x; draw(); }, function (e) { note.textContent = why(e); });
  }
  function dialog(name, inside) {
    var d = el('dialog', { class: 'study-dialog', 'aria-label': t(name) }, el('div', { class: 'study-dialog-head' }, el('h3', { text: t(name) }), el('button', { type: 'button', class: 'study-back', text: t('close'), onclick: function () { d.close(); } })), inside);
    d.addEventListener('close', function () { d.remove(); });
    d.addEventListener('click', function (e) { if (e.target === d) d.close(); });
    document.body.append(d); d.showModal();
    return d;
  }

  // opts: sha - the book open first; go(sha|null) - the place changed; open(orderId, sha) - a promise.
  var tagsOf = function (b) { return b.tags && b.tags.length ? el('span', { class: 'study-tags', dir: 'auto' }, b.tags.slice(0, 4).map(function (x) { return el('bdi', { text: '#' + x }); }), b.tags.length > 4 ? '+' + num(b.tags.length - 4) : '') : ''; };
  function section(opts) {
    var box = el('section', { class: 'study-books', 'aria-live': 'polite' }), sha = opts.sha || null, turn = 0, group = null, limit = PAGE, query = '', sort = 'recent', tags = [], state = null, wide = false, books = [];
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
      var order = el('select', { 'aria-label': t('sort'), onchange: function () { sort = order.value; limit = PAGE; fill(); } }, [['recent', 'sortRecent'], ['opened', 'sortOpened'], ['title', 'sortTitle'], ['author', 'sortAuthor'], ['ready', 'sortReady']].map(function (x) { return el('option', { value: x[0], text: t(x[1]) }); }));
      order.value = sort;
      var chips = el('div', { class: 'study-chips' }), more = el('button', { type: 'button', class: 'study-chip', onclick: function () { wide = !wide; drawChips(); } }), few = books.length < FEW;
      var chip = function (label, on, press) { return el('button', { type: 'button', class: 'study-chip', 'aria-pressed': String(on), onclick: function () { press(); limit = PAGE; drawChips(); fill(); } }, el('bdi', { text: label })); };
      var byTag = function (x, label) { return chip(label, tags.includes(x), function () { tags = tags.includes(x) ? tags.filter(function (y) { return y !== x; }) : tags.concat(x); }); };
      // The tags that stand at these books, the frequent ones first. A chosen one stays in sight even when no book has it any more.
      function labels() {
        var n = new Map(tags.filter(function (x) { return x !== STAR; }).map(function (x) { return [x, 0]; }));
        books.forEach(function (b) { (b.tags || []).forEach(function (x) { n.set(x, (n.get(x) || 0) + 1); }); });
        return Array.from(n).sort(function (a, b) { return b[1] - a[1]; }).map(function (x) { return x[0]; });
      }
      function drawChips() {
        var chosen = tags.filter(function (x) { return x !== STAR; }).length + (state ? 1 : 0);
        more.textContent = t('pick') + (chosen ? ' · ' + num(chosen) : ''); more.setAttribute('aria-expanded', String(wide));
        chips.replaceChildren.apply(chips, [byTag(STAR, '★ ' + t('starred'))].concat(few ? [] : more, few || !wide ? [] : [['opened', 'onlyOpened'], ['whole', 'onlyWhole'], ['making', 'onlyMaking']].map(function (x) { return chip(t(x[1]), state === x[0], function () { state = state === x[0] ? null : x[0]; }); })
          .concat(labels().map(function (x) { return byTag(x, '#' + x); }))));
      }
      function fill() {
        var found = pick(books, { query: query, tags: tags, state: state, sort: sort });
        rows.replaceChildren.apply(rows, found.slice(0, limit).map(function (b) {
          var about = dots([authorOf(b), t('partsReady', { n: num(b.ready) }), b.reading && b.reading.progress > 0 && t('onPart', { n: num(b.reading.number) })]), small = el('small', { text: about });
          return el('div', { class: 'study-line' }, el('button', { type: 'button', class: 'study-row', 'data-book': b.sha, onclick: function () { go(b.sha); } },
            el('span', { class: 'study-row-text' }, el('bdi', { class: 'study-title', text: titleOf(b) }), small, tagsOf(b)),
            b.percent != null && el('span', { class: 'study-tag', text: num(b.percent) + ' %' })), starOf(b, function (said) { small.textContent = said || about; }));
        }));
        if (found.length > limit) rows.append(el('button', { type: 'button', class: 'study-more', text: t('more', { n: num(found.length - limit) }), onclick: function () { limit += PAGE; fill(); } }));
        if (!found.length) rows.append(el('p', { class: 'study-note', text: t('notFound') }), tags.length || state ? el('button', { type: 'button', class: 'study-back', text: t('pickNone'), onclick: function () { tags = []; state = null; limit = PAGE; drawChips(); fill(); } }) : '');
      }
      if (!books.length) return box.replaceChildren(el('p', { class: 'study-note', text: t(online ? 'empty' : 'offline') }), el('a', { class: 'study-link', href: '/knowledge.html', text: t('library') }));
      drawChips(); fill();
      box.replaceChildren(el('div', { class: 'study-tools' }, find, few ? '' : order), chips, online ? '' : el('p', { class: 'study-note', text: t('offlineList') }), rows);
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
          el('span', { class: 'study-row-text' }, el('bdi', { class: 'study-title', text: p.chapter || t('part', { n: num(p.number) }) }), el('small', { text: dots([pagesOf(p), p.rows && t('rows', { n: num(p.rows) }), p.status === 'ready' && here && t('here'), p.fix && p.fix.status !== 'done' && fixText(p.fix)]) })),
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
      // ★ and tags of the open book: the same as in the list and in the library.
      var marks = el('div', { class: 'study-marks' }), mine = { sha: sha, star: c.star, tags: c.tags || [] };
      function drawMarks() {
        marks.replaceChildren(starOf(mine, function (x) { note.textContent = x; }), el('button', { type: 'button', class: 'study-back', text: t('tags'), onclick: function () { tagsDialog(mine, drawMarks); } }), tagsOf(mine), note);
      }
      var note = el('span', { class: 'study-note', role: 'status' });
      if (c.parts.length || c.status !== 'none') drawMarks();
      fill();
      box.replaceChildren(el('div', { class: 'study-head' }, el('button', { type: 'button', class: 'study-back', text: t('allBooks'), onclick: function () { go(null); } }), el('h3', { dir: 'auto', text: c.title }), el('p', { class: 'study-note', text: dots([c.author, c.percent != null && t('done', { n: num(c.percent) }), !c.ok && t('offlineList')]) }), marks),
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
  // fix(row): «Исправить урок» from a corrected row.
  function decorate(mount, rows, sha, fix) {
    mount.querySelectorAll('tr[data-row-idx]').forEach(function (tr) {
      var b = layerOf(rows[Number(tr.dataset.rowIdx)]);
      if (!b || tr.querySelector('.study-mark')) return;
      if (b.kind === 'heading' || b.kind === 'note') tr.classList.add('study-row-' + b.kind);
      if (!b.fixed && !b.was) return;   // read from a picture as it is: nothing was corrected
      var cell = tr.querySelector('.col-action-cell') || tr.lastElementChild;
      cell.append(el('button', { type: 'button', class: 'study-mark', text: '✎', title: t('fixedRow'), 'aria-label': t('fixedRow'),
        onclick: function (e) { e.preventDefault(); e.stopPropagation(); showMark(b, sha, fix && function () { fix(Number(tr.dataset.rowIdx)); }); } }));
    });
  }
  function showMark(b, sha, fix) {
    var line = function (name, value) { return value ? el('p', {}, el('b', { text: t(name) }), el('bdi', { text: value })) : ''; };
    var page = b.page ? el('div', { class: 'study-page' }) : '', img = b.page && el('img', { alt: t('page', { n: num(b.page) }), src: '/api/me/library/books/' + sha + '/image/' + (b.page - 1) });
    if (img) { img.addEventListener('error', function () { page.replaceChildren(el('p', { class: 'study-note', text: t(navigator.onLine === false ? 'needNet' : 'noPicture') })); }); page.append(img); }
    var d = dialog('fixedRow', [line('was', b.was), line('whatFixed', b.fixed), page,
      b.page ? el('a', { class: 'study-link', href: '/knowledge.html#b/' + sha + '/' + (b.page - 1), text: t('openInBook') }) : '',
      fix ? el('button', { type: 'button', class: 'study-back', text: t('fix'), onclick: function () { d.close(); fix(); } }) : '']);
  }

  // ---- «Исправить урок» ----
  // What stands at a finished part: nothing was asked, it waits, dot is at it, it did not work out, it is corrected.
  function fixText(fix) {
    if (!fix) return '';
    if (fix.status !== 'done') return t({ queued: 'fixWaits', taken: 'fixGoes' }[fix.status] || 'fixFailed');
    return fix.undone ? t('fixUndone') : fix.changed ? t('fixDone', { n: num(fix.changed) }) : t('fixNothing');
  }
  // part: { orderId, fix }; about: { row, text } - the row the person is at; changed(fix, edition) - after every answer of the server.
  function fixDialog(part, about, changed) {
    var S = root.StudyBooks, note = el('p', { class: 'study-note', role: 'status' }), box = el('div', { class: 'study-fix' }), d = dialog('fix', [box, note]);
    var why = function (e) { return t(!e.status ? 'fixNeedNet' : { ORDER_TAKEN: 'fixTaken', LESSON_CHANGED: 'fixReload', ORDER_STATE: 'fixReload', BOOK_NOT_LISTED: 'fixNoBook', BOOK_NOT_FOUND: 'fixNoBook', LESSON_NOT_FOUND: 'fixNoBook' }[e.message] || 'marksFailed'); };
    function act(work, close) {
      note.textContent = ''; box.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
      work().then(function (r) { var was = part.tag; part.fix = r.fix; part.tag = r.tag; changed(r.fix, was !== r.tag); if (close) d.close(); else draw(); },
        function (e) { note.textContent = why(e); box.querySelectorAll('button').forEach(function (b) { b.disabled = false; }); });
    }
    function form(wish) {
      var text = el('textarea', { class: 'study-find', rows: 3, maxlength: 500, dir: 'auto', placeholder: t('fixWish'), 'aria-label': t('fixWish') }), at = about && el('input', { type: 'checkbox' });
      text.value = wish || ''; if (at) at.checked = !!about.chosen;
      return el('form', { class: 'study-fix-form', onsubmit: function (e) { e.preventDefault(); act(function () { return S.askFix(part.orderId, { wish: text.value, row: at && at.checked ? about.row : null }); }); } },
        el('p', { class: 'study-note', text: t('fixAbout') }), text,
        at && el('label', { class: 'study-check' }, at, el('span', {}, t('fixRow'), el('bdi', { class: 'study-note', dir: 'auto', text: about.text }))), el('button', { type: 'submit', class: 'study-go', text: t('fixSend') }));
    }
    var key = function (name, work, close) { return el('button', { type: 'button', class: 'study-back', text: t(name), onclick: function () { act(work, close); } }); };
    function draw() {
      var f = part.fix, state = f && el('p', {}, el('b', { text: fixText(f) }), f.status === 'failed' && f.reason && el('span', { dir: 'auto', text: f.reason }), f.status !== 'done' && f.wish && el('bdi', { class: 'study-note', dir: 'auto', text: '«' + f.wish + '»' }), f.status === 'done' && f.answer && el('bdi', { dir: 'auto', text: f.answer }));
      var drop = function () { return S.dropFix(part.orderId); }, kids = !f ? [form()] : f.status === 'queued' ? [state, el('p', { class: 'study-note', text: t('fixRead') }), key('fixCancel', drop, true)] : f.status === 'taken' ? [state, el('p', { class: 'study-note', text: t('fixRead') })]
        : f.status === 'failed' ? [state, form(f.wish), key('fixCancel', drop, true)] : [state, f.back && key(f.undone ? 'fixAgain' : 'fixBack', function () { return S.swapFix(part.orderId); }, true), el('details', {}, el('summary', { text: t('fixMore') }), form())];
      box.replaceChildren.apply(box, kids.filter(Boolean));
    }
    draw();
    return d;
  }
  root.StudyBooksUI = { fixDialog: fixDialog, fixText: fixText, section: section, pick: pick, decorate: decorate, layerOf: layerOf };
})(window);
