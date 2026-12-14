'use strict';
const { atlasPreflight } = require('./personalAtlas');

// This is a projection, not an access check. imageURL is provided by the
// authorized handler and must address a private endpoint, never public assets.
function projectPersonalAtlas(input, atlasId, imageURL) {
  const checked=atlasPreflight(input);
  if(!checked.ok)return checked;
  if(typeof atlasId!=='string'||!/^pa-[0-9a-f]{24,64}$/.test(atlasId)||typeof imageURL!=='function')throw Error('ATLAS_PROJECTION_CONFIGURATION');
  const allowed='/api/me/assistant/atlases/'+atlasId+'/images/';
  const media=new Map(checked.asset_refs.map(ref=>{
    const target=imageURL(ref);
    if(typeof target!=='string'||!target.startsWith(allowed)||!/^[-/a-z0-9]+$/.test(target)||
        !/^[a-f0-9]{64}$/.test(target.slice(allowed.length)))throw Error('ATLAS_PRIVATE_IMAGE_ROUTE_REQUIRED');
    return [ref,target];
  }));
  const head={schema:'linguistpro.atlas-reader-index.1.0.0',atlas_id:atlasId,title_he:input.title.he,title_ru:input.title.ru,source:input.source,
    parts:[{id:'private',he:input.title.he,ru:input.title.ru}],sections:[],print_profile:'semantic-v2'};
  if(input.coverage){
    head.source_coverage={...checked.counts,entries:input.coverage.map(({number,status,reason,note})=>({number,status,...(reason?{reason}:{}),...(note?{note}:{})}))};
  }
  const sections=new Map();
  for(const sec of input.sections){
    const first=sec.pages[0].number,last=sec.pages.at(-1).number;
    const reference=sec.pages.every(p=>p.reference===true);
    const basis={id:sec.id,part:'private',he:sec.title.he,ru:sec.title.ru,first,last,translated:!reference,...(reference?{reference:true}:{})};
    head.sections.push(basis);
    const out={schema:'linguistpro.atlas-reader-section.1.0.0',atlas_id:atlasId,id:sec.id,part:'private',title_he:sec.title.he,title_ru:sec.title.ru,
      first,last,translated:!reference,...(reference?{reference:true}:{}),page_layout:'semantic-v2',print_profile:'semantic-v2',pages:[],terms:[],private_context:[]};
    const blockPages=new Map();
    for(const page of sec.pages) {
      const pg={page:page.number,printed_page:page.printed,reference:!!page.reference,title_he:page.title?.he,title_ru:page.title?.ru,
        image:media.get(page.image_ref),state:page.reference?'partial':'translated',translated:!page.reference,
        page_layout:'semantic-v2',items:[],figures:[],tables:[],examples:[],sequence:[]};
      const coverage=input.coverage?.[page.number-1];
      if(coverage)pg.source_objects=coverage.objects;
      for(const b of page.blocks){
        pg.sequence.push(b.id);blockPages.set(b.id,page.number);
        if(b.type==='text') {
          const {glosses,mwe,...fields}=b;
          pg.items.push({...fields,type:'block'});
          out.private_context.push({row_id:b.id,glosses:glosses.map(gloss=>({gloss})),mwe});
        } else if(b.type==='figure') {
          const frame=[0,0,1240,1754];
          pg.figures.push({id:b.id,crop:media.get(b.image_ref),caption_he:b.caption.he,caption_ru:b.caption.ru,bbox:frame,
            ...(b.placement==='reference'?{is_table:true}:{}),
            regions:(b.regions||[]).map(g=>({id:b.id+':region:'+g.id,bbox:g.bbox.map((n,i)=>n*frame[i%2+2]/10000),
              label_he:g.label.he,label_ru:g.label.ru,links:g.targets||[]}))});
        } else if(b.type==='table') {
          const cells=(head,rows)=>[head,...rows].flatMap((r,row)=>r.map((v,col)=>({...v,row,col,rowspan:1,colspan:1,role:row===0?'header':'data'})));
          const table={id:b.id,title_he:b.caption.he,title_ru:b.caption.ru,
            caption_he:b.caption.he,caption_ru:b.caption.ru,cells:cells(b.head,b.rows)};
          if(b.summary){
            const id=b.id+':summary';
            pg.sequence.splice(pg.sequence.length-1,0,id);
            pg.tables.push({id,title_he:b.caption.he+' — תקציר',title_ru:b.caption.ru+' — кратко',
              cells:cells(b.summary.head,b.summary.rows)});
          }
          if(b.profiles?.length){
            const col=b.head.length, role='header';
            table.cells.push({row:0,col,rowspan:1,colspan:1,role,he:'חתך',ru:'Профиль'});
            for(const x of b.profiles){
              table.cells.push({row:x.row+1,col,rowspan:1,colspan:1,role:'data',figure_images:[
                {id:b.id+':profile:'+x.row,crop:media.get(x.image_ref),maxWidth:90,alt:x.alt.ru+' · '+x.alt.he}
              ]});
            }
          }
          pg.tables.push(table);
        } else if(b.type==='formula') {
          pg.items.push({id:b.id,type:'formula',kind:'formula',source_text:b.expression,note:b.note.ru,
            vars:(b.variables||[]).map(v=>({latex:v.symbol,he:v.label.he,ru:v.label.ru,unit:v.unit}))});
        } else if(b.type==='exercise') {
          const question_ref=b.id+':question',step_refs=b.solution.map((_v,i)=>b.id+':step'+(i+1));
          pg.items.push({id:question_ref,type:'block',kind:'definition',...b.prompt,training_eligible:false},
            ...b.solution.map((v,i)=>({id:step_refs[i],type:'block',kind:'example_step',...v,training_eligible:false})));
          pg.examples.push({id:b.id,title_he:'תרגול',title_ru:'Самопроверка',question_ref,step_refs});
        }
      }
      out.pages.push(pg);
    }
    for(const t of input.terms||[]){
      const hits=t.hits.filter(k=>blockPages.has(k));
      if(hits.length)out.terms.push({id:t.id,he:t.label.he,ru:t.label.ru,hits:hits.map(id=>({id,page:blockPages.get(id)}))});
    }
    sections.set(sec.id,out);
  }
  return {ok:true,digest:checked.sha256,index:head,sections};
}
module.exports={projectPersonalAtlas};
