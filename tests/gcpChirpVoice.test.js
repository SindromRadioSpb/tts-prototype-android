const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const root=path.join(__dirname,'..');
const read=f=>fs.readFileSync(path.join(root,f),'utf8');
const Speech=require('../public/js/atlas-speech.js');
test('Chirp 3 keeps the rate and drops pitch without changing old voices',()=>{
 const server=read('server.js');
 const f=server.slice(server.indexOf('function isHebrewChirp3Hd'), server.indexOf('async function gcpTtsRestSynthesize'));
 const adapt=vm.runInNewContext(f+'\ncompatibleGoogleTtsRequest');
 for(const name of ['he-IL-Chirp3-HD-Sulafat','he-IL-Chirp3-HD-Umbriel']){
  const request={voice:{name}, audioConfig:{audioEncoding:'MP3',speakingRate:.85,pitch:2.5}};
  const result=adapt(request);
  assert.equal(result.audioConfig.speakingRate,.85);assert.equal(result.audioConfig.audioEncoding,'MP3');
  assert(!('pitch' in result.audioConfig));assert.equal(request.audioConfig.pitch,2.5);
 }
 const legacy={voice:{name:'he-IL-Standard-A'},audioConfig:{pitch:2.5}};
 assert.equal(adapt(legacy),legacy);
});
test('formula speech stays compatible for existing atlases, invalidates on new MathML changes',()=>{
 const old=Speech.sourceOf({type:'formula',latex:'v=1',vars:[{latex:'v',he:'מהירות',unit:'m/s'}]});
 assert.equal(old,JSON.stringify([Speech.CONTRACT,'formula','v=1',[['v','מהירות','m/s']]]));
 const a={type:'formula',source_text:'v=10',mathml:'<math><mn>10</mn></math>',vars:[]};
 assert.notEqual(Speech.sourceOf(a),Speech.sourceOf({...a,mathml:'<math><mn>12</mn></math>'}));
 assert.notEqual(Speech.sourceOf(a),Speech.sourceOf({...a,source_text:'v=12'}));
});
