'use strict';

const crypto = require('node:crypto');
const sha256 = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const keys = (obj, expected) => !!obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).sort().join(',') === expected.join(',');
const groupsOk = records => Array.isArray(records) && records.length <= 1024 &&
  records.every(s => typeof s === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(s) && !/^(?:iw|he|heb)(?:$|[-_])/i.test(s)) &&
  records.every((s, i) => i === 0 || records[i - 1] < s);

function audioEvidence(report, videoId) {
  const inv = report?.inventory, tracks = inv?.track_languages;
  if (report?.mode !== 'audio_only' || report.video_id !== videoId ||
      report.caption?.state !== 'confirmed_absent' || report.human_audio_verified !== false ||
      report.independent_lexical_validation !== false || !Number.isSafeInteger(report.canonical_rows) ||
      report.canonical_rows < 1 || report.canonical_rows > 30000 ||
      report.caption_sha256 != null || report.caption_language != null || report.caption_url != null ||
      !keys(inv, ['availability', 'extractor', 'live_status', 'track_languages', 'video_id']) ||
      inv.extractor !== 'Youtube' || inv.availability !== 'public' || inv.video_id !== videoId ||
      !['not_live', 'was_live'].includes(inv.live_status) ||
      !keys(tracks, ['automatic', 'manual']) || !groupsOk(tracks.automatic) || !groupsOk(tracks.manual) ||
      !Number.isSafeInteger(report.bounded_target_count) || report.bounded_target_count < 0 || report.bounded_target_count > 6 ||
      !Number.isFinite(report.targeted_unique_seconds) || report.targeted_unique_seconds < 0 || report.targeted_unique_seconds > 60 ||
      (report.bounded_target_count === 0) !== (report.targeted_unique_seconds === 0) ||
      !sha256(report.raw_windows_sha256) || !sha256(report.raw_windows_file_sha256) || !sha256(report.vad_sha256)) return null;
  const canonical = { availability: inv.availability, extractor: inv.extractor, live_status: inv.live_status,
    track_languages: { automatic: tracks.automatic, manual: tracks.manual }, video_id: inv.video_id };
  const inventorySha = digest(JSON.stringify(canonical));
  if (inventorySha !== report.caption.inventory_sha256) return null;
  return { mode: 'audio_only', inventory_sha256: inventorySha, windows_sha256: report.raw_windows_file_sha256,
    vad_sha256: report.vad_sha256, bounded_target_count: report.bounded_target_count,
    targeted_unique_seconds: report.targeted_unique_seconds };
}

function windowsCover(bytes, duration, expectedSha) {
  if (!Number.isFinite(duration) || duration <= 0 || duration > 43200 || digest(bytes) !== expectedSha) return false;
  const records = bytes.toString('utf8').split(/\r?\n/).filter(s => s.trim());
  if (records.length !== Math.ceil(duration / 15)) return false;
  return records.every((line, i) => {
    const row = JSON.parse(line);
    return row && row.window_index === i && Number.isFinite(row.core_start) && Number.isFinite(row.core_end) &&
      Math.abs(row.core_start - i * 15) <= 1 / 16000 &&
      Math.abs(row.core_end - Math.min(duration, (i + 1) * 15)) <= 1 / 16000 &&
      (row.status === 'skipped_review_pending' || row.status === 'decoded' && Array.isArray(row.model_segments_absolute));
  });
}
module.exports = { audioEvidence, windowsCover };
