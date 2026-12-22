'use strict';
// The Mediatheque learning archive built on the server from the assistant's rows (plan
// docs/superpowers/plans/2026-12-11-editor-connector.md, Task 9). The same strict LPLP v2 that dot uploads and the owner's
// «Добавить материал» makes: raw track = the home PC's ASR segments as they are; corrected track = the assistant's
// Hebrew of every kept segment with the ASR timing; one table row per kept segment; the «в контексте (ИИ)» layer; the
// YouTube link of the job as the playback source. Every hash is computed by the same browser cores, none is a stub.
const crypto = require('node:crypto');
const MediaCore = require('../public/js/media-package-core');
const Core = require('../public/js/portable-learning-package-core');
const Portable = require('../public/js/studio-portable-learning-package');
const Playback = require('../public/js/playback-source');
const { rowGlossKey } = require('../publication/glossRowKey');

const ROW_TEXT = ['he_plain', 'he_niqqud', 'translit', 'translit_ru', 'ru', 'en'];
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const coded = (code, extra = {}) => Object.assign(new Error(code), { code, status: 422, ...extra });

// job: { job_id, video_id, url, title, channel_title }, segments: [{ i, start_ms, end_ms, text }], audio: { sha256, bytes,
// duration_ms } | null, rows: { [i]: row | { drop: true } }, limitations: [string], label: the connection's name.
async function buildMediaArchive({ job, segments, audio, rows, limitations = [], label = 'assistant', title = null, exportedAt, revisionRows = null, revisionBase = null }) {
  const missing = revisionRows ? [] : segments.filter(s => !rows[s.i]).map(s => s.i);
  if (missing.length) throw coded('MEDIA_ROWS_INCOMPLETE', { missing: missing.slice(0, 200) });
  // Only the server's verified revision service supplies revisionRows.
  // The original track below always uses the complete immutable ASR evidence.
  const kept = revisionRows || segments.filter(s => !rows[s.i].drop);
  const forRow = s => revisionRows ? s : rows[s.i];
  if (!kept.length) throw coded('MEDIA_ROWS_EMPTY');
  // The media is the audio the ASR heard (as in dot's archives); without it, a fingerprint of the video itself.
  const mediaSha = revisionBase?.manifest.media.sha256 || (audio && /^[a-f0-9]{64}$/.test(String(audio.sha256)) ? audio.sha256 : sha('youtube:' + (job.video_id || job.url)));
  const basis = revisionBase?.payload.caption_revisions.find(r=>r.portable_revision_id===revisionBase.payload.raw_track.current_revision_id);
  const raw = basis ? {...basis.revision,track_fingerprint:basis.revision.canonical_sha256,provenance:{
    ...basis.revision.provenance,asr_zip_sha256:job.editor_asr_binding.asrSha
  }} : await MediaCore.createRawRevision({ format: 'asr', media_sha256: mediaSha, provider: 'linguistpro-home-asr', model: 'ivrit-ai/whisper-large-v3', language: 'he',
    segments: segments.map(s => ({ start_ms: s.start_ms, end_ms: s.end_ms, text: s.text })), provenance: { source: 'media-queue', job_id: job.job_id, ...(job.editor_asr_binding?{asr_zip_sha256:job.editor_asr_binding.asrSha}:{}) } });
  const rawRevisionId = basis?.portable_revision_id || 'rev:' + raw.canonical_sha256;
  const rawBySegment = new Map(segments.map((s, k) => [s.i, raw.segments[k]]));
  let n = 0;
  const corrected = kept.map(s => {
    const r = rawBySegment.get(revisionRows ? s.source_from : s.i);
    const [c] = MediaCore.createCorrectedDraft([r], { id_factory: () => 'cseg:' + raw.track_fingerprint.slice(0, 20) + ':' + n++ });
    return { ...c, text: forRow(s).he_plain, authority: { ...c.authority, text: 'provider' }, ...(revisionRows ? {
      start_ms:s.start_ms,end_ms:s.end_ms,
      source_segment_ids:segments.slice(s.source_from,s.source_to+1).map(x=>rawBySegment.get(x.i).source_segment_id)
    } : {}) };
  });
  const correctedHash = await MediaCore.revisionHash('user_corrected', corrected, []);
  const correctedRevisionId = 'rev:' + correctedHash;
  const meta = { authority: 'provider', provider: String(label).slice(0, 100), locked: false, status: 'current' };
  const tableRows = kept.map((s, k) => {
    const r = forRow(s), out = { stable_row_id: 'row:' + job.job_id + ':' + s.i };
    for (const f of ROW_TEXT) if (r[f] != null) out[f] = r[f];
    out.caption_segment_id = corrected[k].caption_segment_id;
    out.source_segment_ids = corrected[k].source_segment_ids;
    out.field_meta = Object.fromEntries(ROW_TEXT.filter(f => r[f] != null && f !== 'en').map(f => [f, { ...meta }]));
    out.mapping_meta = { authority: 'aligned-offline' };
    return out;
  });
  const mapping = tableRows.map((r, i) => ({ row_index: i, caption_segment_id: r.caption_segment_id }));
  const contentSha = await MediaCore.sha256Hex(MediaCore.canonicalJson(tableRows.map(r => ROW_TEXT.map(f => r[f] == null ? null : r[f]))));
  const mappingSha = await MediaCore.sha256Hex(MediaCore.canonicalJson(mapping));
  const gloss = kept.map((s, k) => ({ s, k })).filter(({ s }) => Array.isArray(forRow(s).glosses))
    .map(({ s, k }) => ({ order_index: k, key: rowGlossKey(forRow(s)), model: String(label).slice(0, 80), glosses: forRow(s).glosses, mwe: forRow(s).mwe || [] }));
  const textKey = 'media-job:' + job.job_id;
  const cardTitle = String(title || job.title || job.video_id || 'Видео').slice(0, 300);
  const sourceText = kept.map(s => forRow(s).he_plain).join('\n');
  const packageId = 'mpkg:' + mediaSha, trackId = revisionBase?.payload.raw_track.portable_track_id || 'track:raw:' + raw.track_fingerprint, correctedTrackId = 'track:corrected:' + raw.track_fingerprint;
  const materialId = 'material:' + job.job_id, tableId = 'table:' + job.job_id;
  const input = {
    package: { package_id: packageId, media_sha256: mediaSha, mime: revisionBase?.manifest.media.mime || 'audio/mp4', duration_ms: revisionBase?.manifest.media.duration_ms ?? audio?.duration_ms ?? null, size_bytes: revisionBase?.manifest.media.size_bytes ?? audio?.bytes ?? null, original_name: (job.video_id || job.job_id) + '.m4a' },
    raw_track: { track_id: trackId, package_id: packageId, role: 'raw_original', language: 'he', current_revision_id: rawRevisionId },
    raw_revisions: [{ revision_id: rawRevisionId, track_id: trackId, parent_revision_id: null, revision_no: 1, canonical_sha256: raw.canonical_sha256, operations: raw.operations || [], provenance: raw.provenance, segments: raw.segments }],
    corrected_track: { track_id: correctedTrackId, package_id: packageId, role: 'user_corrected', language: 'he', parent_track_id: trackId, current_revision_id: correctedRevisionId },
    corrected_revisions: [{ revision_id: correctedRevisionId, track_id: correctedTrackId, parent_revision_id: rawRevisionId, revision_no: 1, canonical_sha256: correctedHash, operations: [],
      provenance: { copied_from_raw_revision_id: rawRevisionId, corrected_by: String(label).slice(0, 100) }, segments: corrected }],
    material: { material_id: materialId, text_id: textKey, portable_text_key: textKey, current_table_revision_id: tableId, package_id: packageId },
    table_revisions: [{ table_revision_id: tableId, material_id: materialId, revision_no: 1, parent_revision_id: null, bound_caption_revision_id: correctedRevisionId, bound_caption_revision_sha256: correctedHash,
      content_sha256: contentSha, mapping_sha256: mappingSha, provider_context: { provider: String(label).slice(0, 100) }, impact: { kind: 'assistant_rows', zero_provider_calls: true }, rows: tableRows }],
    selected_caption_revision_id: correctedRevisionId,
    selected_table_revision_id: tableId,
    text: { id: textKey, text_key: textKey, title: cardTitle, source_text: sourceText, tags_json: '[]' },
    text_card: { format: 'linguistpro-text-card-v2', exported_at: exportedAt, exported_by_app: 'linguistpro-editor-connector', card: { title: cardTitle, source_text: sourceText,
      rows: tableRows.map((r, i) => ({ row_id: r.stable_row_id, order_index: i, hebrew_plain: r.he_plain, hebrew_niqqud: r.he_niqqud || '', translit: r.translit || '', translit_ru: r.translit_ru || '', russian: r.ru })) } },
    import_run: { provider: 'editor-connector', model: String(label).slice(0, 100), warnings: [] },
    quality_report: { ok: true, row_count: tableRows.length, dropped_segments: revisionRows ? 0 : segments.length - kept.length, ...(revisionRows ? { required_row_only_indices:revisionRows.flatMap((r,i)=>r.row_only?[i]:[]) } : {}), limitations: limitations.slice(0, 30) },
    playback_source: revisionBase?.payload.playback_source || Playback.append(null, { url: job.url }),
    ...(gloss.length ? { word_gloss_ai_layer: { schema: 'word-gloss-ai-layer-v1', rows: gloss } } : {}),
  };
  const files = await Core.buildPackageFiles(input, { mode: 'snapshot', exported_at: exportedAt, app_version: 'editor-connector' });
  const bytes = Buffer.from(await Portable.zipFiles(files, 'nodebuffer'));
  return { input, bytes };
}

module.exports = { buildMediaArchive };
