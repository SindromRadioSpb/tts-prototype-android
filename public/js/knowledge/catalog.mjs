// Only the search projection is normalized. Never touch page.text or original files.
export const types = ['unknown','book','chapter','story','article','monograph','collection','online','partial','error'];
export const fields = ['title','titleRu','titleEn','author','translator','publisher','year','originalYear','translationYear','isbn','genre','topic','age','summary','source','rights','license','evidence'];
export function clean(input = {}) {
  const result = {};
  for (const key of fields) {
    if (['string','number'].includes(typeof input[key])) {
      result[key] = String(input[key]).trim().slice(0,key==='summary'?3000:400);
    }
  }
  if (types.includes(input.type)) result.type = input.type;
  return result;
}
export const uuid = () => crypto.randomUUID();
export async function digest(data) {
  const result = await crypto.subtle.digest('SHA-256',data);
  return [...new Uint8Array(result)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
export function enrich(file,metadata,pages) {
  const m = clean({...metadata,summary:metadata.summary||metadata.annotation});
  m.title ||= file.name.replace(/\.[^.]+$/,'')||file.name;
  const head = pages.slice(0,4).map(p=>p.text.slice(0,2000)).join('\n');
  const isbn = head.match(/\bISBN(?:-1[03])?\s*:?\s*([\d-]{9,16}[\dX])/i)?.[1]?.replaceAll('-','');
  if (isbn && [10,13].includes(isbn.length)) m.isbn ||= isbn;
  if (/^(?:оглавление|содержание|contents|תוכן העניינים|фрагмент|excerpt|sample)(?=$|[^\p{L}\p{N}])/iu.test(m.title)) m.type='partial';
  m.type ||= 'unknown';
  // Word length and vocabulary diversity are proxies, never a CEFR placement.
  const words = pages.slice(0,30).flatMap(p=>p.text.slice(0,3000).match(/[א-ת\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]+/g)||[])
    .map(w=>w.replace(/[^א-ת]/g,'')).filter(Boolean);
  if (words.length >= 100) {
    const mean = words.reduce((a,w)=>a+w.length,0)/words.length;
    m.difficulty = mean<3.7?'easy':mean<4.7?'medium':'hard';
  }
  return m;
}
const norm = v=>String(v||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
export function candidates(rows) {
  const byKey = new Map();
  for (const d of rows) {
    const m=d.metadata;
    d.related=[];
    const t=norm(m.title.replace(/\s*[\[(]\d+[\])]\s*$/,''));
    for (const key of [m.isbn&&'i'+norm(m.isbn),t&&'t'+t,m.author&&m.year&&m.publisher&&'e'+norm(m.author)+'/'+m.year+'/'+norm(m.publisher)]) {
      if (!key) continue;
      if(!byKey.has(key)) byKey.set(key,[]);
      const group=byKey.get(key);
      for (const other of group.slice(0,6)) {
        if (!d.related.includes(other.sha256)) d.related.push(other.sha256);
        if (other.related.length<6&&!other.related.includes(d.sha256)) other.related.push(d.sha256);
      }
      group.push(d);
    }
  }
  return rows;
}
export function csvRows(text) {
  const line = text.split(/\r?\n/,1)[0];
  const delimiter = [';',',','\t'].sort((a,b)=>line.split(b).length-line.split(a).length)[0];
  const rows=[]; let row=[],value='',quoted=false;
  for(let i=0;i<=text.length;i++) {
    const c=text[i]??'\n';
    if(c==='"') {
      if(quoted&&text[i+1]==='"') {value+='"'; i++;}
      else quoted=!quoted;
    } else if (!quoted && (c===delimiter||c==='\n')) {
      row.push(value.trim()); value='';
      if(c==='\n'){if(row.some(Boolean)) rows.push(row); row=[];}
    } else value+=c;
  }
  if(quoted || rows.length<2 || rows.length>50001) throw Error('csv');
  const aliases={название:'title',автор:'author',год:'year',издательство:'publisher',жанр:'genre',тема:'topic',описание:'summary',ссылка:'source',url:'source',כותרת:'title',מחבר:'author',שנה:'year',שם:'title'};
  const header=rows.shift().map(k=>fields.find(f=>f.toLowerCase()===k.toLowerCase())||Object.hasOwn(aliases,k.toLowerCase())&&aliases[k.toLowerCase()]||k);
  if(!header.includes('title')) throw Error('csv');
  return rows.map(r=>clean(Object.fromEntries(header.map((h,i)=>[h,r[i]])))).filter(m=>m.title);
}
