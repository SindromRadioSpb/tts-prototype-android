/* Personal materials catalog, inside the existing Studio modal. */
window.StudioCatalog = (() => {
  'use strict';
  const size = 24;
  const el = id => document.getElementById(id);
  const tr = (key, values = {}) => window.t('catalog.' + key, values);
  let view = 'all', group = null, offset = 0, fingerprint = '', visible = [];
  let notice = '';
  let publication = null;
  const serialNames = new Map();
  const node = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  function button(text, action) {
    const b = node('button', text);
    b.type = 'button';
    b.onclick = action;
    return b;
  }
  let queue = new Map(), searches = [], ordered = [];
  let pinned = null, proofRow = null, proofToken = 0, deskToken = 0;
  let initialized = false;

  const topics = window.createStudioTopics({node,button,tr,refresh:()=>v3LibraryRefresh(),
    globalSearch:()=>searchableText(el('v3LibrarySearch').value),
    enter(clearSearch) {
      view='topics'; offset=0; group=null;
      if(clearSearch) v3LibraryResetFilters();
      v3LibraryLastRenderKey=null;
      window.v3LibraryApplyFilter();
    }
  });
  if(topics.activeOnStart)view='topics';

  function searchableText(value) {
    el('v3LibrarySearch').value = value;
    view = 'all';
    topics.remember(false);
    reset();
    el('v3LibrarySearch').dispatchEvent(new Event('input', {bubbles:true}));
    window.v3LibraryApplyFilter();
  }

  function paintSearches() {
    const host = el('scSaved').lastElementChild;
    host.replaceChildren();
    if (!searches.length) host.append(node('p',tr('saveHint')));
    for (const query of searches) {
      const line = node('div',null,'sc-saved-line');
      const open = button(query,()=>searchableText(query));
      open.dir = 'auto';
      const remove = button('×',()=>saveQuery(query,false));
      remove.setAttribute('aria-label',tr('forget',{value:query}));
      line.append(open,remove);
      host.append(line);
    }
    editQuery();
  }

  function editQuery() {
    const query = el('v3LibrarySearch').value.trim();
    const save = el('scSaveSearch');
    save.disabled = !query || query.length > 512 || searches.includes(query);
    save.textContent = tr(searches.includes(query) ? 'saved' : 'saveQuery');
  }

  async function syncDesk() {
    const token = ++deskToken;
    const db = await ensureLocalDB();
    const state = await db.readStudioDesk();
    if (token !== deskToken) return;
    queue = new Map(state.queue.map((id,i) => [String(id),i]));
    searches = state.searches;
    el('scQueueCount').textContent = queue.size.toLocaleString();
    paintSearches();
  }

  async function saveQuery(query,keep) {
    try {
      const db = await ensureLocalDB();
      await db.setStudioSavedQuery(query,keep);
      await syncDesk();
      if (keep) el('scSaved').open = true;
    } catch (_) { showToast(tr('deskError'),'error'); }
  }

  async function updateQueue(row,action) {
    try {
      const db = await ensureLocalDB();
      await db.setStudioQueue(row.id,action);
      await syncDesk();
      v3LibraryLastRenderKey = null;
      window.v3LibraryApplyFilter();
      if (proofRow?.id === row.id && el('scProof').open) openProof(row);
      showToast(tr(action === 'remove' ? 'removed' : action === 'first' ? 'moved' : 'queued'));
    } catch (_) { showToast(tr('deskError'),'error'); }
  }

  function paintPin() {
    const bar = el('scCompareBar');
    bar.hidden = !pinned;
    bar.replaceChildren();
    if (!pinned) return;
    bar.append(node('span',tr('pinHint',{value:pinned.title})),button(tr('cancelCompare'),()=>{
      pinned = null;
      paintPin();
    }));
  }

  function closeProof() {
    const dialog = el('scProof');
    const id = proofRow?.id;
    if (dialog.open) dialog.close();
    if (id) el('v3LibraryList').querySelector('[data-text-id="'+CSS.escape(String(id))+'"] .sc-peek')?.focus({preventScroll:true});
    proofRow = null;
    proofToken++;
  }

  function citation(row) {
    const b = row._catalog.book;
    return [b.author, row.title, row._catalog.issue || row.source,
      b.pages && tr('pages',{value:b.pages})].filter(Boolean).join('. ');
  }

  async function copyCitation(row) {
    try {
      await navigator.clipboard.writeText(citation(row));
      showToast(tr('copied'));
    } catch (_) {
      const field = node('textarea');
      field.readOnly = true;
      field.value = citation(row);
      field.setAttribute('aria-label',tr('citation'));
      el('scProof').append(field);
      field.focus();
      field.select();
    }
  }

  function recordSheet(row, peer) {
    const sheet = node('section',null,'sc-sheet');
    const title = node('h3',row.title || tr('untitled'));
    title.dir = 'auto';
    const facts = node('dl');
    const fields = r => [
      r._catalog.book.author, r._catalog.book.publication, r._catalog.book.issue,
      r._catalog.book.year, r._catalog.book.pages, r._catalog.book.genre, r.source
    ];
    const other = peer && fields(peer);
    const keys = ['author','publication','issue','year','printPages','genre','source'];
    fields(row).forEach((value,i)=>{
      const pair = node('div');
      if (other && String(other[i] ?? '') !== String(value ?? '')) pair.className = 'sc-difference';
      const detail = node('dd',bibText(value) || tr('unspecified'));
      if (bibText(value) && (i===0 || (row._catalog.serial && (i===1 || i===2)))) {
        const jump = button(String(value),()=>{
          closeProof();
          el('scFacet').value = 'all';
          if (i===0) searchableText(String(value));
          else {
            v3LibraryResetFilters();
            view='issues';
            topics.remember(false);
            issuePlace(row._catalog.pubKey,i===2 && row._catalog.pubKey ? row._catalog.issueKey : null);
          }
        });
        jump.title = tr(i===0 ? 'findAuthor' : i===1 ? 'openPublication' : 'openIssue');
        detail.replaceChildren(jump);
      }
      detail.dir = 'auto';
      pair.append(node('dt',tr(keys[i])),detail);
      facts.append(pair);
    });
    const excerpt = node('div',tr('loadingPreview'),'sc-excerpt');
    const top=node('div');top.append(title);
    for(const [lang,value] of [['he',row._catalog.book.title_he],['ru',row._catalog.book.title_ru]]) {
      if(value && value!==row.title) {
        const alt=node('p',value,'sc-original-title');alt.lang=lang;alt.dir='auto';top.append(alt);
      }
    }
    const path = topics.sheetPath(row);
    if(path) top.append(path);
    sheet.append(top,facts,excerpt,button(tr('citation'),()=>copyCitation(row)));
    return {sheet,excerpt};
  }

  async function fillExcerpt(row,target,token) {
    try {
      const db = await ensureLocalDB();
      const lines = await db.previewStudioRows(row.id);
      if (token !== proofToken) return;
      target.replaceChildren(node('h4',tr('openingLines')));
      if (!lines.length) target.append(node('p',tr('noExcerpt')));
      for (const line of lines) {
        const he = node('p',line.he || '');
        he.lang = 'he'; he.dir = 'rtl';
        const ru = node('p',line.ru || '');
        ru.lang = 'ru'; ru.dir = 'auto';
        target.append(he,ru);
      }
    } catch (_) { if (token === proofToken) target.textContent = tr('previewError'); }
  }

  function openProof(row) {
    const dialog = el('scProof');
    const token = ++proofToken;
    const peer = pinned?.id !== row.id ? pinned : null;
    proofRow = row;
    const step = ordered.findIndex(r => r.id === row.id);
    const head = node('header');
    const heading = node('h2',tr(peer ? 'compare' : 'preview'));
    heading.id = 'scProofTitle';
    const closing = button(tr('close'), closeProof);
    head.append(heading,closing);
    const sheets = node('div',null,'sc-sheets');
    for (const material of peer ? [peer,row] : [row]) {
      const {sheet,excerpt} = recordSheet(material,material === row ? peer : row);
      sheets.append(sheet);
      fillExcerpt(material,excerpt,token);
    }
    const actions = node('div',null,'sc-proof-actions');
    if (!row._corpus && !row._shared && !row.is_archived) {
      const added = queue.has(String(row.id));
      const move=button(tr('placeMaterial'),()=>{ closeProof(); topics.assign([row]); });
      actions.append(move);
      actions.append(button(tr(added ? 'removeQueue' : 'addQueue'),()=>updateQueue(row,added ? 'remove' : 'append')));
      if (added && queue.get(String(row.id)) > 0) actions.append(button(tr('readFirst'),()=>updateQueue(row,'first')));
    }
    actions.append(button(tr(peer || pinned ? 'cancelCompare' : 'pin'),()=>{
      pinned = pinned ? null : row;
      paintPin();
      closeProof();
    }));
    const destinations = node('div',null,'sc-proof-destinations');
    if (!row._corpus && !row._shared) {
      const studio = button(tr('openInStudio'),()=>{
        closeProof();
        window.v3LibraryOpenText(row.id,{resume:row.last_row_idx != null});
      });
      const room = node('a',tr('openInRoom'),'sc-proof-room');
      const query = new URLSearchParams(row.text_key ? { open: row.text_key } : { my_text: row.id });
      room.href = '/library.html?' + query;
      room.target = '_blank';
      room.rel = 'noopener';
      destinations.append(studio,room);
    }
    const foot = node('footer');
    const prev = button(tr('prev'),()=>openProof(ordered[step-1]));
    const next = button(tr('next'),()=>openProof(ordered[step+1]));
    prev.disabled = step <= 0;
    next.disabled = step < 0 || step >= ordered.length-1;
    foot.append(prev,node('span',step < 0 ? '' : (step+1)+' / '+ordered.length.toLocaleString()),next);
    dialog.replaceChildren(head);
    if (destinations.childElementCount) dialog.append(destinations);
    dialog.append(sheets,actions,foot);
    if (!dialog.open) dialog.showModal();
    heading.tabIndex = -1;
    heading.focus({preventScroll:true});
    dialog.scrollTop = 0;
  }

  function remaining(row) {
    if (!Number.isFinite(row.catalog_rows)) return null;
    return row.finished_at ? 0 : Math.max(0,row.catalog_rows-Math.max(0,row.last_row_idx || 0));
  }
  function scopedRows(rows) {
    switch (el('scFacet').value) {
      case 'short': return rows.filter(row=>remaining(row)>0 && remaining(row)<=10);
      case 'started': return rows.filter(row=>row.last_opened_at && row.last_row_idx!=null && !row.finished_at);
      case 'author': return rows.filter(row=>!row._catalog.book.author);
      default: return rows;
    }
  }
  function density(compact) {
    el('v3LibraryModal').classList.toggle('sc-dense',compact);
    el('scDensity').setAttribute('aria-pressed',String(compact));
  }
  function wireDesk() {
    if (initialized) return;
    initialized = true;
    if (matchMedia('(max-width:700px)').matches) el('scSaved').open = false;
    try { density(localStorage.getItem('studioCatalogCompact') === '1'); } catch (_) {}
    el('scDensity').onclick = ()=>{
      const compact = !el('v3LibraryModal').classList.contains('sc-dense');
      density(compact);
      try { localStorage.setItem('studioCatalogCompact',compact ? '1' : '0'); } catch (_) {}
    };
    el('scFacet').onchange = ()=>{ offset=0; window.v3LibraryApplyFilter(); };
    el('scProof').addEventListener('cancel',e=>{ e.preventDefault(); closeProof(); });
    el('scProof').addEventListener('keydown',e=>{
      if (e.key === 'Escape') { e.stopPropagation(); return; }
      if (!proofRow || e.altKey || e.ctrlKey || e.metaKey || e.target.closest('textarea,input,select')) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const direction = (e.key === 'ArrowRight') !== (document.documentElement.dir === 'rtl') ? 1 : -1;
      const next = ordered[ordered.findIndex(r=>r.id===proofRow.id)+direction];
      if (next) openProof(next);
    });
    el('v3LibrarySearch').addEventListener('input',editQuery);
    el('scSaveSearch').onclick = ()=>saveQuery(el('v3LibrarySearch').value.trim(),true);
    el('scProof').addEventListener('close',()=>{
      if (!el('scProof').open) { proofRow = null; proofToken++; }
    });
    el('v3LibraryModal').addEventListener('keydown',e=>{
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !el('scProof').open &&
          !e.target.closest('input,textarea,select,[contenteditable=true]')) {
        e.preventDefault();
        el('v3LibrarySearch').focus();
      }
    });
  }

  function reset() { offset = 0; group = null; publication = null; notice = ''; }
  function issuePlace(pubKey,issueKey=null) {
    publication=pubKey;
    group=issueKey;
    offset=0;
    notice='';
    window.v3LibraryApplyFilter();
    el('scGroup').querySelector('h3')?.focus({preventScroll:true});
  }
  function bibText(value) {
    return typeof value==='string' || typeof value==='number'
      ? String(value).normalize('NFC').trim().replace(/\s+/gu,' ') : '';
  }
  function describe(row) {
    let meta = {};
    try { meta = JSON.parse(row.source_meta_json || '{}') || {}; } catch (_) {}
    const b = meta.bibliography || {};
    const collections = Array.isArray(meta.collections) ? meta.collections.filter(c => typeof c === 'string') : [];
    const pub=bibText(b.publication), number=bibText(b.issue), year=bibText(b.year);
    const pubKey=pub.toLowerCase(), issueKey=JSON.stringify([year,number]);
    const issue = pub || number ? [pub, number && '№ ' + number, year].filter(Boolean).join(' · ') : '';
    const byline = [b.author, issue || b.year, b.genre && !issue && b.genre, b.pages && tr('pages', { value: b.pages })].filter(Boolean).join(' · ');
    const rawPath=Array.isArray(meta.catalog_path) ? meta.catalog_path : null;
    const path=topics.pathOf(rawPath,row.topic);
    const date = String(row.created_at || '').slice(0,10);
    return {
      book:b, pub, pubKey, number, year, issueKey, collections, path, rawPath, issue, byline, batch: meta.batch || '', date, position: Number(b.position) || Infinity,
      search: [...path,byline,b.year,b.issue && ('выпуск issue גיליון №' + b.issue),b.title_he,b.title_ru,b.parent_title,b.genre,meta.batch,...collections].filter(Boolean).join(' '),
      review: b.review || ''
    };
  }
  let studyOpened=false, catalogReady=false;
  function wireStudy(rows) {
    const trigger=el('scStudyOpen');
    if (!trigger || typeof window.ensureLocalDB!=='function') return;
    const lang=window.appGetLocale?.();
    trigger.hidden=false;
    trigger.textContent=lang==='he'?'בחירת חומר ל־ChatGPT':lang==='en'?'Choose for ChatGPT':'Подобрать для ChatGPT';
    const params=new URLSearchParams(location.search);
    async function launch(options){
      try{
        const picker=await import('/chatgpt/studio-picker.js?v=1094');
        await picker.open(rows,options,trigger);
      }catch{
        trigger.textContent=lang==='he'?'ניסיון נוסף':lang==='en'?'Try opening again':'Открыть подбор ещё раз';
      }
    }
    trigger.onclick=()=>launch(new URLSearchParams());
    if(!studyOpened&&params.get('studio')==='materials'&&['text','video'].includes(params.get('study'))){
      studyOpened=true;
      launch(params);
    }
  }
  // One line above the reading bookmark: today's session of a signed-in learner.
  function paintToday() {
    const line = window.MentorToday, host = el('scToday');
    if (!line || !host) return;
    const paint = () => {
      const x = line.peek();
      host.hidden = !x;
      if (!x) return host.replaceChildren();
      const a = node('a'), meta = node('span',x.meta);
      a.href = x.href;
      a.append(node('strong',x.title),meta);
      host.replaceChildren(a);
    };
    paint();
    line.load().then(paint);
  }
  function load(rows,sections) {
    wireDesk();
    paintToday();
    let resume = null;
    serialNames.clear();
    for (const r of rows) {
      r._catalog = describe(r);
      const c=r._catalog;
      if(c.pub && c.number && !serialNames.has(c.pubKey)) serialNames.set(c.pubKey,c.pub);
      if (!r._corpus && !r._shared && !r.is_archived && !r.finished_at && r.last_opened_at && r.last_row_idx != null &&
          (!resume || Date.parse(r.last_opened_at) > Date.parse(resume.last_opened_at))) resume = r;
    }
    for(const row of rows) {
      const c=row._catalog;
      c.serial=Boolean(c.number || serialNames.has(c.pubKey));
    }
    wireStudy(rows);
    if(sections) topics.index(rows,sections);
    else {topics.reindex(rows);paintSearches();}
    if (pinned) pinned = rows.find(r=>r.id === pinned.id) || null;
    paintPin();
    const host = el('scResume');
    host.hidden = !resume;
    host.replaceChildren();
    if (resume) {
      const b = button('', () => window.v3LibraryOpenText(resume.id, { resume: true }));
      b.append(node('span',tr('continue'),'sc-kicker'),node('strong',resume.title),
        node('span',tr('row',{value: Number(resume.last_row_idx)+1}) + (resume.catalog_rows ? ' / '+resume.catalog_rows : ''),'sc-position'));
      b.querySelector('strong').dir = 'auto';
      host.append(b);
      const sample = node('span',null,'sc-resume-sample');
      b.append(sample);
      ensureLocalDB().then(db=>db.previewStudioRows(resume.id,resume.last_row_idx)).then(lines=>{
        if (!lines[0] || !sample.isConnected) return;
        const he = node('span',lines[0].he || '');
        he.dir='rtl'; he.lang='he';
        const ru = node('span',lines[0].ru || '');
        ru.dir='auto'; ru.lang='ru';
        sample.append(he,ru);
      }).catch(()=>{});

    }
    catalogReady=true;
    wireViews();
  }
  // A choice made during the first SQLite read belongs to that first render.
  function wireViews(){
    el('scViews').onclick = e => {
      const next = e.target.closest('[data-view]');
      if (!next) return;
      v3LibraryLastRenderKey = null;
      view = next.dataset.view;
      topics.remember(view==='topics');
      reset();
      if(catalogReady)window.v3LibraryApplyFilter();
    };
  }
  function issueLabel(number,year) {
    return [number ? '№ '+number : tr('noIssueNumber'),year].filter(Boolean).join(' · ');
  }
  function issueIndex(rows) {
    const byKey=new Map();
    const root=publication===null;
    for(const row of rows) {
      const c=row._catalog;
      if(!c.serial || (!root && c.pubKey!==publication))continue;
      const key=root ? c.pubKey : c.issueKey;
      if(!byKey.has(key)) {
        const label=root ? (serialNames.get(key) || tr('noPublication')) : issueLabel(c.number,c.year);
        byKey.set(key,{key,label,number:c.number,year:c.year,count:0});
      }
      byKey.get(key).count++;
    }
    const collator=new Intl.Collator(document.documentElement.lang || 'ru',{numeric:true,sensitivity:'base'});
    return [...byKey.values()].sort((a,b)=>{
      if(root)return Number(!a.key)-Number(!b.key) || collator.compare(a.label,b.label);
      return Number(!a.number)-Number(!b.number) || collator.compare(b.year,a.year) || collator.compare(b.number,a.number);
    });
  }
  function issueHeading(host) {
    const name=serialNames.get(publication) || tr('noPublication');
    const nav=node('nav',null,'sc-topic-crumbs');
    nav.setAttribute('aria-label',tr('issues'));
    if(publication!==null)nav.append(button(tr('allPublications'),()=>issuePlace(null)));
    if(group!==null)nav.append(node('span','›'),button(name,()=>issuePlace(publication)));
    if(nav.childNodes.length)host.append(nav);
    let title=publication===null ? tr('publications') : name;
    if(group!==null) {
      const [year,number]=JSON.parse(group);
      title=issueLabel(number,year);
    }
    const heading=node('h3',title);
    heading.tabIndex=-1;
    heading.dir='auto';
    host.append(heading);
  }
  function groupInfo(r) {
    const c = r._catalog;
    if (c.batch) return ['batch:' + c.batch, c.batch];
    return ['date:' + c.date, c.date ? tr('added',{value:c.date}) : tr('unknownDate')];
  }
  function groups(rows) {
    const m = new Map();
    for (const r of rows) {
      const memberships = view === 'collections' ? r._catalog.collections.map(c => [c,c]) : [groupInfo(r)];
      for (const [key,label] of memberships) {
        if (!m.has(key)) m.set(key, {key,label,count:0,latest:''});
        const g = m.get(key);
        g.count++;
        if (r.created_at > g.latest) g.latest = r.created_at;
      }
    }
    return [...m.values()].sort((a,b) => b.latest.localeCompare(a.latest) || a.label.localeCompare(b.label));
  }
  function setPage(start) {
    offset = start;
    window.v3LibraryApplyFilter();
    el('scRange').scrollIntoView({block:'nearest'});
    el('scRange').focus({preventScroll:true});
  }
  function range(count) {
    const status = el('scRange');
    status.tabIndex = -1;
    status.textContent = count ? tr('range',{ first: offset+1, last: Math.min(offset+size,count), total: count.toLocaleString() }) : tr('empty');
    const pager = el('scPager');
    pager.replaceChildren();
    if (count <= size) return;
    const prev = button(tr('prev'), () => setPage(offset-size));
    const next = button(tr('next'), () => setPage(offset+size));
    prev.disabled = !offset;
    next.disabled = offset+size>=count;
    const jump = node('input');
    jump.type = 'number'; jump.min = 1; jump.max = Math.ceil(count/size);
    jump.value = 1+Math.floor(offset/size); jump.setAttribute('aria-label',tr('pageNumber'));
    jump.onchange = () => {
      const n = jump.valueAsNumber;
      if (Number.isInteger(n) && n >= 1 && n <= Number(jump.max)) setPage((n-1)*size);
      else jump.value = 1+Math.floor(offset/size);
    };
    pager.append(prev,jump,node('span',' / '+jump.max),next);
  }
  function bulkForm(host, rows) {
    const ids = rows.filter(r=>!r._corpus && !r._shared && !r.is_archived).map(r=>String(r.id));
    if (!ids.length) return;
    const form = node('form',null,'sc-tag');
    const input = node('input');
    input.type = 'text'; input.maxLength = 120; input.required = true;
    input.placeholder = tr('collection'); input.setAttribute('aria-label',tr('collection'));
    const apply = node('button',tr('apply',{count:ids.length}));
    apply.type = 'submit';
    const report = node('span',notice); report.setAttribute('role','status');
    const pub = node('input'), issue = node('input');
    for (const [field,key,len] of [[pub,'publication',160],[issue,'issue',48]]) {
      field.placeholder = tr(key); field.setAttribute('aria-label',tr(key)); field.maxLength = len;
    }
    const extra = node('details'); extra.append(node('summary',tr('setIssue')),pub,issue);
    form.append(input,apply,extra,report);
    const download = button(tr('exportGroup',{count:ids.length}),()=>v3LibraryExport(ids));
    const enqueue = button(tr('queueGroup',{count:ids.length}),async()=>{
      enqueue.disabled = true;
      try {
        const db = await ensureLocalDB();
        const added = await db.appendStudioQueue(ids);
        await syncDesk();
        v3LibraryLastRenderKey = null;
        window.v3LibraryApplyFilter();
        showToast(tr('batchQueued',{count:added}));
      } catch (_) { showToast(tr('deskError'),'error'); }
      finally { enqueue.disabled = false; }
    });
    host.append(download,enqueue);
    const move=topics.offerMove(rows);
    if(move)host.append(move);
    form.onsubmit = async e => {
      e.preventDefault();
      if (!input.value.trim()) return;
      apply.disabled = true;
      try {
        const db = await ensureLocalDB();
        const changed = await db.collectStudioMaterials(ids,{ collection:input.value.trim(),publication:pub.value,issue:issue.value });
        notice = tr('changed',{count:Number(changed),total:ids.length});
        await v3LibraryRefresh();
      } catch (_) {
        report.textContent = tr('tagError'); apply.disabled = false;
      }
    };
    host.append(form);
  }
  function page(rows,key) {
    if (key !== fingerprint) { offset=0; notice=''; fingerprint=key; }
    const host = el('scGroup');
    const listing = !['all','queue','topics'].includes(view) && group === null && !(view==='issues' && publication==='');
    el('scViews').querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.view === view)));
    host.replaceChildren();
    topics.feedback(el('scTopicFeedback'));
    el('scResume').classList.toggle('sc-topic-view',view==='topics');
    el('v3LibrarySearch').placeholder=tr(view==='topics' && topics.inBranch() ? 'branchSearch' : 'search');
    rows = scopedRows(rows);
    let entries = rows;
    if (view==='issues') {
      issueHeading(host);
      if(listing) {
        entries=issueIndex(rows);
        if(!entries.length)host.append(node('p',tr('emptyIssues'),'sc-empty'));
      } else {
        entries=rows.filter(r=>r._catalog.serial && r._catalog.pubKey===publication &&
          (publication==='' || r._catalog.issueKey===group));
        if(publication) entries.sort((a,b)=>a._catalog.position-b._catalog.position);
        bulkForm(host,entries);
      }
    } else if (view==='topics') entries=topics.render(host,rows);
    else if (listing) entries = groups(rows);
    else if (view === 'queue') {
      entries = rows.filter(r=>queue.has(String(r.id))).sort((a,b)=>queue.get(String(a.id))-queue.get(String(b.id)));
      if (!entries.length) host.append(node('p',tr(queue.size ? 'queueFiltered' : 'queueHint'),'sc-empty'));
    } else if (view !== 'all') {
      entries = rows.filter(r => view === 'collections' ? r._catalog.collections.includes(group) : groupInfo(r)[0] === group);
      const back = button(tr('back'),()=>{ reset(); window.v3LibraryApplyFilter(); });
      host.append(back,node('h3',view === 'collections' ? group : entries.length ? groupInfo(entries[0])[1] : tr('empty')));
      bulkForm(host,entries);
    }
    const pageKey=key+'|'+el('scFacet').value;
    if(view==='topics')offset=topics.resumeOffset(pageKey,offset);
    offset = Math.min(offset,Math.max(0,(Math.ceil(entries.length/size)-1)*size));
    if(view==='topics')topics.storeOffset(pageKey,offset);
    ordered = listing ? [] : entries;
    range(entries.length);
    editQuery();
    visible = entries.slice(offset,offset+size);
    el('v3LibraryList').hidden = listing || (['queue','topics'].includes(view) && !entries.length);
    if (listing) {
      const grid=node('div',null,'sc-groups');
      for (const g of visible) {
        const b=button('',()=>{
          if(view==='issues') {
            if(publication===null) issuePlace(g.key);
            else issuePlace(publication,g.key);
          } else { group=g.key; offset=0; window.v3LibraryApplyFilter(); }
        });
        b.append(node('strong',g.label),node('span',tr('items',{count:g.count})));
        grid.append(b);
      }
      host.append(grid);
      visible = [];
    }
    return visible;
  }
  function compact(card,row) {
    const top=node('div',null,'sc-record');
    const select=card.querySelector('input[data-act="select"]');
    select.setAttribute('aria-label',tr('select',{value:row.title}));
    const title=button(row.title || tr('untitled'),()=>card.querySelector('[data-act="open"]').click());
    title.className='sc-title'; title.dir='auto';
    const meta=row._catalog;
    const source = (meta.byline
      ? [meta.book.author, meta.issue || meta.book.year, !meta.issue && meta.book.genre, meta.book.pages && tr('pages',{value:meta.book.pages})]
      : [row.topic,row.source]).filter(Boolean);
    const label=node('div',null,'sc-label');
    label.append(title);
    if (source.length) {
      const line = node('span');
      for (const part of source) {
        if (line.firstChild) line.append(' · ');
        line.append(node('bdi',part));
      }
      label.append(line);
    }
    const locationLabel=view==='topics' ? topics.relativePath(meta.path) : topics.caption(meta.path);
    if(locationLabel && !row._shared && !row._corpus) {
      const loc=button(locationLabel,()=>topics.go(meta.path,true));
      loc.dir='auto'; loc.className='sc-location'; loc.title=tr('openBranch');
      label.append(loc);
    }
    const stage=row.finished_at ? tr('finished') : row.last_opened_at ? tr('opened') : tr('unread');
    const peek = button(tr('preview'),()=>openProof(row));
    peek.className = 'sc-peek';
    peek.setAttribute('aria-label',tr('preview')+' · '+row.title);
    const controls = node('div',null,'sc-row-controls');
    controls.append(peek);
    if (!row._corpus && !row._shared && !row.is_archived) {
      const added = queue.has(String(row.id));
      const mark = button(added ? '✓' : '+',()=>updateQueue(row,added ? 'remove' : 'append'));
      mark.className = 'sc-mark'; mark.title = tr(added ? 'removeQueue' : 'addQueue');
      mark.setAttribute('aria-label',mark.title+' · '+row.title);
      mark.setAttribute('aria-pressed',String(added));
      controls.append(mark);
    }
    top.append(select,label,node('span',stage,'sc-stage'),controls);
    if (view === 'queue') {
      const rank = queue.get(String(row.id))+1;
      label.prepend(node('small',tr('queueRank',{value:rank}),'sc-queue-rank'));
    }
    const details=node('div',null,'sc-record-details');
    details.id='sc-actions-'+encodeURIComponent(String(row.id));
    details.hidden=true;
    const more=button(tr('more'),()=>{
      details.hidden=!details.hidden;
      more.setAttribute('aria-expanded',String(!details.hidden));
    });
    more.className='sc-more';
    more.title=tr('details');
    more.setAttribute('aria-label',tr('more')+' · '+row.title);
    more.setAttribute('aria-expanded','false');
    more.setAttribute('aria-controls',details.id);
    while(card.firstChild) details.append(card.firstChild);
    card.append(top,more,details);
    if (meta.review) label.append(node('span',String(meta.review),'sc-review'));
  }
  function selection(host, rows, ids) {
    host.replaceChildren();
    bulkForm(host,rows.filter(row => ids.has(String(row.id))));
  }
  return {load,page,compact,selection,syncDesk,closeProof,wireViews,showTopics(){view='topics';topics.remember(true);}};
})();
