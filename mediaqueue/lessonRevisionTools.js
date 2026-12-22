'use strict';
// Revision drafts are separate from the ASR job lease. There is deliberately no
// editor publish/rollback/start tool: these require the signed-in owner's review.
const str=(max=120)=>({type:'string',maxLength:max});
const hash={type:'string',pattern:'^[a-f0-9]{64}$'};
const offset={type:'integer',minimum:0};
const page={offset,limit:{type:'integer',minimum:1,maximum:100}};
const schema=(name,description,properties,required,readOnlyHint)=>({name,description,inputSchema:{type:'object',additionalProperties:false,properties,required},annotations:{readOnlyHint,destructiveHint:false,openWorldHint:false}});
const tools=[
  schema('lesson_revision_assignments','List existing published-lesson revision requests explicitly assigned to this editor by the owner. Deleted lessons are terminal. Do not reopen an old media job or create a duplicate.',page,[],true),
  schema('lesson_revision_read','Read one bounded page of the current published lesson, including all study fields, and the revision/source hashes. Only a current assignment can be read.',{id:str(),...page},['id'],true),
  schema('lesson_revision_source','Read one bounded page of the immutable ASR evidence for your assigned revision. Use only source-supported text and timings. Do not reproduce tactical details of real attacks; stop if content is unsafe or uncertain.',{id:str(),...page},['id'],true),
  schema('lesson_revision_stage','Save an assigned ordinary educational revision in pages of up to 100 rows. Exact CAS hashes are required on each page. Rows must be complete and source-supported; no guessed timings or unsupported text. For each page confirm content_eligible:true only if reviewed and safe. Set complete:false on intermediate pages, complete:true on the final page. This is a draft; only the owner can publish after reviewing the exact diff.',{id:str(),expected_base_hash:hash,expected_source_sha:hash,expected_draft_hash:hash,from:offset,total:{type:'integer',minimum:1,maximum:1000},rows:{type:'array',minItems:1,maxItems:100,items:{type:'object',additionalProperties:false,properties:{source_from:offset,source_to:offset,source_word_from:offset,source_word_to:offset,he_plain:str(4096),he_niqqud:str(4096),translit:str(4096),translit_ru:str(4096),ru:str(4096),en:str(4096),glosses:{type:'array',items:{type:'object',properties:{gloss:str(120)},required:['gloss']}},mwe:{type:'array',items:{type:'object',properties:{from:offset,to:offset,gloss:str(120)},required:['from','to','gloss']}}},required:['source_from','source_to','he_plain','he_niqqud','translit','translit_ru','ru','glosses'],description:'Source indices inclusive. Optional source_word_from/source_word_to for an exact split; never provide guessed time values.'}},complete:{type:'boolean'},content_eligible:{type:'boolean'}},['id','expected_base_hash','expected_source_sha','expected_draft_hash','from','total','rows','complete','content_eligible'],false)
];
const names=new Set(tools.map(t=>t.name));
async function call(service,actor,name,args={}){
  if(!actor||actor.role!=='editor'||typeof actor.target!=='string'||!/^editor:[\w-]{1,96}$/.test(actor.target))return {ok:false,error:'LESSON_REVISION_DENIED'};
  if(!names.has(name))return {ok:false,error:'LESSON_REVISION_UNKNOWN_TOOL'};
  const {id,...body}=args;
  try{
    let result;
    if(name==='lesson_revision_assignments')result=await service.listAssigned(actor,body);
    else if(name==='lesson_revision_read')result=await service.readAssigned(actor,id,body);
    else if(name==='lesson_revision_source')result=await service.readSource(actor,id,body);
    else result=await service.stage(actor,id,body);
    return {ok:true,...result};
  }catch(e){if(e?.status>=400&&e?.status<500)return {ok:false,error:e.code||'LESSON_REVISION_INVALID',detail:e.detail||null};throw e;}
}
module.exports={tools,names,call};
