'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const C=require('../public/js/mediatheque-core');
const source=fs.readFileSync(path.resolve(__dirname,'../public/js/mediatheque-ui.js'),'utf8');
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
const turn=()=>new Promise(r=>setImmediate(r));
test('ordinary catalog links detect both browsers on Xiaomi and preserve explicit overrides',()=>{
  const context=vm.createContext({});
  vm.runInContext(source.slice(source.indexOf('function catalogTvParam('),source.indexOf('\nconst catalogUrl')),context);
  const mode=(agent,search='')=>context.catalogTvParam(new URLSearchParams(search),agent);
  const browser='Mozilla/5.0 (Linux; Android 14; MiTV-MOEU0 Build/UKN1.240806.017; wv) AppleWebKit/537.36 Chrome/159.0.8154.33 Mobile Safari/537.36';
  const yandex='Mozilla/5.0 (Linux; Android 14; MiTV-MOEU0 Build/UKN1.240806.017; wv) AppleWebKit/537.36 Chrome/159.0.8154.33 YaBrowser/26.8.1.703 (lite) TV Safari/537.36';
  const phone='Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/159.0.8154.33 Mobile Safari/537.36';
  assert.equal(mode(browser),'1');
  assert.equal(mode(yandex),'1');
  assert.equal(mode(yandex.replace('MiTV-MOEU0','K')),'1');
  assert.equal(mode(phone),'');
  assert.equal(mode('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) Mobile Safari/604.1'),'');
  assert.equal(mode('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/159.0.8154.33 Safari/537.36'),'');
  assert.equal(mode(yandex,'?tv=0'),'0');
  assert.equal(mode(phone,'?tv=1'),'1');
});
test('public catalogue is usable while local data, tutor and owner draft are pending',async()=>{
  const local=deferred(),tutor=deferred(),draft=deferred(),renders=[];
  const state={space:'public',personal:{structure:C.empty()},published:{items:[]},publicReady:false,localReady:false};
  const context={state,C,loadEpoch:0,tutorEnabled:false,pendingPosition:null,externalRefreshDirty:false,offerShare(){},
    performance:{now:()=>1,measure(){}},$:()=>({open:false}),localStorage:{setItem(){}},render:()=>renders.push({ready:state.publicReady,loading:state.loading,draft:state.draft}),
    loadPublic:async()=>{state.publicReady=true;},loadLocal:()=>local.promise,
    api:url=>url.includes('capabilities')?tutor.promise:url.includes('publication')?draft.promise:Promise.resolve({user:{role:'owner'}})};
  vm.createContext(context);vm.runInContext(source.slice(source.indexOf('async function loadAll()'),source.indexOf('\nasync function save(')),context);
  const pending=vm.runInContext('loadAll()',context);await turn();
  assert.ok(renders.some(r=>r.ready&&!r.loading),'public is rendered before unrelated tasks');assert.equal(state.draft,undefined);
  const publishedDraft={revision:7};draft.resolve(publishedDraft);await turn();assert.equal(state.draft,publishedDraft,'owner banner data arrives independently');
  local.resolve();tutor.resolve({enabled:true});await pending;assert.equal(context.tutorEnabled,true);
});
test('a public material link retains public identity even if its local copy exists',()=>{
  const context={state:{space:'public'},tvCatalog:false,makeHref:()=>'/mediatheque.html',encodeURIComponent};vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('function materialHref('),source.indexOf('\nfunction publicMaterialLink(')),context);
  context.item={available:true,localId:'private-browser-id',ref:{slug:'video',workId:'episode',snapshotHash:'abc'}};
  const href=vm.runInContext('materialHref(item)',context);
  assert.match(href,/public_corpus=video&public_work=episode&public_snapshot=abc/);assert.doesNotMatch(href,/my_text/);
  context.item.videoId='abcdefghijk';
  context.HTMLIFrameElement={prototype:{}};
  const mobile=new URL(vm.runInContext('materialHref(item)',context),'https://example.test');
  assert.equal(mobile.pathname,'/study-library.html');
  assert.equal(mobile.searchParams.has('tv'),false);
  assert.equal(mobile.searchParams.get('return_to'),'/mediatheque.html');
  context.HTMLIFrameElement.prototype.credentialless=false;
  assert.match(vm.runInContext('materialHref(item)',context),/^\/library\.html\?/);
  context.tvCatalog=true;context.makeHref=()=>'/mediatheque.html?tv=1';
  const tvHref=new URL(vm.runInContext('materialHref(item)',context),'https://example.test');
  assert.equal(tvHref.pathname,'/study-library.html');
  assert.equal(tvHref.searchParams.get('tv'),'1');
  assert.equal(tvHref.searchParams.get('public_snapshot'),'abc');
  assert.equal(tvHref.searchParams.get('return_to'),'/mediatheque.html?tv=1');
  context.state.space='personal';assert.match(vm.runInContext('materialHref(item)',context),/my_text=private-browser-id/);
});
