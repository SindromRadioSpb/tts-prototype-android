'use strict';
// dot's candidate round (spec 2026-11-27 §5.2): translate the new titles, write the previews, pick up to the day's quota.
// Shared by POST /api/media-queue/editor/candidates and the editor connector's media_candidates_submit.
const { MediaQueueError } = require('./mediaQueueRepo');

function createCandidateRound({ channels, queue, audit = () => {} }) {
  return async function candidateRound(actor, body = {}, ip = null) {
    const picks = body.picks == null ? [] : body.picks;
    if (!Array.isArray(picks) || picks.length > 5) throw new MediaQueueError('MEDIA_INPUT_INVALID', 400, 'picks');
    if (body.previews != null && (!Array.isArray(body.previews) || body.previews.length > 100))
      throw new MediaQueueError('MEDIA_INPUT_INVALID', 400, 'previews');
    const { translated } = await channels.translate(body.translations == null ? [] : body.translations, actor.editor_id);
    const results = [];
    // Each pick on its own: one refused video does not stop the others (per-item best-effort).
    for (const id of picks) {
      try {
        const cand = await channels.get(id);
        if (!cand) throw new MediaQueueError('MEDIA_CANDIDATE_NOT_FOUND', 404);
        const r = await queue.enqueue({ url: 'https://www.youtube.com/watch?v=' + cand.video_id, source: 'dot', actorId: actor.editor_id });
        if (!r.existing) audit('media_dot_picked', actor.id, { job_id: r.job.job_id, video_id: r.job.video_id, editor: actor.id }, ip);
        results.push({ video_id: cand.video_id, ok: true, existing: r.existing, job: r.job });
      } catch (e) {
        if (!(e instanceof MediaQueueError)) throw e;
        results.push({ video_id: String(id).slice(0, 20), ok: false, error: e.code });
      }
    }
    const previews = body.previews == null ? undefined : await channels.preview(body.previews);
    return { translated, ...(previews ? { previews } : {}), picks: results, quota: await queue.dotQuota() };
  };
}
module.exports = { createCandidateRound };
