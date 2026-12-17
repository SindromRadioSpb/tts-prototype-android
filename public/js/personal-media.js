// Private Studio lessons. Only a numeric projection travels with the consented text.
// Neither local storage handles nor caption snapshots are transportable evidence.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./playback-source.js'));
  else root.PersonalMedia = factory(root.PlaybackSource);
})(globalThis, function (playback) {
  'use strict';
  const metaOf = text => text?.source_meta || playback.parseMeta(text?.source_meta_json);
  function eligible(text) {
    if (!playback || !/^text-/.test(text?.text_key || '')) return false;
    const m = metaOf(text);
    return !playback.isPublished(m) && m.provider === 'asr-draft' &&
      !!m.learning_material_task?.id && !!m.source?.audio?.asr;
  }
  function proof(text) {
    if (!eligible(text)) return null;
    const meta = metaOf(text), audio = meta.source.audio, ref = meta.source.media_package_ref;
    const outcome = meta.media_binding_outcome;
    if (!ref?.package_id || outcome?.status !== 'bound_verified' || outcome.provenance_checked !== true || outcome.package_id !== ref.package_id ||
        !audio.projection_of_revision_id || !audio.projection_sha256 || audio.timingDropReason ||
        !meta.playback_source || !audio.media?.sha256) return null;
    const current = playback.selected(playback.validate(meta.playback_source));
    if (!current?.source || !current.timing?.basis_sha256) return null;
    return { audio, ref, basis: current.timing.basis_sha256 };
  }
  async function verify(text, rows, candidate) {
    if (!candidate || !Array.isArray(rows) || !rows.length) return null;
    const p = proof(text);
    if (!p || candidate.revision !== p.audio.projection_sha256 || candidate.basis !== p.basis) return null;
    const entries = playback.safeEntries({ timing: candidate }, rows.length);
    if (!entries || entries.length > rows.length) return null;
    // A gap is never an invitation to play the preceding phrase for a second row.
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.blind || e.o >= rows.length || !Number.isFinite(e.end) || e.end <= e.t ||
          (i && entries[i-1].o >= e.o)) return null;
      e.end_o = e.o + 1;
    }
    if (await playback.timingBasis({ media: p.audio.media, timing: { entries } }, rows) !== p.basis) return null;
    return { revision: p.audio.projection_sha256, basis: p.basis, entries };
  }
  const plain = value => String(value || '').normalize('NFD').replace(/[^\p{L}\p{N}]/gu, '');
  function identity(row) {
    if (row.caption_segment_id) return row;
    return (row.edit_meta || JSON.parse(row.edit_meta_json || 'null'))?._studio_source;
  }
  async function project(text, rows, studio) {
    const p = proof(text);
    if (!p || !studio || !rows.length) return null;
    const repo = studio.browserRepository();
    const revision = await repo.getRevision(p.audio.projection_of_revision_id);
    if (!revision || revision.canonical_sha256 !== p.audio.projection_sha256 ||
        revision.segments?.length !== rows.length) return null;
    const media = await repo.getPackage(p.ref.package_id);
    if (!media || media.media_sha256 !== p.audio.media.sha256) return null;
    const mapped = [], seen = new Set();
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i], id = identity(row), seg = revision.segments[i];
      if (!id?.caption_segment_id || id.caption_segment_id !== seg.caption_segment_id ||
          !id.source_segment_id || !seg.source_segment_ids?.includes(id.source_segment_id) ||
          seen.has(id.caption_segment_id) || !plain(seg.text) ||
          plain(row.he_plain || row.hebrew_plain || row.he) !== plain(seg.text)) return null;
      seen.add(id.caption_segment_id);
      mapped.push({row_index:i, caption_segment_id:id.caption_segment_id});
    }
    const exact = studio.buildExactBindingPassport(revision, {
      package_id:media.package_id, revision_id:revision.revision_id, revision_sha256:revision.canonical_sha256,
      track_id:revision.track_id, mapping:{ rows:mapped }
    }, media);
    return verify(text, rows, {revision:revision.canonical_sha256, basis:p.basis, entries:exact.timing?.entries});
  }
  // Resolve only this open lesson. A replacement changes the local text id, but
  // the signed-in user's artifact and the caption occurrence ids survive it.
  async function resolve({db, text, studio, sync, ai, current, readOnly = false, onHints}) {
    if (!eligible(text) || !current()) return null;
    const rows = await db.getSentences(text.id);
    if (!current() || !rows.length) return null;
    const meta = metaOf(text);
    let local = await verify(text, rows, meta.personal_replay).catch(() => null);
    if (!local) local = await project(text, rows, studio).catch(() => null);
    if (!sync || readOnly || !current()) return local;
    async function reconcile() {
      const session = await sync.me(), grant = session?.consents?.cloud_texts;
      const allowed = () => current() && !!session?.user?.id &&
        localStorage.getItem('cloud.account_user_id') === String(session.user.id);
      if (!allowed() || !grant?.granted || grant.version !== sync.CLOUD_TEXTS_CONSENT_VERSION) return null;
      const response = await sync.jfetch('GET','/api/learner/artifacts/get?key='+encodeURIComponent(text.text_key));
      const result = response.json, cloud = result?.payload?.texts?.[0];
      if (!allowed() || response.status !== 200 || !result?.ok || !cloud || !eligible(cloud) ||
          cloud.text_key !== text.text_key || !text.updated_at || result.updated_at !== text.updated_at ||
          cloud.source_meta.source.audio.projection_sha256 !== meta.source.audio.projection_sha256 ||
          cloud.rows?.length !== rows.length) return null;
      const remote = await verify(text, rows, cloud.source_meta.personal_replay).catch(() => null);
      const hints = cloud.word_gloss_ai_layer;
      if (ai && hints?.rows?.length && allowed()) {
        const restored = await ai.remember(hints, rows).catch(() => null);
        if (restored?.stored && allowed()) onHints?.();
      }
      const known = new Set((hints?.rows || []).map(r => JSON.stringify([r.order_index,r.key])));
      const mine = ai && known.size < rows.length && allowed() ? await ai.portable(rows).catch(() => null) : null;
      const missing = mine?.rows?.filter(r => !known.has(JSON.stringify([r.order_index,r.key]))) || [];
      if (allowed() && (missing.length || (local && !remote))) {
        const payload = {};
        if (missing.length) payload.word_gloss_ai_layer = {schema:mine.schema, rows:missing};
        if (local && !remote) payload.personal_replay = local;
        const saved = await sync.jfetch('POST','/api/learner/artifacts/put',{
          artifact_key:text.text_key, updated_at:text.updated_at, restore_media_layer:true, payload
        });
        if (!saved.json?.ok) console.warn('[personal-media] sync', saved.status);
      }
      return allowed() ? remote : null;
    }
    const pending = reconcile().catch(() => null);
    // A local proof never waits for the network. Keep cloud recovery optional.
    if (local) return local;
    let timer;
    try {
      return await Promise.race([pending, new Promise(done => { timer = setTimeout(() => done(null), 12000); })]);
    } finally { clearTimeout(timer); }
  }
  return { eligible, hasProof: text => !!proof(text), verify, project, resolve };
});
