'use strict';
// Lesson shell (docs/planning/YAEL_TRAINER_V2.md): the lessons are self-contained pages with their own engine.
// This adds what makes them part of the trainer: the step counter, the return link to a result, the progress the
// trainer's home shows (lp-yael:<scope>:lessons) and, at the end, the trainer sets that practise the same skill.
(() => {
  const me = document.currentScript, d = me ? me.dataset : {};
  const nav = document.getElementById('nav'), view = document.getElementById('view');
  const lesson = d.lesson || '', key = 'lp-yael:' + (d.scope || 'guest') + ':lessons';
  let sets = []; try { sets = JSON.parse(d.sets || '[]'); } catch { sets = []; }

  const ret = new URLSearchParams(location.search).get('return');
  const back = document.getElementById('yael-back');
  if (back && ret && /^[A-Za-z0-9_-]{12,90}$/.test(ret)) { back.href = '/yael/attempt/' + encodeURIComponent(ret); back.textContent = '← К результату'; }

  const counter = document.createElement('p');
  counter.className = 'lesson-step'; counter.setAttribute('aria-hidden', 'true');
  if (nav) nav.before(counter);

  const next = document.createElement('section');
  next.className = 'lesson-next'; next.setAttribute('aria-label', 'Закрепить в тренажёре');
  view?.after(next);

  function readAll() { try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch { return {}; } }
  function update() {
    if (!nav) return;
    const steps = [...nav.querySelectorAll('button')];
    const step = Math.max(0, steps.findIndex(b => b.getAttribute('aria-current') === 'step'));
    const last = step === steps.length - 1;
    counter.textContent = steps.length ? 'Шаг ' + (step + 1) + ' из ' + steps.length : '';
    steps.forEach((b, i) => b.classList.toggle('passed', i < step));
    // A phone shows a few steps at a time: keep the current one in view without moving the page.
    const cur = steps[step];
    if (cur && nav.scrollWidth > nav.clientWidth) nav.scrollLeft += cur.getBoundingClientRect().left - nav.getBoundingClientRect().left - (nav.clientWidth - cur.offsetWidth) / 2;
    const all = readAll(), was = all[lesson] || {};
    const done = Boolean(was.done || (last && view && view.querySelector('.summary')));
    all[lesson] = { step, steps: steps.length, label: steps[step]?.textContent.trim() || '', done, at: Date.now() };
    try { localStorage.setItem(key, JSON.stringify(all)); } catch { /* no storage: progress lives in the lesson only */ }
    paintNext(last || done);
  }
  function paintNext(show) {
    next.hidden = !show || !sets.length;
    if (next.hidden) return;
    next.replaceChildren();
    const h = document.createElement('h2'); h.textContent = 'Закрепите в тренажёре';
    const p = document.createElement('p'); p.textContent = 'Тот же навык — в заданиях формата экзамена, с подсказками и разбором.';
    const row = document.createElement('div'); row.className = 'lesson-next-row';
    sets.forEach((s, i) => {
      const a = document.createElement('a');
      a.className = 'btn small' + (i ? '' : ' primary'); a.href = '/yael#exam=' + encodeURIComponent(s.slug); a.textContent = s.title;
      row.append(a);
    });
    next.append(h, p, row);
  }
  if (nav) new MutationObserver(update).observe(nav, { subtree: true, attributes: true, attributeFilter: ['aria-current'], childList: true });
  if (view) new MutationObserver(() => requestAnimationFrame(update)).observe(view, { childList: true });
  update();
})();
