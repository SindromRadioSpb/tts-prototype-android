# Remote library performance — measured improvement plan

Planning for the iteration after 1147. Do not modify production or conflate
synthetic loopback timings with physical iPhone performance. Preserve all
same-account/PoP/AEAD/consent/size/expiry/revocation guarantees.

## Baselines and primary bottleneck hypotheses

Existing independently verified Windows synthetic E2E runs:
- R1 raster preview, PNG 1600×1152, 296,959 bytes, 5 ordered 72KiB
  base64-inside-JSON chunks, about 7.8 s (recorded 7.867 s in one run).
- R2 original file 2MiB+1, about 2.866–3.06 s (two binary batches);
  64MiB, about 25.230–25.287 s (32 binary 2MiB batches). Known SHA/size
  verified and actual Chromium download tested. These are loopback
  measurements; no internet or physical device guarantee.

The R1 transport currently uses one request-response round per ~72KiB
chunk and two base64 expansions. PC idle polling and browser 1.2 s retry
cadence introduce avoidable waiting. The R2 results suggest a single
bounded binary transfer could help, but the amount attributable to
network, polling, render/extraction, original SHA verification, and
auth roundtrips must be measured separately. Do not simply loosen caps,
skip hash, cache source indefinitely, or enable file download as a shortcut
for raster.

## 1. Instrument first, synthetic fixture only

Add opt-in development diagnostic spans with monotonic clocks; gather
durations within each component, never subtract unsynchronized wall
clocks across phone/PC/server. Report stage timings and aggregate total
from client click, with opaque ephemeral fixture correlation ID only.
Never capture query/title/path/text/page/file bytes, proof headers,
session keys, cookies, SID, original SHA or account identifiers in logs.
Fixture logs numeric metrics, result code and byte counts only.
Production default off; no analytics upload and no persistent library
diagnostic content.

Measure local PC and remote same corpus:
- Navigation -> search input ready; first query dispatch -> first result
  and final count; search local lexical/hybrid, cold/warm index, 25/50.
- Search backend: catalogue read/parse, candidates, retrieval, live source
  filtering, metadata serialization; PC send, relay queue dwell, phone
  authenticated receive, decrypt, DOM render. Optional diagnostic
  spans are outside private result payload by default.
- Reader click -> verified text first paint; source path containment check,
  SHA hash time, extraction/index access, remote queue dwell, bytes over
  wire, polls, round trips, decrypt/render.
- Raster click -> first visible progress and verified raster paint;
  PC original source open/verify -> renderer time -> encoding/hash,
  transfer request/response counts, ciphertext bytes, client verify,
  image decode and paint. Separate warm selection within same source lease
  from cold open, no reuse across changed source or grant.
- Whole-file open/save: setup/lease, initial source SHA, binary batch
  transfer and final browser SHA, actual download/tab open time; measure
  2 MiB and 64 MiB, PC/browser/relay bounded memory.
- Whole-document order: plan scanning time per page, total validated parts,
  staged upload speed/bytes/requests, commit time; server time spent waiting
  for 20-active quota vs actual child processing time separately.
- Cancellation latency: user stop/revoke -> no more deliveries; pending
  slots/leases/buffers cleared. Sensitive action count and privacy invariants.

Use synthetic reproducible PDFs: 1 page text, image-only OCR-needed, 300KB
page like baseline, 2MiB cap raster, 40-page document with known Hebrew
and gaps, 64MiB original. All known bytes/hashes in temporary fixture only.
Use existing actual TLS browser/PC relay E2E harness instead of mocked
request sleeps; add optional test network shaping at browser+PC HTTP layer
or disposable proxy with measured RTT/throughput. Avoid intercepting
production real traffic. Profiles:
- loopback actual;
- mobile-like 80ms browser RTT, 20ms PC RTT, 20Mbps down/10Mbps up;
- constrained 150ms browser RTT, 50ms PC RTT, 5Mbps down/2Mbps up;
- one dropped/late request, offline, revocation midflight.
These are test assumptions, not claims about user's phone/network.
For warm operations 20 repeats per profile, p50/p95 with raw numeric
series and sample count; 5–10 cold repeats and mark small-sample
percentiles exploratory. Record machine, version, byte counts, browser
emulation vs physical. Repeat after each optimization against same fixture.

## 2. Low-risk improvement cycle: responsiveness and ordinary transport

A. Show search immediately; connection technical details collapsed.
Read-only page text displayed before asking about optional raster or full
original. Display transfer progress/cancel and real timings from start;
don't render an unverified raster or stage a file without consent.
Use skeleton/status only while real content loads, no fake progress.
Keep search controls reachable while reading; don't discard current query
on harmless cancellation. Connection/revocation clears private content.

B. Replace idle fixed sleep with bounded, wakeable long polling where
appropriate; queue wait max 10–20s, immediately return queued event,
cancellable by disconnect/owner switch/revoke/expiry. Single poll per
authenticated PC/session, bounded concurrent waiters and global memory,
no busy-loop, exponential backoff for offline errors, no heartbeat rate
starvation. Preserve exact request IDs, sequential control AEAD,
timestamp nonce proof and replay checks. Revalidate session/grant before
returning any event and after request wait. No bypass of live owner or
CSRF; optimize redundant roundtrips only via authoritative same-request
server gate or verified freshness bound approved by security review, not
client cache masquerading as authentication.

C. Warm index already opened by explicit user PC local engine; avoid
restarting lexical/E5 worker on every query or remote-triggering OCR/model
startup. Use existing safe cached ranking keyed by query/field/mode/index
fingerprint and current catalogue snapshot; invalidate on WAL/revision,
catalogue update, model state, revocation and account change. Reuse
validated catalogue metadata within one search request. Existing 50-card
payload must fit 128KiB, no hidden truncation of results or counts.
Track cache hit/miss and compare cold/warm results/latency.

D. Safe short-life source verification reuse: within same approved
session/document/edition, a verified read-only same OS handle and pinned
catalogue/revision plus immutable lease can avoid repeated SHA scans of
same unchanged bytes during multi-page operations. Verify scope, grant,
source membership, handle identity, size/mtime and revision every use;
never reuse hash of an unconstrained filename or rely on mtime alone.
Windows share-read lease prevents concurrent writes; if platform cannot
guarantee snapshot immutability use full SHA again or refuse. New lease/
session or potential source mutation rehash. No disk cache of private
text/raster/browser Blob; in-memory cache strictly per active source
lease, bounded, destroyed on close/revoke/expiry/visibility/account
change. Cache derived raster only if same exact physical page,
resolution, renderer version and source/edition/revision, while current
page consent remains valid; no reuse across owner/grant. Immutable
document-file SHA still independently verified before final file save.

## 3. Page-only binary preview (separate security-reviewed R1d)

R2 has proven raw 256KiB frames, 8/frame batch of <=2MiB. Adapt the binary
codec with explicitly separate **raster purpose**, not enabling whole
file consent or raw original bytes. Old preview remains functional
feature-flag fallback, not plaintext fallback; disabled/missing page grant
fails closed for both. Browser only starts on explicit page-open gesture
and PC's existing raster opt-in; file download may be OFF. Renderer uses
verified PDF page source, produces bounded PNG/JPEG max 1600×1600
(or existing validated dimension cap <=1601) and <=2MiB bytes; raw PDF,
arbitrary MIME, code, URLs, source path never included. No new source
selectors. E2E encrypted control manifest:
    {transferId,mime,totalBytes,sha256,width,height,chunkBytes:262144,
     count,expiresAt}
Strict canonical validation, opaque current page handle bound internally
to session/grant/source SHA+revision+physical anchor. Browser verifies
raster size, magic, dimension, SHA before Blob paint. No progressive
display of unverified bytes. Open/close cancels existing transfer;
TTL min(120s, parent session expiry), no restart/resume same ID/key.

Proposed purpose-specific wire (final exact route/crypto to be implemented
and separately reviewed):
    original_binary_prepare {handle}     (E2E control)
    original_binary_accept {transferId,manifestSha256} (E2E control)
    PC signed raw POST .../pc/page-put
    owner CSRF POST .../page-pull {sessionId,transferId,expectedIndex}
    owner CSRF POST .../page-ack {...}
    .../page-cancel
Dedicated lease and frame magic KRP3; binary framing identical bounded
layout to KRF2 but rejects wrong magic/purpose. HKDF separate domain
LP-KR-PAGE3/<id>/<manifestHash>/pc-to-phone/key and /iv.
AAD version LP-KR-PAGE-CHUNK3 plus same account/pc/profile/phone/session/
generation, transfer ID, canonical raster manifest hash, index, count,
size, frame length/geometry binding. Separate opaque key state, no reuse
of control or original-file key/IV; wrong role/purpose/manifest/tag or
replay aborts. Canonical manifest includes MIME and dimensions, not
filename or source path. PC PoP signs raw ciphertext only, server verifies
existing current grant and dedicated page lease, never sees plaintext.
No file-open/file-put permission crossover; an attempt to upload a file
or raw PDF through page route is blocked by PC's renderer-only dispatch
and browser raster validation. Server cannot inspect plaintext by design.

At <=2MiB a maximum 8-frame batch can transfer a full raster in one
binary upload/pull/ack instead of 29 serialized chunk requests. One
in-flight batch/client and bounded global buffer; no need speculative
parallel page fetch or prefetch. Long-pull waits up to20s and rechecks
account/lease before delivery; explicit cancellation cleanup and
backpressure. Separate page-purpose byte/rate counter must be approved;
initial conservative cap <=existing 10MiB/min per PC/account and max
one active raster/file transfer total, normal control search rate remains.
Maintain global 16MiB protocol queue occupancy including ingress/outbound
and reject oversize before allocation. Reuse R2 binary PoP helper only
via narrow page-specific generated-body allowlist; do not add generalized
raw-sign operation. Relay stores ciphertext in bounded RAM only until
ack/expiry; no persistence, caching, logs or body dump.

## 4. Iterative release and acceptance

Cycle after 1147: (1) instrumentation baseline, (2) text/search and
poll improvement, (3) purpose-specific raster binary implementation,
(4) cold/warm source-lease reuse only after separate security test,
(5) independent comparison and safe deployment decision. Each cycle
must show actual before/after numbers, retained safety guarantees and
remaining bottlenecks; if no measurable benefit, revert or document.
No expanding fetch scope, background collection, or disabling security
to win a performance benchmark.

Proposed objective relative targets, not promises:
- On identical synthetic 296,959B raster fixture, at most one binary
  batch (5 original chunk requests eliminated), payload wire close to
  raw PNG + frame/metadata overhead, p50 and p95 click-to-verified-paint
  strictly lower than original baseline in loopback and mobile-shaped
  profile; aim >=30% median reduction with no p95 regression. Report
  actual if not met, isolate render/hash/auth/network stages and iterate.
- 2MiB raster at most one binary batch; no unverified paint and no
  increased max raster size. Confirm whole-file 2/64MiB throughput
  does not regress >10% median under identical fixture (noise caveat),
  and no protocol memory cap regression; optimize if measured bottleneck.
- Search / text-only p50/p95 no regression vs same baseline; show
  initial text without waiting on raster, cold/warm stage medians.
- Client cancel/revocation immediately prevents display of pending
  content; server/PC lease cleanup bounded by existing protocol deadlines,
  instrument actual latency. All adversarial tests pass: wrong account,
  expired/revoked grant, page consent removed, file consent OFF, raw-file
  or wrong raster MIME/magic, corrupted frame/manifest, wrong purpose,
  duplicate/out-of-order frame, source changed, oversize, concurrency,
  browser hidden, dropped network, no plaintext markers in relay/storage.
- Check local and remote screenshots at 390px and desktop, dark/RTL,
  focus, progress, default-off toggles; physical iPhone optional explicit
  acceptance distinct from Chromium mobile emulation. Do not claim tested
  hardware/network without actual measurement.

Attach numeric fixture results (p50/p95 and n, payload sizes, poll count,
memory, pass/fail) to each PR. Document separately what is already deployed
and what remains a proposal/test. No production action until parent
integrates and confirms CI/security review.

## 5. Wakeable poll wire and concurrency implementation sketch

Critical source audit: auth/knowledge-remote.cjs currently serializes every
dispatch via one Promise chain (handle, around lines 112–117). Sleeping
inside dispatch would block the very enqueue that should wake the poll,
and all accounts behind it. Do **not** implement that. Prototype in an
isolated post-1147 branch, separately reviewed and benchmarked.

Backward-compatible opt-in: ordinary PC POST /pc/poll {} returns
immediately as before. Capability advertised in authenticated claim/restore
response, e.g. pollWaitVersion:1; only new client opts into exact signed
body {waitVersion:1,waitMs:5000}, integer 1..5000. Do not downgrade a bad
PoP/401/revoke/unknown grant into permissive legacy. Old client ignores
capability and continues unchanged. Browser /poll remains unchanged for
first pilot; if enabling browser wait separately, use same signed owner
session/CSRF gate and separate per-phone waiter. PC timeout must exceed
5s plus measured RTT with existing request cancellation; no extra 1s
sleep on a successful empty long-poll, bounded backoff on transport
failure. Enrollment pending and unapproved PC should keep immediate
poll until approved, no unauthenticated waiter registration.

Server design:
1. Authenticate once via normal serial dispatch: PoP over raw JSON body,
   timestamp+nonce replay, PC/account/registry and rate caps; update
   current online heartbeat. Check queue immediately. If events exist,
   use existing drain and lease validation unchanged. Else atomically
   register one waiter per approved PC keyed PC object identity and
   generation. Max MAX_PC global, reject duplicate active wait (429),
   timeout absolute now+<=5s, cap by PC registry deadline. Return
   internal deferred marker to handle; never expose marker/Promise as HTTP
   result. Release serial dispatch chain immediately. Account/pending
   counters for deferred waits counted and bounded separately so an
   attacker cannot reserve all normal dispatch slots.
2. Enqueue pushes event under normal chain and signals affected current
   PC waiter synchronously (no await); waiter keyed by PC identity not
   mutable queue array, because purge/revoke replace arrays. Signal only,
   never directly return payload. Clean timer/listener before resolve.
3. Wake or timeout re-enters ordinary serial state gate for drain,
   **without** replaying original PoP/nonce or double-charging rate.
   Original proof/session/routing bound to registered waiter, same PC
   object and generation; recheck enabled account, durable registry and
   live PC/online/deadline and all event TTL/SID/phone/session checks.
   Reuse snapshot drain (validSession before delivery, exact fresh event
   inclusion, request delivered marker). If revoked/disabled/replaced,
   return generic 404/401, never new session's payload. If no event,
   return empty events only after valid state. Final route canDeliver
   still runs post-await. New poll cannot race-drain same queue before
   completed waiter; retain reservation through second-phase drain.
4. Abort on HTTP response close/request aborted (AbortController passed
   to relay.handle); never hold response after transport destroyed.
   Revocation/suspend/clear/purge/registry replacement wakes or cancels
   waiter immediately; disabled global sweep clears all. Timer max5s
   bounds even a lost notification. Session/key replacement cannot inherit
   waiter. Cleanup map/timer/listeners on all return/error paths.
   On server shutdown, no lingering promise/timer. Rate/pending quotas
   remain strict; waiter registration after proof prevents resource
   abuse. No unbounded listener attached to shared emitter.

Tests with actual relay and synthetic signed PC:
- Legacy immediate and new empty ~5s wait; enqueue during wait wakes
  immediately (test fixture bounded <500ms local, actual p50/p95 record);
  unrelated account search/claim not held behind waiter. Run simultaneous
  approved PCs to demonstrate independent queueing.
- Invalid PoP, nonce replay, stale timestamp, unknown fields/oversize wait,
  >5s, negative/fractional, unauthorized/unapproved, duplicate concurrent
  wait; no waiter created or leaked. One valid event delivered once, not
  duplicated under retries. Browser/PC current session, key and generation
  rechecked before release.
- Revoke/suspend/disable, durable grant replacement, browser logout,
  request TTL/idle/expiry, HTTP disconnect midwait, relay.close;
  no payload after invalidation, map size zero, timer/listener cleaned.
  Timeout and enqueue simultaneous; no lost queued event or double drain.
- Queue/pending/rate caps under many valid/invalid requests still enforce;
  no extra waiter capacity for unverified devices. Verify exact old
  control JSON/crypto caps and file transfer behavior. Run existing R1/R2
  adversarial suites, e2e file and page tests first.
- Compare synthetic 20 sequential control page requests and R1 5-chunk
  raster, old vs wait-enabled, measure empty poll count/roundtrips/total,
  p50/p95; retain changes only if measurable benefit and no regressions.

The whole-document remote adapter's current 600s session TTL and request
replay bound (512) mean large multi-segment sources cannot always scan in
one session even if manifest limits permit 10k anchors. Explicitly report
that condition, do not send partial plan as complete; safe batch/manifest
transport or explicit verified reconnect/replan is the later optimization.
