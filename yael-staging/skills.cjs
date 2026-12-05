'use strict';
// YAEL skill registry (docs/planning/YAEL_LESSONS_V2.md §5): one code per skill, shared by exam items and lessons.
// A mistake in the trainer reaches the lesson that teaches its skill through this code, so an author's typo in a
// title can no longer cut the link. Titles stay the learner-facing names (exams keep their existing titles).
const SKILLS = Object.freeze({
  method: { kind: 'X', title: 'Метод решения заданий', desc: 'Прочитать целиком, найти сигнал, сказать ответ своими словами, убрать лишнее.' },
  cause: { kind: 'C', title: 'Причина, следствие и цель', desc: 'Одна часть объясняет другую; стрелку «причина → результат» нельзя переворачивать.' },
  'book-connectors': { kind: 'C', title: 'Книжные связки (חרף, הודות ל, בשל, לאור)', desc: 'Книжные связки причины и уступки стоят перед существительным.' },
  concession: { kind: 'C', title: 'Уступка и контраст', desc: 'Уступка — ожидание нарушено; контраст — две стороны различаются.' },
  pairs: { kind: 'C', title: 'Парные связки (לא רק… אלא גם…)', desc: 'Часть пары подсказывает вторую: «לא רק» ждёт «אלא גם», «ככל ש» — «כך».' },
  condition: { kind: 'C', title: 'Условие (אם, רק אם, אלא אם כן)', desc: 'Реальное, необходимое условие и исключение — не факт и не гарантия.' },
  elaboration: { kind: 'C', title: 'Пояснение и выбор (כלומר, במילים אחרות, או)', desc: 'Связка пояснения повторяет мысль другими словами; «או» предлагает выбор, а не добавление.' },
  'unreal-condition': { kind: 'C', title: 'Нереальное условие (אילו … היו …)', desc: 'После «אילו/לו» обе части стоят в форме «היה + бейнони»; на деле было наоборот.' },
  scope: { kind: 'R', title: 'Отрицание и кванторы (לא כל / אף … לא)', desc: 'Охват и отрицание сохраняются: «не все» — не «никто», «большинство» — не «все».' },
  certainty: { kind: 'R', title: 'Степень уверенности (סביר, ודאי, ייתכן)', desc: 'Правильный вариант сохраняет степень уверенности исходника.' },
  comparative: { kind: 'R', title: 'Сравнительные конструкции (ככל ש… כך…)', desc: 'Сравнение и зависимость «чем…, тем…» сохраняют направление.' },
  roles: { kind: 'R', title: 'Кто, кому и когда', desc: 'Актив и пассив, получатель и порядок событий не меняются при перестановке слов.' },
  evidence: { kind: 'G', title: 'Опора в тексте', desc: 'Ответ держится на конкретных словах текста — найдите их.' },
  inference: { kind: 'G', title: 'Вывод из текста', desc: 'Правильный вывод следует из текста и не сильнее его.' },
  'text-connectors': { kind: 'G', title: 'Слова-связки в тексте', desc: 'Связка показывает, как предложение соотносится с соседним.' },
  'author-position': { kind: 'G', title: 'Позиция автора', desc: 'Мнение героя (לדברי…) — не позиция автора; ищите оценочные слова.' },
  'sentence-role': { kind: 'G', title: 'Роль предложения в тексте', desc: 'Пример, оговорка, причина или вывод — это видно по связке.' },
  essay: { kind: 'W', title: 'Сочинение: позиция и доводы', desc: 'Позиция → довод с примером → возражение и ответ → вывод.' },
});
const BY_TITLE = new Map(Object.entries(SKILLS).map(([code, s]) => [s.title, code]));
/** A code, a title or { code } / { title } → the registry code, or null. */
function skillCode(v) {
  if (v && typeof v === 'object') v = v.code || v.title;
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return Object.hasOwn(SKILLS, t) ? t : BY_TITLE.get(t) || null;
}
/** What the client needs: code → { kind, title }. */
const publicSkills = () => Object.fromEntries(Object.entries(SKILLS).map(([c, s]) => [c, { kind: s.kind, title: s.title }]));

module.exports = { SKILLS, skillCode, publicSkills };
