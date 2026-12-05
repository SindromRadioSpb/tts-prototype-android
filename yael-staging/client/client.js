'use strict';
// YAEL trainer v2 (docs/planning/YAEL_TRAINER_V2.md). One page: home (catalog, progress, words, course, about),
// lessons v2 (docs/planning/YAEL_LESSONS_V2.md: #lesson=<slug>/<stage>, #sheets),
// runner (exam | practice with the hint ladder and the context layer) and result (score, next step, review).
// Guests run everything locally through stateless endpoints; an account keeps attempts on the server.
(() => {
  const app = document.getElementById('app'), saveEl = document.getElementById('save-status'), live = document.getElementById('announce');
  const API = '/api/yael';
  const KIND = {
    C: { ru: 'Завершение предложений', he: 'השלמת משפטים', icon: '🧩' },
    R: { ru: 'Переформулирование', he: 'ניסוח מחדש', icon: '🔁' },
    G: { ru: 'Понимание прочитанного', he: 'הבנת הנקרא', icon: '📖' },
  };
  const GROUPS = [['diagnostic', 'Диагностика', 'С чего начать: короткий набор по всем разделам'], ['section', 'Тренировка по разделам', 'Один навык за раз — с подсказками и разбором'],
    ['mock', 'Пробные экзамены', 'Все разделы и время, как на экзамене'], ['essay', 'Сочинение', 'Одна тема и 15 минут, как во второй части экзамена; после сдачи — критерии и возможные доводы']];
  // An essay set has no questions, only the essay (YAEL_EXAM_BLUEPRINT.md §8, Б5).
  const isEssay = ex => Boolean(ex && !ex.item_count && ex.writing);
  const groupOf = ex => isEssay(ex) ? 'essay' : ex.kind;
  const essayRun = run => !run.bank.blocks.length && Boolean(run.bank.writing);
  const essayTitle = ex => /^Сочинение/.test(titleOf(ex)) ? titleOf(ex) : 'Сочинение · ' + titleOf(ex);
  const LETTERS = ['א', 'ב', 'ג', 'ד'];
  const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['״׳’"־-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu;
  const strip = s => String(s || '').replace(/[֑-ׇ]/g, '');
  let me = null, csrf = null, scope = 'guest', catalog = [], attemptsList = [], mistakes = { count: 0, kinds: {} };

  // ---------- tiny DOM helpers (text only, never innerHTML) ----------
  function h(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return n;
  }
  // Russian text with Hebrew runs: each run is isolated so punctuation does not jump across directions.
  const HE_RUN = /([֐-׿][֐-׿\s'״׳"־…]*[֐-׿]|[֐-׿])/;
  const mixed = t => String(t || '').split(HE_RUN).filter(Boolean).map(part => HE_RUN.test(part) ? h('bdi', { lang: 'he', dir: 'rtl', text: part }) : part);
  const he = (tag, text, attrs) => h(tag, { lang: 'he', dir: 'rtl', ...attrs, text });
  const btn = (text, onclick, cls = 'btn', attrs) => h('button', { type: 'button', class: cls, onclick, ...attrs }, text);
  const announce = t => { live.textContent = ''; setTimeout(() => { live.textContent = t; }, 30); };
  function toast(t) { const n = h('div', { class: 'toast', role: 'status', text: t }); document.body.append(n); setTimeout(() => n.remove(), 2600); }
  const pct = (a, b) => b ? Math.round(100 * a / b) : 0;
  const titleOf = ex => (ex && ex.title && (ex.title.ru || ex.title.en)) || (ex && ex.slug) || 'Экзамен';
  const kindOfBlock = (run, id) => (run.kinds && run.kinds[id]) || (KIND[id[0]] ? id[0] : 'C');
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or private mode: the session still works */ } },
    del(k) { try { localStorage.removeItem(k); } catch { } },
  };
  const scoped = k => 'lp-yael:' + scope + ':' + k;

  async function request(url, method = 'GET', body) {
    const r = await fetch(url, { method, credentials: 'same-origin', cache: 'no-store',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json', ...(csrf ? { 'X-LP-CSRF': csrf } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data) { const e = new Error(data?.code || data?.error || 'YAEL_UNAVAILABLE'); e.status = r.status; e.code = data?.error; throw e; }
    return data;
  }
  function saveState(text, state, retry) {
    saveEl.replaceChildren(text ? h('span', { text }) : '');
    saveEl.dataset.state = state || '';
    if (retry) saveEl.append(btn(retry[0], retry[1], ''));
  }

  // ---------- speech (device voice; hidden when the browser has none) ----------
  const canSpeak = 'speechSynthesis' in window && typeof SpeechSynthesisUtterance === 'function';
  function speak(text) {
    if (!canSpeak) return;
    const voices = speechSynthesis.getVoices();
    const voice = voices.find(v => /^he|^iw/i.test(v.lang));
    if (voices.length && !voice) { toast('На этом устройстве нет голоса для иврита'); return; }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(strip(text).replace(/_{2,}/g, ' … '));
    u.lang = 'he-IL'; u.rate = .92; if (voice) u.voice = voice;
    speechSynthesis.speak(u);
  }

  // ---------- my words: a light spaced review kept on this device ----------
  const words = {
    all() { return store.get(scoped('words'), []); },
    has(w) { return this.all().some(x => strip(x.he) === strip(w)); },
    toggle(w, ru) {
      const list = this.all(), i = list.findIndex(x => strip(x.he) === strip(w));
      if (i >= 0) list.splice(i, 1); else list.unshift({ he: w, ru: ru || '', box: 0, due: Date.now() });
      store.set(scoped('words'), list.slice(0, 500)); return i < 0;
    },
    due() { const now = Date.now(); return this.all().filter(x => (x.due || 0) <= now); },
    grade(w, ok) {
      const list = this.all(), x = list.find(y => strip(y.he) === strip(w)); if (!x) return;
      const days = [1, 3, 7, 14, 30, 60];
      x.box = ok ? Math.min(5, (x.box || 0) + 1) : 0;
      x.due = Date.now() + (ok ? days[x.box] * 864e5 : 10 * 6e4);
      store.set(scoped('words'), list);
    },
  };

  // ---------- word card (context layer on a single word) ----------
  const dialog = h('dialog', { 'aria-labelledby': 'dlg-title' }); document.body.append(dialog);
  let restoreFocus = null;
  dialog.addEventListener('close', () => { restoreFocus?.focus?.(); restoreFocus = null; });
  dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
  function sheet(children, trigger) {
    restoreFocus = trigger || document.activeElement;
    dialog.replaceChildren(h('div', { class: 'sheet' }, children));
    dialog.showModal();
  }
  function wordCard(word, gloss, trigger) {
    const saved = words.has(word);
    const save = btn(saved ? '★ В моих словах' : '☆ В мои слова', () => {
      const added = words.toggle(word, gloss); save.textContent = added ? '★ В моих словах' : '☆ В мои слова'; toast(added ? 'Слово сохранено — повторим его на главной' : 'Слово убрано из моих слов');
    }, 'btn small');
    sheet([
      he('p', word, { class: 'he-big', id: 'dlg-title' }),
      gloss ? h('p', {}, mixed(gloss)) : h('p', { class: 'muted', text: 'Перевода в контексте для этого слова пока нет.' }),
      h('p', { class: 'muted', text: 'Значение дано для этого предложения. Полная словарная статья — по ссылке.' }),
      h('div', { class: 'row' }, canSpeak ? btn('🔊 Озвучить', () => speak(word), 'btn small') : null, save,
        h('a', { class: 'btn small', href: 'https://www.pealim.com/ru/search/?q=' + encodeURIComponent(strip(word)), target: '_blank', rel: 'noopener noreferrer' }, 'Pealim ↗'),
        btn('Закрыть', () => dialog.close(), 'btn small primary', { autofocus: true })),
    ], trigger);
  }
  // Hebrew line as tokens. gloss(j, word) → string|undefined makes words tappable; focus words are highlighted.
  function tokens(text, { gloss = null, focus = '', ev = false, cls = '', tag = 'p' } = {}) {
    const box = h(tag, { class: 'tokens ' + cls + (gloss ? ' tappable' : ''), lang: 'he', dir: 'rtl' });
    const focusSet = new Set((strip(focus).match(WORD) || []));
    const s = ltrRanges(text); let at = 0, j = 0;
    const pushText = t => t.split(/(_{2,})/).forEach(part => { if (/^_{2,}$/.test(part)) box.append(h('span', { class: 'blank', 'aria-label': 'пропуск' })); else if (part) box.append(part); });
    for (const m of s.matchAll(WORD)) {
      if (m.index > at) pushText(s.slice(at, m.index));
      const w = m[0], idx = j++, g = gloss ? gloss(idx, w) : undefined;
      const cl = 'w' + (focusSet.has(strip(w)) ? ' focus' : '') + (ev ? ' ev' : '');
      if (gloss) { const b = h('button', { type: 'button', class: cl, 'aria-haspopup': 'dialog', text: w }); b.addEventListener('click', () => wordCard(w, g, b)); box.append(b); }
      else box.append(h('span', { class: cl, text: w }));
      at = m.index + w.length;
    }
    if (at < s.length) pushText(s.slice(at));
    return box;
  }
  // «שורות 2–5» in a right-to-left line would show as 5–2: a number range is isolated left to right when drawn
  // (3.11.966). Isolates already stored in the text are dropped first. They are not letters, so the word
  // indices of the context gloss stay the same.
  function ltrRanges(text) {
    return String(text || '').replace(/[\u2066-\u2069]/g, '').replace(/(\d+)(\s*[–—-]\s*)(\d+)/g, '\u2066$1$2$3\u2069');
  }
  // The text support of a review: consecutive printed lines go in one box («строки 2–5»), read as one passage.
  function evidenceBoxes(block, rows) {
    const list = rows.map(l => ({ l, i: block.lines.findIndex(x => x.id === l.id) })).filter(x => x.i >= 0).sort((a, b) => a.i - b.i);
    const groups = [];
    for (const x of list) {
      const last = groups[groups.length - 1];
      if (block.numbering === 'lines' && last && x.i === last[last.length - 1].i + 1) last.push(x); else groups.push([x]);
    }
    return groups.map(g => {
      const a = g[0].i + 1, b = g[g.length - 1].i + 1;
      const label = 'Опора в тексте · ' + (g.length > 1 ? 'строки ' + a + '–' + b : unitOf(block) + ' ' + a);
      const body = h('p', { class: 'tokens ev-run', lang: 'he', dir: 'rtl' });
      g.forEach((x, k) => { if (k) body.append(' '); body.append(tokens(x.l.he, { gloss: rowGloss(x.l), ev: true, tag: 'span' })); });
      const ru = g.map(x => x.l.ru).filter(Boolean).join(' ');
      return h('div', { class: 'evidence' }, h('div', { class: 'lbl', text: label }), body, ru ? h('p', { class: 'tr-line', text: ru }) : null);
    });
  }
  // A passage numbered by printed lines (numbering "lines"): paragraph breaks, every fifth number stands out.
  const unitOf = block => block?.numbering === 'lines' ? 'строка' : 'предложение';
  const lineCls = (block, l, i) => block?.numbering === 'lines' ? ' by-line' + (l.para ? ' para' : '') + ((i + 1) % 5 === 0 ? ' n5' : '') : '';
  const rowGloss = row => row && Array.isArray(row.gloss) ? (j => row.gloss[j] || '') : (() => '');
  // The context layer: a gloss for each word of the stem and of the item's text lines, in order (3.11.963);
  // an older server sends only the «words» map.
  const ctxGloss = ctx => {
    if (!ctx) return { stem: null, line: () => null };
    const byWord = Object.keys(ctx.words || {}).length ? mapGloss(ctx.words) : null;
    const seq = arr => (j, w) => arr[j] || (byWord ? byWord(j, w) : '');
    return { stem: Array.isArray(ctx.stem) && ctx.stem.length ? seq(ctx.stem) : byWord,
      line: id => Array.isArray(ctx.lineGloss?.[id]) ? seq(ctx.lineGloss[id]) : byWord };
  };
  const mapGloss = map => (j, w) => { const k = strip(w); if (map[k]) return map[k]; for (const [key, val] of Object.entries(map || {})) if (strip(key) === k || (k.length > 2 && k.endsWith(strip(key)) && /^[והבלמשכ]{1,2}$/.test(k.slice(0, k.length - strip(key).length)))) return val; return ''; };

  // =====================================================================================================
  // RUN: one pass through an exam, on the server (account) or on this device (guest)
  // =====================================================================================================
  function serverRun(a) {
    const ex = catalog.find(x => x.slug === a.exam) || { slug: a.exam, title: { ru: a.exam === 'diagnostic' ? 'Стартовая диагностика' : a.exam === 'mistakes' ? 'Работа над ошибками' : a.exam } };
    return { kind: 'server', id: a.id, exam: ex, mode: a.mode, bank: a.bank, kinds: a.kinds || {}, answers: { ...a.answers }, support: a.support || {}, help: a.help || {},
      withWriting: a.withWriting, essay: a.essay || '', status: a.status, result: a.result, revision: a.revision, timeLimit: a.timeLimit, startedAt: Date.parse(a.createdAt),
      parts: a.parts || [], skew: a.serverNow ? Date.parse(a.serverNow) - Date.now() : 0 };
  }
  // A timed exam in parts (YAEL_EXAM_BLUEPRINT.md §1): each part, then the essay, has its own clock; a closed part is
  // locked. The server keeps the schedule of an account attempt; a guest's is computed here the same way. null = no parts.
  function scheduleOfRun(run, nowMs) {
    if (run.mode !== 'exam' || !run.timeLimit) return null;
    if (run.kind === 'server') return run.parts?.length ? run.parts.map(p => ({ ...p, start: Date.parse(p.start), end: Date.parse(p.end), closed: nowMs >= Date.parse(p.end) })) : null;
    if (!run.bank.parts?.length && !essayRun(run)) return null;
    const plan = (run.bank.parts || []).map(p => ({ id: p.id, title: p.title, minutes: p.minutes, blocks: p.blocks }));
    if (run.withWriting && run.bank.writing) plan.push({ id: 'W', title: 'Сочинение', minutes: run.bank.writing.minutes || 15, blocks: [] });
    let at = run.startedAt;
    return plan.map(p => {
      const natural = at + p.minutes * 60000, early = Number(run.partEnds?.[p.id]);
      const end = Number.isFinite(early) && early >= at && early < natural ? early : natural;
      const slot = { ...p, start: at, end, closed: nowMs >= end }; at = end; return slot;
    });
  }
  const localKey = (slug, mode) => scoped('run:' + slug + ':' + mode);
  function persistLocal(run) { if (run.kind === 'local') store.set(localKey(run.exam.slug, run.mode), { ...run, exam: { slug: run.exam.slug } }); }
  let dirty = false, saveTimer = null, inFlight = null, conflict = false;
  async function flush(run) {
    clearTimeout(saveTimer);
    if (run.kind === 'local') { persistLocal(run); dirty = false; return true; }
    if (run.status !== 'draft' || conflict) return !dirty;
    if (inFlight) return inFlight;
    if (!dirty) return true;
    inFlight = (async () => {
      while (dirty) {
        dirty = false; saveState('Сохраняю…', 'pending');
        try { adopt(run, (await request(API + '/attempts/' + run.id, 'PATCH', { revision: run.revision, answers: run.answers, essay: run.essay })).attempt); }
        catch (e) {
          dirty = true;
          if (e.status === 409) { conflict = true; saveState('Попытка изменилась в другой вкладке', 'conflict', ['Открыть сохранённую', () => location.reload()]); }
          else saveState(e.status === 401 ? 'Сеанс закончился — ответы на экране' : 'Нет связи — ответы на экране', 'error', ['Повторить', () => flush(run)]);
          return false;
        }
      }
      saveState('Сохранено', 'saved'); return true;
    })();
    try { return await inFlight; } finally { inFlight = null; }
  }
  function save(run, wait = 400) { dirty = true; if (run.kind === 'local') { persistLocal(run); dirty = false; return; } saveState('Сохраняю…', 'pending'); clearTimeout(saveTimer); saveTimer = setTimeout(() => flush(run), wait); }
  addEventListener('beforeunload', e => { if (dirty || inFlight) { e.preventDefault(); e.returnValue = ''; } });
  function adopt(run, a) { if (Array.isArray(a.parts)) run.parts = a.parts; if (a.serverNow) run.skew = Date.parse(a.serverNow) - Date.now(); run.revision = a.revision; run.support = a.support || run.support; run.help = a.help || run.help; run.status = a.status; if (a.status === 'submitted') { run.bank = a.bank; run.result = a.result; run.answers = a.answers; } }

  // Help actions — the same for both kinds of run.
  async function askHint(run, id) {
    const s = run.support[id] || {}, level = Math.min(3, (s.hint || 0) + 1);
    if (run.kind === 'server') {
      if (!await flush(run)) return null;
      const r = await request(API + '/attempts/' + run.id + '/hint', 'POST', { item: id }); adopt(run, r.attempt); return r.hint;
    }
    const r = await request(API + '/exams/' + run.exam.slug + '/hint', 'POST', { item: id, level });
    run.support[id] = { ...s, hint: level }; const hp = run.help[id] = run.help[id] || {}; hp.hints = [...(hp.hints || []), r.hint]; persistLocal(run); return r.hint;
  }
  async function askContext(run, id) {
    if (run.kind === 'server') { if (!await flush(run)) return null; const r = await request(API + '/attempts/' + run.id + '/context', 'POST', { item: id }); adopt(run, r.attempt); return r.context; }
    const r = await request(API + '/exams/' + run.exam.slug + '/context', 'POST', { item: id });
    run.support[id] = { ...(run.support[id] || {}), context: true }; (run.help[id] = run.help[id] || {}).context = r.context; persistLocal(run); return r.context;
  }
  async function askCheck(run, id) {
    const answer = run.answers[id];
    if (run.kind === 'server') { if (!await flush(run)) return null; const r = await request(API + '/attempts/' + run.id + '/check', 'POST', { item: id, answer }); adopt(run, r.attempt); run.answers[id] = answer; return r.review; }
    const r = await request(API + '/exams/' + run.exam.slug + '/check', 'POST', { item: id, answer });
    run.support[id] = { ...(run.support[id] || {}), checked: true }; (run.help[id] = run.help[id] || {}).review = r.review; persistLocal(run); return r.review;
  }
  async function submit(run) {
    if (run.kind === 'server') {
      if (!await flush(run)) return false;
      saveState('Отправляю…', 'pending');
      const r = await request(API + '/attempts/' + run.id + '/submit', 'POST', { revision: run.revision, answers: run.answers, essay: run.essay });
      adopt(run, r.attempt); saveState('Результат сохранён', 'saved'); return true;
    }
    const r = await request(API + '/exams/' + run.exam.slug + '/grade', 'POST', { answers: run.answers });
    const support = { hinted: 0, context: 0, independent: 0 };
    for (const b of r.bank.blocks) for (const q of b.items) { const s = run.support[q.id] || {}; if (s.hint) support.hinted++; if (s.context) support.context++; if (!s.hint && !s.context) support.independent++; }
    const spent = (Date.now() - run.startedAt) / 1000;
    run.bank = r.bank; run.kinds = r.kinds; run.result = { ...r.result, support, overtime: Boolean(run.timeLimit && spent > run.timeLimit + 30) }; run.status = 'submitted'; run.submittedAt = Date.now();
    persistLocal(run);
    // A compact copy for the guest's progress panel.
    const done = store.get(scoped('results'), []);
    done.unshift({ exam: run.exam.slug, mode: run.mode, at: Date.now(), score: { correct: r.result.correct, total: r.result.total, blank: r.result.blank,
      groups: Object.fromEntries(Object.entries(r.result.groups).map(([k, g]) => [k, { kind: g.kind, correct: g.correct, total: g.total }])), support } });
    store.set(scoped('results'), done.slice(0, 60));
    return true;
  }

  async function start(ex, mode, { withWriting = false, timed = true } = {}) {
    if (me) {
      try {
        const { attempt } = await request(API + '/attempts', 'POST', { exam: ex.slug, mode, withWriting, timed });
        location.assign('/yael/attempt/' + encodeURIComponent(attempt.id)); return;
      } catch (e) {
        if (e.status !== 401) { toast(e.code === 'YAEL_NO_MISTAKES' ? 'Ошибок для повторения нет — отличная работа!' : e.code === 'YAEL_ATTEMPT_LIMIT' ? 'Достигнут предел попыток в аккаунте' : 'Не удалось открыть попытку. Попробуйте ещё раз.'); return; }
      }
    }
    if (ex.slug === 'mistakes') { toast('Войдите, чтобы собирать ошибки из всех наборов'); return; }
    try {
      const r = await request(API + '/exams/' + encodeURIComponent(ex.slug));
      const run = { kind: 'local', exam: r.exam, mode, bank: { ...r.bank, writing: withWriting ? r.bank.writing : null }, kinds: r.kinds, answers: {}, support: {}, help: {},
        withWriting: Boolean(withWriting && r.bank.writing), essay: '', status: 'draft', result: null, startedAt: Date.now(),
        timeLimit: mode === 'exam' && timed && r.exam.minutes ? r.exam.minutes * 60 : null, pos: null };
      persistLocal(run);
      location.hash = 'run=' + ex.slug + '.' + mode; route();
    } catch { toast('Экзамен сейчас недоступен'); }
  }
  // Before a start: what this mode means, in two lines, plus the options of the exam.
  function startSheet(ex, mode, trigger) {
    if (isEssay(ex)) {
      const min = ex.minutes || 15, timedBox = h('input', { type: 'checkbox', id: 'opt-timed', checked: true });
      sheet([
        h('h2', { id: 'dlg-title', text: '✍ ' + essayTitle(ex) }),
        h('p', { text: 'Тема откроется сразу. На экзамене на сочинение даётся ' + min + ' минут: 12–15 строк, около 100–140 слов, с позицией, доводами и примером.' }),
        h('p', { class: 'muted', text: 'Автоматической оценки нет. После сдачи откроются критерии для самопроверки и возможные доводы «за» и «против». ' + (me ? 'Черновик сохраняется в аккаунте.' : 'Черновик сохраняется на этом устройстве.') }),
        h('label', {}, timedBox, ' Засекать время (' + min + ' мин)'),
        h('div', { class: 'row' }, btn('Отмена', () => dialog.close(), 'btn'),
          btn('Начать', e => { e.currentTarget.disabled = true; dialog.close(); start(ex, 'exam', { withWriting: true, timed: timedBox.checked }); }, 'btn primary', { autofocus: true })),
      ], trigger);
      return;
    }
    const isExam = mode === 'exam';
    const writing = ex.writing ? h('input', { type: 'checkbox', id: 'opt-writing' }) : null;
    const timed = isExam && ex.minutes ? h('input', { type: 'checkbox', id: 'opt-timed', checked: true }) : null;
    sheet([
      h('h2', { id: 'dlg-title', text: (isExam ? '⏱ Режим экзамена · ' : '💡 Тренировка · ') + titleOf(ex) }),
      h('p', { text: isExam
        ? 'Без подсказок и перевода, ответы проверяются в конце. Так вы увидите честную картину.'
        : 'Каждый ответ проверяется сразу. Застряли — берите подсказку: сначала стратегия, потом где искать, потом уберём два варианта. В тренировке это не штраф.' }),
      h('p', { class: 'muted', text: [ex.item_count ? ex.item_count + ' заданий' : '', ex.minutes && isExam ? 'ориентир ' + ex.minutes + ' мин' : 'без таймера', me ? 'прогресс сохранится в аккаунте' : 'прогресс сохранится на этом устройстве'].filter(Boolean).join(' · ') }),
      timed ? h('label', {}, timed, ' Засекать время (' + ex.minutes + ' мин)') : null,
      writing ? h('label', {}, writing, ' Добавить сочинение (без автоматической оценки)') : null,
      h('div', { class: 'row' }, btn('Отмена', () => dialog.close(), 'btn'),
        btn('Начать', e => { e.currentTarget.disabled = true; dialog.close(); start(ex, mode, { withWriting: Boolean(writing?.checked), timed: timed ? timed.checked : true }); }, 'btn primary', { autofocus: true })),
    ], trigger);
  }

  // =====================================================================================================
  // HOME
  // =====================================================================================================
  function results() {
    if (me) return attemptsList.filter(a => a.status === 'submitted' && a.score).map(a => ({ exam: a.exam, mode: a.mode, at: Date.parse(a.submittedAt), score: a.score }));
    return store.get(scoped('results'), []);
  }
  function progressByKind() {
    const acc = {};
    for (const r of results()) for (const g of Object.values(r.score.groups || {})) {
      const k = KIND[g.kind] ? g.kind : null; if (!k) continue;
      const a = acc[k] = acc[k] || { correct: 0, total: 0, n: 0 };
      if (a.n >= 5) continue; a.correct += g.correct; a.total += g.total; a.n++;
    }
    return acc;
  }
  function bestOf(slug) {
    let best = null;
    for (const r of results()) if (r.exam === slug && r.score.total) { const p = pct(r.score.correct, r.score.total); if (best == null || p > best) best = p; }
    return best;
  }
  function recommend() {
    const prog = progressByKind();
    const kinds = Object.entries(prog).filter(([, a]) => a.total).sort((a, b) => a[1].correct / a[1].total - b[1].correct / b[1].total);
    const done = new Set(results().map(r => r.exam));
    if (!kinds.length) {
      const diag = catalog.find(e => e.kind === 'diagnostic') || catalog.find(e => !isEssay(e));
      if (!diag) return null;
      return diag.kind === 'diagnostic' ? { ex: diag, mode: 'exam', title: 'Начните с диагностики', text: 'Короткий набор по всем разделам без таймера. По результату подскажем, что тренировать.' }
        : { ex: diag, mode: 'practice', title: 'Начните с тренировки', text: '«' + titleOf(diag) + '» — с подсказками и разбором каждого ответа. Потом подскажем, что дальше.' };
    }
    const [weak, a] = kinds[0];
    const sections = catalog.filter(e => e.kind === 'section' && e.sections.some(s => s.kind === weak));
    const ex = sections.find(e => !done.has(e.slug)) || sections.sort((x, y) => (bestOf(x.slug) ?? 0) - (bestOf(y.slug) ?? 0))[0];
    if (pct(a.correct, a.total) >= 85) {
      const mock = catalog.find(e => groupOf(e) === 'mock' && !done.has(e.slug)) || catalog.find(e => groupOf(e) === 'mock');
      if (mock) return { ex: mock, mode: 'exam', title: 'Готовы к пробному экзамену', text: 'Все разделы держатся уверенно. Проверьте себя по времени.' };
    }
    return ex ? { ex, mode: 'practice', title: 'Следующий шаг: ' + KIND[weak].ru.toLowerCase(), text: 'Здесь пока больше всего ошибок (' + pct(a.correct, a.total) + '% верно). Потренируйтесь с подсказками.', kind: weak } : null;
  }
  function drafts() {
    if (me) return attemptsList.filter(a => a.status === 'draft');
    const out = [];
    for (const ex of catalog) for (const mode of ['practice', 'exam']) { const r = store.get(localKey(ex.slug, mode), null); if (r && r.status === 'draft' && (Object.keys(r.answers || {}).length || String(r.essay || '').trim())) out.push({ exam: ex.slug, mode, local: true }); }
    return out;
  }
  const resume = d => d.local ? (() => { location.hash = 'run=' + d.exam + '.' + d.mode; route(); }) : (() => location.assign('/yael/attempt/' + encodeURIComponent(d.id)));

  function essayCard(ex, highlight) {
    const done = results().some(r => r.exam === ex.slug) || attemptsList.some(a => a.exam === ex.slug && a.status === 'submitted');
    return h('article', { class: 'card exam essay-set' + (highlight ? ' highlight' : ''), id: 'exam-' + ex.slug },
      h('div', { class: 'meta' }, h('span', { class: 'tag', text: '✍ сочинение' }), h('span', { class: 'tag', text: '⏱ ' + (ex.minutes || 15) + ' мин' }), done ? h('span', { class: 'tag', text: '✓ написано' }) : null),
      h('h3', { text: titleOf(ex) }),
      ex.description?.ru ? h('p', { text: ex.description.ru }) : null,
      h('div', { class: 'actions' }, btn('✍ Написать', e => startSheet(ex, 'exam', e.currentTarget), 'btn primary small')));
  }
  function examCard(ex, highlight) {
    if (isEssay(ex)) return essayCard(ex, highlight);
    const best = bestOf(ex.slug);
    const lvl = h('span', { class: 'level', title: 'Уровень ' + ex.level + ' из 3', 'aria-label': 'Уровень ' + ex.level + ' из 3' }, [1, 2, 3].map(i => h('i', { class: i <= ex.level ? 'on' : '' })));
    const card = h('article', { class: 'card exam' + (highlight ? ' highlight' : ''), id: 'exam-' + ex.slug },
      h('div', { class: 'meta' }, lvl, ...ex.sections.map(s => h('span', { class: 'tag', text: (KIND[s.kind]?.icon || '') + ' ' + (KIND[s.kind]?.ru || s.title) + ' · ' + s.count }))),
      h('h3', { text: titleOf(ex) }),
      ex.description?.ru ? h('p', { text: ex.description.ru }) : null,
      h('div', { class: 'meta' }, h('span', { class: 'tag', text: ex.item_count + ' заданий' }), ex.minutes ? h('span', { class: 'tag', text: '⏱ ' + ex.minutes + ' мин' }) : h('span', { class: 'tag', text: 'без таймера' }), ex.writing ? h('span', { class: 'tag', text: '✍ сочинение' }) : null),
      best != null ? h('p', { class: 'best', text: 'Лучший результат: ' + best + '%' }) : null);
    const actions = h('div', { class: 'actions' });
    const practice = b => btn('💡 Тренировка', e => startSheet(ex, 'practice', e.currentTarget), b);
    const exam = b => btn('⏱ Экзамен', e => startSheet(ex, 'exam', e.currentTarget), b);
    if (ex.kind === 'section') actions.append(practice('btn primary small'), exam('btn small'));
    else if (ex.kind === 'diagnostic') actions.append(btn('Пройти диагностику', e => startSheet(ex, 'exam', e.currentTarget), 'btn primary small'), practice('btn small'));
    else actions.append(exam('btn primary small'), practice('btn small'));
    card.append(actions);
    return card;
  }
  function wordsPanel() {
    const list = words.all(); if (!list.length) return null;
    const box = h('div', { class: 'card words' });
    const due = words.due();
    const head = h('p', { text: 'Сохранено слов: ' + list.length + (due.length ? ' · к повторению: ' + due.length : ' · все повторены') });
    box.append(head);
    if (due.length) {
      const startBtn = btn('Повторить ' + Math.min(due.length, 10), () => review(due.slice(0, 10)), 'btn primary small');
      box.append(startBtn);
    }
    function review(queue) {
      if (!queue.length) { box.replaceWith(wordsPanel() || h('div')); toast('Повторение закончено'); return; }
      const w = queue[0];
      const answer = h('p', { text: w.ru || '—', hidden: true });
      const show = btn('Показать перевод', () => { answer.hidden = false; show.hidden = true; grades.hidden = false; }, 'btn small');
      const grades = h('div', { class: 'row', hidden: true }, btn('Ещё раз', () => { words.grade(w.he, false); review(queue.slice(1)); }, 'btn small'), btn('Знаю', () => { words.grade(w.he, true); review(queue.slice(1)); }, 'btn small primary'));
      box.replaceChildren(head, h('div', { class: 'flash' }, he('div', w.he, { class: 'he' }), canSpeak ? btn('🔊', () => speak(w.he), 'btn small ghost', { 'aria-label': 'Озвучить' }) : null, answer, show, grades));
      show.focus();
    }
    return box;
  }
  function about() {
    return h('details', { class: 'card about' }, h('summary', {}, 'Что такое YAEL и как устроен этот тренажёр'),
      h('div', { class: 'body' },
        h('p', { text: 'YAEL (יע״ל) — экзамен Национального центра тестирования (NITE) по ивриту для поступающих в вузы Израиля, для которых иврит не родной. Он проверяет понимание иврита на уровне учёбы.' }),
        h('p', { text: 'Основные разделы: завершение предложений (השלמת משפטים), переформулирование (ניסוח מחדש) и понимание прочитанного (הבנת הנקרא). Точный формат, даты и шкалу смотрите на сайте NITE — правила меняются.' }),
        h('p', { text: 'Как заниматься здесь: 1) диагностика покажет слабое место; 2) тренировка по разделу — с подсказками, переводом и разбором каждого ответа; 3) пробный экзамен — без помощи и по времени.' }),
        h('p', { text: 'Подсказки идут лесенкой: «как подойти» → «где искать» → «убрать два варианта». Перевод и слова — отдельный слой «Контекст». Всё это доступно в тренировке и не считается ошибкой: в итоге мы отдельно покажем, что вы решили сами.' }),
        h('p', { class: 'muted', text: 'Задания авторские, в формате экзамена. Это не официальный пробник NITE, и проценты здесь — не экзаменационный балл.' })));
  }
  // ---------- today: daily goal + streak (answered items of finished sets) ----------
  const dayKey = t => { const d = new Date(t); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
  function today() {
    const goal = store.get(scoped('goal'), 10);
    const byDay = new Map();
    for (const r of results()) { if (!r.at) continue; const k = dayKey(r.at); byDay.set(k, (byDay.get(k) || 0) + Math.max(0, (r.score.total || 0) - (r.score.blank || 0))); }
    const done = byDay.get(dayKey(Date.now())) || 0;
    let streak = 0; const d = new Date(); if (!byDay.has(dayKey(d))) d.setDate(d.getDate() - 1);
    while (byDay.has(dayKey(d))) { streak++; d.setDate(d.getDate() - 1); }
    return { goal, done, streak };
  }
  function todayPanel(rec) {
    const t = today(), p = Math.min(100, pct(t.done, t.goal));
    const box = h('section', { class: 'card today', 'aria-label': 'Сегодня' });
    const ring = h('div', { class: 'ring small', style: '--p:' + p, role: 'img', 'aria-label': t.done + ' из ' + t.goal + ' заданий сегодня' }, h('div', {}, h('b', { text: String(t.done) }), h('small', { text: 'из ' + t.goal })));
    const body = h('div', { class: 'today-body' },
      h('h2', { text: t.done >= t.goal ? 'Цель на сегодня выполнена 🎉' : t.done ? 'Сегодня: ещё ' + (t.goal - t.done) + ' до цели' : 'Сегодня' }),
      h('p', { class: 'muted', text: t.streak ? '🔥 Серия: ' + t.streak + ' ' + plural(t.streak, 'день', 'дня', 'дней') + ' подряд' : 'Закончите любой набор — начнётся серия дней.' }));
    const acts = h('div', { class: 'row-left' });
    if (mistakes.count) acts.append(btn('🔁 Работа над ошибками · ' + mistakes.count, () => start({ slug: 'mistakes' }, 'practice'), 'btn primary small'));
    if (rec) acts.append(btn(rec.mode === 'exam' ? 'Начать: ' + titleOf(rec.ex) : '💡 ' + titleOf(rec.ex), e => startSheet(rec.ex, rec.mode, e.currentTarget), mistakes.count ? 'btn small' : 'btn primary small'));
    const back = revisitLesson(), nl = nextLesson();
    if (back) acts.append(lessonLink(back, '🔁 Повторить: ' + back.title.ru, 'btn small', 'idea'));
    else if (nl) acts.append(lessonLink(nl, '📘 ' + (lessonStatus(nl) === 'started' ? 'Продолжить урок: ' : 'Урок курса: ') + nl.title.ru, 'btn small'));
    const goalSel = h('div', { class: 'goal', role: 'group', 'aria-label': 'Цель в день' }, h('span', { class: 'muted', text: 'Цель в день:' }),
      [5, 10, 20].map(n => btn(String(n), () => { store.set(scoped('goal'), n); home(); }, 'chip' + (n === t.goal ? ' on' : ''), { 'aria-pressed': n === t.goal ? 'true' : 'false' })));
    body.append(acts, goalSel);
    box.append(ring, body);
    return box;
  }
  const plural = (n, one, few, many) => { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many; };
  function home() {
    document.title = 'Подготовка к YAEL · LinguistPro';
    const focusSlug = (location.hash.match(/exam=([a-z0-9-]+)/) || [])[1];
    const d = drafts()[0], rec = recommend();
    const exOf = slug => catalog.find(e => e.slug === slug);
    const heroActions = h('div', { class: 'actions' });
    if (d && exOf(d.exam)) heroActions.append(btn('Продолжить: ' + titleOf(exOf(d.exam)), resume(d), 'btn primary'));
    if (rec) heroActions.append(btn(!results().length ? (rec.ex.kind === 'diagnostic' ? 'Начать с диагностики' : 'Начать тренировку') : rec.title.replace(/^Следующий шаг: /, 'Тренировать: '), e => startSheet(rec.ex, rec.mode, e.currentTarget), d ? 'btn' : 'btn primary'));
    if (!results().length && course.lessons.length && lessonStatus(course.lessons[0]) !== 'done') heroActions.append(lessonLink(course.lessons[0], '📘 Сначала урок: ' + course.lessons[0].title.ru.toLowerCase(), 'btn'));
    heroActions.append(h('a', { class: 'btn ghost', href: '#about', onclick: e => { e.preventDefault(); const a = document.getElementById('about'); a.open = true; a.scrollIntoView({ behavior: 'smooth' }); } }, 'Как устроен экзамен'));
    const nodes = [h('div', { class: 'scene' }, h('section', { class: 'hero' },
      h('div', { class: 'kicker', text: 'LinguistPro · экзамен по ивриту NITE' }),
      h('h1', { text: 'Готовимся к YAEL спокойно и по шагам' }),
      h('p', { class: 'lead', text: 'Короткие наборы заданий в формате экзамена, подсказки там, где застряли, перевод по запросу и разбор каждого ответа. Без регистрации — можно начать прямо сейчас.' }),
      heroActions))];
    if (results().length || mistakes.count) nodes.push(todayPanel(rec));
    if (!store.get('lp-yael:steps-hidden', false) && !results().length) {
      const steps = h('div', { class: 'card steps', role: 'list' },
        [['Диагностика', 'Найдём слабое место за 15 минут'], ['Тренировка', 'Подсказки, перевод и разбор каждого ответа'], ['Пробный экзамен', 'Все разделы, без помощи, по времени']]
          .map(([t, p], i) => h('div', { class: 'step', role: 'listitem' }, h('span', { class: 'num', text: i + 1 }), h('div', {}, h('h3', { text: t }), h('p', { text: p })))),
        btn('×', () => { store.set('lp-yael:steps-hidden', true); steps.remove(); }, 'close', { 'aria-label': 'Скрыть шаги' }));
      nodes.push(steps);
    }
    if (!me) nodes.push(h('div', { class: 'banner' }, h('span', { text: 'Вы занимаетесь без входа: прогресс хранится на этом устройстве. Войдите, чтобы он был в аккаунте.' }), h('a', { class: 'btn small', href: '/library.html#cloud' }, 'Войти')));
    // progress
    const prog = progressByKind();
    const bars = h('div', { class: 'bars' });
    for (const k of ['C', 'R', 'G']) {
      const a = prog[k]; const p = a ? pct(a.correct, a.total) : null;
      bars.append(h('div', { class: 'bar-row' }, h('span', { text: KIND[k].icon + ' ' + KIND[k].ru }), h('div', { class: 'bar', role: 'img', 'aria-label': p == null ? 'нет данных' : p + '% верно' }, h('span', { style: 'width:' + (p || 0) + '%' })), h('b', { text: p == null ? '—' : p + '%' })));
    }
    const next = rec ? h('div', { class: 'next-box' }, h('h3', { text: rec.title }), h('p', { text: rec.text }),
      h('div', { class: 'row' }, btn(rec.mode === 'exam' ? 'Начать' : '💡 Тренироваться', e => startSheet(rec.ex, rec.mode, e.currentTarget), 'btn primary small'),
        rec.kind ? lessonLink(lessonFor(rec.kind), '📘 Урок: ' + (lessonFor(rec.kind)?.title.ru || ''), 'btn small', 'idea') : null)) : null;
    nodes.push(h('div', { class: 'section-h' }, h('h2', { text: 'Мой прогресс' }), h('p', { text: results().length ? 'по последним попыткам' : 'появится после первой попытки' })),
      h('div', { class: 'card progress-panel' }, bars, next));
    // catalog
    if (!catalog.length) nodes.push(h('div', { class: 'card empty', text: 'Экзамены скоро появятся. Пока можно открыть уроки ниже.' }));
    for (const [kind, title, sub] of GROUPS) {
      const list = catalog.filter(e => groupOf(e) === kind); if (!list.length) continue;
      nodes.push(h('div', { class: 'section-h' }, h('h2', { text: title }), h('p', { text: sub })), h('div', { class: 'grid' }, list.map(ex => examCard(ex, ex.slug === focusSlug))));
    }
    const wp = wordsPanel();
    if (wp) nodes.push(h('div', { class: 'section-h' }, h('h2', { text: 'Мои слова' }), h('p', { text: 'сохраняйте слова из заданий — повторение по интервалам' })), wp);
    nodes.push(h('div', { class: 'section-h', id: 'lessons' }, h('h2', { text: 'Курс: уроки-шпаргалки' }), h('p', { text: 'короткие уроки по порядку: метод → логика предложения → тот же смысл → чтение → письмо' })), lessonsPanel());
    const ab = about(); ab.id = 'about'; nodes.push(h('div', { class: 'section-h' }, h('h2', { text: 'Об экзамене' })), ab);
    if (me && attemptsList.length) {
      const ul = h('ul', { class: 'list-plain history' });
      for (const a of attemptsList.slice(0, 12)) {
        const ex = exOf(a.exam); const date = new Intl.DateTimeFormat('ru', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(a.updatedAt));
        ul.append(h('li', {}, h('a', { href: '/yael/attempt/' + encodeURIComponent(a.id) }, (a.status === 'draft' ? 'Продолжить · ' : '') + titleOf(ex || { slug: a.exam }) + (a.mode === 'practice' ? ' · тренировка' : '')),
          h('span', { class: 'tag', text: a.score?.total ? pct(a.score.correct, a.score.total) + '% · ' + date : a.score ? '✍ · ' + date : date })));
      }
      nodes.push(h('div', { class: 'section-h' }, h('h2', { text: 'Мои попытки' })), h('div', { class: 'card', style: 'padding:6px 18px' }, ul));
    }
    nodes.push(h('footer', { class: 'footer' }, h('span', { text: 'Авторские задания в формате экзамена. Не официальный пробник NITE и не прогноз балла.' }), h('a', { href: '/library.html' }, 'Читальный зал LinguistPro')));
    app.replaceChildren(...nodes);
    if (focusSlug) document.getElementById('exam-' + focusSlug)?.scrollIntoView({ block: 'center' });
    else if (location.hash === '#lessons') document.getElementById('lessons')?.scrollIntoView({ block: 'start' });
  }

  // =====================================================================================================
  // RUNNER
  // =====================================================================================================
  let timerTick = null;
  function runner(run) {
    if (run.status === 'submitted') return result(run);
    document.title = titleOf(run.exam) + ' · YAEL';
    const blocks = run.bank.blocks, practice = run.mode === 'practice';
    const posKey = 'lp-yael-pos:' + (run.id || run.exam.slug + run.mode);
    const essay = essayRun(run);
    let pos = run.pos || store.get(posKey, null) || { b: 0, q: 0 };
    if (pos.b === 'W' && !run.withWriting) pos = { b: 0, q: 0 };
    if (pos.b !== 'W' && !blocks[pos.b]) pos = { b: 0, q: 0 };
    if (essay) pos = { b: 'W', q: 0 };
    const total = blocks.reduce((n, b) => n + b.items.length, 0);
    const answered = () => blocks.reduce((n, b) => n + b.items.filter(q => run.answers[q.id] !== undefined).length, 0);
    const go = p => { pos = p; run.pos = p; store.set(posKey, p); if (run.kind === 'local') persistLocal(run); draw(); app.querySelector('.qcard,.writing')?.focus?.(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
    const timerEl = h('span', { class: 'timer', hidden: true, role: 'timer', 'aria-live': 'off' });
    let timeoutShown = false;
    clearInterval(timerTick);
    const clock = () => Date.now() + (run.skew || 0);
    const slots = () => scheduleOfRun(run, clock());
    const current = () => { const sc = slots(); return sc ? sc.find(x => !x.closed) || null : null; };
    let shownPart = slots() ? current()?.id || 'over' : null, scope = blocks.map((_, i) => i);
    const partNo = id => (slots() || []).filter(x => x.id !== 'W').findIndex(x => x.id === id) + 1;
    const partCount = () => (slots() || []).filter(x => x.id !== 'W').length;
    if (slots()) {
      // The part clock: when a part runs out, its answers are saved and the next part (or the essay) opens.
      const tick = () => {
        const cur = current(), id = cur ? cur.id : 'over';
        if (id !== shownPart) { const was = shownPart; shownPart = id; partOver(was, cur); return; }
        if (!cur) { timerEl.hidden = false; timerEl.textContent = 'Время вышло'; if (!timeoutShown) { timeoutShown = true; clearInterval(timerTick); finish(); } return; }
        const left = Math.max(0, Math.round((cur.end - clock()) / 1000));
        timerEl.hidden = false;
        timerEl.textContent = '⏱ ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
        timerEl.classList.toggle('low', left < 120);
      };
      tick(); timerTick = setInterval(tick, 1000);
    } else if (run.timeLimit) {
      const end = run.startedAt + run.timeLimit * 1000;
      const tick = () => {
        const left = Math.round((end - Date.now()) / 1000);
        timerEl.hidden = false;
        if (left <= 0) { timerEl.textContent = 'Время вышло'; timerEl.classList.add('low'); if (!timeoutShown) { timeoutShown = true; timeUp(); } return; }
        timerEl.textContent = '⏱ ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
        timerEl.classList.toggle('low', left < 120);
      };
      tick(); timerTick = setInterval(tick, 1000);
    }
    async function partOver(was, cur) {
      await flush(run);
      if (!cur) { clearInterval(timerTick); announce(essay ? 'Время вышло' : 'Время экзамена вышло'); toast(essay ? 'Время вышло — сочинение сдано' : 'Время экзамена вышло — ответы сданы'); finish(); return; }
      const title = was === 'W' ? 'Сочинение' : 'Раздел ' + partNo(was);
      draw();
      sheet([h('h2', { id: 'dlg-title', text: 'Время вышло: ' + title.toLowerCase() }),
        h('p', { text: 'Ответы сохранены. Вернуться к закончившемуся разделу нельзя — как на экзамене.' }),
        h('p', { class: 'muted', text: cur.id === 'W' ? 'Дальше — сочинение, ' + cur.minutes + ' мин.' : 'Дальше — раздел ' + partNo(cur.id) + ' из ' + partCount() + ', ' + cur.minutes + ' мин.' }),
        h('div', { class: 'row' }, btn('Дальше', () => dialog.close(), 'btn primary', { autofocus: true }))]);
    }
    function endPartSheet(trigger) {
      const cur = current(); if (!cur) return;
      const inPart = cur.id === 'W' ? [] : blocks.filter(b => cur.blocks.includes(b.id)).flatMap(b => b.items);
      const missing = inPart.filter(q => run.answers[q.id] === undefined).length;
      sheet([h('h2', { id: 'dlg-title', text: cur.id === 'W' ? 'Закончить сочинение?' : 'Закончить раздел ' + partNo(cur.id) + '?' }),
        h('p', { text: 'Вернуться к нему будет нельзя. Оставшееся время раздела не переносится — как на экзамене.' }),
        missing ? h('p', { class: 'muted', text: 'Без ответа: ' + missing + '. Пропуск баллов не приносит — на экзамене лучше отвечать на всё.' }) : null,
        h('div', { class: 'row' }, btn('Вернуться', () => dialog.close(), 'btn'), btn('Закончить раздел', async e => {
          e.currentTarget.disabled = true;
          try {
            if (run.kind === 'server') { if (!await flush(run)) throw new Error('save'); adopt(run, (await request(API + '/attempts/' + run.id + '/next-part', 'POST', {})).attempt); }
            else { run.partEnds = { ...(run.partEnds || {}), [cur.id]: clock() }; persistLocal(run); }
            dialog.close(); shownPart = current()?.id || 'over';
            if (!current()) { clearInterval(timerTick); finish(); return; }
            announce('Раздел закончен'); draw(); window.scrollTo({ top: 0 });
          } catch { toast('Не удалось закончить раздел — проверьте связь'); e.currentTarget.disabled = false; }
        }, 'btn primary', { autofocus: true }))], trigger);
    }
    function timeUp() {
      sheet([h('h2', { id: 'dlg-title', text: 'Время вышло' }),
        h('p', { text: 'На настоящем экзамене ответы уже собрали бы. Можно сдать сейчас или спокойно доделать — в результате отметим, что время превышено.' }),
        h('div', { class: 'row' }, btn('Доделать', () => dialog.close(), 'btn'), btn('Сдать сейчас', () => { dialog.close(); finish(); }, 'btn primary', { autofocus: true }))]);
    }
    function finishSheet(trigger) {
      if (essay) {
        const n = (run.essay.match(WORD) || []).length;
        sheet([h('h2', { id: 'dlg-title', text: 'Сдать сочинение?' }),
          h('p', { text: n ? 'Слов: ' + n + (n < 90 ? ' — на экзамене ждут 12–15 строк, около 100–140 слов.' : '.') : 'Текст пока пустой.' }),
          h('p', { class: 'muted', text: 'После сдачи текст уже не изменить. Откроются критерии для самопроверки и возможные доводы.' }),
          h('div', { class: 'row' }, btn('Вернуться', () => dialog.close(), 'btn'), btn('Сдать', () => { dialog.close(); finish(); }, 'btn primary', { autofocus: true }))], trigger);
        return;
      }
      const missing = total - answered();
      const unchecked = practice ? blocks.flatMap(b => b.items).filter(q => run.answers[q.id] !== undefined && !run.support[q.id]?.checked).length : 0;
      const essayEmpty = run.withWriting && !run.essay.trim();
      sheet([h('h2', { id: 'dlg-title', text: 'Завершить и посмотреть разбор?' }),
        h('p', { text: 'Отвечено ' + answered() + ' из ' + total + (missing ? ' · без ответа: ' + missing : '') + '.' }),
        unchecked ? h('p', { class: 'muted', text: 'Непроверенные ответы (' + unchecked + ') проверим вместе со всеми.' }) : null,
        essayEmpty ? h('p', { class: 'muted', text: 'Сочинение пустое — его можно написать и позже в уроке 04.' }) : null,
        missing ? h('p', { class: 'muted', text: 'Пропуск не считается ошибкой знаний, но и баллов не приносит. На экзамене лучше отвечать на всё.' }) : null,
        h('div', { class: 'row' }, btn('Вернуться', () => dialog.close(), 'btn'), btn('Завершить', () => { dialog.close(); finish(); }, 'btn primary', { autofocus: true }))], trigger);
    }
    let finishing = false;
    async function finish() {
      if (finishing) return; finishing = true;
      try { if (await submit(run)) { clearInterval(timerTick); store.del(posKey); announce('Результат готов'); result(run); } }
      catch (e) { saveState(e.status === 409 ? 'Попытка изменилась в другой вкладке' : 'Не удалось сдать — ответы на экране', 'error', ['Повторить', finish]); }
      finally { finishing = false; }
    }

    function draw() {
      const sc = slots(), cur = sc ? current() : null;
      if (sc && cur) {
        scope = blocks.map((b, i) => cur.blocks.includes(b.id) ? i : -1).filter(i => i >= 0);
        if (cur.id === 'W') pos = { b: 'W', q: 0 };
        else if (pos.b === 'W' || !scope.includes(pos.b)) pos = { b: scope[0], q: 0 };
      } else scope = blocks.map((_, i) => i);
      const lastSlot = !sc || !cur || sc[sc.length - 1].id === cur.id;
      const head = h('div', { class: 'run-head' },
        h('div', {}, h('h1', { text: titleOf(run.exam) })),
        h('div', { class: 'help-row' }, h('span', { class: 'mode-chip' + (practice ? '' : ' exam'), text: practice ? '💡 Тренировка' : essay ? '✍ Сочинение' : cur ? (cur.id === 'W' ? '✍ Сочинение' : 'Раздел ' + partNo(cur.id) + ' из ' + partCount()) : '⏱ Экзамен' }), timerEl,
          h('a', { class: 'btn small ghost', href: '/yael', onclick: async e => { e.preventDefault(); await flush(run); location.href = '/yael'; } }, 'Выйти')));
      const tabs = h('nav', { class: 'tabs', 'aria-label': 'Разделы' });
      blocks.forEach((b, i) => {
        if (!scope.includes(i) || pos.b === 'W' && sc) return;
        const k = kindOfBlock(run, b.id), done = b.items.filter(q => run.answers[q.id] !== undefined).length;
        tabs.append(h('button', { type: 'button', class: 'tab', 'aria-current': pos.b === i ? 'true' : null, onclick: () => go({ b: i, q: 0 }) }, (KIND[k]?.icon || '') + ' ' + b.title, h('small', { text: done + '/' + b.items.length })));
      });
      if (run.withWriting && !essay && (!sc || cur?.id === 'W')) tabs.append(h('button', { type: 'button', class: 'tab', 'aria-current': pos.b === 'W' ? 'true' : null, onclick: () => go({ b: 'W', q: 0 }) }, '✍ Сочинение', h('small', { text: run.essay.trim() ? '✓' : '' })));
      const inScope = scope.flatMap(i => blocks[i].items), doneScope = inScope.filter(q => run.answers[q.id] !== undefined).length;
      const dock = h('div', { class: 'dock' }, h('div', { class: 'wrap' },
        h('span', { class: 'count', text: essay ? 'Слов: ' + (run.essay.match(WORD) || []).length : cur && cur.id !== 'W' ? 'В разделе отвечено ' + doneScope + ' из ' + inScope.length : 'Отвечено ' + answered() + ' из ' + total }),
        cur && !lastSlot ? btn(cur.id === 'W' ? 'Закончить сочинение →' : 'Закончить раздел →', e => endPartSheet(e.currentTarget), doneScope === inScope.length ? 'btn primary' : 'btn')
          : btn(essay ? 'Сдать' : 'Завершить', e => finishSheet(e.currentTarget), answered() === total ? 'btn primary' : 'btn')));
      app.replaceChildren(h('div', { class: 'runner' }, head, tabs, pos.b === 'W' ? writingView() : questionView()), dock);
    }
    function writingView() {
      const w = run.bank.writing || {};
      const count = h('p', { class: 'muted' });
      const area = h('textarea', { class: 'essay', id: 'essay', dir: 'rtl', lang: 'he', spellcheck: 'false', autocomplete: 'off', maxlength: '12000' });
      area.value = run.essay;
      const upd = () => {
        const n = (run.essay.match(WORD) || []).length; count.textContent = 'Слов: ' + n + ' · ориентир 100–130';
        const dockCount = essay && document.querySelector('.dock .count'); if (dockCount) dockCount.textContent = 'Слов: ' + n;
      };
      area.addEventListener('input', () => { run.essay = area.value; upd(); save(run, 600); });
      upd();
      return h('section', { class: 'card qcard writing', tabindex: '-1' }, h('div', { class: 'qtop' }, h('span', { class: 'qkind', text: '✍ ' + (w.title || 'Сочинение') })),
        he('p', w.he || '', { class: 'stem' }),
        h('div', { class: 'coach' }, h('span', { text: '🧭' }), h('div', {}, h('p', { text: 'План на 4 абзаца: позиция (לדעתי…) → два аргумента (ראשית… שנית…) → оговорка (עם זאת…) → вывод (לסיכום…). Автоматической оценки нет: после сдачи сверитесь с чек-листом.' }))),
        h('label', { for: 'essay', class: 'qkind' }, 'Ваш текст на иврите'), area, count,
        h('div', { class: 'qnav' }, essay ? null : btn('← К заданиям', () => go({ b: blocks.length - 1, q: blocks[blocks.length - 1].items.length - 1 })), btn(essay ? 'Сдать сочинение' : 'Завершить', e => finishSheet(e.currentTarget), 'btn primary')));
    }
    function questionView() {
      const block = blocks[pos.b], q = block.items[pos.q], k = kindOfBlock(run, block.id);
      const s = run.support[q.id] || {}, help = run.help[q.id] || {}, review = help.review, checked = Boolean(s.checked && review);
      const hints = help.hints || [];
      const focus = hints.find(x => x.focus)?.focus || '';
      const litLine = hints.find(x => x.line)?.line || 0;
      const elim = new Set(hints.find(x => x.eliminate)?.eliminate || []);
      const ctx = help.context;
      const cg = ctxGloss(ctx);

      const qmap = h('div', { class: 'qmap', role: 'group', 'aria-label': 'Вопросы раздела' });
      block.items.forEach((x, i) => {
        const sx = run.support[x.id] || {}, rv = run.help[x.id]?.review;
        const st = sx.checked && rv ? (rv.correct === run.answers[x.id] ? ' right' : ' wrong') : run.answers[x.id] !== undefined ? ' answered' : '';
        qmap.append(h('button', { type: 'button', class: 'qdot' + st, 'aria-current': i === pos.q ? 'true' : null, 'aria-label': 'Вопрос ' + (i + 1) + (st ? '' : ', без ответа'), onclick: () => go({ b: pos.b, q: i }) },
          String(i + 1), sx.hint ? h('span', { class: 'h', 'aria-hidden': 'true', text: '💡' }) : null));
      });

      let passage = null;
      if (block.lines.length) {
        passage = h('section', { class: 'card passage', 'aria-label': 'Текст' },
          h('h2', {}, h('span', { text: 'Текст для чтения' }), canSpeak && practice ? btn('🔊 Озвучить', () => speak(block.lines.map(l => l.he).join(' ')), 'chip') : null));
        const evLines = new Set((review?.evidence || []).map(e => e.line));
        const holder = block.numbering === 'lines' ? h('div', { class: 'plines by-lines' }) : passage;
        if (holder !== passage) passage.append(holder);
        block.lines.forEach((l, i) => {
          const line = h('div', { class: 'pline' + lineCls(block, l, i) + (litLine === i + 1 || evLines.has(l.id) ? ' lit' : ''), id: 'line-' + (i + 1) }, h('span', { class: 'no', text: i + 1 }),
            tokens(l.he, { focus, tag: 'div', gloss: cg.line(l.id), ev: evLines.has(l.id) }));
          const tr = review?.lines?.find(x => x.id === l.id)?.ru; if (tr) line.append(h('p', { class: 'tr', text: tr }));
          holder.append(line);
        });
      }

      const card = h('section', { class: 'card qcard', tabindex: '-1', 'aria-labelledby': 'qtitle' });
      card.append(h('div', { class: 'qtop' }, h('span', { class: 'qkind', id: 'qtitle' }, 'Вопрос ' + (pos.q + 1) + ' из ' + block.items.length + ' · ', KIND[k]?.ru || block.title, ' · ', he('span', KIND[k]?.he || '')),
        block.lines.length ? h('a', { href: '#line-1', class: 'qkind', onclick: e => { e.preventDefault(); document.getElementById(litLine ? 'line-' + litLine : 'line-1')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); } }, '↑ к тексту') : null));
      if (practice && !store.get('lp-yael:coach-done', false) && !hints.length) {
        const coach = h('div', { class: 'coach', role: 'note' }, h('span', { text: '💡' }), h('div', {},
          h('p', { text: 'Застряли? Подсказки идут лесенкой: как подойти → где искать → убрать два варианта. «Контекст» покажет перевод и слова. В тренировке это не штраф — мы просто отметим, что вы решили сами.' }),
          btn('Понятно', () => { store.set('lp-yael:coach-done', true); coach.remove(); }, 'btn small')));
        card.append(coach);
      }
      const stemGloss = checked ? rowGloss(review.review?.[0]) : cg.stem;
      card.append(tokens(q.stem, { cls: 'stem', focus, gloss: stemGloss }));
      if (checked && review.review?.[0]?.ru) card.append(h('p', { class: 'tr-line', text: review.review[0].ru }));
      else if (ctx?.translation) card.append(h('p', { class: 'tr-line', text: ctx.translation }));

      if (practice && !checked) {
        const hintLabel = !s.hint ? '💡 Подсказка' : s.hint === 1 ? '💡 Где искать (2/3)' : s.hint === 2 ? '💡 Убрать 2 варианта (3/3)' : '💡 Подсказки открыты';
        const row = h('div', { class: 'help-row' });
        row.append(btn(hintLabel, async e => {
          const b = e.currentTarget; b.disabled = true;
          try { const x = await askHint(run, q.id); if (x) announce('Подсказка: ' + x.text); draw(); } catch { toast('Подсказка сейчас недоступна'); b.disabled = false; }
        }, 'chip hint', { disabled: s.hint >= 3 ? true : null }));
        if (!ctx) row.append(btn('🌐 Контекст', async e => { const b = e.currentTarget; b.disabled = true; try { await askContext(run, q.id); draw(); } catch { toast('Контекст сейчас недоступен'); b.disabled = false; } }, 'chip ctx'));
        if (canSpeak) row.append(btn('🔊', () => speak(q.stem), 'chip', { 'aria-label': 'Озвучить вопрос' }));
        card.append(row);
      }
      if (hints.length && !checked) {
        const titles = { strategy: ['🧭', 'Как подойти'], focus: ['🔎', 'Где искать'], eliminate: ['✂️', 'Меньше вариантов'] };
        card.append(h('div', { class: 'hints' }, hints.map(x => h('div', { class: 'hint-card' }, h('span', { class: 'ico', 'aria-hidden': 'true', text: titles[x.kind]?.[0] || '💡' }), h('div', {}, h('b', { text: titles[x.kind]?.[1] || 'Подсказка' }), h('p', {}, mixed(x.text)))))));
      }
      if (ctx && !checked && Object.keys(ctx.words || {}).length) {
        card.append(h('div', { class: 'ctx-card' }, h('b', { text: 'Контекст · слова задания' }), h('ul', { class: 'ctx-words' }, Object.entries(ctx.words).map(([w, g]) => h('li', {}, he('bdi', w), ' — ' + g))), h('p', { class: 'muted', style: 'margin:6px 0 0', text: 'Нажмите на подчёркнутое слово в вопросе — откроется карточка.' })));
      }

      const fs = h('fieldset', { class: 'options' }, h('legend', { class: 'sr', text: 'Варианты ответа' }));
      q.options.forEach((t, i) => {
        const input = h('input', { type: 'radio', name: 'opt-' + q.id, value: String(i) }); input.checked = run.answers[q.id] === i;
        const out = elim.has(i) && !checked;
        let cls = 'opt' + (out ? ' out' : '');
        if (checked) cls += ' locked' + (i === review.correct ? ' right' : i === run.answers[q.id] ? ' wrong' : '');
        input.disabled = checked || out;
        input.addEventListener('change', () => {
          run.answers[q.id] = i; save(run);
          fs.querySelectorAll('.opt').forEach(o => o.classList.remove('picked'));
          checkBtn && (checkBtn.disabled = false);
          dock && (dock.querySelector('.count').textContent = 'Отвечено ' + answered() + ' из ' + total);
          const dot = qmap.children[pos.q]; if (dot && !dot.classList.contains('answered')) dot.classList.add('answered');
        });
        const txt = h('span', { class: 'txt' }, tokens(t, { tag: 'span', gloss: checked ? rowGloss(review.review?.[i + 1]) : null }));
        if (checked && review.review?.[i + 1]?.ru) txt.append(h('span', { class: 'tr', text: review.review[i + 1].ru }));
        fs.append(h('label', { class: cls }, input, h('span', { class: 'letter', 'aria-hidden': 'true', text: LETTERS[i] }), txt));
      });
      card.append(fs);
      let checkBtn = null; const dock = document.querySelector('.dock');

      if (checked) card.append(feedback(run, block, q, review));
      // Navigation stays inside the open part of a timed exam (scope); otherwise scope is every block.
      const si = scope.indexOf(pos.b), prevB = scope[si - 1], nextB = scope[si + 1];
      const curSlot = current(), partEnd = Boolean(curSlot) && scope[scope.length - 1] === pos.b;
      const isLastQ = pos.q === block.items.length - 1, isLastB = nextB === undefined;
      const nav = h('div', { class: 'qnav' });
      nav.append(pos.q > 0 || prevB !== undefined ? btn('← Назад', () => go(pos.q > 0 ? { b: pos.b, q: pos.q - 1 } : { b: prevB, q: blocks[prevB].items.length - 1 })) : h('span'));
      const right = h('div', { class: 'help-row' });
      if (practice && !checked) {
        checkBtn = btn('Проверить', async e => {
          const b = e.currentTarget; b.disabled = true;
          try { const rv = await askCheck(run, q.id); if (rv) announce(rv.correct === run.answers[q.id] ? 'Верно' : 'Неверно'); draw(); } catch { toast('Не удалось проверить — попробуйте ещё раз'); b.disabled = false; }
        }, 'btn primary', { disabled: run.answers[q.id] === undefined ? true : null });
        right.append(btn(isLastQ && isLastB && !run.withWriting ? 'Пропустить' : 'Пропустить →', () => next(), 'btn ghost'), checkBtn);
      } else {
        right.append(isLastQ && partEnd ? btn((slots() || []).slice(-1)[0]?.id === curSlot.id ? 'Завершить' : 'Закончить раздел →', e => (slots() || []).slice(-1)[0]?.id === curSlot.id ? finishSheet(e.currentTarget) : endPartSheet(e.currentTarget), 'btn primary')
          : isLastQ && isLastB && !run.withWriting ? btn('Завершить', e => finishSheet(e.currentTarget), 'btn primary') : btn(isLastQ ? (isLastB ? 'К сочинению →' : 'Следующий раздел →') : 'Дальше →', () => next(), 'btn primary'));
      }
      nav.append(right); card.append(nav);
      function next() {
        if (!isLastQ) return go({ b: pos.b, q: pos.q + 1 });
        if (!isLastB) return go({ b: nextB, q: 0 });
        if (curSlot) return endPartSheet();
        if (run.withWriting) return go({ b: 'W', q: 0 });
        finishSheet();
      }
      const wrap = h('div', {}, qmap, h('div', { class: 'stage' + (passage ? ' with-text' : '') }, passage, card));
      return wrap;
    }
    draw();
  }
  function feedback(run, block, q, review) {
    const chosen = run.answers[q.id], ok = chosen === review.correct;
    const box = h('div', { class: 'feedback ' + (ok ? 'good' : 'bad'), role: 'status' });
    box.append(h('h3', { text: ok ? '✓ Верно' : '✗ Не совсем' }));
    if (!ok && chosen !== undefined) box.append(h('p', {}, mixed(review.why[chosen])));
    box.append(h('p', { class: 'why-right' }, mixed(review.why[review.correct])));
    if (review.alias) box.append(h('p', { class: 'muted', text: 'Навык: ' + review.alias[0] + ' — ' + review.alias[1] }));
    if (review.completed) box.append(h('div', { class: 'evidence' }, h('div', { class: 'lbl', text: 'Фраза целиком' }), he('p', review.completed)));
    box.append(...evidenceBoxes(block, review.lines || []));
    const ol = h('ol');
    review.review.slice(1).forEach((r, j) => ol.append(h('li', { class: j === review.correct ? 'correct' : '' }, tokens(r.he || q.options[j], { tag: 'span', gloss: rowGloss(r) }), r.ru ? h('p', { class: 'tr-line', text: r.ru }) : null, h('p', {}, mixed(review.why[j])))));
    box.append(h('details', {}, h('summary', {}, 'Разобрать все четыре варианта'), ol));
    const k = kindOfBlock(run, block.id);
    const lesson = !ok ? lessonFor(k, review.alias?.[0]) : null;
    if (lesson) box.append(lessonLink(lesson, '📘 Урок по этому навыку: ' + lesson.title.ru, 'qkind', 'idea'));
    return box;
  }

  // =====================================================================================================
  // RESULT
  // =====================================================================================================
  function result(run, focusBlock) {
    clearInterval(timerTick);
    document.title = 'Результат · ' + titleOf(run.exam) + ' · YAEL';
    if (essayRun(run)) return essayResult(run);
    const r = run.result, bank = run.bank, p = pct(r.correct, r.total);
    const verdict = p >= 85 ? 'Отличный результат' : p >= 60 ? 'Хорошая база' : r.correct + r.wrong === 0 ? 'Ответов пока нет' : 'Есть над чем поработать — это нормально';
    const sup = r.support || {};
    const score = h('section', { class: 'card score' },
      h('div', { class: 'ring', style: '--p:' + p, role: 'img', 'aria-label': p + '% верно' }, h('div', {}, h('b', { text: p + '%' }), h('small', { text: r.correct + ' из ' + r.total }))),
      h('div', {}, h('h2', { text: verdict }),
        h('p', { text: 'Верно: ' + r.correct + ' · ошибок: ' + r.wrong + ' · без ответа: ' + r.blank + (run.mode === 'practice' ? ' · тренировка' : ' · экзамен') }),
        r.overtime ? h('p', { text: '⏱ Время превышено — на экзамене часть ответов не засчитали бы.' }) : null,
        h('div', { class: 'stats' }, h('span', { class: 'tag', text: '🎯 Сами: ' + (sup.independent ?? r.total) }), sup.hinted ? h('span', { class: 'tag', text: '💡 С подсказкой: ' + sup.hinted }) : null, sup.context ? h('span', { class: 'tag', text: '🌐 С контекстом: ' + sup.context }) : null),
        h('p', { class: 'muted', style: 'font-size:.85rem;margin-top:8px', text: 'Процент этого набора — не экзаменационный балл NITE.' })));
    // next step: the weakest section of this run
    const groups = Object.entries(r.groups).map(([id, g]) => ({ id, ...g, kind: g.kind || kindOfBlock(run, id) }));
    const weak = groups.slice().sort((a, b) => (a.correct / a.total) - (b.correct / b.total))[0];
    const nextBox = h('div', { class: 'next-box' });
    if (weak && weak.correct < weak.total) {
      const sec = catalog.filter(e => e.kind === 'section' && e.slug !== run.exam.slug && e.sections.some(s => s.kind === weak.kind))[0];
      nextBox.append(h('h3', { text: 'Что дальше: ' + (KIND[weak.kind]?.ru || weak.id).toLowerCase() }),
        h('p', { text: 'Здесь больше всего ошибок (' + weak.correct + ' из ' + weak.total + '). Разберите их ниже, затем закрепите в тренировке.' }),
        h('div', { class: 'row' }, sec ? btn('💡 ' + titleOf(sec), e => startSheet(sec, 'practice', e.currentTarget), 'btn primary small') : null,
          (l => lessonLink(l, '📘 Урок: ' + (l?.title.ru || ''), 'btn small', 'idea'))(lessonForRun(run, weak.kind))));
    } else {
      const mock = catalog.find(e => groupOf(e) === 'mock' && e.slug !== run.exam.slug);
      nextBox.append(h('h3', { text: 'Ошибок нет' }), h('p', { text: run.mode === 'practice' ? 'Проверьте себя в режиме экзамена — без подсказок и по времени.' : 'Возьмите следующий набор, чтобы закрепить результат.' }),
        h('div', { class: 'row' }, run.mode === 'practice' ? btn('⏱ Этот же набор как экзамен', e => startSheet(run.exam, 'exam', e.currentTarget), 'btn primary small') : mock ? btn(titleOf(mock), e => startSheet(mock, 'exam', e.currentTarget), 'btn primary small') : null));
    }
    if (me && r.wrong) nextBox.querySelector('.row')?.append(btn('🔁 Работа над ошибками', () => start({ slug: 'mistakes' }, 'practice'), 'btn small'));
    let selected = focusBlock || (weak && weak.correct < weak.total ? weak.id : groups[0].id);
    const groupsEl = h('div', { class: 'groups' }, groups.map(g => h('article', { class: 'card group' },
      h('h3', { text: (KIND[g.kind]?.icon || '') + ' ' + (bank.specs[g.id]?.title || g.id) }), h('div', { class: 'big', text: g.correct + '/' + g.total }),
      h('p', { class: 'muted', style: 'margin:0', text: 'Ошибок: ' + g.wrong + ' · пропусков: ' + g.blank }),
      btn(selected === g.id ? 'Разбор открыт ↓' : 'Разобрать', () => { result(run, g.id); document.getElementById('review-h')?.focus(); }, 'btn small'))));
    const nodes = [h('div', { class: 'run-head', style: 'margin-top:18px' }, h('h1', { text: 'Результат · ' + titleOf(run.exam) }), h('a', { class: 'btn small ghost', href: '/yael' }, 'К тренажёру')), score, nextBox, groupsEl];
    if (run.withWriting && bank.writing) nodes.push(writingReview(run));
    const block = bank.blocks.find(b => b.id === selected) || bank.blocks[0];
    nodes.push(h('h2', { id: 'review-h', tabindex: '-1', style: 'margin:28px 0 4px', text: 'Разбор: ' + (bank.specs[block.id]?.title || block.title) }));
    if (block.lines.length) nodes.push(h('details', { class: 'card about' }, h('summary', {}, 'Весь текст с переводом'),
      h('div', { class: 'body' }, block.lines.map((l, i) => h('div', { class: 'pline' + lineCls(block, l, i) }, h('span', { class: 'no', text: i + 1 }), h('div', {}, tokens(l.he, { tag: 'div', gloss: rowGloss(l) }), l.ru ? h('p', { class: 'tr-line', text: l.ru }) : null))))));
    block.items.forEach((q, i) => nodes.push(reviewItem(run, block, q, i)));
    nodes.push(h('div', { class: 'qnav', style: 'margin:24px 0 60px' }, btn('💡 Пройти этот набор в тренировке', e => startSheet(run.exam, 'practice', e.currentTarget), 'btn'), h('a', { class: 'btn primary', href: '/yael' }, 'К тренажёру')));
    app.replaceChildren(h('div', { class: 'runner' }, nodes));
  }
  function reviewItem(run, block, q, i) {
    const ch = run.answers[q.id], ok = ch === q.correct, s = run.support?.[q.id] || {};
    const card = h('article', { class: 'card review-item' });
    const alias = (run.bank.aliases || {})[q.skill];
    card.append(h('h3', {}, 'Вопрос ' + (i + 1), h('span', { class: 'badge ' + (ok ? 'ok' : ch === undefined ? 'blank' : 'bad'), text: ok ? 'Верно' : ch === undefined ? 'Без ответа' : 'Неверно' }),
      s.hint ? h('span', { class: 'badge hint', text: '💡 ' + s.hint }) : null, alias ? h('span', { class: 'tag', text: alias[0] }) : null));
    const stemRow = q.review?.[0];
    card.append(tokens(q.stem, { cls: 'stem', gloss: rowGloss(stemRow) }));
    if (stemRow?.ru) card.append(h('p', { class: 'tr-line', text: stemRow.ru }));
    card.append(h('p', { class: 'why-right', style: 'margin:0;font-weight:600' }, mixed(q.why[ch ?? q.correct])));
    if (q.completed) card.append(h('div', { class: 'evidence' }, h('div', { class: 'lbl', text: 'Фраза целиком' }), he('p', q.completed)));
    card.append(...evidenceBoxes(block, (q.evidence || []).map(m => block.lines.find(l => l.id === m.line)).filter(Boolean)));
    const optRow = j => q.review?.[j + 1] || { he: q.options[j] };
    const cmp = h('div', { class: 'compare' });
    if (ch !== undefined && !ok) cmp.append(h('div', { class: 'mine' }, h('h4', { text: 'Ваш ответ' }), tokens(optRow(ch).he || q.options[ch], { gloss: rowGloss(optRow(ch)) }), optRow(ch).ru ? h('p', { class: 'tr-line', text: optRow(ch).ru }) : null));
    cmp.append(h('div', { class: 'key' }, h('h4', { text: ok ? 'Ваш ответ' : 'Подходящий ответ' }), tokens(optRow(q.correct).he || q.options[q.correct], { gloss: rowGloss(optRow(q.correct)) }), optRow(q.correct).ru ? h('p', { class: 'tr-line', text: optRow(q.correct).ru }) : null));
    card.append(cmp);
    const ol = h('ol');
    q.options.forEach((t, j) => ol.append(h('li', {}, tokens(optRow(j).he || t, { tag: 'span', gloss: rowGloss(optRow(j)) }), optRow(j).ru ? h('p', { class: 'tr-line', text: optRow(j).ru }) : null, h('p', {}, (j === q.correct ? '✓ ' : ''), mixed(q.why[j])))));
    card.append(h('details', {}, h('summary', {}, 'Все четыре варианта'), ol));
    return card;
  }
  // An essay set: no score — the text, the criteria to tick and the arguments, then another topic.
  function essayResult(run) {
    const written = new Set([...results().map(x => x.exam), ...attemptsList.filter(a => a.status === 'submitted').map(a => a.exam), run.exam.slug]);
    const essays = catalog.filter(isEssay), next = essays.find(e => !written.has(e.slug)) || essays.find(e => e.slug !== run.exam.slug);
    const overtime = run.result?.overtime;
    app.replaceChildren(h('div', { class: 'runner' },
      h('div', { class: 'run-head', style: 'margin-top:18px' }, h('h1', { text: essayTitle(run.exam) }), h('a', { class: 'btn small ghost', href: '/yael' }, 'К тренажёру')),
      overtime ? h('p', { class: 'muted', text: '⏱ Время превышено — на экзамене текст собрали бы раньше.' }) : null,
      writingReview(run),
      h('div', { class: 'qnav', style: 'margin:24px 0 60px' },
        next ? btn('✍ Следующая тема: ' + titleOf(next).replace(/^Сочинение:\s*/, ''), e => startSheet(next, 'exam', e.currentTarget), 'btn primary') : null,
        h('a', { class: next ? 'btn' : 'btn primary', href: '/yael' }, 'К тренажёру'))));
  }
  function writingReview(run) {
    const w = run.bank.writing, txt = run.essay.trim();
    const card = h('article', { class: 'card review-item' }, h('h3', { text: '✍ ' + w.title }), he('p', w.he), w.ru ? h('p', { class: 'tr-line', text: w.ru }) : null);
    if (!txt) { card.append(h('p', { text: 'Сочинение не написано. Его можно потренировать в уроке курса.' }), lessonLink(lessonFor('W'), '✍️ ' + (lessonFor('W')?.title.ru || 'Урок сочинения'), 'btn small')); return card; }
    card.append(h('div', { class: 'writing-out', lang: 'he', dir: 'rtl', text: txt }), h('p', { class: 'muted', text: 'Слов: ' + (txt.match(WORD) || []).length + '. Автоматической оценки нет — пройдитесь по чек-листу.' }));
    const rub = h('div', { class: 'rubric' });
    for (const r of w.rubrics || []) rub.append(h('label', {}, h('input', { type: 'checkbox' }), h('span', {}, h('b', { text: r.title + '. ' }), r.question, r.example ? h('span', { class: 'muted' }, ' ', he('bdi', r.example)) : null)));
    card.append(rub);
    if ((w.angles || []).length) card.append(h('details', {}, h('summary', {}, 'Возможные аргументы (не ключ)'), (w.angles || []).map(a => h('div', { class: 'evidence' }, h('div', { class: 'lbl', text: a.label }), he('p', a.he), a.ru ? h('p', { class: 'tr-line', text: a.ru }) : null))));
    return card;
  }

  // =====================================================================================================
  // LESSONS v2 (docs/planning/YAEL_LESSONS_V2.md): the course map, one lesson in seven stages, cheat sheets.
  // Progress lives on the device: lp-yael:<scope>:lesson:<slug>. Keys come from the server only after an answer.
  // =====================================================================================================
  let course = { lessons: [], parts: {}, skills: {}, drafts: [] };
  const STAGE_TITLES = { why: 'Зачем', idea: 'Главное', worked: 'Разбор', guided: 'С подсказкой', practice: 'Сам', check: 'Проверка', summary: 'Итог' };
  const PART_ICON = { start: '🧭', logic: '🧩', restate: '🔁', reading: '📖', writing: '✍️' };
  const lessonCache = new Map();
  const lpKey = slug => scoped('lesson:' + slug);
  const lpKeyOf = L => L._isDraft ? scoped('lesson-draft:' + L.slug) : lpKey(L.slug);
  const lpFresh = () => ({ stage: 'why', reached: 0, answers: {}, reviews: {}, hints: {}, ctx: {}, pos: {}, wstep: 1, essay: {}, rubric: {}, hintOpen: {} });
  function lpGet(L) {
    const p = store.get(lpKeyOf(L), null);
    if (!p) return { ...lpFresh(), items_version: L.items_version };
    // The author changed the items: the answers no longer match; what the learner mastered stays. A fixed typo in an
    // explanation or the sheet keeps items_version, so the progress stays too.
    if (p.items_version && L.items_version && p.items_version !== L.items_version) return { ...lpFresh(), items_version: L.items_version, done: p.done, grade: p.grade ? { ...p.grade, reviews: {} } : null, stale: true };
    return { ...lpFresh(), ...p };
  }
  // What an account syncs: the learner's own work, not the server's reviews (they are fetched again on demand).
  const ctxRefresh = new Set();
  const slim = p => { const { reviews, ctx, worked, ...rest } = p; return { ...rest, grade: p.grade ? { ...p.grade, reviews: {} } : null }; };
  const syncTimers = new Map();
  function lpSave(L, p) {
    p.at = Date.now(); p.items_version = L.items_version; p.version = L.version;
    store.set(lpKeyOf(L), p);
    if (!me || L._isDraft) return;
    clearTimeout(syncTimers.get(L.slug));
    syncTimers.set(L.slug, setTimeout(() => { request(API + '/lesson-progress/' + encodeURIComponent(L.slug), 'PUT', { data: slim(p) }).catch(() => { /* the device copy stays; next save retries */ }); }, 1200));
  }
  /** Account progress → this device: the newer copy of each lesson wins; reviews of the same answers are kept. */
  async function pullProgress() {
    if (!me) return;
    let remote = {};
    try { remote = (await request(API + '/lesson-progress')).progress || {}; } catch { return; }
    for (const [slug, data] of Object.entries(remote)) {
      const local = store.get(lpKey(slug), null);
      if (local && (local.at || 0) >= (data.at || 0)) continue;
      const keep = local && local.items_version === data.items_version ? { reviews: local.reviews || {}, ctx: local.ctx || {}, worked: local.worked } : {};
      for (const id of Object.keys(keep.reviews || {})) if (!data.answers || data.answers[id] !== local.answers?.[id]) delete keep.reviews[id];
      store.set(lpKey(slug), { ...data, ...keep });
    }
  }
  function lessonStatus(meta) { const p = store.get(lpKey(meta.slug), null); return !p ? 'new' : p.done ? 'done' : 'started'; }
  /** A trainer skill (registry code or its title, skills.cjs) or a section kind → the lesson that teaches it. */
  const skillCodeOf = s => !s ? null : course.skills[s] ? s : (Object.entries(course.skills).find(([, v]) => v.title === s) || [])[0] || null;
  // The lesson whose main (first) skill it is wins over a lesson that only touches it on the way.
  const lessonOfCode = code => course.lessons.find(l => (l.skills || [])[0] === code) || course.lessons.find(l => (l.skills || []).includes(code)) || null;
  function lessonFor(kind, skill) {
    const L = course.lessons, code = skillCodeOf(skill);
    return (code && lessonOfCode(code)) || L.find(l => l.kind === kind) || null;
  }
  const lessonHref = (l, stage) => '/yael#lesson=' + l.slug + (stage ? '/' + stage : '');
  const lessonLink = (l, label, cls = 'btn small', stage) => l ? h('a', { class: cls, href: lessonHref(l, stage) }, label || '📘 ' + l.title.ru) : null;
  function stagesOf(L) {
    if (L.kind === 'W') { const t = st => (L.writing?.tasks || []).some(x => x.stage === st); return ['why', 'idea', 'worked', ...['practice', 'check'].filter(t), 'summary']; }
    return ['why', 'idea', 'worked', ...['guided', 'practice', 'check'].filter(st => L.items.some(i => i.stage === st)), 'summary'];
  }
  const goalShort = g => { const t = String(g || '').replace(/^После урока вы /, ''); return t.charAt(0).toUpperCase() + t.slice(1); };
  const nextLesson = () => course.lessons.find(l => lessonStatus(l) !== 'done') || null;
  async function loadLesson(slug, draft = false) {
    const key = (draft ? 'draft:' : '') + slug;
    if (!draft && lessonCache.has(key)) return lessonCache.get(key);
    const x = await request(API + '/lessons/' + encodeURIComponent(slug) + (draft ? '?draft=1' : ''));
    const L = draft ? { ...x.lesson, _isDraft: true, _draft: x.draft } : x.lesson;
    lessonCache.set(key, L); return L;
  }
  const lpost = (L, what, body) => request(API + '/lessons/' + encodeURIComponent(L.slug) + '/' + what + (L._isDraft ? '?draft=1' : ''), 'POST', body || {});

  // ---------- home: the course as a path, part by part ----------
  function lessonsPanel() {
    const list = course.lessons;
    if (!list.length) return h('div', { class: 'card empty', text: 'Уроки сейчас недоступны. Обновите страницу чуть позже.' });
    const done = list.filter(l => lessonStatus(l) === 'done').length, nx = nextLesson();
    const head = h('div', { class: 'card course-head' },
      h('div', { class: 'course-score' }, h('b', { text: done + ' из ' + list.length }), h('span', { class: 'muted', text: ' ' + plural(list.length, 'урока', 'уроков', 'уроков') + ' пройдено' }),
        h('div', { class: 'bar', role: 'img', 'aria-label': done + ' из ' + list.length + ' уроков пройдено' }, h('span', { style: 'width:' + pct(done, list.length) + '%' }))),
      h('div', { class: 'row-left' },
        nx ? h('a', { class: 'btn primary small', href: lessonHref(nx) }, (lessonStatus(nx) === 'started' ? 'Продолжить: ' : done ? 'Дальше: ' : 'Начать: ') + nx.title.ru) : h('span', { class: 'tag', text: '✓ Курс пройден' }),
        h('a', { class: 'btn small', href: '/yael#sheets' }, '📋 Мои шпаргалки')));
    const parts = [];
    for (const l of list) { let g = parts.find(x => x.part === l.part); if (!g) parts.push(g = { part: l.part, title: l.partTitle || course.parts[l.part] || l.part, items: [] }); g.items.push(l); }
    let n = 0;
    const path = h('ol', { class: 'course' }, parts.map(g => h('li', { class: 'course-part' },
      h('h3', { class: 'course-part-h' }, h('span', { 'aria-hidden': 'true', text: PART_ICON[g.part] || '•' }), ' ' + g.title),
      h('ol', { class: 'course-list' }, g.items.map(l => {
        const st = lessonStatus(l), p = st === 'started' ? store.get(lpKey(l.slug), {}) : null; n++;
        const state = st === 'done' ? '✓ Освоено' : p ? 'Этап: ' + (STAGE_TITLES[p.stage] || '…') : l.minutes + ' мин';
        return h('li', {}, h('a', { class: 'course-lesson ' + st, href: lessonHref(l), 'aria-label': 'Урок ' + n + ': ' + l.title.ru + '. ' + state },
          h('span', { class: 'course-dot', 'aria-hidden': 'true', text: st === 'done' ? '✓' : String(n) }),
          h('span', { class: 'course-body' }, h('b', { text: l.title.ru }), l.title.he ? h('span', { class: 'lesson-he', lang: 'he', dir: 'rtl', text: l.title.he }) : null,
            h('small', { class: 'muted', text: goalShort(l.goal) })),
          h('span', { class: 'tag' + (st === 'done' ? ' ok' : ''), text: state })));
      })))));
    return h('div', { class: 'course-wrap' }, draftsPanel(), head, path);
  }

  // ---------- cheat sheet ----------
  function sheetView(L, { topic = null, traps = true } = {}) {
    const groups = L.sheet.groups.filter(g => !topic || g.title === topic);
    const box = h('div', { class: 'cheat' });
    for (const g of groups) {
      box.append(h('section', { class: 'cheat-group' }, h('h3', { text: g.title }), g.note ? h('p', { class: 'muted cheat-note', text: g.note }) : null,
        h('div', { class: 'cheat-rows' }, g.rows.map(r => h('div', { class: 'cheat-row' + (r.he ? '' : ' plain') },
          r.he ? h('div', { class: 'cheat-he', lang: 'he', dir: 'rtl', text: r.he }) : null,
          h('div', { class: 'cheat-ru' }, h('b', { text: r.ru }), r.use ? h('span', { class: 'muted' }, ' — ', mixed(r.use)) : null),
          r.example ? h('div', { class: 'cheat-ex' }, he('p', r.example.he), r.example.ru ? h('p', { class: 'tr-line', text: r.example.ru }) : null) : null)))));
    }
    if (traps && !topic && L.sheet.traps.length) box.append(h('section', { class: 'cheat-group traps' }, h('h3', { text: '⚠️ Ловушки' }),
      h('div', { class: 'trap-list' }, L.sheet.traps.map(t => h('div', { class: 'trap' }, h('b', { text: t.title }), h('p', {}, mixed(t.text)))))));
    return box;
  }
  function sheetModal(L, topic, trigger) {
    sheet([h('h2', { id: 'dlg-title', text: '📋 Шпаргалка' + (topic ? ': ' + topic.toLowerCase() : '') }), sheetView(L, { topic }),
      h('div', { class: 'row' }, h('a', { class: 'btn small', href: '/yael#sheets' }, 'Все шпаргалки'), btn('Закрыть', () => dialog.close(), 'btn small primary', { autofocus: true }))], trigger);
  }

  // ---------- one item of a lesson ----------
  // mode: try (worked example, cold) | guided (hints, context, sheet) | practice (context, sheet) | check (nothing; graded later) | show (read-only)
  function lessonItem(L, it, p, mode, redraw, { noPassage = false } = {}) {
    const review = p.reviews[it.id] || null, chosen = p.answers[it.id], ctx = p.ctx[it.id] || null, hints = p.hints[it.id] || [];
    const checked = Boolean(review) && mode !== 'check';
    const focus = [hints.find(x => x.focus)?.focus, ...(it._marks || [])].filter(Boolean).join(' ');
    const litLine = hints.find(x => x.line)?.line || 0;
    const elim = new Set(checked ? [] : hints.find(x => x.eliminate)?.eliminate || []);
    // A context layer saved on this device before 3.11.963 has no gloss per word: fetch it again once.
    if (ctx && !Array.isArray(ctx.stem) && mode !== 'check' && !ctxRefresh.has(L.slug + '|' + it.id)) {
      ctxRefresh.add(L.slug + '|' + it.id);
      lpost(L, 'context', { item: it.id }).then(x => { p.ctx[it.id] = x.context; lpSave(L, p); redraw(); }).catch(() => {});
    }
    const cg = ctxGloss(ctx);
    const wrap = h('div', { class: 'litem' });
    if (it.text && L.texts[it.text] && !noPassage) {
      const T = L.texts[it.text], ev = new Set((review && mode !== 'check' ? review.lines : []).map(l => l.no));
      const ruOf = no => (ctx?.lines || []).find(x => x.no === no)?.ru || (checked ? review.lines.find(x => x.no === no)?.ru : '') || '';
      const passage = h('section', { class: 'card passage', 'aria-label': 'Текст' }, h('h2', {}, h('span', { text: '📄 ' + T.title }),
        canSpeak && mode !== 'check' ? btn('🔊 Озвучить', () => speak(T.lines.map(l => l.he).join(' ')), 'chip') : null));
      T.lines.forEach((l, i) => {
        const no = i + 1, ru = ruOf(no);
        passage.append(h('div', { class: 'pline' + (litLine === no || ev.has(no) ? ' lit' : '') }, h('span', { class: 'no', text: no }),
          tokens(l.he, { focus, tag: 'div', gloss: cg.line('L' + no), ev: ev.has(no) }), ru ? h('p', { class: 'tr', text: ru }) : null));
      });
      wrap.append(passage);
    }
    const card = h('section', { class: 'card qcard' });
    const stemGloss = checked ? rowGloss(review.review?.[0]) : cg.stem;
    card.append(tokens(it.stem, { cls: 'stem', focus, gloss: stemGloss }));
    const tr = checked ? review.review?.[0]?.ru : ctx?.translation;
    if (tr) card.append(h('p', { class: 'tr-line', text: tr }));
    if (!checked && ['guided', 'practice'].includes(mode)) {
      const row = h('div', { class: 'help-row' });
      if (mode === 'guided') {
        const lv = hints.length;
        const label = !lv ? '💡 Подсказка' : lv === 1 ? '💡 Где искать (2/3)' : lv === 2 ? '💡 Убрать 2 варианта (3/3)' : '💡 Подсказки открыты';
        row.append(btn(label, async e => {
          const b = e.currentTarget; b.disabled = true;
          try { const x = await lpost(L, 'hint', { item: it.id, level: lv + 1 }); p.hints[it.id] = [...hints, x.hint]; lpSave(L, p); announce('Подсказка: ' + x.hint.text); redraw(); }
          catch { toast('Подсказка сейчас недоступна'); b.disabled = false; }
        }, 'chip hint', { disabled: lv >= 3 ? true : null }));
      }
      if (!ctx) row.append(btn('🌐 Перевод и слова', async e => {
        const b = e.currentTarget; b.disabled = true;
        try { const x = await lpost(L, 'context', { item: it.id }); p.ctx[it.id] = x.context; lpSave(L, p); redraw(); } catch { toast('Перевод сейчас недоступен'); b.disabled = false; }
      }, 'chip ctx'));
      if (it.topic) row.append(btn('📋 Шпаргалка: ' + it.topic.toLowerCase(), e => sheetModal(L, it.topic, e.currentTarget), 'chip'));
      if (canSpeak) row.append(btn('🔊', () => speak(it.stem), 'chip', { 'aria-label': 'Озвучить' }));
      card.append(row);
    }
    if (hints.length && !checked) {
      const titles = { strategy: ['🧭', 'Как подойти'], focus: ['🔎', 'Где искать'], eliminate: ['✂️', 'Меньше вариантов'] };
      card.append(h('div', { class: 'hints' }, hints.map(x => h('div', { class: 'hint-card' }, h('span', { class: 'ico', 'aria-hidden': 'true', text: titles[x.kind]?.[0] || '💡' }), h('div', {}, h('b', { text: titles[x.kind]?.[1] || 'Подсказка' }), h('p', {}, mixed(x.text)))))));
    }
    if (ctx && !checked && Object.keys(ctx.words || {}).length) {
      card.append(h('div', { class: 'ctx-card' }, h('b', { text: 'Слова задания' }), h('ul', { class: 'ctx-words' }, Object.entries(ctx.words).map(([w, g]) => h('li', {}, he('bdi', w), ' — ' + g)))));
    }
    const fs = h('fieldset', { class: 'options' }, h('legend', { class: 'sr', text: 'Варианты ответа' }));
    let checkBtn = null;
    it.options.forEach((t, i) => {
      const input = h('input', { type: 'radio', name: 'opt-' + it.id, value: String(i) }); input.checked = chosen === i;
      const out = elim.has(i);
      let cls = 'opt' + (out ? ' out' : '');
      if (checked) cls += ' locked' + (i === review.correct ? ' right' : i === chosen ? ' wrong' : '');
      input.disabled = checked || out || mode === 'show';
      input.addEventListener('change', () => { p.answers[it.id] = i; lpSave(L, p); if (checkBtn) checkBtn.disabled = false; if (mode === 'check') redraw(true); });
      const txt = h('span', { class: 'txt' }, tokens(t, { tag: 'span', gloss: checked ? rowGloss(review.review?.[i + 1]) : null }));
      if (checked && review.review?.[i + 1]?.ru) txt.append(h('span', { class: 'tr', text: review.review[i + 1].ru }));
      fs.append(h('label', { class: cls }, input, h('span', { class: 'letter', 'aria-hidden': 'true', text: LETTERS[i] }), txt));
    });
    card.append(fs);
    if (!checked && ['try', 'guided', 'practice'].includes(mode)) {
      checkBtn = btn('Проверить', async e => {
        const b = e.currentTarget; b.disabled = true;
        try {
          const x = await lpost(L, 'check', { item: it.id, answer: p.answers[it.id] });
          p.reviews[it.id] = x.review; if (x.worked) p.worked = { ...x.worked, review: x.review };
          lpSave(L, p); announce(x.ok ? 'Верно' : 'Неверно'); redraw();
        } catch { toast('Не удалось проверить — попробуйте ещё раз'); b.disabled = false; }
      }, 'btn primary', { disabled: chosen === undefined ? true : null });
      card.append(h('div', { class: 'qnav end' }, checkBtn));
    }
    if (checked && mode !== 'try') card.append(lessonFeedback(L, it, review, chosen));
    wrap.append(card);
    return wrap;
  }
  function lessonFeedback(L, it, review, chosen, { open = false } = {}) {
    const ok = chosen === review.correct;
    const box = h('div', { class: 'feedback ' + (chosen === undefined || chosen === null ? 'neutral' : ok ? 'good' : 'bad'), role: 'status' });
    box.append(h('h3', { text: chosen === undefined || chosen === null ? 'Без ответа' : ok ? '✓ Верно' : '✗ Не совсем' }));
    if (!ok && chosen != null) box.append(h('p', {}, mixed(review.why[chosen])));
    box.append(h('p', { class: 'why-right' }, mixed(review.why[review.correct])));
    if (review.completed) box.append(h('div', { class: 'evidence' }, h('div', { class: 'lbl', text: 'Фраза целиком' }), he('p', review.completed)));
    for (const l of review.lines || []) box.append(h('div', { class: 'evidence' }, h('div', { class: 'lbl', text: 'Опора в тексте · предложение ' + l.no }), tokens(l.he, { gloss: rowGloss(l), ev: true }), l.ru ? h('p', { class: 'tr-line', text: l.ru }) : null));
    const ol = h('ol');
    review.review.slice(1).forEach((r, j) => ol.append(h('li', { class: j === review.correct ? 'correct' : '' }, tokens(r.he || it.options[j], { tag: 'span', gloss: rowGloss(r) }), r.ru ? h('p', { class: 'tr-line', text: r.ru }) : null, h('p', {}, mixed(review.why[j])))));
    box.append(h('details', open ? { open: true } : {}, h('summary', {}, 'Разобрать все четыре варианта'), ol));
    if (!ok && it.topic) box.append(btn('📋 Повторить по шпаргалке: ' + it.topic.toLowerCase(), e => sheetModal(L, it.topic, e.currentTarget), 'btn small ghost'));
    return box;
  }

  // ---------- drafts: what dot (or another author) wrote, before it reaches learners ----------
  async function refreshCourse() {
    try {
      const x = await request(API + '/lessons' + (me && me.role === 'owner' ? '?drafts=1' : ''));
      course = { lessons: x.lessons || [], parts: x.parts || {}, skills: x.skills || {}, drafts: x.drafts || [] };
      lessonCache.clear();
    } catch { /* the course keeps what it had */ }
  }
  const fmtTime = t => { try { return new Intl.DateTimeFormat('ru', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(t)); } catch { return ''; } };
  function draftBanner(L) {
    const d = L._draft || {}, lint = d.lint || { errors: [], warnings: [] }, rv = d.review;
    const box = h('section', { class: 'card draft-banner', 'aria-label': 'Черновик урока' },
      h('div', { class: 'draft-top' }, h('b', { text: '📝 Черновик ' + (d.published ? 'новой версии урока' : 'нового урока') }),
        h('span', { class: 'muted', text: 'автор: ' + (d.by || '—') + (d.at ? ' · ' + fmtTime(d.at) : '') }),
        h('span', { class: 'tag ' + (lint.errors.length ? 'bad' : 'ok'), text: lint.errors.length ? 'Ошибок проверки: ' + lint.errors.length : '✓ Проверка формы пройдена' }),
        lint.warnings.length ? h('span', { class: 'tag', text: 'Замечаний: ' + lint.warnings.length }) : null,
        rv ? h('span', { class: 'tag ' + (rv.verdict === 'approve' ? 'ok' : 'bad'), text: (rv.verdict === 'approve' ? '✓ Одобрено' : '↩ На доработке') + ' · ' + (rv.owner ? 'владелец' : rv.by) }) : h('span', { class: 'tag', text: 'Рецензии ещё нет' })),
      h('p', { class: 'muted', text: 'Ученики этот черновик не видят. Пройдите урок как ученик: задания, объяснения вариантов, шпаргалку.' }));
    if (lint.errors.length || lint.warnings.length) box.append(h('details', lint.errors.length ? { open: true } : {}, h('summary', {}, 'Что нашла автоматическая проверка'),
      h('ul', { class: 'lint' }, [...lint.errors.map(e => h('li', { class: 'err' }, h('code', { text: e.field }), ' — ' + e.text)), ...lint.warnings.map(w => h('li', {}, h('code', { text: w.field }), ' — ' + w.text))])));
    if (rv && rv.notes) box.append(h('p', {}, h('b', { text: 'Рецензия: ' }), rv.notes));
    if (me && me.role === 'owner') {
      box.append(h('div', { class: 'row-left' },
        btn('✓ Одобрить и опубликовать', async e => {
          const b = e.currentTarget; b.disabled = true;
          try {
            await request(API + '/lessons/' + encodeURIComponent(L.slug) + '/review', 'POST', { version: d.version, verdict: 'approve', notes: 'Проверено владельцем в тренажёре.' });
            await request(API + '/lessons/' + encodeURIComponent(L.slug) + '/publish', 'POST', {});
            toast('Урок опубликован'); await refreshCourse(); location.hash = 'lesson=' + L.slug;
          } catch (err) { toast(err.code === 'YAEL_LESSON_LINT' ? 'Сначала нужно исправить ошибки проверки' : err.code === 'YAEL_DRAFT_CHANGED' ? 'Автор уже изменил черновик — обновите страницу' : 'Не удалось опубликовать'); b.disabled = false; }
        }, 'btn primary small', { disabled: lint.errors.length ? true : null }),
        btn('↩ Вернуть на доработку', e => returnSheet(L, d, e.currentTarget), 'btn small')));
    }
    return box;
  }
  function returnSheet(L, d, trigger) {
    const ta = h('textarea', { class: 'essay note', dir: 'auto', 'aria-label': 'Что исправить' });
    sheet([h('h2', { id: 'dlg-title', text: 'Вернуть на доработку' }), h('p', { class: 'muted', text: 'Что исправить: номер задания, вариант, объяснение, строку шпаргалки. Это прочитает автор.' }), ta,
      h('div', { class: 'row' }, btn('Отмена', () => dialog.close()), btn('Отправить', async e => {
        const b = e.currentTarget; if (!ta.value.trim()) return ta.focus(); b.disabled = true;
        try { await request(API + '/lessons/' + encodeURIComponent(L.slug) + '/review', 'POST', { version: d.version, verdict: 'changes', notes: ta.value.trim() }); dialog.close(); toast('Рецензия отправлена'); lessonCache.delete('draft:' + L.slug); lessonView(L.slug, null, true); }
        catch { toast('Не удалось отправить'); b.disabled = false; }
      }, 'btn primary'))], trigger);
  }
  function draftsPanel() {
    if (!course.drafts.length) return null;
    return h('div', { class: 'card drafts' }, h('h3', { text: '📝 Черновики на проверке · ' + course.drafts.length }),
      h('ul', { class: 'list-plain' }, course.drafts.map(dr => h('li', {}, h('a', { href: '/yael#draft=' + dr.slug }, dr.title.ru),
        h('span', { class: 'muted', text: ' · ' + (dr.published ? 'новая версия' : 'новый урок') + ' · ' + (dr.draft.by || '') + (dr.draft.review ? ' · ' + (dr.draft.review.verdict === 'approve' ? 'одобрен' : 'на доработке') : ' · ждёт рецензии') })))));
  }
  // A mistake pattern → the lesson of that skill: the most frequent skill among the wrong answers of a run.
  function lessonForRun(run, kind) {
    const bank = run.bank || {}, count = new Map(), items = (bank.blocks || []).flatMap(b => b.items || []);
    for (const it of run.result?.items || []) {
      if (it.status !== 'wrong') continue;
      const q = items.find(x => x.id === it.id), t = q && bank.aliases && bank.aliases[q.skill] ? bank.aliases[q.skill][0] : null;
      const code = skillCodeOf(t), l = code && lessonOfCode(code);
      if (l && (!kind || l.kind === kind)) count.set(l, (count.get(l) || 0) + 1);
    }
    return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || lessonFor(kind);
  }
  // A section that keeps going wrong after its lesson was mastered → back to that lesson's sheet.
  function revisitLesson() {
    const prog = progressByKind();
    for (const l of course.lessons) {
      const a = prog[l.kind];
      if (lessonStatus(l) === 'done' && a && a.total >= 4 && pct(a.correct, a.total) < 60) return l;
    }
    return null;
  }

  // ---------- a lesson ----------
  let lessonTimer = null;
  async function lessonView(slug, wanted, draft = false) {
    clearInterval(lessonTimer);
    let L;
    try { L = await loadLesson(slug, draft); }
    catch (e) {
      app.replaceChildren(h('div', { class: 'card empty', style: 'margin-top:40px' }, h('h2', { text: e.status === 404 ? 'Урок не найден' : 'Урок сейчас недоступен' }),
        h('p', { text: e.status === 404 ? 'Возможно, его переименовали. Все уроки — в курсе.' : 'Проверьте связь и обновите страницу.' }), h('a', { class: 'btn primary', href: '/yael#lessons' }, 'К курсу')));
      return;
    }
    const p = lpGet(L), stages = stagesOf(L);
    const stage = stages.includes(wanted) ? wanted : stages.includes(p.stage) ? p.stage : 'why';
    const idx = stages.indexOf(stage), moved = p.stage !== stage || !app.querySelector('.lesson-page');
    p.stage = stage; p.reached = Math.max(p.reached || 0, idx);
    if (stage === 'summary' && (L.kind === 'X' || L.kind === 'W' || !L.items.some(i => i.stage === 'check'))) p.done = true;
    lpSave(L, p);
    const no = course.lessons.findIndex(l => l.slug === L.slug) + 1;
    document.title = L.title.ru + ' · Уроки YAEL';
    const go = st => { location.hash = (L._isDraft ? 'draft=' : 'lesson=') + L.slug + '/' + st; };
    const redraw = keep => { const y = scrollY; lessonView(L.slug, stage, Boolean(L._isDraft)).then(() => { if (keep !== false) scrollTo(0, y); }); };

    // A mastered lesson can be taken again from scratch: the mark, answers and the check result go away
    // (on this device and in the account). Two taps, no browser dialog.
    const restart = () => {
      const box = h('div', { class: 'lesson-done', role: 'status' });
      const ask = () => box.replaceChildren(h('span', { text: 'Снять отметку «Освоено» и стереть ответы этого урока?' }),
        btn('Да, пройти заново', () => { lpSave(L, { ...lpFresh(), done: false, grade: null }); announce('Отметка снята — урок начат заново'); if (stage === 'why') redraw(false); else go('why'); }, 'btn small primary'),
        btn('Отмена', show, 'btn small ghost'));
      const show = () => box.replaceChildren(h('span', { class: 'tag ok', text: '✓ Освоено' }), btn('↺ Пройти заново', ask, 'btn small ghost'));
      show();
      return box;
    };
    const head = h('header', { class: 'lesson-head' },
      h('a', { class: 'back', href: '/yael#lessons' }, '← Все уроки'),
      h('div', { class: 'kicker', text: [(PART_ICON[L.part] || '') + ' ' + (L.partTitle || ''), no ? 'урок ' + no + ' из ' + course.lessons.length : '', L.minutes + ' мин'].filter(Boolean).join(' · ') }),
      h('h1', { text: L.title.ru }), L.title.he ? he('p', L.title.he, { class: 'lesson-he' }) : null,
      p.done && !L._isDraft ? restart() : null);
    const nav = h('nav', { class: 'lstepper', 'aria-label': 'Этапы урока' }, h('ol', {}, stages.map((st, i) => h('li', {},
      h('button', { type: 'button', class: 'lstep' + (i < idx || (i <= p.reached && i !== idx) ? ' passed' : ''), 'aria-current': i === idx ? 'step' : null, onclick: () => go(st) },
        h('span', { class: 'n', 'aria-hidden': 'true', text: i < idx || (i <= p.reached && i !== idx) ? '✓' : String(i + 1) }), STAGE_TITLES[st])))));
    let body;
    try { body = await stageView(L, p, stage, redraw, go, stages); }
    catch { body = h('div', { class: 'card empty' }, h('p', { text: 'Этот этап сейчас не загрузился.' }), btn('Попробовать ещё раз', () => redraw(), 'btn primary small')); }
    const prev = stages[idx - 1], nextSt = stages[idx + 1];
    const foot = h('div', { class: 'lesson-foot' },
      prev ? btn('← ' + STAGE_TITLES[prev], () => go(prev)) : h('a', { class: 'btn ghost', href: '/yael#lessons' }, '← К курсу'),
      nextSt ? btn(STAGE_TITLES[nextSt] + ' →', () => go(nextSt), 'btn primary') : null);
    app.replaceChildren(h('div', { class: 'lesson-page' + (L._isDraft ? ' is-draft' : ''), 'data-stage': stage }, L._isDraft ? draftBanner(L) : null, head, nav, body, foot));
    const ol = nav.firstChild, cur = ol.querySelector('[aria-current=step]');
    if (cur && ol.scrollWidth > ol.clientWidth) ol.scrollLeft += cur.getBoundingClientRect().left - ol.getBoundingClientRect().left - (ol.clientWidth - cur.offsetWidth) / 2;
    if (moved) { scrollTo(0, 0); body.querySelector?.('h2')?.focus?.({ preventScroll: true }); }
  }

  async function stageView(L, p, stage, redraw, go, stages) {
    const h2 = t => h('h2', { class: 'stage-h', tabindex: '-1', text: t });
    const box = h('section', { class: 'lstage' });
    const items = st => L.items.filter(i => i.stage === st);
    if (stage === 'why') {
      box.append(h2('Зачем этот урок'), h('div', { class: 'card goal-card' }, h('div', { class: 'goal-ico', 'aria-hidden': 'true', text: '🎯' }), h('p', { class: 'goal', text: L.goal })),
        h('p', { class: 'lead' }, mixed(L.intro)));
      if (p.stale) box.append(h('div', { class: 'banner' }, h('span', { text: 'Урок обновился — ответы начаты заново. Освоенное засчитано.' })));
      if (L.kind === 'W') {
        const m = L.writing.model;
        box.append(h('h3', { text: 'Так выглядит задание' }), h('div', { class: 'card qcard' }, he('p', m.prompt.he, { class: 'stem' }), m.prompt.ru ? h('p', { class: 'tr-line', text: m.prompt.ru }) : null));
      } else if (L.worked) {
        const it = L.worked, tried = Boolean(p.reviews[it.id]);
        box.append(h('h3', { text: 'Попробуйте сами' }),
          h('p', { class: 'muted', text: tried ? 'Ответ записан. На этапе «Разбор» это задание пройдём по шагам.' : 'Без подсказок, как на экзамене. Ошибиться здесь нормально: на этапе «Разбор» это задание пройдём по шагам.' }),
          lessonItem(L, it, p, 'try', redraw));
        if (tried) {
          const ok = p.reviews[it.id].correct === p.answers[it.id];
          box.append(h('div', { class: 'feedback ' + (ok ? 'good' : 'bad') }, h('h3', { text: ok ? '✓ Верно. Дальше — главная мысль урока и разбор: почему именно так.' : '✗ Пока нет. Дальше — главная мысль урока и разбор по шагам, как прийти к ответу.' }),
            btn('Дальше: главное →', () => go('idea'), 'btn primary small')));
        } else box.append(h('p', {}, btn('Не знаю — дальше →', () => go('idea'), 'btn ghost small')));
      }
      return box;
    }
    if (stage === 'idea') {
      box.append(h2('Главное'),
        h('div', { class: 'card idea-card' }, h('p', { class: 'idea' }, mixed(L.idea.text)), h('div', { class: 'self-q' }, h('span', { 'aria-hidden': 'true', text: '❓' }), h('div', {}, h('b', { text: 'Вопрос к себе в каждом задании' }), h('p', {}, mixed(L.idea.question))))),
        h('div', { class: 'section-h' }, h('h2', { text: '📋 Шпаргалка' }), h('p', { text: 'она открывается из каждого задания и собрана в «Моих шпаргалках»' })),
        h('div', { class: 'card cheat-card' }, sheetView(L)));
      return box;
    }
    if (stage === 'worked' && L.kind === 'W') {
      const m = L.writing.model, show = Boolean(p.showModel);
      const paras = [];
      for (const l of m.lines) { (paras[l.paragraph] = paras[l.paragraph] || []).push(l); }
      box.append(h2('Разбор образца'), h('p', { class: 'lead', text: 'Прочитайте образец. У каждого предложения своя роль — так сочинение держится на плане, а не на вдохновении.' }),
        h('div', { class: 'card qcard' }, h('p', { class: 'muted', text: m.title }), he('p', m.prompt.he, { class: 'stem' }), m.prompt.ru ? h('p', { class: 'tr-line', text: m.prompt.ru }) : null),
        h('div', { class: 'row-left' }, btn(show ? 'Скрыть перевод и комментарии' : 'Показать перевод и комментарии', () => { p.showModel = !show; lpSave(L, p); redraw(); }, 'btn small')),
        h('div', { class: 'card model' }, paras.filter(Boolean).map(ls => h('div', { class: 'model-p' }, ls.map(l => h('div', { class: 'model-line' },
          h('span', { class: 'role-chip', text: l.role }), tokens(l.he, { tag: 'div' }),
          show && l.ru ? h('p', { class: 'tr-line', text: l.ru }) : null, show && l.comment ? h('p', { class: 'model-comment' }, mixed(l.comment)) : null))))));
      return box;
    }
    if (stage === 'worked') {
      if (!p.worked) { const x = await lpost(L, 'worked'); p.worked = x; lpSave(L, p); }
      const W = p.worked, n = W.steps.length, open = Math.min(n, Math.max(1, p.wstep || 1)), all = open >= n;
      const marks = W.steps.slice(0, open).map(s => s.mark).filter(Boolean);
      const it = { ...L.worked, _marks: marks };
      const view = { ...p, reviews: {}, hints: {} };
      box.append(h2('Разбор по шагам'), h('p', { class: 'lead', text: p.answers[it.id] !== undefined ? 'Ваш ответ на пробе: ' + LETTERS[p.answers[it.id]] + '. Теперь — как к ответу приходят шаг за шагом.' : 'Пройдём задание так, как его стоит решать на экзамене.' }),
        lessonItem(L, it, view, 'show', redraw));
      const ol = h('ol', { class: 'wsteps' }, W.steps.slice(0, open).map((s, i) => h('li', { class: 'card wstep' + (i === open - 1 ? ' new' : '') },
        h('span', { class: 'n', text: i + 1 }), h('div', {}, h('b', { text: s.title }), h('p', {}, mixed(s.text)), s.mark ? h('p', { class: 'muted' }, 'Смотрим на: ', he('bdi', s.mark, { class: 'mark' })) : null))));
      box.append(ol);
      if (!all) box.append(h('div', { class: 'row-left' }, btn('Следующий шаг (' + (open + 1) + ' из ' + n + ')', () => { p.wstep = open + 1; lpSave(L, p); redraw(); }, 'btn primary'), btn('Показать все шаги', () => { p.wstep = n; lpSave(L, p); redraw(); }, 'btn ghost small')));
      else {
        if (W.takeaway) box.append(h('div', { class: 'card takeaway' }, h('b', { text: '🔑 Что унести из примера' }), h('p', {}, mixed(W.takeaway))));
        box.append(lessonFeedback(L, it, W.review, p.answers[it.id] ?? null, { open: true }));
      }
      return box;
    }
    if (L.kind === 'W' && (stage === 'practice' || stage === 'check')) return writingTask(L, p, stage, redraw, box, h2);
    if (stage === 'guided' || stage === 'practice') {
      const list = items(stage), pos = Math.min(list.length - 1, p.pos[stage] || 0), it = list[pos];
      const right = list.filter(x => p.reviews[x.id] && p.reviews[x.id].correct === p.answers[x.id]).length, checkedN = list.filter(x => p.reviews[x.id]).length;
      box.append(h2(stage === 'guided' ? 'С подсказкой' : 'Сам'),
        h('p', { class: 'lead', text: stage === 'guided' ? 'Подсказки идут лесенкой: как подойти → где искать → убрать два варианта. Перевод и шпаргалка — под рукой. Это не штраф: так закрепляется метод.' : 'Теперь сами: подсказок нет, но перевод слов и шпаргалка доступны. Задайте себе вопрос урока: ' + L.idea.question }));
      const qmap = h('div', { class: 'qmap', role: 'group', 'aria-label': 'Задания этапа' }, list.map((x, i) => {
        const rv = p.reviews[x.id], st = rv ? (rv.correct === p.answers[x.id] ? ' right' : ' wrong') : p.answers[x.id] !== undefined ? ' answered' : '';
        return h('button', { type: 'button', class: 'qdot' + st, 'aria-current': i === pos ? 'true' : null, 'aria-label': 'Задание ' + (i + 1), onclick: () => { p.pos[stage] = i; lpSave(L, p); redraw(); } }, String(i + 1));
      }), h('span', { class: 'muted qmap-score', text: checkedN ? 'Верно ' + right + ' из ' + checkedN : '' }));
      box.append(qmap, lessonItem(L, it, p, stage, redraw));
      const nextNav = h('div', { class: 'qnav' }, pos > 0 ? btn('← Предыдущее', () => { p.pos[stage] = pos - 1; lpSave(L, p); redraw(); }) : h('span'),
        pos < list.length - 1 ? btn('Следующее →', () => { p.pos[stage] = pos + 1; lpSave(L, p); redraw(false); }, p.reviews[it.id] ? 'btn primary' : 'btn') : null);
      box.append(nextNav);
      return box;
    }
    if (stage === 'check') {
      const list = items('check'), g = p.grade && Object.keys(p.grade.reviews || {}).length ? p.grade : null;
      box.append(h2('Проверка'));
      if (!g) {
        const answered = list.filter(x => p.answers[x.id] !== undefined).length;
        box.append(h('p', { class: 'lead', text: list.length + ' ' + plural(list.length, 'новое задание', 'новых задания', 'новых заданий') + ' без подсказок и шпаргалки. Разбор — после того как ответите на все. Освоено — от ' + L.pass + ' верных из ' + list.length + '.' }));
        list.forEach((it, i) => box.append(h('div', { class: 'check-item' }, h('p', { class: 'qkind', text: 'Задание ' + (i + 1) + ' из ' + list.length }), lessonItem(L, it, p, 'check', redraw, { noPassage: i > 0 && list[i - 1].text === it.text }))));
        box.append(h('div', { class: 'card submit-row' }, h('span', { class: 'muted', text: 'Отвечено ' + answered + ' из ' + list.length }),
          btn('Сдать проверку', async e => {
            const b = e.currentTarget; b.disabled = true;
            try {
              const answers = Object.fromEntries(list.filter(x => p.answers[x.id] !== undefined).map(x => [x.id, p.answers[x.id]]));
              const r = await lpost(L, 'grade', { answers });
              p.grade = { correct: r.correct, total: r.total, pass: r.pass, passed: r.passed, reviews: r.reviews, at: Date.now() };
              if (r.passed) p.done = true;
              lpSave(L, p); announce(r.passed ? 'Освоено' : 'Пока не освоено'); redraw(false); scrollTo(0, 0);
            } catch { toast('Не удалось проверить — попробуйте ещё раз'); b.disabled = false; }
          }, 'btn primary', { disabled: answered ? null : true })));
        return box;
      }
      const pc = pct(g.correct, g.total);
      box.append(h('div', { class: 'card score' },
        h('div', { class: 'ring', style: '--p:' + pc, role: 'img', 'aria-label': g.correct + ' из ' + g.total }, h('div', {}, h('b', { text: g.correct + '/' + g.total }), h('small', { text: 'верно' }))),
        h('div', {}, h('h2', { text: g.passed ? '✓ Освоено' : 'Пока не освоено' }),
          h('p', { text: g.passed ? 'Метод работает и без подсказок. Дальше — итог урока и задания тренажёра.' : 'Порог — ' + g.pass + ' из ' + g.total + '. Посмотрите разбор ниже, повторите шпаргалку и пройдите проверку ещё раз.' }),
          h('div', { class: 'row-left' }, g.passed ? btn('Итог урока →', () => go('summary'), 'btn primary small') : null,
            btn('Пройти проверку ещё раз', () => { for (const x of list) delete p.answers[x.id]; p.grade = p.grade.passed ? { ...p.grade, reviews: {} } : null; lpSave(L, p); redraw(false); }, g.passed ? 'btn small' : 'btn primary small')))));
      const weakTopics = [...new Set(list.filter(x => g.reviews[x.id] && g.reviews[x.id].correct !== g.reviews[x.id].selected).map(x => x.topic).filter(Boolean))];
      if (!g.passed && weakTopics.length) box.append(h('div', { class: 'card repeat' }, h('b', { text: 'Что повторить' }), h('div', { class: 'row-left' }, weakTopics.map(t => btn('📋 ' + t, e => sheetModal(L, t, e.currentTarget), 'btn small')),
        btn('← Ещё раз «Сам»', () => go('practice'), 'btn small ghost'))));
      list.forEach((it, i) => {
        const rv = g.reviews[it.id];
        const view = { ...p, reviews: { [it.id]: rv }, answers: { [it.id]: rv.selected ?? undefined }, hints: {}, ctx: {} };
        box.append(h('div', { class: 'check-item' }, h('p', { class: 'qkind', text: 'Задание ' + (i + 1) }), lessonItem(L, it, view, 'show', redraw, { noPassage: i > 0 && list[i - 1].text === it.text })));
      });
      return box;
    }
    if (stage === 'summary') {
      box.append(h2('Итог'), h('div', { class: 'card remember' }, h('h3', { text: '🔑 Что запомнить' }), h('ul', {}, L.idea.remember.map(r => h('li', {}, mixed(r))))));
      const g = p.grade;
      if (L.items.some(i => i.stage === 'check')) box.append(h('div', { class: 'card result-line' }, g
        ? h('p', {}, h('b', { text: g.passed ? '✓ Урок освоен' : 'Проверка пока не пройдена' }), ' · верно ' + g.correct + ' из ' + g.total + (g.passed ? '' : ', порог ' + g.pass))
        : h('p', { text: 'Проверка ещё не пройдена — без неё урок не засчитывается.' }), !g || !g.passed ? btn('К проверке', () => go('check'), 'btn small primary') : null));
      const i = course.lessons.findIndex(l => l.slug === L.slug), nl = course.lessons[i + 1];
      const sets = L.kind === 'X' ? catalog.filter(e => e.kind === 'diagnostic') : catalog.filter(e => e.kind === 'section' && (e.sections || []).some(sc => sc.kind === L.kind));
      const fresh = sets.filter(e => !results().some(r => r.exam === e.slug));
      const pick = (fresh.length ? fresh : sets).slice(0, 3);
      const next = h('div', { class: 'card next-steps' }, h('h3', { text: 'Что дальше' }));
      if (nl) next.append(h('p', {}, 'Следующий урок: ', h('b', { text: nl.title.ru }), ' — ', h('span', { class: 'muted', text: nl.goal.replace(/^После урока вы /, 'вы ') })), h('div', { class: 'row-left' }, lessonLink(nl, 'Следующий урок →', 'btn primary small')));
      else next.append(h('p', { text: 'Это последний урок курса. Дальше — пробный экзамен по времени.' }));
      if (pick.length) next.append(h('p', { class: 'muted', text: L.kind === 'X' ? 'Чтобы понять, с чего начать, пройдите короткую диагностику.' : 'Закрепите в тренажёре: те же навыки в заданиях формата экзамена.' }),
        h('div', { class: 'row-left' }, pick.map((e, j) => btn((L.kind === 'X' ? '🧭 ' : '💡 ') + titleOf(e), ev => startSheet(e, L.kind === 'X' ? 'exam' : 'practice', ev.currentTarget), j || nl ? 'btn small' : 'btn primary small'))));
      next.append(h('div', { class: 'row-left' }, h('a', { class: 'btn small ghost', href: '/yael#sheets' }, '📋 Мои шпаргалки'), h('a', { class: 'btn small ghost', href: '/yael#lessons' }, 'Все уроки')));
      box.append(next);
      return box;
    }
    return box;
  }

  function writingTask(L, p, st, redraw, box, h2) {
    const t = L.writing.tasks.find(x => x.stage === st);
    const shown = p.hintOpen[st] || 0, text = p.essay[st] || '', rub = p.rubric[st] || {};
    box.append(h2(st === 'practice' ? 'Сам: сочинение по плану' : 'Проверка: сочинение на время'),
      h('p', { class: 'lead', text: st === 'practice' ? 'Напишите своё сочинение по плану из шпаргалки. Подсказки — по одной, если застряли.' : 'Как на экзамене: ' + (t.minutes ? t.minutes + ' минут, ' : '') + 'без подсказок. Потом проверьте себя по чек-листу.' }),
      h('div', { class: 'card qcard' }, h('p', { class: 'qkind', text: t.title }), he('p', t.he, { class: 'stem' }), t.ru ? h('p', { class: 'tr-line', text: t.ru }) : null));
    if (t.hints.length) {
      box.append(h('div', { class: 'hints' }, t.hints.slice(0, shown).map((x, i) => h('div', { class: 'hint-card' }, h('span', { class: 'ico', 'aria-hidden': 'true', text: '💡' }), h('div', {}, h('b', { text: 'Подсказка ' + (i + 1) }), h('p', {}, mixed(x)))))),
        shown < t.hints.length ? btn('💡 Подсказка ' + (shown + 1) + ' из ' + t.hints.length, () => { p.hintOpen[st] = shown + 1; lpSave(L, p); redraw(); }, 'chip hint') : null);
    }
    if (st === 'check' && t.minutes) {
      const clock = h('span', { class: 'tag', text: '⏱ ' + t.minutes + ':00' });
      const startAt = p.timer?.[st];
      const tick = () => { const left = Math.max(0, t.minutes * 60 - Math.floor((Date.now() - startAt) / 1000)); clock.textContent = left ? '⏱ ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0') : '⏱ Время вышло'; };
      if (startAt) { tick(); lessonTimer = setInterval(tick, 1000); }
      box.append(h('div', { class: 'row-left' }, clock, startAt ? null : btn('Засечь ' + t.minutes + ' мин', () => { p.timer = { ...(p.timer || {}), [st]: Date.now() }; lpSave(L, p); redraw(); }, 'btn small')));
    }
    const count = h('p', { class: 'muted' });
    const area = h('textarea', { class: 'essay', dir: 'rtl', lang: 'he', spellcheck: 'false', autocomplete: 'off', maxlength: '12000', 'aria-label': 'Ваш текст на иврите' });
    area.value = text;
    const upd = () => { count.textContent = 'Слов: ' + (area.value.match(WORD) || []).length + ' · ориентир 100–130'; };
    area.addEventListener('input', () => { p.essay[st] = area.value; lpSave(L, p); upd(); });
    upd();
    box.append(area, count);
    const rubric = h('div', { class: 'card rubric' }, h('h3', { text: 'Чек-лист' }), L.writing.rubric.map((r, i) => {
      const cb = h('input', { type: 'checkbox' }); cb.checked = Boolean(rub[i]);
      cb.addEventListener('change', () => { p.rubric[st] = { ...(p.rubric[st] || {}), [i]: cb.checked }; lpSave(L, p); });
      return h('label', {}, cb, h('span', {}, h('b', { text: r.title + '. ' }), mixed(r.question), r.example ? h('span', { class: 'muted' }, ' ', mixed(r.example)) : null));
    }));
    box.append(rubric);
    return box;
  }

  // ---------- my cheat sheets: every lesson's sheet on one page, for the last evenings before the exam ----------
  async function sheetsView() {
    clearInterval(lessonTimer);
    document.title = 'Мои шпаргалки · YAEL';
    app.replaceChildren(h('div', { class: 'card empty', style: 'margin-top:40px', text: 'Собираю шпаргалки…' }));
    const list = await Promise.all(course.lessons.map(l => loadLesson(l.slug).catch(() => null)));
    const toc = h('nav', { class: 'sheets-toc', 'aria-label': 'Уроки' }, list.filter(Boolean).map(L => h('a', { class: 'chip', href: '#sheet-' + L.slug, onclick: e => { e.preventDefault(); document.getElementById('sheet-' + L.slug)?.scrollIntoView({ behavior: 'smooth' }); } }, L.title.ru)));
    app.replaceChildren(h('div', { class: 'lesson-page sheets-page' },
      h('header', { class: 'lesson-head' }, h('a', { class: 'back', href: '/yael#lessons' }, '← Все уроки'), h('div', { class: 'kicker', text: 'Повторение перед экзаменом' }), h('h1', { text: 'Мои шпаргалки' }),
        h('p', { class: 'lead', text: 'Все сигналы, конструкции и ловушки курса на одной странице. Пробегите её накануне экзамена.' }),
        h('div', { class: 'row-left' }, btn('🖨 Распечатать', () => print(), 'btn small'))),
      toc,
      list.filter(Boolean).map(L => h('section', { class: 'card sheet-lesson', id: 'sheet-' + L.slug },
        h('div', { class: 'sheet-lesson-h' }, h('div', {}, h('div', { class: 'kicker', text: (PART_ICON[L.part] || '') + ' ' + (L.partTitle || '') }), h('h2', { text: L.title.ru })), lessonLink(L, 'Открыть урок', 'btn small ghost')),
        h('p', { class: 'idea' }, mixed(L.idea.text)), sheetView(L)))));
    scrollTo(0, 0);
  }

  // =====================================================================================================
  // ROUTER + boot
  // =====================================================================================================
  async function route() {
    const id = (location.pathname.match(/^\/yael\/attempt\/([\w-]+)\/?$/) || [])[1];
    const local = (location.hash.match(/run=([a-z0-9-]+)\.(exam|practice)/) || []);
    if (id) {
      try { runner(serverRun((await request(API + '/attempts/' + id)).attempt)); saveState('Сохраняется автоматически', 'saved'); }
      catch (e) {
        app.replaceChildren(h('div', { class: 'card empty', style: 'margin-top:40px' }, h('h2', { text: e.status === 404 ? 'Попытка не найдена' : e.status === 401 ? 'Нужно войти' : 'Не удалось открыть попытку' }),
          h('p', { text: e.status === 404 ? 'Она недоступна в этом аккаунте.' : e.status === 401 ? 'Сеанс закончился. Войдите в LinguistPro и откройте попытку снова.' : 'Проверьте связь и обновите страницу.' }),
          h('a', { class: 'btn primary', href: e.status === 401 ? '/library.html#cloud' : '/yael' }, e.status === 401 ? 'Войти' : 'К тренажёру')));
      }
      return;
    }
    const lm = location.hash.match(/^#lesson=([a-z0-9-]+)(?:\/([a-z]+))?/);
    if (lm) return lessonView(lm[1], lm[2]);
    const dm = location.hash.match(/^#draft=([a-z0-9-]+)(?:\/([a-z]+))?/);
    if (dm) return lessonView(dm[1], dm[2], true);
    if (location.hash === '#sheets') return sheetsView();
    clearInterval(lessonTimer);
    if (local[1]) {
      const saved = store.get(localKey(local[1], local[2]), null);
      if (saved) { saved.exam = catalog.find(e => e.slug === local[1]) || { slug: local[1] }; return runner(saved); }
      window.history.replaceState(null, "", "/yael");
    }
    clearInterval(timerTick);
    home();
  }
  addEventListener('hashchange', () => { if (!location.pathname.startsWith('/yael/attempt/')) route(); });
  (async () => {
    try { const x = await request('/api/auth/me'); csrf = x.csrf || null; me = x.user || (x.id ? x : null); if (me && !me.id && x.id) me = { id: x.id }; }
    catch { me = null; }
    if (me) {
      // Device storage is scoped per account, so two people on one browser do not mix words or progress.
      let hsh = 0; for (const c of String(me.id || 'acct')) hsh = (hsh * 31 + c.charCodeAt(0)) >>> 0;
      scope = 'u' + hsh.toString(36);
    }
    const [cat, hist] = await Promise.allSettled([request(API + '/exams'), me ? request(API + '/attempts') : Promise.resolve({ attempts: [] }), refreshCourse(), pullProgress()]);
    catalog = cat.status === 'fulfilled' ? cat.value.exams : [];
    if (me) { try { mistakes = await request(API + '/mistakes'); } catch { /* optional */ } }
    attemptsList = hist.status === 'fulfilled' ? hist.value.attempts : [];
    if (cat.status !== 'fulfilled' && !location.pathname.startsWith('/yael/attempt/')) saveState('Каталог временно недоступен', 'error', ['Обновить', () => location.reload()]);
    route();
  })();
})();
