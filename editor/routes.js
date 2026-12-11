'use strict';
// The editor connector in one call (plan docs/superpowers/plans/2026-12-11-editor-connector.md, Task 3): /mcp/editor on
// the assistant's OAuth (scope editor), its tools, and the tie between a connection and its news editor — a retired
// connection revokes its editor. Services come lazily (the news store and the media queue open on first use).
const { installEditorMcp } = require('./mcp');
const { createEditorTools } = require('./tools');
const { editorActor } = require('./identity');
const { createDotTask } = require('../news/newsDotTask');
const { createMediaDotTask } = require('../mediaqueue/mediaDotTask');

// editorAuth: () => the news editor auth. services: () => { harvester, orders, cardTranslations, newsRepo, queue,
// channels, candidateRound, mediaCorrections, ws, packRate, dailyPublisher, translationReview }.
function installEditorConnector(app, { origin, oauth, editorAuth, services, audit = () => {} }) {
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
  installEditorMcp(app, { origin, oauth, tools, audit, actorFor: principal => editorActor(principal, editorAuth()) });
  return { tools };
}
module.exports = { installEditorConnector };
