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

## Desktop and first-ingress evidence registration

In Ready ASR select a source and open **Точечная сверка…**. Select adjacent
numbered source rows and the reason; choose **Проверить / продолжить**. The
separate private evidence directory uses the exact plan hash. Reopening the
same source and selection resumes verified observations; it never changes the
standard READY registry. The original and observed Hebrew, measured intervals
and model identity are visible. Select exact native segment refs (not CTC text),
or the retained source row for a deduplication proposal. **Сохранить предложение**
seals an evidence-only envelope. It is not an approved revision.

**Проверить сайт** reads the current scoped device status. With feature
targeted_ingress_v1 enabled and no existing remote asset, the paired device ID
and existing registrations are available. **Копировать данные регистрации**
copies only bounded metadata, exact source hashes/row scope, stable request ID
and device ID (never the token or local paths). On the authenticated owner
website register the proposal; return to desktop and select that exact
registration ID. **Передать на проверку** rechecks capability, owner registration,
scope, original source and sealed evidence under the per-video CAS lock, then
uploads only the original ZIP and evidence via scoped first-ingress endpoints.
Server candidate review remains independent. Owner must explicitly admit the
eligible result; normal rights/destination workflow is separate. Existing remote
jobs require owner targeted repair, not first-ingress. A mixed-version server
without the capability only permits local observations; ordinary upload is never
a fallback.

Optional CTC checkbox uses the already-installed pinned GigaAM-He CPU
recognizer (no downloads, no GPU, exact same PCM spans) solely for independent
native text. It cannot supply segment/word timestamps. Optional full-source
coverage is OFF by default: if explicitly selected, partition the full PCM at
source-row gap boundaries, never splitting a chosen target clip; max 60 seconds
per clip, max 200. Missing safe boundaries prevent the option; server must
reconcile all final candidate rows and lexical text. The decoder checkpoints each
clip; stop is cooperative after current clip. A CTC result is not human hearing.
Full coverage cannot prove exact timing or correctness on its own.

The desktop implementation is staged only until CI and approved runtime install.
Run python -m unittest test_targeted_revision test_targeted_desktop; Node worker
bridge tests as above. A hidden Tk dialog smoke test checks actual user entrypoint
construction. Real source/audio is never committed. Existing source/ordinary
transfer unchanged; server route tests use mocked transport only.

## Independent editorial model review

When the intended correction is a bounded display-only normalization, select
editorial / editorial_model_review and a finite editorial_kind:
phonetic_spelling, name_representation, word_join or minor_filler. This is a
proposal, not a verdict. No invented lexical text is automatically accepted;
the server verifies the exact scope and original source. Under this proposal
the owner must register review_mode editorial_model_review and a concrete
authenticated reviewer_id editor:ID. No wildcard, no implicit assignment.
The desktop registration draft can carry the chosen exact ID, and stage
requires the server registration to confirm that same named reviewer and mode.
Desktop device key never reviews or approves a candidate. Ordinary
classification and transfers remain unchanged.

The optional repository utility targeted_review_ledger.py exports a read-only
reference packet for an independent editor from exact original source,
same-clip scoped primary/CTC observations, full contiguous CTC coverage and
original native windows/retries. It binds each original row and gap to
hashes, measured intervals and native/context evidence references. All
resolutions start unreviewed. CTC text has no word clock; missing primary
hypotheses are NOT silence proof. The exported packet excludes audio and PCM
bytes. Do not submit these locally computed rows/gaps as authoritative
server truth: the server derives its review ledger itself from the immutable
parent and candidate. An authenticated independent editor may use the
reference packet for analysis; only that separately scoped identity can
answer the server ledger. No human-audio claim, candidate admission or
publication occurs in this desktop path.
