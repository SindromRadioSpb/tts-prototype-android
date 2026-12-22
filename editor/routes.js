'use strict';
// The editor connector in one call (plan docs/superpowers/plans/2026-12-11-editor-connector.md, Task 3): /mcp/editor on
// the assistant's OAuth (scope editor), its tools, and the tie between a connection and its news editor — a retired
// connection revokes its editor. Services come lazily (the news store and the media queue open on first use).
const { installEditorMcp } = require('./mcp');
const { createEditorTools } = require('./tools');
const { editorActor } = require('./identity');
const { createDotTask } = require('../news/newsDotTask');
const { createMediaDotTask } = require('../mediaqueue/mediaDotTask');
const { connectionEditorId } = require('../news/newsEditorAuth');
const { EDITOR_SCOPE } = require('../assistant/oauth');

// editorAuth: () => the news editor auth. services: () => { harvester, orders, cardTranslations, newsRepo, queue,
// channels, candidateRound, mediaCorrections, ws, packRate, dailyPublisher, translationReview }.
function installEditorConnector(app, { origin, oauth, editorAuth, services, mentor, lessonRevisions, lessonRevisionsEnabled=()=>false, audit = () => {} }) {
  oauth.onRetire(async ids => { for (const id of ids) await editorAuth().revokeConnectionEditor(id); });
  const newsTask = createDotTask(), mediaTask = createMediaDotTask();
  const lazy = key => new Proxy({}, { get: (_, k) => { const s = services()[key]; const v = s[k]; return typeof v === 'function' ? v.bind(s) : v; } });
  const tools = createEditorTools({
    harvester: lazy('harvester'), orders: lazy('orders'), cardTranslations: lazy('cardTranslations'), newsRepo: lazy('newsRepo'),
    queue: lazy('queue'), channels: lazy('channels'), mediaCorrections: lazy('mediaCorrections'),
    candidateRound: (...a) => services().candidateRound(...a),
    ws: lazy('ws'), packRate: lazy('packRate'),
    dailyPublisher: lazy('dailyPublisher'), translationReview: lazy('translationReview'),
    newsTask: { meta: () => newsTask.meta(), text: () => newsTask.get().text },
    mediaTask: { meta: () => mediaTask.meta(), text: () => mediaTask.get().text },
    audit: (type, actorId, detail) => audit(type, actorId, detail),
  });
  if(mentor){
    const extra=require('../mediaqueue/mentorTools');
    const calls=extra.tools(true), basic=tools.call;
    tools.TOOLS=tools.TOOLS.concat(calls);
    tools.call=(actor,name,args)=>calls.some(t=>t.name===name)
      ? extra.call(mentor(),{role:'editor',target:'editor:'+actor.editor_id,user_id:actor.user_id},name,args)
      : basic(actor,name,args);
  }
  if(lessonRevisions&&lessonRevisionsEnabled()){
    const revision=require('../mediaqueue/lessonRevisionTools');
    const basic=tools.call;
    tools.TOOLS=tools.TOOLS.concat(revision.tools);
    tools.call=(actor,name,args)=>revision.names.has(name)
      ? (lessonRevisionsEnabled()?revision.call(lessonRevisions(),{role:'editor',target:'editor:'+actor.editor_id,user_id:String(actor.user_id)},name,args):{ok:false,error:'LESSON_REVISION_DISABLED'})
      : basic(actor,name,args);
  }
  installEditorMcp(app, { origin, oauth, tools, audit, actorFor: async principal => {
    const actor=await editorActor(principal,editorAuth());
    return actor && {...actor,user_id:String(principal.user_id)};
  }});
  // The owner revoked a news editor on the News page: when it is a connection's editor, the connection goes too,
  // so the assistant page and the News page tell the same story.
  async function editorRevoked(editorId) {
    const ids = (await oauth.liveOfScope(EDITOR_SCOPE)).map(c => c.connection_id).filter(id => connectionEditorId(id) === String(editorId));
    if (ids.length) await oauth.retire(ids);
  }
  return { tools, editorRevoked };
}
module.exports = { installEditorConnector };
