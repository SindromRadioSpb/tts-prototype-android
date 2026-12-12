/* Personal materials catalog, inside the existing Studio modal. */
window.StudioCatalog = (() => {
  'use strict';
  const size = 24;
  const el = id => document.getElementById(id);
  const tr = (key, values = {}) => window.t('catalog.' + key, values);
  let view = 'all', group = null, offset = 0, fingerprint = '', visible = [];
  let notice = '';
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
  function reset() { offset = 0; group = null; notice = ''; }
  function describe(row) {
    let meta = {};
    try { meta = JSON.parse(row.source_meta_json || '{}') || {}; } catch (_) {}
    const b = meta.bibliography || {};
    const collections = Array.isArray(meta.collections) ? meta.collections.filter(c => typeof c === 'string') : [];
    const issue = [b.publication, b.issue && '№ ' + b.issue, b.year].filter(Boolean).join(' · ');
    const byline = [b.author, issue, b.pages && tr('pages', { value: b.pages })].filter(Boolean).join(' · ');
    const date = String(row.created_at || '').slice(0,10);
    return {
      collections, issue, byline, batch: meta.batch || '', date, position: Number(b.position) || Infinity,
      search: [byline,b.issue && ('выпуск issue גיליון №' + b.issue),b.title_he,b.title_ru,b.parent_title,b.genre,meta.batch,...collections].filter(Boolean).join(' '),
      review: b.review || ''
    };
  }
  function load(rows) {
    let resume = null;
    for (const r of rows) {
      r._catalog = describe(r);
      if (!r._corpus && !r._shared && !r.is_archived && !r.finished_at && r.last_opened_at && r.last_row_idx != null &&
          (!resume || Date.parse(r.last_opened_at) > Date.parse(resume.last_opened_at))) resume = r;
    }
    const host = el('scResume');
    host.hidden = !resume;
    host.replaceChildren();
    if (resume) {
      const b = button('', () => window.v3LibraryOpenText(resume.id, { resume: true }));
      b.append(node('span',tr('continue'),'sc-kicker'),node('strong',resume.title),
        node('span',tr('row',{value: Number(resume.last_row_idx)+1}),'sc-position'));
      b.querySelector('strong').dir = 'auto';
      host.append(b);
    }
    el('scViews').onclick = e => {
      const next = e.target.closest('[data-view]');
      if (!next) return;
      view = next.dataset.view;
      reset();
      window.v3LibraryApplyFilter();
    };
  }
  function groupInfo(r) {
    const c = r._catalog;
    if (view === 'issues') return [c.issue, c.issue || tr('unknownIssue')];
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
    pager.append(prev,node('span', (1+Math.floor(offset/size))+' / '+Math.ceil(count/size)),next);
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
    host.append(download);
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
    if (key !== fingerprint) { reset(); fingerprint=key; }
    const host = el('scGroup');
    const listing = view !== 'all' && group === null;
    el('scViews').querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.view === view)));
    host.replaceChildren();
    let entries = rows;
    if (listing) entries = groups(rows);
    else if (view !== 'all') {
      entries = rows.filter(r => view === 'collections' ? r._catalog.collections.includes(group) : groupInfo(r)[0] === group);
      if (view === 'issues') entries.sort((a,b)=>a._catalog.position-b._catalog.position);
      const back = button(tr('back'),()=>{ reset(); window.v3LibraryApplyFilter(); });
      host.append(back,node('h3',view === 'collections' ? group : entries.length ? groupInfo(entries[0])[1] : tr('empty')));
      bulkForm(host,entries);
    }
    offset = Math.min(offset,Math.max(0,(Math.ceil(entries.length/size)-1)*size));
    range(entries.length);
    visible = entries.slice(offset,offset+size);
    el('v3LibraryList').hidden = listing;
    if (listing) {
      const grid=node('div',null,'sc-groups');
      for (const g of visible) {
        const b=button('',()=>{ group=g.key; offset=0; window.v3LibraryApplyFilter(); });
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
    const source=meta.byline || [row.topic,row.source].filter(Boolean).join(' · ');
    const label=node('div',null,'sc-label');
    label.append(title);
    if (source) { const line=node('span',source); line.dir='auto'; label.append(line); }
    const stage=row.finished_at ? tr('finished') : row.last_opened_at ? tr('opened') : tr('unread');
    top.append(select,label,node('span',stage,'sc-stage'));
    const details=node('details',null,'sc-record-details');
    details.append(node('summary',tr('details')));
    while(card.firstChild) details.append(card.firstChild);
    card.append(top,details);
    if (meta.review) label.append(node('span',String(meta.review),'sc-review'));
  }
  function selection(host, rows, ids) {
    host.replaceChildren();
    bulkForm(host,rows.filter(row => ids.has(String(row.id))));
  }
  return {load,page,compact,selection};
})();
