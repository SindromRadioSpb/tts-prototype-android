'use strict';
// The actor an editor connection works as (plan 2026-12-11-editor-connector, Task 2): the same shape the news and
// mediatheque services get from an editor key, so leases, receipts and journals treat it as one more editor.
async function editorActor(principal, editorAuth) {
  if (!principal || principal.scope !== 'editor') return null;
  const e = await editorAuth.ensureConnectionEditor({ connection_id: principal.connection_id, client_name: principal.client_name, owner_id: principal.user_id });
  return e ? { id: 'editor:' + e.editor_id, editor_id: e.editor_id, label: e.label, kind: 'editor', via: 'connection' } : null;
}
module.exports = { editorActor };
