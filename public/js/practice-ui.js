(function(root){
  'use strict';
  const {t,lang}=root.PracticeCopy||root.TogetherCopy;
  const $=id=>document.getElementById(id);
  const paths={
    dictionary:'M4 5a2 2 0 0 1 2-2h13v15H6a2 2 0 0 0 0 4h13m-15-2V5m13 13v4M8 10v2m3-5v8m3-6v4',
    listen:'M3 15v-3a9 9 0 0 1 18 0v3M3 14a2 2 0 0 1 2-2h2v8H5a2 2 0 0 1-2-2zm18 0a2 2 0 0 0-2-2h-2v8h2a2 2 0 0 0 2-2z',
    read:'M12 6C10 4 6 4 2 5v14c4-1 8-1 10 1 2-2 6-2 10-1V5c-4-1-8-1-10 1zm0 0v14',
    recall:'M9 17c0-4-4-4-4-9a7 7 0 0 1 14 0c0 5-4 5-4 9zm0 3h6m-4 2h2M9 8a3 3 0 0 1 3-3',
    use:'M21 11a8 8 0 0 1-8 8H9l-6 3 1.5-6a9 9 0 1 1 16.5-5zM9 10v2m3-5v8m3-6v4',
    chat:'M12 4H6a3 3 0 0 0-3 3v8a3 3 0 0 0 3 3h1v4l6-4h5a3 3 0 0 0 3-3v-3M18 1c-.7 3.3-1.7 4.3-5 5 3.3.7 4.3 1.7 5 5 .7-3.3 1.7-4.3 5-5-3.3-.7-4.3-1.7-5-5zM7 10h4m-4 4h8',
    keyboard:'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM6 9h.2m3.7 0h.2m3.7 0h.2m3.7 0h.2M6 12h.2m3.7 0h.2m3.7 0h.2m3.7 0h.2M8 15h8',
    settings:'M10 2h4l.6 2.5 2.2.9L19 4l2.7 3-1.3 2.1.8 2.1L23 12l-.7 3.4-2.4.3-1.5 2 1 2.2-3.3 2-1.8-1.7-2.2.3L11 23l-3.5-1 .1-2.6-1.9-1.6-2.3.5-1.8-3.4 1.9-1.5V11L1.6 9.5 3.3 6l2.5.5 1.8-1.4L8 3zM16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
    sliders:'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0m6 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
    grid:'M3 3h7v7H3zm11 0h7v7h-7zM3 14h7v7H3zm11 0h7v7h-7z',
    next:'M5 12h14M12 5l7 7-7 7',
    arrow:'M9 5l7 7-7 7',
    open:'M9 5H5v14h14v-4M13 4h7v7M20 4 10 14',
    close:'M6 6l12 12M18 6 6 18',
    check:'M4 12l5 5L20 6',
    clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
    info:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v6m0-10v.3',
    mic:'M9 5a3 3 0 1 1 6 0v7a3 3 0 0 1-6 0zM5 11v1a7 7 0 0 0 14 0v-1M12 19v3m-4 0h8',
    play:'M6 4.5c0-1 1-1.5 1.9-1l12 7.5c.9.5.9 1.5 0 2l-12 7.5c-.9.5-1.9 0-1.9-1z',
    stop:'M5 5h14v14H5z',
    volume:'M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14',
    lock:'M7 10V7a5 5 0 0 1 10 0v3M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM12 14v3',
    download:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
    copy:'M9 8h11v13H9zm6-3V3H4v13h2',
    undo:'M4 10h11a6 6 0 0 1 0 12h-4M10 4l-6 6 6 6',
    back:'M19 12H5m7-7-7 7 7 7',
    search:'M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0m-2 5 5 6',
    pair:'M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-2a6 6 0 0 1 6-5h2a6 6 0 0 1 6 5v2M16 4.5a4 4 0 0 1 0 7.4M18 14.5c2.5.8 4 2.5 4 5v1.5',
    share:'M12 3v12M7 8l5-5 5 5M5 12H3v8h18v-8h-2',
    bookmark:'M6 3h12v18l-6-4-6 4z'
  };
  function svg(name,attrs={}) {
    const node=document.createElementNS('http://www.w3.org/2000/svg',name);
    for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);
    return node;
  }
  function icon(key) {
    const solid=['play','stop'].includes(key);
    const svgEl=svg('svg',{viewBox:'0 0 24 24',fill:solid?'currentColor':'none',stroke:'currentColor',
      'stroke-linecap':'round','stroke-linejoin':'round','stroke-width':solid?1:1.85,'aria-hidden':'true',
      class:'ico ico-'+key,focusable:'false'});
    svgEl.append(svg('path',{d:paths[key]||paths.info}));
    return svgEl;
  }
  function el(tag,klass='',text) {
    const e=document.createElement(tag);
    if (klass) e.className=klass;
    if (text!=null)e.textContent=text;
    return e;
  }
  function ru(text,klass='',tag='p'){
    const node=el(tag,klass,text);node.lang='ru';node.dir='ltr';
    return node;
  }
  function he(text,klass='',tag='p'){
    const node=el(tag,klass,text);node.dir='rtl';node.lang='he';
    return node;
  }
  function control(label,click,klass='quiet',symbol='') {
    const button=el('button',klass);button.type='button';
    if(symbol)button.append(icon(symbol));
    button.append(el('span','',label));
    if(click)button.onclick=click;
    return button;
  }
  function link(text,href,klass='quiet',symbol='') {
    const a=el('a',klass);a.href=href;
    if (symbol)a.append(icon(symbol));
    a.append(el('span','',text));
    return a;
  }
  function details(label,content,klass='') {
    const card=el('details',klass),name=el('summary','',label);
    card.append(name,content);return card;
  }
  const atlases=['/practice/coast.webp?v=1070','/practice/town.webp?v=1070'];
  function picture(name,hero=false) {
    const map={cafe:0,market:1,workshop:2,train:3,promenade:4,reading:5,jaffa:6,cinema:7};
    const n=map[name]??0;
    const frame=el('div','art strip-'+(n%4));
    const img=el('img');img.alt='';img.decoding='async';
    img.fetchPriority=hero?'high':'auto';
    if(!hero)img.loading='lazy';
    img.onerror=()=>frame.classList.add('art-missing');
    img.src=atlases[n<4?0:1];
    frame.setAttribute('aria-hidden','true');frame.append(img);
    return frame;
  }
  function quote(line,lesson,pointed,focus=false) {
    const text=pointed?line.he:line.plain||PracticeLanguage.unpoint(line.he);
    const block=he(text,'quote');
    const seg=focus?PracticeLanguage.highlight(lesson,text):null;
    if (seg)block.replaceChildren(seg[0],el('mark','',seg[1]),seg[2]);
    return block;
  }
  function wave(ref,pack) {
    const bytes=atob(pack.entries[ref][2]);
    const chart=svg('svg',{viewBox:'0 0 192 36',preserveAspectRatio:'none',focusable:'false','aria-hidden':'true'});
    for(let i=0;i<bytes.length;i++){
      const a=Math.max(1,bytes.charCodeAt(i)/255*16);
      chart.append(svg('path',{d:'M'+(2+4*i)+' '+(18-a)+'v'+(2*a),'stroke-linecap':'round','stroke-width':2.5}));
    }
    return chart;
  }
  function learnLink(l) {
    return '/speaking.html#'+new URLSearchParams({q:l.recall[0],prefixes:'1'});
  }
  function formatDate(value,time=false) {
    return new Intl.DateTimeFormat(lang==='he'?'he-IL':lang==='ru'?'ru-RU':'en-GB',{
      day:'numeric',month:'short',...(time?{hour:'2-digit',minute:'2-digit'}:{})}).format(new Date(value));
  }
  document.querySelectorAll('[data-icon]').forEach(b=>b.prepend(icon(b.dataset.icon)));
  root.PracticeUI={$,el,ru,he,control,link,details,picture,atlases,icon,quote,wave,formatDate,learnLink};
})(globalThis);
