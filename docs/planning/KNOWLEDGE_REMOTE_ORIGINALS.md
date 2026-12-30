# Remote originals and cross-device learning: R1c / R2 implementation boundary

30.12.2026. R1a initial synthetic TLS two-account/browser/PC fixture is green.
R1b restores previously approved grants with sealed PC credentials; this file
does not grant any new remote permissions.

## R1c: page image first

- Separate local PC consent switch, default OFF for every profile; no raw file
  optional switch implied by enabling remote text search. Revocation and local
  disable erase active transfer state, no network needed for local stop.
- Browser action on an already opened, current, E2E page handle starts one
  **image** transfer; no arbitrary SHA, path, filename, URL, or page number
  input. The PC resolves the opaque handle and rechecks device grant, active
  catalog/revision, exact SHA and secure source containment before reading.
- Use `tools/knowledge-local/remote_source.py`: same-open OS handle, Windows
  final handle path and reparse exclusion, no write/delete sharing, exact SHA,
  max 64 MiB source, one PDF raster max 1600 px/2 MiB. Current code is **only
  foundation** (streaming verify for R1 page; raster function not exposed).
  No renderer remote network calls. Unsupported format, changed source,
  encrypted PDFs, oversized pages/bytes and timeout are explicitly unavailable.
- Give PC a separate bounded transfer record per authorized session, e.g.
  transfer ID (cryptographically random 128+ bits), source revision,
  expiry ≤60s, MIME, total bytes, digest of exact image, sequential chunks.
  At most one active image; max six starts/minute, bounded aggregate per
  device/PC. Each encrypted response is under the existing 128 KiB plaintext
  cap (≤72 KiB binary base64 per chunk, no arbitrary decompression). Client
  only requests next exact chunk; no queue of entire original; no random
  arbitrary seeks. AAD already binds session/request/direction/counter; put
  transfer id/index/total/final/hash in the authenticated encrypted payload.
  Reverify live grant/revision on every chunk; revoke, session expiry, offline,
  failed hash or cancellation discard buffers. Browser checks ordered chunks,
  encoded lengths, MIME and overall SHA *before* Blob display, and revokes
  Blob URLs on leaving/revoke/hide/pagehide/logout; no content persisted.
- Assess latency on actual mobile data. A single canvas image can use initial
  thumbnail if user explicitly requests original quality; never substitute
  OCR transcription for an original scan or claim original quality if reduced.
  Do not expose full file download as a consequence of this switch.

## R2: entire private original

A separate, explicit opt-in and transfer action: use the same catalogue
capability and verified handle, with consent and max size presented before the
request. A full 64 MiB PDF cannot reasonably be transferred over hundreds of
serial JSON request/poll round trips. Adopt streaming/batched bounded encrypted
chunks or an authenticated outbound stream, still with strict per-session
directional AEAD, exact source SHA, order, total and backpressure. No generic
reverse tunnel, no path endpoint, no plaintext URL, no persistent relay content.
Temporary browser buffers must be capped (explicit size limit and verified
memory on iPhone). User may save to their own device or print via browser;
no automatic cloud copy or sharing. Unsupported formats download as data only,
never execute HTML, macros, PDF JS or automatic external resources. Source
permissions, file SHA/current catalogue membership, grant and local opt-in
rechecked just before transfer. Final content hash verified before exposing
download. Document cancellation, revoked/grant-expired, timeout, source
changed and large-file states clearly. Independent security audit and real
iPhone mobile-data testing required before enabling.

## R2 learning orders

R1 allows one *explicitly consented* selected excerpt, with verified source
provenance inside the encrypted response; reuse the existing private
`requestLesson` consent (account-bound, cloud copies enabled, UI shows text and
destination). No relay write operation. Existing 1144 whole-book planner
stores receipts per browser, not per account, and refreshes only known latest
orders; dedup of exact excerpts is not cross-device plan restoration.

For an entire book, product design should represent one logical plan with
immutable source SHA and ordered range partition, per-part status and precise
page anchors, device-independent account metadata for explicitly submitted
orders; no upload of a whole original automatically or when opening a book.
Continue to respect max 24,000 chars/1,000 rows/20 open orders, gaps and source
changes; individual confirmation or an explicit clearly scoped authorization
of the whole plan, resumability, cancellation and exact dedup. Raw originals
and unsubmitted excerpts remain local. No claim of cross-device resume before
implemented and tested. Recover lost response by idempotent account request;
audit no duplicate work or cross-account receipt exposure.

## Acceptance

Two independent synthetic accounts, distinct Android/iPhone-size/desktop
clients over TLS, proof/AEAD/replay/rate/size/revocation checks; verified path
junction/symlink/alternate data stream and same-size/time mutation fixtures;
browser hidden/resume/BFCache/Back/logout; no local port open, cloud logs only
metadata, no cloud persistent ciphertext/plaintext. Finally physical iPhone
on mobile data, explicit PC approval and scope switches, original/lesson
consent, revoke one device with other unaffected, PC ordinary local mode
still works, repeat after server/app restart when remembered opt-in chosen.
Release disabled until verified; don't describe this document as realized
whole-file remote functionality.
