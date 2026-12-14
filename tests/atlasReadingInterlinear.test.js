const {test}=require('node:test');
const assert=require('node:assert/strict');
const AW=require('../public/js/atlas-words.js');
test('the atlas interlinear uses a prepared or personal meaning; rejected context stays a gap',()=>{
 assert.deepEqual(AW.readingGlossLabel({gloss:'подача'}),{text:'подача',source:'context'});
 assert.equal(AW.readingGlossLabel({gloss:'словарное чтение',wrongHint:true}),null);
 assert.equal(AW.readingGlossLabel({gloss:'вариант другой строки',shared:true}),null);
 assert.deepEqual(AW.readingGlossLabel({gloss:'подача на оборот',manual:true,shared:true,mwe:'не использовать'}),{text:'подача на оборот',source:'personal'});
});
test('a prepared expression appears once, but a second occurrence keeps its own label',()=>{
 const a={gloss:'число',mwe:'обороты в минуту',mweFrom:1};
 assert.deepEqual(AW.readingGlossLabel(a,null,1),{text:'обороты в минуту',source:'expression'});
 assert.deepEqual(AW.readingGlossLabel(a,a,2),{text:'',source:'expression'});
 assert.deepEqual(AW.readingGlossLabel({...a,mweFrom:3,uncertain:true},a,3),{text:'≈ обороты в минуту',source:'expression'});
});
test('plain words are not given context from a different indexed token',()=>{
 assert(AW.interlinearSameTokens(['מהירות','החיתוך'],['מְהִירוּת','הַחִיתּוּךְ']));
 assert(!AW.interlinearSameTokens(['מהירות','הסיבוב'],['מְהִירוּת','הַחִיתּוּךְ']));
 assert(!AW.interlinearSameTokens(['12','סיבובים'],['15','סִיבּוּבִים']));
 assert(!AW.interlinearSameTokens([],[]));
});
