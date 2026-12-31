'use strict';
// The button of «Сделать учебной»: the person's own helper makes a part, dot makes the whole book; one request, no windows in between.
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');

const SHA = 'a'.repeat(64);
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)); };
async function setup(t, { state = { status: 'none' }, whole = false, answers = {}, ...over } = {}) {
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>'), calls = [], dialogs = [], states = [];
  const old = {}, put = (name, value) => { old[name] = Object.getOwnPropertyDescriptor(globalThis, name); Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };
  const asked = name => () => { dialogs.push(name); return true; };
  put('window', window); put('document', document); put('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
  put('confirm', asked('confirm')); put('alert', asked('alert')); put('prompt', asked('prompt'));
  put('dispatchEvent', () => true); put('location', { href: 'https://lp.test/knowledge.html', search: '', hash: '' });
  put('fetch', async (url, init = {}) => {
    const key = (init.method || 'GET') + ' ' + String(url).replace('/api/me/library', '').replace(SHA, 'S');
    if (key.includes('/api/auth/me')) return Response.json({ ok: true, user: { id: 'u1' }, csrf: 'c' });
    calls.push(key);
    const a = answers[key]; const r = typeof a === 'function' ? await a() : a;
    return r?.error ? Response.json({ ok: false, error: r.error }, { status: r.code || 409 }) : Response.json({ ok: true, order: r });
  });
  t.after(() => { box.remove(); for (const [k, d] of Object.entries(old)) d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k]; });
  const { orderButton } = await import('../public/js/knowledge/cloud/order.mjs'), { bookOrder } = await import('../public/js/knowledge/cloud/course.mjs');
  const box = whole ? bookOrder({ sha: SHA, state, page: () => 3, pages: 9 }) : orderButton({ sha: SHA, state, onChange: s => states.push(s), ...over });
  document.body.append(box);
  const press = async text => { const b = [...box.querySelectorAll('button')].find(b => b.textContent === text); assert.ok(b, text + ' not in: ' + box.textContent); b.click(); return b; };
  return { box, calls, dialogs, states, press, text: () => box.textContent, buttons: () => [...box.querySelectorAll('button,a')].map(b => b.textContent) };
}

test('каждое состояние говорит простыми словами', async t => {
  for (const [name, state, words, actions] of [
    ['none', { status: 'none' }, [], ['Сделать учебной']],
    ['queued', { status: 'queued' }, ['Заказано, ждёт помощника'], ['Отменить']],
    ['taken', { status: 'taken' }, ['Помощник готовит урок'], []],
    ['failed', { status: 'failed', reason: 'текст повреждён' }, ['Помощник не смог: текст повреждён'], ['Повторить']],
    ['ready', { status: 'ready', textKey: 'assistant:x', next: 'queued' }, ['Следующая часть: ждёт помощника'], ['Открыть урок', 'Отменить']]
  ]) await t.test(name, async t => {
    const h = await setup(t, { state });
    for (const w of words) assert.ok(h.text().includes(w), w + ' not in: ' + h.text());
    assert.deepEqual(h.buttons(), actions);
  });
});

test('двойное нажатие: один запрос, ни одного окна', async t => {
  let answer; const h = await setup(t, { answers: { 'POST /books/S/order': () => new Promise(ok => { answer = ok; }) } });
  const b = await h.press('Сделать учебной'); b.click(); b.click();
  await settle(); assert.equal(h.calls.length, 1); assert.ok([...h.box.querySelectorAll('button')].every(b => b.disabled));
  answer({ status: 'queued' }); await settle();
  assert.match(h.text(), /Заказано, ждёт помощника/); assert.deepEqual(h.dialogs, []); assert.deepEqual(h.calls, ['POST /books/S/order']); assert.deepEqual(h.states, [{ status: 'queued' }]);
});

test('отказ остаётся у кнопки и не мешает нажать ещё раз', async t => {
  for (const [error, words] of [['NO_HEBREW', 'Здесь нет текста на иврите'], ['CLOUD_CONSENT_REQUIRED', null]]) await t.test(error, async t => {
    const h = await setup(t, { answers: { 'POST /books/S/order': { error } } });
    await h.press('Сделать учебной'); await settle();
    if (words) assert.ok(h.text().includes(words), h.text()); else assert.ok(h.box.querySelector('.lib-note').textContent.length > 5);
    assert.ok(!/[A-Z]{3,}_/.test(h.text()), h.text()); assert.deepEqual(h.buttons(), ['Сделать учебной']);
  });
});

test('dot успел взять заказ до отмены: показано настоящее состояние', async t => {
  const h = await setup(t, { state: { status: 'queued' }, answers: { 'POST /books/S/order/cancel': { error: 'ORDER_TAKEN' }, 'GET /books/S/order': { status: 'taken' } } });
  await h.press('Отменить'); await settle();
  assert.match(h.text(), /Помощник готовит урок/); assert.deepEqual(h.buttons(), []);
});

test('ученик без помощника получает ссылку на подключение', async t => {
  const h = await setup(t, { answers: { 'POST /books/S/order': { error: 'NO_CONNECTION' } } });
  await h.press('Сделать учебной'); await settle();
  assert.equal(h.box.querySelector('a').getAttribute('href'), '/assistant.html');
});

test('вся книга: слова каждого состояния', async t => {
  const lookAt = new Date(2026, 11, 31, 16, 45).toISOString(), reading = { orderId: 'ao_1', number: 2 };
  for (const [name, state, words, actions] of [
    ['none', { status: 'none' }, [], ['Сделать учебной (заказ dot)', 'Только страницы…']],
    ['active', { status: 'active', scope: 'book', ready: 0, percent: 0, lookAt }, ['Заказана вся книга', 'dot заглянет около 16:45'], ['Все части']],
    ['some ready', { status: 'active', scope: 'book', ready: 2, percent: 14, reading }, ['Готово частей: 2 · 14 %'], ['Читать часть 2', 'Все части']],
    ['stopped', { status: 'stopped', scope: 'book', ready: 0 }, ['Остановлено'], ['Все части']],
    ['pages ready', { status: 'done', scope: 'pages', ready: 1, reading }, ['Готово частей: 1'], ['Читать часть 2', 'Все части', 'Сделать всю книгу', 'Только страницы…']]
  ]) await t.test(name, async t => {
    const h = await setup(t, { whole: true, state });
    for (const w of words) assert.ok(h.text().includes(w), w + ' not in: ' + h.text());
    assert.deepEqual(h.buttons(), actions);
  });
});

test('вся книга: одно нажатие, один запрос; отказ остаётся у кнопки', async t => {
  let answer; const h = await setup(t, { whole: true, answers: { 'POST /books/S/order': () => new Promise(ok => { answer = ok; }) } });
  const b = await h.press('Сделать учебной (заказ dot)'); b.click(); b.click();
  await settle(); const posts = () => h.calls.filter(c => c.startsWith('POST')); assert.equal(posts().length, 1);
  answer({ error: 'BROKEN' }); await settle();
  assert.ok(h.box.querySelector('.lib-note').textContent.length > 5); assert.deepEqual(h.buttons(), ['Сделать учебной (заказ dot)', 'Только страницы…']); assert.deepEqual(h.dialogs, []);
});
