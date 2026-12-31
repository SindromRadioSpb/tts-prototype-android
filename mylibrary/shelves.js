'use strict';
// Which shelf a book stands on: the catalogue's kind, else the top folder, else «Книги».
const { createHash } = require('node:crypto');

// The first rule that matches wins, so the narrow ones come first.
const RULES = [
  ['children', /детск|сказк|children|ילד/, { ru: 'Детские', en: 'Children', he: 'ילדים' }],
  ['journals', /журнал|выпуск|бюллетен|ежегодник|газет|альманах|magazine|journal|newsletter|עיתון|כתב עת/, { ru: 'Журналы', en: 'Magazines', he: 'כתבי עת' }],
  ['poetry', /поэз|поэтич|стих|poetry|poem|שיר/, { ru: 'Поэзия', en: 'Poetry', he: 'שירה' }],
  ['literature', /литературовед|критик|criticism/, { ru: 'О литературе', en: 'On literature', he: 'על ספרות' }],
  ['memoirs', /мемуар|воспоминан|дневник|биограф|устн|интервью|семейн|личн|memoir|biograph|diary|interview|זיכרונות|יומן/, { ru: 'Воспоминания и биографии', en: 'Memoirs and lives', he: 'זיכרונות וביוגרפיות' }],
  ['fiction', /рассказ|роман|проз|повест|новелл|пьес|драм|литературн|fiction|novel|story|stories|סיפור|רומן/, { ru: 'Проза', en: 'Fiction', he: 'סיפורת' }],
  ['manuals', /руководств|эксплуатац|техническ|производствен|инструкц|учебн|пособи|каталог|справочник|словар|отраслев|manual|guide|textbook|dictionary|מדריך|מילון/, { ru: 'Руководства и справочники', en: 'Manuals and reference', he: 'מדריכים ומילונים' }],
  ['history', /истори|хроник|documentary|history|היסטורי/, { ru: 'История', en: 'History', he: 'היסטוריה' }],
  ['research', /исследован|исследовательск|научн|монограф|диссертац|обследован|аналитич|research|study|academic|מחקר/, { ru: 'Исследования', en: 'Research', he: 'מחקרים' }],
  ['articles', /стат[ьея]|эссе|очерк|репортаж|обзор|публицист|article|essay|מאמר|מסה/, { ru: 'Статьи и эссе', en: 'Articles and essays', he: 'מאמרים ומסות' }],
  ['reports', /отч[её]т|доклад|документ|досье|официальн|муниципальн|кейс|проект|report|דוח/, { ru: 'Отчёты и документы', en: 'Reports and documents', he: 'דוחות ומסמכים' }]
];
const BOOKS = { id: 'books', title: { ru: 'Книги', en: 'Books', he: 'ספרים' } };
const TITLES = new Map([...RULES.map(([id, , title]) => [id, title]), [BOOKS.id, BOOKS.title]]);

function shelfOf({ kind, folder } = {}) {
  const k = String(kind || '').trim().toLowerCase(), f = String(folder || '').trim();
  const rule = k && RULES.find(([, test]) => test.test(k));
  if (rule) return { id: rule[0], title: rule[2] };
  if (!k && f) return { id: 'f-' + createHash('sha256').update(f).digest('hex').slice(0, 12), title: { ru: f, en: f, he: f } };
  return BOOKS;
}
// The title of a stored shelf; a folder shelf carries its folder's name.
const shelfTitle = (id, folder) => TITLES.get(id) || (folder ? { ru: folder, en: folder, he: folder } : BOOKS.title);

// The subjects of the PC program's catalogue; a subject it does not know is shown as it is.
const SECTIONS = {
  other: ['Разное', 'Miscellaneous', 'שונות'], literature: ['Литература', 'Literature', 'ספרות'], history_books: ['История', 'History', 'היסטוריה'],
  industry: ['Промышленность', 'Industry', 'תעשייה'], middle_east: ['Ближний Восток', 'The Middle East', 'המזרח התיכון'], literary_journals: ['Литературные журналы', 'Literary journals', 'כתבי עת לספרות'],
  society: ['Общество', 'Society', 'חברה'], aliyah: ['Алия и местная история', 'Aliyah and local history', 'עלייה והיסטוריה מקומית'], recovery: ['Эвакуация и восстановление', 'Evacuation and recovery', 'פינוי ושיקום'],
  children: ['Детям', 'For children', 'לילדים'], modern_translation: ['Современные переводы', 'Modern translations', 'תרגומים עכשוויים'],
  modern_original: ['Современные произведения', 'Modern writing', 'יצירה עכשווית'], historical_memoirs: ['Исторические воспоминания', 'Historical memoirs', 'זיכרונות היסטוריים'] };
const sectionTitle = id => { const [ru, en, he] = Object.hasOwn(SECTIONS, id) ? SECTIONS[id] : [id, id, id]; return { ru, en, he }; };

module.exports = { shelfOf, shelfTitle, sectionTitle };
