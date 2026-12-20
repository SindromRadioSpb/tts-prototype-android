'use strict';
const course=require('./public/practice/course.json');
// Editorial roles, ordered by the three scenes within each lesson.
const roles={
  'without':[["Бариста","Гость"],["Бариста","Гость","Кафе на пляже"],["Повар","Гость"]],
  'can':[["Официант","Гость"],["Преподаватель","Ученик"],["Организатор","Зритель"]],
  'have':[["Продавец","Покупатель"],["Кассир","Зритель"],["Библиотекарь","Читатель"]],
  'how-much':[["Продавец","Покупатель"],["Кассир","Пассажир"],["Ведущий встречи","Организатор"]],
  'where':[["Местный житель","Прохожий"],["Сотрудник вокзала","Пассажир"],["Коллега","Новичок"]],
  'more':[["Официант","Гость"],["Друг у входа","Друг в пути"],["Преподаватель","Ученик"]],
  'postpone':[["Руководитель","Коллега"],["Звонящий","Собеседник"],["Курьер","Получатель"]],
  'again':[["Наставник","Стажёр"],["Клиент","Сотрудница"],["Звукорежиссёр","Музыкант"]],
  'send':[["Коллега с файлом","Получатель"],["Рекрутер","Соискатель"],["Друг у ресторана","Друг в пути"]],
  'need':[["Коллега","Новичок"],["Служба поддержки","Пользователь"],["Коллега","Пассажир"]],
  'until':[["Руководитель","Автор проекта"],["Коллега","Сотрудник смены"],["Библиотекарь","Читатель"]],
  'finished':[["Руководитель","Исполнитель"],["Ведущий встречи","Читатель"],["Диспетчер","Сотрудник склада"]],
  'arrive':[["Местный житель","Прохожий"],["Сотрудник вокзала","Пассажир"],["Руководитель","Новичок"]],
  'stop':[["Местный житель","Пассажир"],["Попутчик","Пассажир"],["Друг с билетами","Друг в пути"]],
  'open':[["Местный житель","Покупатель"],["Сотрудник вокзала","Пассажир"],["Сотрудник музея","Посетитель"]],
  'exchange':[["Продавец","Покупатель"],["Проводник","Пассажир"],["Билетёр","Зритель"]],
  'pay':[["Кассир","Покупатель"],["Официант","Гость"],["Местный житель","Водитель"]],
  'book':[["Администратор","Гость"],["Диспетчер","Пассажир"],["Кассир","Зритель"]],
  'hello':[["Соседка Дана","Новый сосед"],["Преподаватель","Ученик"],["Подруга","Собеседник"]],
  'suits':[["Друг","Собеседник"],["Организатор","Участник"],["Ведущий клуба","Читатель"]],
  'together':[["Друг","Собеседник"],["Подруга","Гость"],["Владелец книги","Читатель"]],
  'sorry':[["Подруга","Опоздавший друг"],["Попутчик","Пассажир"],["Хозяин места","Зритель"]],
  'help':[["Соседка","Помощник"],["Занятый коллега","Помощник"],["Ученик","Одногруппник"]],
  'thanks':[["Хозяйка дома","Гость"],["Наставник","Ученик"],["Друг","Собеседник"]]
};
const site='https://linguistpro.kolosei.com';
const atlas=Object.freeze(['cafe','market','workshop','train','promenade','reading','jaffa','cinema']);
const byLesson=new Map(course.lessons.map(l=>[l.id,l]));
const pathFor=(id,n)=>'/together/'+id+'/'+(n+1);
const scenarios=course.lessons.flatMap(l=>l.scenes.map((s,n)=>pathFor(l.id,n)));
const paths=['/together/',...scenarios];
function activity(id,number) {
  if(!byLesson.has(id) || typeof number!=='string' || !/^[123]$/.test(number))return null;
  const l=byLesson.get(id),index=Number(number)-1,s=l.scenes[index];
  const [lead,reply,place=s.place]=roles[id][index];
  return {id,index,place,lead,reply,art:s.art,path:pathFor(id,index),
    swap:pathFor(id,(index+1)%3),check:(index+2)%3,lesson:l.title,
    track:course.tracks.find(x=>x.id===l.track).title,
    prompt:s.prompt,goal:s.goal,example:s.example,follow:s.follow,branch:course.follow[s.follow]};
}
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const data=value=>JSON.stringify(value).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
function head(item) {
  const url=site+(item?item.path:'/together/');
  const title=(item?item.place+' · ':'')+'Иврит вдвоём · LinguistPro';
  const description=item?
    item.lead+' и '+item.reply.toLocaleLowerCase('ru')+'. '+item.goal+' Короткий разговор на иврите по ролям и подсказки по-русски.':
    'Два человека, два экрана и одна задача. 72 разговора на иврите с озвучкой, подсказками по-русски и отдельными ролями для вас и вашего собеседника.';
  return `<!doctype html>
<html lang="ru" dir="ltr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <meta name="theme-color" content="#f7f8fc">
  <meta name="referrer" content="no-referrer">
  <title>${escape(title)}</title>
  <meta name="description" content="${escape(description)}">
  <link rel="canonical" href="${url}">
  <meta property="og:title" content="${escape(title)}">
  <meta property="og:description" content="${escape(description)}">
  <meta property="og:url" content="${url}">
  <meta property="og:type" content="website">
  <meta property="og:locale" content="ru_RU">
  <meta property="og:image" content="${site}/practice/together.jpg">
  <meta property="og:image:width" content="1774">
  <meta property="og:image:height" content="887">
  <meta property="og:image:alt" content="За разговором в кафе на берегу моря в Яффо">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="icon" href="/icons/icon-192.png">
  <link rel="preload" href="/fonts/golos-text/golos-text-cyrillic.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/css/practice.css?v=1073">
  <link rel="stylesheet" href="/css/together.css?v=1073">
</head>
<body>
  <a class="skip-link" href="#duo" data-d="skip">К занятию</a>
  <header class="pair-head"><div class="pair-inner">
    <a href="/" class="identity" dir="ltr" lang="en"><span aria-hidden="true">ל</span>LinguistPro</a>
    <nav aria-label="LinguistPro">
      <a href="/practice.html" data-d="solo">Разговорный зал</a>
      <a href="/together/"${item?'':' aria-current="page"'} data-d="together">Вдвоём</a>
    </nav>
  </div></header>`;
}
function foot(item) {
  return `<footer class="pair-footer"><a href="/practice.html" data-d="solo">Разговорный зал</a>
    <a href="/speaking.html" data-d="dictionary">Аудиословарь</a>
    <a href="/assistant.html" data-d="assist">Подключить ассистента</a></footer>
  <script src="/js/together-copy.js?v=1073"></script>
  ${item?`<script type="application/json" id="publicScene">${data(item)}</script>
  <script src="/js/practice-ui.js?v=1073"></script>
  <script src="/js/practice-audio.js?v=1071"></script>
  <script src="/js/share-service.js"></script>
  <script src="/js/together.js?v=1073"></script>`:''}
</body></html>`;
}

function collection() {
  const sections=course.tracks.map(tr=>{
    const list=course.lessons.filter(l=>l.track===tr.id);
    return `<section class="unit" id="${tr.id}" lang="ru" dir="ltr">
      <div class="unit-intro"><h2>${escape(tr.title)}</h2><p>${escape(tr.blurb)}</p></div>
      <div class="places">${list.map(l=>`<article><h3>${escape(l.title)}</h3>
        <ul>${l.scenes.map((s,i)=>`<li><a href="${pathFor(l.id,i)}">${escape(roles[l.id][i][2]||s.place)}</a></li>`).join('')}</ul></article>`).join('')}
      </div>
    </section>`;
  });
  return head() + `<main id="duo" class="pair-home" tabindex="-1">
    <section class="invite-hero">
      <img width="1774" height="887" fetchpriority="high" alt="" src="/practice/together.jpg">
      <div>
        <span class="mode" data-d="count">72 ситуации на иврите</span>
        <h1 data-d="name">Иврит вдвоём</h1>
        <p class="task" data-d="intro">Выберите ситуацию. Передайте вторую роль по ссылке или QR-коду. У каждого своя подсказка. Договориться нужно вслух.</p>
        <a class="primary" href="/together/without/1" data-d="tryCafe">Начать в кафе</a>
        <p class="sub" data-d="how">Играйте рядом или созвонитесь. Регистрация не нужна.</p>
      </div>
    </section>
    <nav class="pair-tracks" dir="ltr" lang="ru" aria-label="Темы">${course.tracks.map(tr=>
      `<a href="#${tr.id}">${escape(tr.title)}</a>`).join('')}</nav>
    ${sections.join('\n')}
  </main>`+foot();
}
function render(item) {
  const art=atlas.indexOf(item.art),image=art<4?'coast':'town';
  const track=escape(item.track),place=escape(item.place);
  const solo='/practice.html#lesson='+item.id+'&amp;scene='+item.index+'&amp;skill=use';
  return head(item)+`<main id="duo" class="pair-play" tabindex="-1">
    <article class="pair-scene">
      <div class="panorama"><div class="art strip-${art%4}">
        <img src="/practice/${image}.webp?v=1070" alt="" fetchpriority="high"></div></div>
      <div class="paper">
        <div class="kicker"><a class="mode" href="/together/" data-d="name">Иврит вдвоём</a>
          <span class="sub" lang="ru" dir="ltr">${track}</span></div>
        <h1 lang="ru" dir="ltr">${place}</h1>
        <div class="role-row"><b class="sub" data-d="myRole">Моя роль</b><span id="position" class="sub"></span><button type="button" class="quiet" aria-haspopup="dialog" data-icon="pair" id="inviteQuick" hidden><span data-d="quick">Пригласить</span></button></div>
        <div id="roles" role="group" aria-label="Моя роль" data-d-label="myRole">
          <a href="#lead" lang="ru" dir="ltr">${escape(item.lead)}</a>
          <a href="#reply" lang="ru" dir="ltr">${escape(item.reply)}</a>
        </div>
        <div id="rolesReady" aria-live="polite" class="sr-only"></div>
        <div id="turns" lang="ru" dir="ltr">
          <p class="task">${escape(item.lesson)}</p>
          <p>Первый участник начинает по-ивритски. У второго есть своя задача. Уточните детали и договоритесь.</p>
          <noscript><p>${escape(item.goal)}</p><p class="pair-he" dir="rtl" lang="he">${escape(item.prompt.he)}</p>
            <p>${escape(item.prompt.ru)}</p><p dir="rtl" lang="he">${escape(item.branch.he)}</p><p>${escape(item.branch.ru)}</p>
            <p>Для озвучки и подсказок включите JavaScript.</p></noscript>
        </div>
        <p id="audioNote" class="sub" role="status"></p>
      </div>
    </article>
    <aside class="pair-side" aria-labelledby="joinTitle">
      <h2 id="joinTitle" data-d="inviteTitle">Вторая роль</h2>
      <p class="sub" id="inviteExplain" data-d="explain">Разговаривайте рядом или в привычном звонке. Приложение не соединяет устройства и не записывает разговор.</p>
      <button type="button" class="outlined invite-mate" id="invite" data-icon="pair" aria-haspopup="dialog" hidden><span data-d="invite">Пригласить собеседника</span></button>
      <div class="side-rest">
        <button id="coachPair" class="quiet" type="button" data-icon="chat" aria-haspopup="dialog" hidden><span data-d="coach">С моим ассистентом</span></button>
        <a id="soloPair" class="quiet" href="${solo}" data-icon="mic"><span data-d="alone">Попробовать одному</span></a>
        <a class="quiet" href="/together/" data-icon="grid"><span data-d="choose">Другие ситуации</span></a>
      </div>
      <details class="pair-help">
        <summary data-d="use">Как заниматься</summary>
        <p data-d="rules">Первый говорит по своей карточке. Второй отвечает своими словами. Уточните деталь и вслух проверьте, правильно ли вы поняли друг друга.</p>
        <p data-d="noGrade">Голоса в подсказках синтезированы. Занятие вдвоём не меняет оценки. Для проверки откройте другое задание в Зале.</p>
      </details>
    </aside>
  </main>
  <dialog id="partnerPanel" aria-labelledby="inviteName">
    <div class="head-row"><h2 id="inviteName"></h2><button class="icon-action" type="button" data-icon="close" data-d-label="close" id="leave" aria-label="Закрыть"></button></div>
    <div id="inviteBody"></div>
  </dialog>`+foot(item);
}
function install(app){
  app.get(/^\/together(?:\/.*)?$/,(req,res)=>{
    res.set({'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      'Cache-Control':'public, max-age=0, must-revalidate','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer',
      'Permissions-Policy':'camera=(), microphone=(), geolocation=(), web-share=(self)'});
    if(req.path==='/together')return res.redirect(301,'/together/');
    if(req.path==='/together/')return res.type('html').send(collection());
    const m=/^\/together\/([a-z-]{1,32})\/([123])$/.exec(req.path);
    const scene=m&&activity(m[1],m[2]);
    if(!scene)return res.status(404).type('html').send('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Иврит вдвоём</title><main><h1>Ситуация не найдена</h1><a href="/together/">Выбрать разговор на иврите</a></main></html>');
    return res.type('html').send(render(scene));
  });
}
module.exports={activity,paths,render,collection,install};
