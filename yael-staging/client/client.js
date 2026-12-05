'use strict';
// YAEL trainer v2 (docs/planning/YAEL_TRAINER_V2.md). One page: home (catalog, progress, words, lessons, about),
// runner (exam | practice with the hint ladder and the context layer) and result (score, next step, review).
// Guests run everything locally through stateless endpoints; an account keeps attempts on the server.
(() => {
  const app = document.getElementById('app'), saveEl = document.getElementById('save-status'), live = document.getElementById('announce');
  const API = '/api/yael';
  const KIND = {
    C: { ru: 'Завершение предложений', he: 'השלמת משפטים', lesson: '01', icon: '🧩' },
    R: { ru: 'Переформулирование', he: 'ניסוח מחדש', lesson: '02', icon: '🔁' },
    G: { ru: 'Понимание прочитанного', he: 'הבנת הנקרא', lesson: '03', icon: '📖' },
  };
  // Lessons (yael-staging/lessons/*.html): what each teaches and which trainer section it prepares for.
  // Progress comes from lesson-shell.js, which mirrors the lesson's current step into lp-yael:<scope>:lessons.
  const LESSONS = [
    { n: '01', kind: 'C', icon: '🧩', title: 'Связки и логика предложения', he: 'מילות קישור', min: 30, learn: ['причина и следствие', 'уступка и контраст', 'условие'] },
    { n: '02', kind: 'R', icon: '🔁', title: 'Переформулирование без подмены смысла', he: 'ניסוח מחדש', min: 30, learn: ['охват: все / часть / только', 'отрицание', 'направление причины'] },
    { n: '03', kind: 'G', icon: '📖', title: 'Чтение: найди опору в тексте', he: 'הבנת הנקרא', min: 35, learn: ['строка-доказательство', 'роль связки в тексте', 'вывод не сильнее текста'] },
    { n: '04', kind: 'W', icon: '✍️', title: 'Письменная мастерская', he: 'חיבור', min: 40, learn: ['позиция', 'два довода', 'связки и вывод'] }];
  const GROUPS = [['diagnostic', 'Диагностика', 'С чего начать: короткий набор по всем разделам'], ['section', 'Тренировка по разделам', 'Один навык за раз — с подсказками и разбором'],
    ['mock', 'Пробные экзамены', 'Все разделы и время, как на экзамене']];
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
      gloss ? h('p', { text: gloss }) : h('p', { class: 'muted', text: 'Перевода в контексте для этого слова пока нет.' }),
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
    const s = String(text || ''); let at = 0, j = 0;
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
  const rowGloss = row => row && Array.isArray(row.gloss) ? (j => row.gloss[j] || '') : (() => '');
  const mapGloss = map => (j, w) => { const k = strip(w); if (map[k]) return map[k]; for (const [key, val] of Object.entries(map || {})) if (strip(key) === k || (k.length > 2 && k.endsWith(strip(key)) && /^[והבלמשכ]{1,2}$/.test(k.slice(0, k.length - strip(key).length)))) return val; return ''; };

  // =====================================================================================================
  // RUN: one pass through an exam, on the server (account) or on this device (guest)
  // =====================================================================================================
  function serverRun(a) {
    const ex = catalog.find(x => x.slug === a.exam) || { slug: a.exam, title: { ru: a.exam === 'diagnostic' ? 'Стартовая диагностика' : a.exam === 'mistakes' ? 'Работа над ошибками' : a.exam } };
    return { kind: 'server', id: a.id, exam: ex, mode: a.mode, bank: a.bank, kinds: a.kinds || {}, answers: { ...a.answers }, support: a.support || {}, help: a.help || {},
      withWriting: a.withWriting, essay: a.essay || '', status: a.status, result: a.result, revision: a.revision, timeLimit: a.timeLimit, startedAt: Date.parse(a.createdAt) };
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
  function adopt(run, a) { run.revision = a.revision; run.support = a.support || run.support; run.help = a.help || run.help; run.status = a.status; if (a.status === 'submitted') { run.bank = a.bank; run.result = a.result; run.answers = a.answers; } }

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
      const diag = catalog.find(e => e.kind === 'diagnostic') || catalog[0];
      if (!diag) return null;
      return diag.kind === 'diagnostic' ? { ex: diag, mode: 'exam', title: 'Начните с диагностики', text: 'Короткий набор по всем разделам без таймера. По результату подскажем, что тренировать.' }
        : { ex: diag, mode: 'practice', title: 'Начните с тренировки', text: '«' + titleOf(diag) + '» — с подсказками и разбором каждого ответа. Потом подскажем, что дальше.' };
    }
    const [weak, a] = kinds[0];
    const sections = catalog.filter(e => e.kind === 'section' && e.sections.some(s => s.kind === weak));
    const ex = sections.find(e => !done.has(e.slug)) || sections.sort((x, y) => (bestOf(x.slug) ?? 0) - (bestOf(y.slug) ?? 0))[0];
    if (pct(a.correct, a.total) >= 85) {
      const mock = catalog.find(e => e.kind === 'mock' && !done.has(e.slug)) || catalog.find(e => e.kind === 'mock');
      if (mock) return { ex: mock, mode: 'exam', title: 'Готовы к пробному экзамену', text: 'Все разделы держатся уверенно. Проверьте себя по времени.' };
    }
    return ex ? { ex, mode: 'practice', title: 'Следующий шаг: ' + KIND[weak].ru.toLowerCase(), text: 'Здесь пока больше всего ошибок (' + pct(a.correct, a.total) + '% верно). Потренируйтесь с подсказками.', lesson: KIND[weak].lesson } : null;
  }
  function drafts() {
    if (me) return attemptsList.filter(a => a.status === 'draft');
    const out = [];
    for (const ex of catalog) for (const mode of ['practice', 'exam']) { const r = store.get(localKey(ex.slug, mode), null); if (r && r.status === 'draft' && Object.keys(r.answers || {}).length) out.push({ exam: ex.slug, mode, local: true }); }
    return out;
  }
  const resume = d => d.local ? (() => { location.hash = 'run=' + d.exam + '.' + d.mode; route(); }) : (() => location.assign('/yael/attempt/' + encodeURIComponent(d.id)));

  function examCard(ex, highlight) {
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
  // ---------- lessons: one card per skill, with the step reached and the trainer section it leads to ----------
  function lessonsPanel() {
    const prog = store.get(scoped('lessons'), {});
    return h('div', { class: 'lessons' }, LESSONS.map(L => {
      const p = prog[L.n] || null, done = !!(p && p.done), started = !!p && !done;
      const sets = catalog.filter(x => x.kind === 'section' && (x.sections || []).some(sc => sc.kind === L.kind));
      const set = sets.find(x => !results().some(r => r.exam === x.slug)) || sets[0] || null;
      const state = done ? '✓ Пройден' : started ? 'Шаг ' + (p.step + 1) + ' из ' + p.steps + (p.label ? ' · ' + p.label : '') : 'Не начат';
      const card = h('article', { class: 'card lesson' + (done ? ' done' : '') },
        h('div', { class: 'lesson-top' }, h('span', { class: 'lesson-icon', 'aria-hidden': 'true', text: L.icon }),
          h('div', {}, h('div', { class: 'lesson-meta', text: 'Урок ' + L.n + ' · ' + L.min + ' мин' }), h('h3', { text: L.title }), h('span', { class: 'lesson-he', lang: 'he', dir: 'rtl', text: L.he }))),
        h('ul', { class: 'lesson-learn' }, L.learn.map(t => h('li', { text: t }))),
        h('div', { class: 'lesson-progress' }, h('div', { class: 'bar', role: 'img', 'aria-label': state }, h('span', { style: 'width:' + (done ? 100 : started ? Math.round(100 * p.step / Math.max(1, p.steps - 1)) : 0) + '%' })), h('small', { class: 'muted', text: state })),
        h('div', { class: 'row-left' },
          h('a', { class: 'btn small' + (done ? '' : ' primary'), href: '/yael/lesson/' + L.n }, done ? 'Повторить урок' : started ? 'Продолжить' : 'Открыть урок'),
          set ? btn(done ? 'Закрепить: ' + KIND[L.kind].ru.toLowerCase() : 'Сразу к заданиям', e => startSheet(set, 'practice', e.currentTarget), 'btn small ghost') : null));
      return card;
    }));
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
        rec.lesson ? h('a', { class: 'btn small', href: '/yael/lesson/' + rec.lesson }, 'Урок ' + rec.lesson) : null)) : null;
    nodes.push(h('div', { class: 'section-h' }, h('h2', { text: 'Мой прогресс' }), h('p', { text: results().length ? 'по последним попыткам' : 'появится после первой попытки' })),
      h('div', { class: 'card progress-panel' }, bars, next));
    // catalog
    if (!catalog.length) nodes.push(h('div', { class: 'card empty', text: 'Экзамены скоро появятся. Пока можно открыть уроки ниже.' }));
    for (const [kind, title, sub] of GROUPS) {
      const list = catalog.filter(e => e.kind === kind); if (!list.length) continue;
      nodes.push(h('div', { class: 'section-h' }, h('h2', { text: title }), h('p', { text: sub })), h('div', { class: 'grid' }, list.map(ex => examCard(ex, ex.slug === focusSlug))));
    }
    const wp = wordsPanel();
    if (wp) nodes.push(h('div', { class: 'section-h' }, h('h2', { text: 'Мои слова' }), h('p', { text: 'сохраняйте слова из заданий — повторение по интервалам' })), wp);
    nodes.push(h('div', { class: 'section-h', id: 'lessons' }, h('h2', { text: 'Уроки-шпаргалки' }), h('p', { text: 'по одному на каждый навык: пример → свои ответы → разбор → контроль' })), lessonsPanel());
    const ab = about(); ab.id = 'about'; nodes.push(h('div', { class: 'section-h' }, h('h2', { text: 'Об экзамене' })), ab);
    if (me && attemptsList.length) {
      const ul = h('ul', { class: 'list-plain history' });
      for (const a of attemptsList.slice(0, 12)) {
        const ex = exOf(a.exam); const date = new Intl.DateTimeFormat('ru', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(a.updatedAt));
        ul.append(h('li', {}, h('a', { href: '/yael/attempt/' + encodeURIComponent(a.id) }, (a.status === 'draft' ? 'Продолжить · ' : '') + titleOf(ex || { slug: a.exam }) + (a.mode === 'practice' ? ' · тренировка' : '')),
          h('span', { class: 'tag', text: a.score ? pct(a.score.correct, a.score.total) + '% · ' + date : date })));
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
    let pos = run.pos || store.get(posKey, null) || { b: 0, q: 0 };
    if (pos.b === 'W' && !run.withWriting) pos = { b: 0, q: 0 };
    if (pos.b !== 'W' && !blocks[pos.b]) pos = { b: 0, q: 0 };
    const total = blocks.reduce((n, b) => n + b.items.length, 0);
    const answered = () => blocks.reduce((n, b) => n + b.items.filter(q => run.answers[q.id] !== undefined).length, 0);
    const go = p => { pos = p; run.pos = p; store.set(posKey, p); if (run.kind === 'local') persistLocal(run); draw(); app.querySelector('.qcard,.writing')?.focus?.(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
    const timerEl = h('span', { class: 'timer', hidden: true, role: 'timer', 'aria-live': 'off' });
    let timeoutShown = false;
    clearInterval(timerTick);
    if (run.timeLimit) {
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
    function timeUp() {
      sheet([h('h2', { id: 'dlg-title', text: 'Время вышло' }),
        h('p', { text: 'На настоящем экзамене ответы уже собрали бы. Можно сдать сейчас или спокойно доделать — в результате отметим, что время превышено.' }),
        h('div', { class: 'row' }, btn('Доделать', () => dialog.close(), 'btn'), btn('Сдать сейчас', () => { dialog.close(); finish(); }, 'btn primary', { autofocus: true }))]);
    }
    function finishSheet(trigger) {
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
      const head = h('div', { class: 'run-head' },
        h('div', {}, h('h1', { text: titleOf(run.exam) })),
        h('div', { class: 'help-row' }, h('span', { class: 'mode-chip' + (practice ? '' : ' exam'), text: practice ? '💡 Тренировка' : '⏱ Экзамен' }), timerEl,
          h('a', { class: 'btn small ghost', href: '/yael', onclick: async e => { e.preventDefault(); await flush(run); location.href = '/yael'; } }, 'Выйти')));
      const tabs = h('nav', { class: 'tabs', 'aria-label': 'Разделы' });
      blocks.forEach((b, i) => {
        const k = kindOfBlock(run, b.id), done = b.items.filter(q => run.answers[q.id] !== undefined).length;
        tabs.append(h('button', { type: 'button', class: 'tab', 'aria-current': pos.b === i ? 'true' : null, onclick: () => go({ b: i, q: 0 }) }, (KIND[k]?.icon || '') + ' ' + b.title, h('small', { text: done + '/' + b.items.length })));
      });
      if (run.withWriting) tabs.append(h('button', { type: 'button', class: 'tab', 'aria-current': pos.b === 'W' ? 'true' : null, onclick: () => go({ b: 'W', q: 0 }) }, '✍ Сочинение', h('small', { text: run.essay.trim() ? '✓' : '' })));
      const dock = h('div', { class: 'dock' }, h('div', { class: 'wrap' }, h('span', { class: 'count', text: 'Отвечено ' + answered() + ' из ' + total }), btn('Завершить', e => finishSheet(e.currentTarget), answered() === total ? 'btn primary' : 'btn')));
      app.replaceChildren(h('div', { class: 'runner' }, head, tabs, pos.b === 'W' ? writingView() : questionView()), dock);
    }
    function writingView() {
      const w = run.bank.writing || {};
      const count = h('p', { class: 'muted' });
      const area = h('textarea', { class: 'essay', id: 'essay', dir: 'rtl', lang: 'he', spellcheck: 'false', autocomplete: 'off', maxlength: '12000' });
      area.value = run.essay;
      const upd = () => { const n = (run.essay.match(WORD) || []).length; count.textContent = 'Слов: ' + n + ' · ориентир 100–130'; };
      area.addEventListener('input', () => { run.essay = area.value; upd(); save(run, 600); });
      upd();
      return h('section', { class: 'card qcard writing', tabindex: '-1' }, h('div', { class: 'qtop' }, h('span', { class: 'qkind', text: '✍ ' + (w.title || 'Сочинение') })),
        he('p', w.he || '', { class: 'stem' }),
        h('div', { class: 'coach' }, h('span', { text: '🧭' }), h('div', {}, h('p', { text: 'План на 4 абзаца: позиция (לדעתי…) → два аргумента (ראשית… שנית…) → оговорка (עם זאת…) → вывод (לסיכום…). Автоматической оценки нет: после сдачи сверитесь с чек-листом.' }))),
        h('label', { for: 'essay', class: 'qkind' }, 'Ваш текст на иврите'), area, count,
        h('div', { class: 'qnav' }, btn('← К заданиям', () => go({ b: blocks.length - 1, q: blocks[blocks.length - 1].items.length - 1 })), btn('Завершить', e => finishSheet(e.currentTarget), 'btn primary')));
    }
    function questionView() {
      const block = blocks[pos.b], q = block.items[pos.q], k = kindOfBlock(run, block.id);
      const s = run.support[q.id] || {}, help = run.help[q.id] || {}, review = help.review, checked = Boolean(s.checked && review);
      const hints = help.hints || [];
      const focus = hints.find(x => x.focus)?.focus || '';
      const litLine = hints.find(x => x.line)?.line || 0;
      const elim = new Set(hints.find(x => x.eliminate)?.eliminate || []);
      const ctx = help.context;
      const glossFn = ctx && Object.keys(ctx.words || {}).length ? mapGloss(ctx.words) : null;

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
        block.lines.forEach((l, i) => {
          const line = h('div', { class: 'pline' + (litLine === i + 1 || evLines.has(l.id) ? ' lit' : ''), id: 'line-' + (i + 1) }, h('span', { class: 'no', text: i + 1 }),
            tokens(l.he, { focus, tag: 'div', gloss: glossFn, ev: evLines.has(l.id) }));
          const tr = review?.lines?.find(x => x.id === l.id)?.ru; if (tr) line.append(h('p', { class: 'tr', text: tr }));
          passage.append(line);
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
      const stemGloss = checked ? rowGloss(review.review?.[0]) : glossFn;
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
      const isLastQ = pos.q === block.items.length - 1, isLastB = pos.b === blocks.length - 1;
      const nav = h('div', { class: 'qnav' });
      nav.append(pos.q > 0 || pos.b > 0 ? btn('← Назад', () => go(pos.q > 0 ? { b: pos.b, q: pos.q - 1 } : { b: pos.b - 1, q: blocks[pos.b - 1].items.length - 1 })) : h('span'));
      const right = h('div', { class: 'help-row' });
      if (practice && !checked) {
        checkBtn = btn('Проверить', async e => {
          const b = e.currentTarget; b.disabled = true;
          try { const rv = await askCheck(run, q.id); if (rv) announce(rv.correct === run.answers[q.id] ? 'Верно' : 'Неверно'); draw(); } catch { toast('Не удалось проверить — попробуйте ещё раз'); b.disabled = false; }
        }, 'btn primary', { disabled: run.answers[q.id] === undefined ? true : null });
        right.append(btn(isLastQ && isLastB && !run.withWriting ? 'Пропустить' : 'Пропустить →', () => next(), 'btn ghost'), checkBtn);
      } else {
        right.append(isLastQ && isLastB && !run.withWriting ? btn('Завершить', e => finishSheet(e.currentTarget), 'btn primary') : btn(isLastQ ? (isLastB ? 'К сочинению →' : 'Следующий раздел →') : 'Дальше →', () => next(), 'btn primary'));
      }
      nav.append(right); card.append(nav);
      function next() {
        if (!isLastQ) return go({ b: pos.b, q: pos.q + 1 });
        if (!isLastB) return go({ b: pos.b + 1, q: 0 });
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
    for (const l of review.lines || []) {
      const i = block.lines.findIndex(x => x.id === l.id);
      box.append(h('div', { class: 'evidence' }, h('div', { class: 'lbl', text: 'Опора в тексте · предложение ' + (i + 1) }), tokens(l.he, { gloss: rowGloss(l), ev: true }), l.ru ? h('p', { class: 'tr-line', text: l.ru }) : null));
    }
    const ol = h('ol');
    review.review.slice(1).forEach((r, j) => ol.append(h('li', { class: j === review.correct ? 'correct' : '' }, tokens(r.he || q.options[j], { tag: 'span', gloss: rowGloss(r) }), r.ru ? h('p', { class: 'tr-line', text: r.ru }) : null, h('p', {}, mixed(review.why[j])))));
    box.append(h('details', {}, h('summary', {}, 'Разобрать все четыре варианта'), ol));
    const k = kindOfBlock(run, block.id);
    if (!ok && KIND[k]) box.append(h('a', { href: '/yael/lesson/' + KIND[k].lesson + (run.id ? '?return=' + encodeURIComponent(run.id) : ''), class: 'qkind' }, '📘 Урок ' + KIND[k].lesson + ' по этому навыку'));
    return box;
  }

  // =====================================================================================================
  // RESULT
  // =====================================================================================================
  function result(run, focusBlock) {
    clearInterval(timerTick);
    document.title = 'Результат · ' + titleOf(run.exam) + ' · YAEL';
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
          KIND[weak.kind] ? h('a', { class: 'btn small', href: '/yael/lesson/' + KIND[weak.kind].lesson + (run.id ? '?return=' + encodeURIComponent(run.id) : '') }, 'Урок ' + KIND[weak.kind].lesson) : null));
    } else {
      const mock = catalog.find(e => e.kind === 'mock' && e.slug !== run.exam.slug);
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
      h('div', { class: 'body' }, block.lines.map((l, i) => h('div', { class: 'pline' }, h('span', { class: 'no', text: i + 1 }), h('div', {}, tokens(l.he, { tag: 'div', gloss: rowGloss(l) }), l.ru ? h('p', { class: 'tr-line', text: l.ru }) : null))))));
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
    for (const m of q.evidence || []) {
      const li = block.lines.findIndex(l => l.id === m.line), l = block.lines[li]; if (!l) continue;
      card.append(h('div', { class: 'evidence' }, h('div', { class: 'lbl', text: 'Опора в тексте · предложение ' + (li + 1) }), tokens(l.he, { gloss: rowGloss(l), ev: true }), l.ru ? h('p', { class: 'tr-line', text: l.ru }) : null));
    }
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
  function writingReview(run) {
    const w = run.bank.writing, txt = run.essay.trim();
    const card = h('article', { class: 'card review-item' }, h('h3', { text: '✍ ' + w.title }), he('p', w.he), w.ru ? h('p', { class: 'tr-line', text: w.ru }) : null);
    if (!txt) { card.append(h('p', { text: 'Сочинение не написано. Его можно потренировать в уроке 04.' }), h('a', { href: '/yael/lesson/04' }, 'Урок 04 · Письменная мастерская')); return card; }
    card.append(h('div', { class: 'writing-out', lang: 'he', dir: 'rtl', text: txt }), h('p', { class: 'muted', text: 'Слов: ' + (txt.match(WORD) || []).length + '. Автоматической оценки нет — пройдитесь по чек-листу.' }));
    const rub = h('div', { class: 'rubric' });
    for (const r of w.rubrics || []) rub.append(h('label', {}, h('input', { type: 'checkbox' }), h('span', {}, h('b', { text: r.title + '. ' }), r.question, r.example ? h('span', { class: 'muted' }, ' ', he('bdi', r.example)) : null)));
    card.append(rub);
    if ((w.angles || []).length) card.append(h('details', {}, h('summary', {}, 'Возможные аргументы (не ключ)'), (w.angles || []).map(a => h('div', { class: 'evidence' }, h('div', { class: 'lbl', text: a.label }), he('p', a.he), a.ru ? h('p', { class: 'tr-line', text: a.ru }) : null))));
    return card;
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
    const [cat, hist] = await Promise.allSettled([request(API + '/exams'), me ? request(API + '/attempts') : Promise.resolve({ attempts: [] })]);
    catalog = cat.status === 'fulfilled' ? cat.value.exams : [];
    if (me) { try { mistakes = await request(API + '/mistakes'); } catch { /* optional */ } }
    attemptsList = hist.status === 'fulfilled' ? hist.value.attempts : [];
    if (cat.status !== 'fulfilled' && !location.pathname.startsWith('/yael/attempt/')) saveState('Каталог временно недоступен', 'error', ['Обновить', () => location.reload()]);
    route();
  })();
})();
