# Fresh private media: integration and acceptance handoff

Status: isolated, unmounted development over main aa947a2. Tests exercise real
SQLite and Express on loopback with test identities. No mobile, Studio-to-Hall,
production sync or deployment result is implied. Existing materials remain unchanged.

## Contracts already present

- `buildEnvelope` packages only allowlisted lesson fields, complete context and
  occurrence-level media ranges. Equal text is not equal identity.
- `makeEnvelopeVerification({loadTrustedEvidence})` reprojects owner/grant-bound
  independent native revisions; the incoming manifest cannot supply its own evidence.
- `createFreshMediaStore` has a separate namespace, atomic writes, deterministic
  idempotence, bounds, and live consent recheck. The SQL is intentionally not in
  the migration runner.
- `installFreshMediaRoutes` wires cookie-session GET/POST, rate limits, same
  origin, CSRF prior to the bounded POST parser, and private no-store responses.
  Tests use the real Express router, synthetic login and loopback only.

## Next integration gates

1. Connect Studio's first genuine save to a same-account producer path that
   pins its native table, context and caption revisions independently of any
   later release POST. Validate provenance at that first boundary; do not use a
   duplicate of the final payload as trusted evidence. Bind account, grant,
   material and revision. A later RU edit must generate a new validated revision;
   no old artifact is enrolled. Provider credentials, native paths and original
   media bytes are not part of the lesson envelope.
2. Wire the SQL into the migration and purge boundaries together. Exclude the
   exact new POST path from the global JSON parser before enabling the route;
   use the same cookie gate and existing consent version. The immediate revoke
   and ops reconcile must delete retired-grant data before acknowledging
   cleanup; regrant cannot expose prior data. Account deletion and export
   must be checked. No MCP endpoint, public ID, or generic artifact fallback.
3. Install verified data in a temporary clean receiver profile using one
   durable local transaction before showing READY. Attach context to exact
   occurrences, retain original text and pending edits, and never let an old
   payload overwrite an unrelated lesson or apply after owner/epoch changed.
   Preserve niqqud and both transliterations when available.
4. Actual replay requires the receiver independently to play bytes verified
   against the source clock or a verified source binding. Default local user
   audio stays local. Prove this with the synthetic fixture and a separate
   browser profile, not staging SQL, a visible button, or seek-only evidence.
   Test missing/wrong/revoked source (text remains readable where authorized),
   verified repeated utterances (separate intervals), and the explicit hole.
5. Separately test durable ASR resume across two controlled windows. The
   17-second synthetic audio does not cover more than one real planner window.
6. Only then stage the release, test production synthetic flow, and invite
   the owner to open one private link in Chrome on iPhone without re-upload.

## Reproduce staged checks

Run `node --test tests/freshMediaRoutes.test.js tests/freshMediaStore.test.js tests/freshPersonalMediaRelease.test.js tests/freshPersonalMediaEnvelope.test.js tests/glossRowKey.test.js`
with project Express installed and Node 22+ providing node:sqlite. The native
playback smoke and single-source fixture are test assets kept outside this
project checkout; no owner data is required. Use an existing browser on any
approved test computer; do not download random browser binaries to bypass a
blocked official download.
