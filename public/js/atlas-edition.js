/* Code-pinned editions. Never select mutable "latest", mix roots or fall back to the legacy edition. */
(function(root,factory){'use strict';var api=factory(root);if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.AtlasEdition=api;})(typeof globalThis==='undefined'?null:globalThis,function(root){
  'use strict';
  var NATIVE_PIN={"atlas_id":"a97001","revision":"a54d251c67a70e4fa4a8653472827ff4a94ced7e62db77054d6b86717e1f10cc","manifest_sha256":"6ece8bbb091cde0a38e50dc37d80d6e9b60cf03823f7496b7c2d4e9595613fe6"};
  var PIN={atlas_id:'a97001',revision:'50253381cb255822678b07e0ed41a608a3a701a661527eb796837b2f3ee64edc',manifest_sha256:'085d33fddbd04a1eaaa4a9e625273591683cdcf9ff19d0b16899d503132ada7a'};
  var CONTEXT_PIN='ca40870e123fd81e1388918f8bf3babc3c1acbe1ef1daca6fb5059b3ad9384f4';
  var NATIVE_ID='a97001rc32';
  // Technical reading candidate; this pin does not confer editorial/scientific acceptance.
  var RC32_CONTEXT_PIN='0c536665f54bd87bfc59e87f47a032a389cdddea031510eeb1a3eff6b4e43c4d';
  var RC32_SOURCE=Object.freeze({"edition_revision":"a54d251c67a70e4fa4a8653472827ff4a94ced7e62db77054d6b86717e1f10cc","edition_manifest_sha256":"6ece8bbb091cde0a38e50dc37d80d6e9b60cf03823f7496b7c2d4e9595613fe6","source_pdf_sha256":"eb4e4ee7f154bce30dbd61b094d6a42a9925af909bd7ecb2f80bce4639af0e0c","ai_dependencies_sha256":"d8d6a01cb09c32231d70dc008e5ab28c3c44e43af4bb617356682cafd0e2c174","source_overlay_manifest_sha256":"510f95fa7a36065c1597041160f9310d4003c2d8a7f8e3fd35bfc61b0b2e8519"});
  // Retained addendum release (3.11.879): rollback target, never a fallback.
  var ADDENDUM_RELEASE=Object.freeze({"pin":Object.freeze({"atlas_id":"a97001","revision":"841fd6424e8428ba5ebd1f489f514c5dff058d841e415c5a13a42fe7504b47cc","manifest_sha256":"17ad83041d068b2a0a53e669d47c69ea2a631bc25530ac847106d70e78994b3d"}),"contextPin":"eca82a3b2697d22a5be49fbb91f170b9dd7b3e1d60e2b43c12048828ee8fee19","sourceBinding":Object.freeze({"edition_revision":"841fd6424e8428ba5ebd1f489f514c5dff058d841e415c5a13a42fe7504b47cc","edition_manifest_sha256":"17ad83041d068b2a0a53e669d47c69ea2a631bc25530ac847106d70e78994b3d","source_pdf_sha256":"eb4e4ee7f154bce30dbd61b094d6a42a9925af909bd7ecb2f80bce4639af0e0c","ai_dependencies_sha256":"afbcc17988b98a553f052c5859e7bb893c71c0a1829f592c2cd23addcf3d2722","source_overlay_manifest_sha256":"e746d12b32d13d69177cce6dc2a25002d595b4026f1fd4e7cfaf8889e197b765"})});
  // Retained immutable rollback release. Selection is explicit, never a fallback.
  var PREVIOUS_NATIVE_PIN=Object.freeze({atlas_id:'a97001',revision:'cea369d48494fcf58e78e0567fb82477abe7bb21ba02112707c3d7ba31fc4fd7',manifest_sha256:'0211488a36ef6a03c6f277c6c913fb18165ab19430d13a4e623c95fc640ba332'});
  var PREVIOUS_RC32_SOURCE=Object.freeze({edition_revision:PREVIOUS_NATIVE_PIN.revision,edition_manifest_sha256:PREVIOUS_NATIVE_PIN.manifest_sha256,source_pdf_sha256:'eb4e4ee7f154bce30dbd61b094d6a42a9925af909bd7ecb2f80bce4639af0e0c',ai_dependencies_sha256:'40a1394203c35f94a81fa03b78f2f395fc26c112a4e079d0f9586c541d21cb00'});
  var V2_RELEASE=Object.freeze({"pin":{"atlas_id":"a97001","revision":"420c34275a26fe37cae12a41e77a77dde173de207164f6b5421c5a5dcf1c92bc","manifest_sha256":"20f06244b634c8296456693ec2a9620e5b19eb67f7df32a11efe3340f925018f"},"contextPin":"886489667313aaaf18d76676225af30395d1f5daebf16894b63ad6d921eb74d6","sourceBinding":{"edition_revision":"420c34275a26fe37cae12a41e77a77dde173de207164f6b5421c5a5dcf1c92bc","edition_manifest_sha256":"20f06244b634c8296456693ec2a9620e5b19eb67f7df32a11efe3340f925018f","source_pdf_sha256":"eb4e4ee7f154bce30dbd61b094d6a42a9925af909bd7ecb2f80bce4639af0e0c","ai_dependencies_sha256":"c994972077618ccc9c3d63277ee63ff1731a3180513fee8af702f8d2bd33a4f0","source_overlay_manifest_sha256":"f6749c7bea7b08d5539baef08e2a887da19824d15ec59a11d02fe901c2a5d1b9"}});
  Object.freeze(V2_RELEASE.pin);Object.freeze(V2_RELEASE.sourceBinding);
  function nativeReleaseFor(revision){
    var live=LIVE[NATIVE_ID];
    if(live&&revision===live.revision)return Object.freeze({pin:Object.freeze({atlas_id:NATIVE_PIN.atlas_id,revision:live.revision,manifest_sha256:live.manifest_sha256}),contextPin:live.context_pin,
      sourceBinding:Object.freeze(Object.assign({},RC32_SOURCE,{edition_revision:live.revision,edition_manifest_sha256:live.manifest_sha256}))});
    if(revision===V2_RELEASE.pin.revision)return V2_RELEASE;
    if(revision===ADDENDUM_RELEASE.pin.revision)return ADDENDUM_RELEASE;
    if(revision===NATIVE_PIN.revision)return Object.freeze({pin:Object.freeze({...NATIVE_PIN}),contextPin:RC32_CONTEXT_PIN,sourceBinding:RC32_SOURCE});
    if(revision===PREVIOUS_NATIVE_PIN.revision)return Object.freeze({pin:PREVIOUS_NATIVE_PIN,contextPin:'2f782372d533cbbe47fff439683f84d7fbb23bf44edc5486629f0dd1cb3b0dfd',sourceBinding:PREVIOUS_RC32_SOURCE});
    return null;
  }
  // Live corpora (spec 2026-12-01-live-corpora §4): the server names the current edition of 97001 and of its native RC3.2
  // projection (a97001rc32, plan 2026-12-02-live-corpora-p2) after a dot correction.
  // The code pin is the edition-basis: used until the first answer, and when there is no pointer. The last known pointer
  // is kept for offline opening. Bytes are verified against the pointer's hashes exactly as against the code pin.
  var LIVE=Object.create(null),LIVE_KEY='lp.atlasLive.',HEX=/^[a-f0-9]{64}$/,LIVE_IDS=['a97001',NATIVE_ID];
  // The edition in code a pointer's corrections descend from (its basis).
  function basisFor(id){return id===NATIVE_ID?NATIVE_PIN:id===PIN.atlas_id?PIN:null;}
  function liveValid(p,id){var b=basisFor(id);return !!p&&!!b&&p.atlas_id===id&&p.basis===b.revision&&HEX.test(p.revision)&&HEX.test(p.manifest_sha256)&&HEX.test(p.context_pin);}
  LIVE_IDS.forEach(function(id){try{var stored=root&&root.localStorage&&JSON.parse(root.localStorage.getItem(LIVE_KEY+id)||'null');if(liveValid(stored,id))LIVE[id]=Object.freeze(stored);}catch(_){}});
  function pinFor(id){var b=basisFor(id);if(!b)return null;return LIVE[id]?{atlas_id:b.atlas_id,revision:LIVE[id].revision,manifest_sha256:LIVE[id].manifest_sha256}:b;}
  function contextPinOf(id){return id===PIN.atlas_id&&LIVE[id]?LIVE[id].context_pin:CONTEXT_PIN;}
  var clients=new Map(),resolving=Object.create(null),resolvedAt=Object.create(null);
  function adopt(id,p){
    var cur=LIVE[id];if(p&&cur&&cur.revision===p.revision&&cur.context_pin===p.context_pin)return;
    if(p)LIVE[id]=Object.freeze({atlas_id:p.atlas_id,revision:p.revision,manifest_sha256:p.manifest_sha256,context_pin:p.context_pin,basis:p.basis});else if(cur)delete LIVE[id];else return;
    clients.delete(id);
    evict(id);
    try{if(p)root.localStorage.setItem(LIVE_KEY+id,JSON.stringify(LIVE[id]));else root.localStorage.removeItem(LIVE_KEY+id);}catch(_){}
  }
  // A superseded corrected edition's JSON leaves the device cache. Both atlases share the a97001 edition folder, so every
  // edition named in code and both live ones stay.
  function evict(id){
    try{if(!root.caches||LIVE_IDS.indexOf(id)<0)return;var keep=[PIN.revision,NATIVE_PIN.revision,PREVIOUS_NATIVE_PIN.revision,V2_RELEASE.pin.revision,ADDENDUM_RELEASE.pin.revision].concat(LIVE_IDS.map(function(x){return LIVE[x]&&LIVE[x].revision;}));
      root.caches.open('atlas-editions-v1').then(function(c){return c.keys().then(function(keys){keys.forEach(function(req){
        var m=/\/data\/atlas-editions\/a97001\/([a-f0-9]{64})\//.exec(new URL(req.url).pathname);if(m&&keep.indexOf(m[1])<0)c.delete(req);});});}).catch(function(){});
    }catch(_){}
  }
  // → the pin to open (asks the server at most once a minute; a failure or 2.5 s of silence keeps the last known edition).
  function resolve(id,options){
    if(LIVE_IDS.indexOf(id)<0)return Promise.resolve(pinFor(id));
    options=options||{};var f=options.fetch||(root&&root.fetch&&root.fetch.bind(root));
    if(!f)return Promise.resolve(pinFor(id));
    if(resolving[id])return resolving[id];
    if(!options.force&&resolvedAt[id]&&Date.now()-resolvedAt[id]<60000)return Promise.resolve(pinFor(id));
    resolving[id]=Promise.race([Promise.resolve().then(function(){return f('/api/live-editions/atlas/'+id,{cache:'no-cache',credentials:'same-origin'});}),
        new Promise(function(_,reject){setTimeout(function(){reject(new Error('LIVE_EDITION_TIMEOUT'));},options.timeoutMs||2500);})])
      .then(function(r){if(r.status===404)return null;if(!r.ok)throw new Error('LIVE_EDITION_UNAVAILABLE');return r.json();})
      .then(function(j){resolvedAt[id]=Date.now();if(j===null||(j&&j.ok&&!liveValid(j.payload,id)))adopt(id,null);else if(j&&j.ok)adopt(id,j.payload);return pinFor(id);})
      .catch(function(){return pinFor(id);})
      .then(function(v){resolving[id]=null;return v;});
    return resolving[id];
  }
  var CONTRACT='atlas-97001-structure-4';
  function componentsReady(scope){return ['AtlasReader','AtlasWords','AtlasTrain','AtlasSearch'].every(k=>scope[k]&&scope[k].editionContract===CONTRACT);}
  function fail(code){var e=new Error(code);e.code=code;throw e;}
  function base(id){var pin=pinFor(id);return pin?'/data/atlas-editions/'+pin.atlas_id+'/'+pin.revision+'/':'/data/atlas/'+encodeURIComponent(id)+'/';}
  // Page images never change in a correction: they are always read from the code edition, so a learner's device keeps one copy.
  function assetUrl(url){var prefix='/data/atlas/a97001/assets/';return typeof url==='string'&&url.startsWith(prefix)&&/^[A-Za-z0-9_.-]+\.(png|jpg|webp)$/.test(url.slice(prefix.length))?'/data/atlas-editions/'+PIN.atlas_id+'/'+PIN.revision+'/assets/'+url.slice(prefix.length):url;}
  // Supplier bytes stay immutable. Only application identities are projected after SHA verification.
  // Every projected object ID retains its original source_id for PDF provenance and comparison.
  function projectCorpus(value,prefix){
    function identity(text){
      if(text.startsWith('/data/atlas/a97001/assets/'))return prefix+'assets/'+text.slice('/data/atlas/a97001/assets/'.length);
      return text.replace(/a97001(?=[:/]|$)/g,NATIVE_ID);
    }
    function walk(v){
      if(typeof v==='string')return identity(v);
      if(Array.isArray(v))return v.map(walk);
      if(!v||typeof v!=='object')return v;
      var out={};Object.keys(v).forEach(function(k){out[identity(k)]=walk(v[k]);});
      if(typeof v.id==='string'&&v.id.startsWith('a97001:'))out.source_id=v.id;
      if(v.atlas_id==='a97001')out.source_atlas_id='a97001';
      return out;
    }
    return walk(value);
  }
  function createClient(id,options){
    options=options||{};var pin=Object.hasOwn(options,'pin')?options.pin:pinFor(id);
    var release=id===NATIVE_ID&&pin?nativeReleaseFor(pin.revision):null;
    var contextPin=Object.hasOwn(options,'contextPin')?options.contextPin:id===NATIVE_ID?(release&&release.contextPin):contextPinOf(id);
    var rc32Loader;
    var prefix=pin?'/data/atlas-editions/'+pin.atlas_id+'/'+pin.revision+'/':'/data/atlas/'+encodeURIComponent(id)+'/',fetcher=options.fetch||root.fetch.bind(root),cryptoApi=options.crypto||root.crypto,manifestPromise,contextManifestPromise;
    async function hash(bytes){if(!cryptoApi||!cryptoApi.subtle)fail('ATLAS_EDITION_CRYPTO');return Array.from(new Uint8Array(await cryptoApi.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');}
    async function bytes(file){var r=await fetcher(prefix+file,{cache:'no-cache'});if(!r.ok)fail('ATLAS_EDITION_UNAVAILABLE');return new Uint8Array(await r.arrayBuffer());}
    function manifest(){
      if(!pin)return Promise.resolve(null);
      if(!manifestPromise)manifestPromise=(async()=>{var b=await bytes('manifest.json');if(await hash(b)!==pin.manifest_sha256)fail('ATLAS_EDITION_MANIFEST_HASH');var m=JSON.parse(new TextDecoder().decode(b));
        if(m.schema!=='linguistpro.atlas-edition.1'||m.atlas_id!==pin.atlas_id||m.structure_revision!==pin.revision||!m.files)fail('ATLAS_EDITION_MANIFEST');return m;
      })().catch(e=>{manifestPromise=null;throw e;});
      return manifestPromise;
    }
    async function json(file){
      if(typeof file!=='string'||!file.endsWith('.json')||file.startsWith('/')||file.includes('..')||/[?#\\]/.test(file))fail('ATLAS_EDITION_PATH');
      var m=await manifest(),entry=m&&m.files[file];if(m&&!entry)fail('ATLAS_EDITION_FILE_NOT_PUBLISHED');
      var b=await bytes(file);if(entry&&(b.length!==entry.bytes||await hash(b)!==entry.sha256))fail('ATLAS_EDITION_FILE_HASH');
      var result=JSON.parse(new TextDecoder().decode(b));
      if(pin&&file.startsWith('sections/')&&result.structure_revision!==pin.revision)fail('ATLAS_EDITION_SECTION');
      return id===NATIVE_ID?projectCorpus(result,prefix):result;
    }
    async function contextJson(file){
      if(id===NATIVE_ID)fail('ATLAS_CONTEXT_ROWS_REQUIRED');
      if(!pin||id!=='a97001')return json('context-ai/'+file);
      if(!/^s[0-9]{2}-[a-z0-9-]+\.json$/.test(file))fail('ATLAS_CONTEXT_PATH');
      if(!contextPin)fail('ATLAS_CONTEXT_NOT_PUBLISHED');
      var contextBase='/data/atlas-context/a97001/'+contextPin+'/';
      async function get(name){var response=await fetcher(contextBase+name,{cache:'no-cache'});if(!response.ok)fail('ATLAS_CONTEXT_UNAVAILABLE');return new Uint8Array(await response.arrayBuffer());}
      if(!contextManifestPromise)contextManifestPromise=(async()=>{
        var bytes=await get('manifest.json');if(await hash(bytes)!==contextPin)fail('ATLAS_CONTEXT_MANIFEST_HASH');
        var m=JSON.parse(new TextDecoder().decode(bytes));
        if(m.schema!=='linguistpro.atlas-context.1'||m.atlas_id!==id||m.edition_revision!==pin.revision||m.edition_manifest_sha256!==pin.manifest_sha256||!m.files)fail('ATLAS_CONTEXT_MANIFEST');
        return m;
      })().catch(e=>{contextManifestPromise=null;throw e;});
      var entry=(await contextManifestPromise).files[file];if(!entry)fail('ATLAS_CONTEXT_FILE_NOT_PUBLISHED');
      var bytes=await get(file);if(bytes.length!==entry.bytes||await hash(bytes)!==entry.sha256)fail('ATLAS_CONTEXT_FILE_HASH');
      var layer=JSON.parse(new TextDecoder().decode(bytes));
      if(layer.atlas!==id||layer.section!==file.slice(0,-5)||layer.source_revision!==entry.source_revision)fail('ATLAS_CONTEXT_SOURCE');
      return layer;
    }
    // json() verifies the original bytes before projection. Cross-file references
    // must still equal the signed source manifest, never a hash of rewritten IDs.
    async function checkLink(file,expected){
      var m=await manifest();if(!m||!m.files[file]||m.files[file].sha256!==expected)fail('ATLAS_EDITION_LINK_HASH');
    }
    function url(value){if(typeof value!=='string'||!value.startsWith(prefix))return Promise.reject(new Error('ATLAS_EDITION_ROOT'));return json(value.slice(prefix.length));}
    async function contextForRows(sid,rows){
      if(id!==NATIVE_ID)fail('ATLAS_CONTEXT_CORPUS');
      if(!contextPin)fail('ATLAS_CONTEXT_NOT_PUBLISHED');
      // Bind to the code pin and the actually verified source, never to server claims.
      await manifest();
      if(!release||pin.manifest_sha256!==release.pin.manifest_sha256)fail('ATLAS_CONTEXT_SOURCE');
      if(!rc32Loader)rc32Loader=root.AtlasContextRC32Loader.create({contextPin,sourceBinding:release.sourceBinding,
        fetch:fetcher,crypto:cryptoApi,contract:root.AtlasContextContract,ai:root.window?.WordGlossAI||root.WordGlossAI,addressed:root.AtlasContextAddressed});
      return rc32Loader.load(sid,rows);
    }
    return {base:prefix,json:json,contextJson:contextJson,contextForRows:contextForRows,url:url,manifest:manifest,checkLink:checkLink,revision:pin&&pin.revision};
  }
  function client(id){if(!clients.has(id))clients.set(id,createClient(id));return clients.get(id);}
  return {resolve:resolve,base:base,assetUrl:assetUrl,client:client,createClient:createClient,projectCorpus:projectCorpus,nativeReleaseFor:nativeReleaseFor,componentsReady:componentsReady,contract:CONTRACT,pin:Object.freeze(Object.assign({},PIN)),pinFor:id=>{var pin=pinFor(id);return pin?Object.freeze(Object.assign({},pin)):null;},basisFor:id=>{var pin=basisFor(id);return pin?Object.freeze(Object.assign({},pin)):null;},contextPin:CONTEXT_PIN,contextPinFor:id=>id===NATIVE_ID?RC32_CONTEXT_PIN:id==='a97001'?CONTEXT_PIN:null,rc32SourceBinding:RC32_SOURCE};
});
