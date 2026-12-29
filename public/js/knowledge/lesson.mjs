// Only a confirmed, bounded selection crosses the local catalogue boundary.
// The server checks the account again, including when another tab changes it.
const copy = {
  ru: {
    heading: 'Личный урок', label: 'Название урока', title: 'Отрывок',
    body: 'В личное облако LinguistPro попадут только показанный текст, название урока, идентификаторы документа и издания, SHA-256 и место в тексте. Файл и путь останутся на устройстве. Публикации не будет.',
    assistant: 'Выбранный помощник получит название и строки для перевода, огласовок, двух транслитераций и разбора слов. Действуют условия вашего ИИ-сервиса.',
    connect: 'Помощник пока не подключён. Поручение останется в очереди до подключения.',
    setup: 'Подключить помощника', account: 'Откройте библиотеку заново в своём аккаунте.',
    cloud: 'Для доставки урока включите облачную копию текстов.', enable: 'Настроить облако',
    offline: 'Не удалось проверить доступ. Проверьте подключение и повторите попытку.', checking: 'Проверяем доступ…',
    size: 'Выберите до 24 000 знаков и до 1 000 строк.', hebrew: 'Для урока выберите отрывок на иврите.',
    cancel: 'Закрыть', send: 'Отправить личное поручение', invalid: 'Проверьте название и заново выберите отрывок.',
    queued: 'Поручение в очереди. Напишите помощнику «Выполни мои заказы LinguistPro». Готовый урок появится в «Моих материалах».',
    taken: 'Помощник уже взял это поручение.', failed: 'Помощник не завершил поручение. Проверьте его статус.',
    ready: 'Этот урок уже готов.', orders: 'Мои поручения', open: 'Открыть урок', full: 'Завершите одно из открытых поручений.',
    again: 'Попробовать снова', source: 'Привязка к оригиналу', printed: 'Печатная страница'
  },
  en: {
    heading: 'Private lesson', label: 'Lesson title', title: 'Excerpt',
    body: 'Only the text shown, lesson title, document and edition IDs, SHA-256 and location will go to your private LinguistPro cloud. The file and path stay on this device. Nothing will be published.',
    assistant: 'Your selected assistant will receive the title and lines for translation, vowel points, two transliterations and word meanings. Your AI service terms apply.',
    connect: 'No assistant is connected. The order will wait in your queue until you connect one.',
    setup: 'Connect an assistant', account: 'Reopen your library in your own account.',
    cloud: 'Enable cloud copies of texts to receive the lesson.', enable: 'Cloud settings',
    offline: 'Unable to check access. Check your connection and try again.', checking: 'Checking access…',
    size: 'Select up to 24,000 characters and 1,000 lines.', hebrew: 'Select a Hebrew passage for your lesson.',
    cancel: 'Close', send: 'Send private order', invalid: 'Check the title and select the excerpt again.',
    queued: 'Queued. Tell your assistant “Do my LinguistPro orders”. The lesson will appear in My materials.',
    taken: 'Your assistant has already taken this order.', failed: 'Your assistant did not complete this order. Check its status.',
    ready: 'Your lesson is ready.', orders: 'My orders', open: 'Open lesson', full: 'Complete one of your open orders first.',
    again: 'Try again', source: 'Source reference', printed: 'Printed page'
  },
  he: {
    heading: 'שיעור אישי', label: 'שם השיעור', title: 'קטע',
    body: 'רק הטקסט המוצג, שם השיעור, מזהי המסמך והמהדורה, SHA-256 והמיקום בטקסט יישמרו בענן האישי שלך ב־LinguistPro. הקובץ והנתיב יישארו במכשיר. דבר לא יפורסם.',
    assistant: 'העוזר הנבחר יקבל את השם ואת השורות לתרגום, לניקוד, לשני תעתיקים ולפירוש המילים. חלים תנאי שירות הבינה המלאכותית שלך.',
    connect: 'עדיין אין עוזר מחובר. ההזמנה תמתין בתור עד לחיבור.',
    setup: 'חיבור עוזר', account: 'יש לפתוח את הספרייה מחדש בחשבון שלך.',
    cloud: 'כדי לקבל את השיעור יש להפעיל גיבוי טקסטים בענן.', enable: 'הגדרות ענן',
    offline: 'לא ניתן לבדוק את הגישה. יש לבדוק את החיבור ולנסות שוב.', checking: 'בדיקת גישה…',
    size: 'יש לבחור עד 24,000 תווים ועד 1,000 שורות.', hebrew: 'יש לבחור קטע בעברית לשיעור.',
    cancel: 'סגירה', send: 'שליחת הזמנה אישית', invalid: 'יש לבדוק את השם ולבחור את הקטע מחדש.',
    queued: 'ההזמנה בתור. יש לבקש מהעוזר לבצע את ההזמנות שלך ב־LinguistPro. השיעור יופיע בחומרים שלי.',
    taken: 'העוזר כבר קיבל את ההזמנה.', failed: 'העוזר לא השלים את ההזמנה. יש לבדוק את מצבה.',
    ready: 'השיעור כבר מוכן.', orders: 'ההזמנות שלי', open: 'פתיחת השיעור', full: 'יש להשלים קודם אחת מההזמנות הפתוחות.',
    again: 'ניסיון נוסף', source: 'מיקום במקור', printed: 'עמוד מודפס'
  }
};

function node(tag, text, attrs = {}) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  return element;
}

const request = async (path, options = {}) => {
  const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', ...options });
  if (response.status === 401 || response.status === 403) throw Error('account');
  const data = await response.json();
  if (response.ok && data.ok) return data;
  if (/^CLOUD_(RE)?CONSENT_REQUIRED$/.test(data.error)) throw Error('cloud');
  if (data.error === 'OPEN_ORDERS_LIMIT') throw Error('full');
  if (data.error === 'ORDER_TOO_LONG') throw Error('size');
  if (data.error === 'INVALID_QUOTATION') throw Error('invalid');
  throw Error('offline');
};

export async function requestLesson({ ownerId, documentId, editionId, sha256, page,
  start = 0, end = page.text.length, lang = 'ru' }) {
  if (document.getElementById('lessonDialog')) return null;
  const t = copy[lang] || copy.ru;
  const text = page.text.slice(start, end);
  const knowledge = { documentId, editionId, sha256, anchor: page.anchor, start, end };
  if (page.endAnchor) knowledge.endAnchor = page.endAnchor;
  if (page.physical) knowledge.physical = page.physical;
  if (page.printed) knowledge.printed = String(page.printed);

  const dialog = node('dialog', '', { id: 'lessonDialog', 'aria-labelledby': 'lessonHeading', dir: lang === 'he' ? 'rtl' : 'ltr' });
  const heading = node('h2', t.heading, { id: 'lessonHeading', tabindex: '-1', autofocus: '' });
  const title = node('input', '', { id: 'lessonTitle', dir: 'auto', maxlength: '120', autocomplete: 'off' });
  const location = [page.anchor, page.endAnchor].filter(Boolean).join(' – ');
  title.value = t.title + ' · ' + location;
  const details = node('details');
  details.append(node('summary', t.source), node('code', [documentId, editionId, sha256, location,
    start + '–' + end, page.printed ? t.printed + ' ' + page.printed : ''].filter(Boolean).join('\n'), { dir: 'ltr' }));
  const preview = node('section');
  preview.append(node('label', t.label, { for: title.id }), title,
    node('blockquote', text.slice(0, 24000), { dir: 'auto', tabindex: '0' }), details, node('p', t.body), node('p', t.assistant));

  const status = node('p', t.checking, { role: 'status' });
  const link = node('a');
  const cancel = node('button', t.cancel, { type: 'button' });
  const send = node('button', t.send, { type: 'button', id: 'lessonSend' });
  const actions = node('footer');
  link.hidden = true;
  send.disabled = true;
  actions.append(cancel, send);
  dialog.append(heading, preview, status, link, actions);
  document.body.append(dialog);
  dialog.showModal();
  let order = null, busy = false;
  const closed = new Promise(resolve => dialog.addEventListener('close', () => {
    dialog.remove();
    resolve(order);
  }, { once: true }));
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (busy) event.preventDefault(); };

  function action(href, name) {
    link.href = href;
    link.textContent = name;
    link.hidden = false;
  }

  function failure(code) {
    status.textContent = Object.hasOwn(t, code) ? t[code] : t.offline;
    link.hidden = true;
    send.hidden = true;
    if (code === 'cloud') action('/library.html#cloud', t.enable);
    else if (code === 'full') action('/assistant.html', t.orders);
    else if (code === 'invalid' || code === 'offline') {
      send.hidden = false;
      send.disabled = false;
      send.textContent = t.again;
      send.onclick = check;
    }
  }

  async function check() {
    send.disabled = true;
    if (!ownerId) return failure('account');
    if (text.length > 24000 || text.split(/\r?\n/).length > 1000) return failure('size');
    if (!/[א-ת]/u.test(text)) return failure('hebrew');
    try {
      const state = await request('/api/me/assistant?knowledge=1', { signal: AbortSignal.timeout(12000) });
      if (state.ownerId !== ownerId) return failure('account');
      if (state.cloud !== 'on') return failure('cloud');
      status.textContent = state.connection?.assistant_name || state.connection?.client_name || t.connect;
      if (!state.connection) action('/assistant.html', t.setup);
      send.textContent = t.send;
      send.disabled = false;
      send.onclick = submit;
    } catch (error) { failure(error.message); }
  }

  async function submit() {
    if (!title.value.trim() || /[/\\]/.test(title.value)) return failure('invalid');
    busy = true;
    send.disabled = cancel.disabled = title.disabled = true;
    try {
      const signal = AbortSignal.timeout(15000);
      const auth = await request('/api/auth/me', { signal });
      if (!dialog.open || auth.user?.id !== ownerId || !auth.csrf) return failure('account');
      const reply = await request('/api/me/assistant/orders', {
        method: 'POST', signal,
        headers: { 'Content-Type': 'application/json', 'X-LP-CSRF': auth.csrf },
        body: JSON.stringify({ ownerId, privateLesson: true, knowledge, text, title: title.value })
      });
      order = reply.order;
      preview.hidden = send.hidden = true;
      const ready = /^assistant:ao_[0-9a-f]{24}$/.test(order.text_key || '');
      status.textContent = ready ? t.ready : order.status === 'TAKEN' ? t.taken :
        order.status === 'QUEUED' ? t.queued : t.failed;
      action(ready ? '/library.html?open=' + encodeURIComponent(order.text_key) : '/assistant.html', ready ? t.open : t.orders);
      link.focus();
    } catch (error) { failure(error.message); }
    finally { busy = false; cancel.disabled = title.disabled = false; }
  }
  check();
  return closed;
}
