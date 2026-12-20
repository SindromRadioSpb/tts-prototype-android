'use strict';
const AdmZip = require('adm-zip'), crypto = require('node:crypto');
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function audioOnlyZip(video, { invalidCoverage = false, invalidWord = false, alternateHebrew = false,
  unresolved = [], overBudget = false, forgedWindowsSha = false, audio = 'a'.repeat(64) } = {}) {
  const vad = 'c'.repeat(64), duration = 18;
  const inventory = { availability: 'public', extractor: 'Youtube', live_status: 'not_live',
    track_languages: { automatic: ['en'], manual: alternateHebrew ? ['he-IL'] : [] }, video_id: video };
  const inventoryHash = sha256(JSON.stringify(inventory));
  const windows = [
    { window_index: 0, core_start: 0, core_end: 15, status: 'decoded', model_segments_absolute: [] },
    { window_index: 1, core_start: 15, core_end: duration, status: 'decoded', model_segments_absolute: [] },
  ].slice(0, invalidCoverage ? 1 : 2).map(row => JSON.stringify(row)).join('\n') + '\n';
  const windowsSha = forgedWindowsSha ? 'd'.repeat(64) : sha256(windows);
  const row = { start: 0, end: 1, text: 'שלום', words: [{ word: 'שלום', start: 0.1, end: invalidWord ? 0.1 : 0.8 }] };
  const report = { schema_version: 1, mode: 'audio_only', status: 'ready', video_id: video,
    source_audio_sha256: audio, caption: { state: 'confirmed_absent', inventory_sha256: inventoryHash }, inventory,
    raw_windows_sha256: 'b'.repeat(64), raw_windows_file_sha256: windowsSha, vad_sha256: vad,
    bounded_target_count: overBudget ? 7 : 0, targeted_unique_seconds: overBudget ? 61 : 0, canonical_rows: 1,
    human_audio_verified: false, independent_lexical_validation: false, unresolved_issue_indices: unresolved };
  const members = { 'raw/segments.json': JSON.stringify({ segments: [row] }),
    'raw/segments.jsonl': JSON.stringify(row), 'raw/windows.jsonl': windows,
    'transcript.srt': 'fixture', 'qc.json': '{}', 'review.json': JSON.stringify({ preflight_v1: report }) };
  const zip = new AdmZip(), files = {};
  for (const [name, content] of Object.entries(members)) {
    const b = Buffer.from(content);
    files[name] = { bytes: b.length, sha256: sha256(b) };
    zip.addFile(name, b);
  }
  zip.addFile('manifest.json', Buffer.from(JSON.stringify({ completed: true, status:'completed', processing_profile: 'windowed-review',
    effective_transcribe_options: { language: 'he' }, archive_name: video + '_ASR.zip', segments: 1,
    audio: { sha256: audio }, pcm: { belongs_to_audio_sha256: audio, duration_seconds: duration }, files })));
  const bytes = zip.toBuffer();
  const proof = { version: 1, mode: 'audio_only', status: 'ready', video_id: video, unresolved: 0,
    audio_sha256: audio, zip_sha256: sha256(bytes), inventory_sha256: inventoryHash, windows_sha256: windowsSha,
    vad_sha256: vad, bounded_target_count: report.bounded_target_count, targeted_unique_seconds: report.targeted_unique_seconds };
  return { bytes, proof, encode: edits => Buffer.from(JSON.stringify({ ...proof, ...edits })).toString('base64url') };
}

module.exports = {audioOnlyZip};
