# Explicit worker: targeted source revisions

This path is separate from Playlists' ordinary ASR/mentor transfer and standard full
native preflight. It is for an existing eligible unpublished job, with owner-approved
exact parent SHA, revision and row scope. No client-generated replacement ZIP and
no automatic human/linguistic verdict. The server reconstructs and reviews the
candidate; owner confirmation remains separate.

1. Obtain the exact owner-approved row scope JSON, using the zero-based server
   row indices and canonical before-row SHA. Supported issue codes: omission,
   lexical, timing, duplicate, segmentation, non_speech, other.
2. Prepare a local plan using the exact matching original audio and ASR zip:

       python targeted_revision.py --audio <m4a> --parent <zip> --video-id <id> --plan <new-plan.json> --output <isolated-dir> --make-plan-scope <scope.json>

   The default span plan includes immediate neighbors and padding. Explicit scope
   plans may specify exact non-overlapping integer 16 kHz sample spans. A clip is
   at most 30 seconds and total unique clip duration at most 60 seconds. If the
   scope exceeds this limit, request separate bounded scopes; do not silently
   truncate or interpolate. Audio is decoded once to isolated private PCM and
   verified against parent manifest SHA and sample count.
3. Run the same command without --make-plan-scope. Both exact pinned Full-v3 and
   Turbo decode only the requested spans, under the ordinary RunLock. Model
   assets, native observation bytes and exact clip hashes are retained. No
   automatic correction is made. On interruption, the same plan reuses verified
   durable per-span checkpoints; completed resume rechecks parent/PCM/clip hashes
   without loading GPU models. Do not delete original audio or ASR zip.
4. Review exact native observation JSON, prepare explicit operations JSON
   using source row indices and observation/segment references (no supplied text
   or times). Dedup: specify retain_row; drop: explicit classification
   no_lexical_speech (still requires review); replace/merge/split/insert use
   exact native segment references. Every approved index and every observation
   must be accounted for. If words/boundaries/speaker are uncertain, HOLD rather
   than generate times or discard speech. Both models belong to same family;
   agreement is not human listening.
5. Run local producer with --operations <ops.json> to get immutable
   targeted-evidence.json. Explicit existing worker invocation:

       node scripts/media/home-worker-repair.js --mode targeted_v1 --push <origin> --key-file <authorized-worker-key-file> --job <job-id> --request <request-id> --audio <m4a> --parent <zip> --plan <plan.json> --operations <ops.json> --output <isolated-dir> --asr-root <installed-ASR-runtime>

   The worker claims the authorized request, verifies mode, exact parent binding
   and scope, produces/reuses local evidence and submits only the JSON evidence
   through the targeted endpoint. No audio or PCM upload, no standard /candidate
   endpoint, no review, no confirmation, no publication. A restricted worker
   key may only use its existing authorized scope. Feature disabled or mismatched
   scope fails closed. Review and owner confirmation happen on the server.

No changes to installed engine, original archive, or local Playlists GUI are
required for this explicit CLI path. Ordinary GUI transfer must not treat this
evidence-only file as an eligible standard archive. A future integrated GUI can
call the same plan/observation functions and render before/after preview only
after the server returns an immutable candidate receipt.

Tests: python -m unittest test_targeted_revision from playlist-studio; node --test
tests/targetedHomeWorker.test.js from repository root. Real media is private and
must not be included in git. Isolated 22IN fixture verified cross-language scope
hashes, actual Full/Turbo native evidence and repeated sealed resume: model
disagreement remained explicit, no human hearing claimed. The original nested
duplicate may be resolved only by the server's strict raw proof rule.
