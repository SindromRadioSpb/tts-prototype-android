(function () {
  'use strict';
  var t = function (k, p) { return typeof window.t === 'function' ? window.t(k, p) : k; };
  var $ = function (id) { return document.getElementById(id); };
  var csrf = '';
  var HINT_AFTER_MS = 2 * 3600 * 1000;

  function show(el, on) { if (!el) return; if (on) el.removeAttribute('hidden'); else el.setAttribute('hidden', ''); }
  function minsAgo(iso) { return Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000)); }
  async function req(method, url, body) {
    try {
      var r = await fetch(url, { method: method, credentials: 'same-origin', cache: 'no-store',
        headers: body || method !== 'GET' ? { 'content-type': 'application/json', 'X-LP-CSRF': csrf } : {}, body: body ? JSON.stringify(body) : undefined });
      var j = null; try { j = await r.json(); } catch (_) {}
      return { status: r.status, json: j };
    } catch (_) { return { status: 0, json: null }; }
  }

  function statusText(o) {
    if (o.kind === 'correction' && o.status === 'READY') return t('assistantPage.correctionSent');
    if (o.status === 'TAKEN') return t('assistantPage.status.TAKEN', { min: o.taken_at ? minsAgo(o.taken_at) : 0 });
    if (o.status === 'FAILED') return t('assistantPage.status.FAILED', { n: o.attempts || 3, reason: o.last_error || '' });
    if (o.status === 'DECLINED') return t('assistantPage.status.DECLINED', { reason: o.last_error || '' });
    return t('assistantPage.status.' + o.status);
  }

  function providerHelp() {
    var choice = $('apProvider').querySelector('input:checked')?.value || 'chatgpt';
    var url = choice === 'claude' ? 'https://claude.ai/settings/connectors' : choice === 'chatgpt' ? 'https://chatgpt.com/' : '';
    if (url) $('apSettings').href = url;
    show($('apSettings'), !!url);
    $('apProviderHelp').textContent = t('assistantPage.setup' + choice);
  }
  $('apProvider').addEventListener('change', providerHelp);
  var previousConnection;

  // Ф1.2a (spec 2026-12-16 Д1): which connected assistant receives orders; the person can switch or disconnect one.
  function renderAssistants(list) {
    var box = $('apAssistantsBox'), ul = $('apAssistants');
    if (!box || !ul) return;
    while (ul.firstChild) ul.removeChild(ul.firstChild);
    show(box, list.length > 1);
    if (list.length < 2) return;
    list.forEach(function (c) {
      var li = document.createElement('li'), name = document.createElement('strong');
      name.textContent = c.assistant_name || c.client_name;
      li.appendChild(name);
      if (c.receiver) {
        var mark = document.createElement('span');
        mark.className = 'ap-muted';
        mark.textContent = ' — ' + t('assistantPage.receiver.receives');
        li.appendChild(mark);
      } else {
        var main = document.createElement('button');
        main.type = 'button'; main.className = 'ap-btn'; main.setAttribute('data-main', c.client_name);
        main.textContent = t('assistantPage.receiver.makeMain');
        main.addEventListener('click', async function () {
          main.disabled = true;
          var r = await req('POST', '/api/me/assistant/receiver', { client_name: c.client_name });
          $('apAssistantsMsg').textContent = r.status === 200 ? t('assistantPage.receiver.switched', { name: c.assistant_name || c.client_name })
            : t('assistantPage.error.' + ((r.json && r.json.error) || 'NETWORK'));
          refresh();
        });
        li.appendChild(document.createTextNode(' '));
        li.appendChild(main);
      }
      var off = document.createElement('button');
      off.type = 'button'; off.className = 'ap-btn'; off.setAttribute('data-off', c.client_name);
      off.textContent = t('assistantPage.receiver.disconnectOne');
      off.addEventListener('click', async function () {
        off.disabled = true;
        await req('DELETE', '/api/me/assistant/connection', { client_name: c.client_name });
        refresh();
      });
      li.appendChild(document.createTextNode(' '));
      li.appendChild(off);
      ul.appendChild(li);
    });
  }

  function render(state) {
    $('apMcpUrl').textContent = state.mcp_url || '';
    var c = state.connection;
    $('apConn').textContent = !c ? t('assistantPage.waiting')
      : c.last_seen_at ? t('assistantPage.connected', { name: c.client_name || '', min: minsAgo(c.last_seen_at) })
      : t('assistantPage.connectedNever', { name: c.client_name || '' });
    var name = c && c.client_name || '';
    if (previousConnection !== (c ? name : null)) {
      $('apSetup').open = !c;
      previousConnection = c ? name : null;
    }
    providerHelp();
    renderAssistants(state.connections || []);
    show($('apFirst'), !!c);
    var chat = /claude/i.test(name) ? 'https://claude.ai/new' : /chatgpt|openai|^dot$/i.test(name) ? 'https://chatgpt.com/' : '';
    if (chat) $('apChat').href = chat;
    show($('apChat'), !!chat);
    show($('apManage'), !!c);
    show($('apDisconnect'), !!c);
    var stale = !!c && state.open_orders > 0 && (!c.last_seen_at || Date.now() - Date.parse(c.last_seen_at) > HINT_AFTER_MS);
    show($('apHint'), stale);
    show($('apCloudOff'), state.cloud !== true);
    var list = $('apOrders');
    while (list.firstChild) list.removeChild(list.firstChild);
    var orders = state.orders || [];
    show($('apEmpty'), !orders.length);
    orders.forEach(function (o) {
      var li = document.createElement('li');
      var head = document.createElement('div');
      var title = document.createElement('strong'); title.textContent = window.AssistantStudio && window.AssistantStudio.orderTitle ? window.AssistantStudio.orderTitle(o) : (o.title || t('assistantPage.untitled'));
      head.appendChild(title);
      head.appendChild(document.createTextNode(' · ' + statusText(o)));
      li.appendChild(head);
      if (o.text_key) {
        var link = document.createElement('a');
        link.href = (o.study_guide ? '/api/study-guide/room?open=' : '/library.html?open=') + encodeURIComponent(o.text_key);
        link.textContent = t('assistantPage.openMaterial');
        li.appendChild(link);
      }
      if (o.status === 'QUEUED' || o.status === 'TAKEN') {
        var b = document.createElement('button'); b.type = 'button'; b.className = 'ap-btn'; b.setAttribute('data-cancel', o.order_id);
        b.textContent = t('assistantPage.cancel');
        b.addEventListener('click', async function () { b.disabled = true; await req('POST', '/api/me/assistant/orders/' + encodeURIComponent(o.order_id) + '/cancel'); refresh(); });
        li.appendChild(b);
      }
      var log = document.createElement('details');
      var summary = document.createElement('summary');
      summary.textContent = t('assistantPage.history');
      log.appendChild(summary);
      if ((o.events || []).length) li.appendChild(log);
      (o.events || []).slice(0, 6).forEach(function (e) {
        var ev = document.createElement('div'); ev.className = 'ap-ev';
        var d = e.detail || {};
        ev.textContent = String(e.at || '').replace('T', ' ').slice(0, 19) + ' · ' + e.type + (d.tool ? ' ' + d.tool : '') + (d.code || d.error ? ' · ' + (d.code || d.error) : '')
          + (d.row_from != null ? ' · ' + d.row_from + '–' + d.row_to : '') + (d.bytes ? ' · ' + d.bytes + ' B' : '');
        log.appendChild(ev);
      });
      list.appendChild(li);
    });
  }

  async function refresh() {
    var r = await req('GET', '/api/me/assistant');
    show($('apError'), !r.json?.ok);
    if (r.json && r.json.ok) { render(r.json); show($('apBody'), true); }
    return r;
  }

  var catalogId = new URLSearchParams(location.search).get('catalog_plan');
  if (!/^cp_[a-f0-9]{32}$/.test(catalogId || '')) catalogId = null;
  function catalogValue(v) {
    if (Array.isArray(v)) return v.length ? v.join(' › ') : t('assistantPage.catalogNone');
    return v==null ? t('assistantPage.catalogNone') : String(v);
  }
  var catalogData=null, catalogPage=0;
  var catalogPageSize=10;
  function catalogRender(p) {
    catalogData=p;
    var panel=$('apCatalog'), status=$('apCatalogState'), list=$('apCatalogList');
    if (!panel || !catalogId) return;
    show(panel,true); show($('apCatalogApply'),false); show($('apCatalogStudio'),false);
    show($('apCatalogPages'),false);
    list.replaceChildren();
    if (!p?.ok) {
      status.textContent=t(p?.error==='CATALOG_PLAN_STALE' ? 'assistantPage.catalogStale' : 'assistantPage.catalogMissing');
      return;
    }
    status.textContent=t('assistantPage.catalogState.'+p.status,{n:p.count});
    show($('apCatalogApply'),p.status==='awaiting_confirmation');
    show($('apCatalogStudio'),p.status==='committed');
    var rows=p.entries || [], pages=Math.max(1,Math.ceil(rows.length/catalogPageSize));
    catalogPage=Math.max(0,Math.min(catalogPage,pages-1));
    show($('apCatalogPages'),pages>1);
    $('apCatalogPrev').disabled=catalogPage===0;
    $('apCatalogNext').disabled=catalogPage+1===pages;
    $('apCatalogPage').textContent=t('assistantPage.catalogPage',{page:catalogPage+1,pages:pages});
    list.start=catalogPage*catalogPageSize+1;
    for (var entry of rows.slice(catalogPage*catalogPageSize,(catalogPage+1)*catalogPageSize)) {
      var card=document.createElement('li'), link=document.createElement('a'), fields=document.createElement('ul');
      link.href='/library.html?open='+encodeURIComponent(entry.text_key); link.textContent=entry.title || t('assistantPage.untitled'); link.dir='auto';
      card.append(link,fields); list.append(card);
      for (var change of entry.changes || []) {
        var line=document.createElement('li'), from=document.createElement('bdi'), to=document.createElement('bdi');
        from.textContent=catalogValue(change.legacy_topic || change.before); to.textContent=catalogValue(change.after);
        line.append(t('assistantPage.catalogField.'+change.field)+': ',from,' → ',to);
        fields.append(line);
      }
    }
  }
  $('apCatalogPrev')?.addEventListener('click',()=>{catalogPage--;catalogRender(catalogData);});
  $('apCatalogNext')?.addEventListener('click',()=>{catalogPage++;catalogRender(catalogData);});
  async function loadCatalog() {
    if (!catalogId) return;
    var res = await req('GET','/api/me/assistant/catalog/'+catalogId);
    catalogRender(res.json);
  }
  $('apCatalogApply')?.addEventListener('click', async function(event) {
    var b=event.currentTarget;
    b.disabled=true;
    var res=await req('POST','/api/me/assistant/catalog/'+catalogId+'/commit',{});
    if (res.json?.ok) await loadCatalog();
    else catalogRender(res.json);
    b.disabled=false;
  });

  async function load() {
    var me = await req('GET', '/api/auth/me');
    var guest = me.status === 401 || (me.status === 200 && !me.json?.user);
    show($('apSignin'), guest);
    show($('apError'), !guest && !me.json?.ok);
    if (guest && catalogId) {
      var signin=$('apSignin').querySelector('a');
      signin.href='/api/auth/google/start?return='+encodeURIComponent('/assistant.html?catalog_plan='+catalogId)+'&mode=login';
    }
    if (guest || !me.json?.ok) return;
    csrf = me.json.csrf || '';
    await refresh();
    await loadCatalog();
  }

  var form = $('apForm');
  if (form) form.addEventListener('submit', async function (e) {
    e.preventDefault();
    var msg = $('apFormMsg');
    var r = await req('POST', '/api/me/assistant/orders', { text: $('apText').value, title: $('apTitle').value });
    if (r.status === 201) { $('apText').value = ''; $('apTitle').value = ''; msg.textContent = t('assistantPage.ordered'); refresh(); }
    else msg.textContent = t('assistantPage.error.' + ((r.json && r.json.error) || 'NETWORK'));
  });
  var copy = $('apCopy');
  if (copy) copy.addEventListener('click', function () { try { navigator.clipboard.writeText($('apMcpUrl').textContent); copy.textContent = t('assistantPage.copied'); } catch (_) {} });
  var off = $('apDisconnect');
  if (off) off.addEventListener('click', async function () { off.disabled = true; await req('DELETE', '/api/me/assistant/connection'); off.disabled = false; refresh(); });

  $('apRetry').addEventListener('click', load);
  let sourceSelection = 0;
  let chapterPrompt = '';
  $('apChapterCopy')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(chapterPrompt); $('apChapterCopy').textContent=t('personalChapter.copied'); }
    catch { $('apChapterRef').textContent=chapterPrompt; }
  });
  let pdf = null;
  let upload = 0;
  function clearPage() {
    ++upload;
    chapterPrompt='';
    show($('apChapterCopy'),false);
    $('apChapterRef').textContent='';
  }
  async function uploadCanvas(canvas,file,page,selection,request) {
    const out=$('apChapterRef');
    if (selection !== sourceSelection || request !== upload) return;
    let image=canvas.toDataURL('image/jpeg',0.8);
    if (image.length>700000) image=canvas.toDataURL('image/jpeg',0.55);
    const r=await req('POST','/api/me/assistant/chapter-source',{image});
    if (selection !== sourceSelection || request !== upload) return;
    if (!r.json?.ref) throw Error();
    chapterPrompt=t('personalChapter.prompt')+' '+r.json.ref+' ('+file.name+(page?', '+t('personalChapter.page')+' '+page:'')+')';
    out.textContent=chapterPrompt;
    $('apChapterCopy').textContent=t('personalChapter.copy');
    show($('apChapterCopy'),true);
  }
  $('apPdfPage')?.addEventListener('input',clearPage);
  $('apPdfUse')?.addEventListener('click', async () => {
    const number=Number($('apPdfPage').value), selection=sourceSelection;
    if (!pdf || !Number.isInteger(number) || number<1 || number>pdf.numPages) { $('apPdfPage').reportValidity(); return; }
    clearPage();
    const request=upload, file=$('apChapterImage').files[0];
    $('apChapterRef').textContent=t('personalChapter.uploading');
    try {
      const page=await pdf.getPage(number), original=page.getViewport({scale:1});
      const viewport=page.getViewport({scale:1550/Math.max(original.width,original.height)});
      const canvas=document.createElement('canvas');
      canvas.width=Math.ceil(viewport.width); canvas.height=Math.ceil(viewport.height);
      await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
      await uploadCanvas(canvas,file,number,selection,request);
    } catch { if(selection===sourceSelection && request===upload) $('apChapterRef').textContent=t('personalChapter.failed'); }
  });
  $('apChapterImage')?.addEventListener('change',async event=>{
    const selection=++sourceSelection, file=event.target.files[0], out=$('apChapterRef');
    clearPage();
    const request=upload;
    show($('apPdfControls'),false);
    if(pdf) { pdf.destroy().catch(()=>{}); pdf=null; }
    if(!file) return;
    out.textContent=t('personalChapter.uploading');
    try {
      if(file.type==='application/pdf' || /\.pdf$/i.test(file.name)) {
        if(file.size>40*1024*1024) throw Error();
        const module=await import('/vendor/study-pdf/4.10.38/pdf.min.mjs');
        module.GlobalWorkerOptions.workerSrc='/vendor/study-pdf/4.10.38/pdf.worker.min.mjs';
        const doc=await module.getDocument({data:await file.arrayBuffer(),isEvalSupported:false,enableXfa:false}).promise;
        if(selection!==sourceSelection){await doc.destroy();return;}
        pdf=doc; $('apPdfCount').textContent=doc.numPages;
        $('apPdfPage').max=doc.numPages; $('apPdfPage').value=1;
        out.textContent='';show($('apPdfControls'),true);return;
      }
      if(file.size>16*1024*1024) throw Error();
      const bitmap=await createImageBitmap(file);
      const scale=Math.min(1,1550/Math.max(bitmap.width,bitmap.height));
      const canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
      await uploadCanvas(canvas,file,null,selection,request);
    } catch { if(selection===sourceSelection && request===upload) out.textContent=t('personalChapter.failed'); }
  });
  if (location.hash === '#guide-source' && $('guide-source')) $('guide-source').open=true;
  var ready = load();
  setInterval(function () { if (csrf && document.visibilityState !== 'hidden') refresh(); }, 30000);
  window.AssistantPage = { ready: ready, refresh: refresh, render: render };
})();
