# Performance follow-up: rate saturation without losing trust

Synthetic TLS raster (296,959 bytes, 5 chunks, actual 390px Chromium) after
wakeable PC polling: 1.834s, 1.767s, and 4.270s click to SHA-verified paint (three individual runs, median 1.834s; not statistically adequate for a p95 claim), versus
previous 7.867s measured loopback. The two unpaced full multi-fault scenario
runs later exhausted existing shared-IP 240/min limit and correctly refused
traffic; final interrupted-transfer scenario timed out. Logged only
synthetic numeric/status diagnostics: HTTP429 KR_RATE on PC poll, browser
poll, send, session-end and restore. No security cap was weakened. This is
a real product concern for intensive use; address the cause, not simply
space every user request apart. A paced repeat separates independent fault
scenarios for safety verification. Full WAN/physical phone performance is
not yet measured.

## Current problem

Relay uses independent IP/edge 240/min buckets, account 180/min and PC
180/min plus route-specific enrollment/file/byte caps. Fast sequential
operations use fewer idle waits but can complete more operations within
the fixed window. Browser and PC sharing one IP can hit combined rate.
The actual encrypted operation (search, page, raster etc.) is **not visible
to the relay**, so don't leak it for scheduling or logging. The PC can
apply existing op-specific decrypted limits locally, not server.
Browser transport maps 429 to generic "unavailable" and UI scrubs session;
PC drops sessions and negotiates restore for any RemoteError, and
`_consume` may skip rejected event responses. That is safe but needlessly
makes a recoverable poll rate limit look like disconnection. Replaying a
response after a non-confirmed successful send is not safe.

## R4 bounded rate and recovery wire (proposal; not yet implemented)

1. Retain broad unauthenticated IP/parser 240/min hard cap, existing owner
   and PC 180/min caps, all independent enrollment, file/byte/queue/memory
   limits. Add explicit bounded authenticated account/device/session
   buckets for fairness, not new throughput allowance. Use sliding/token
   bucket implementation with exact configured ceiling and documented burst
   limit; for every IP/account/PC/session charge before admitting action.
   Keep untrusted input checks before parsing/allocating. Never use claimed
   account ID or unverified PC ID as trusted limiter key; coarse edge
   admission first, verified identity only after auth/PoP.
2. Route-based (visible) work classes: idle wait polls, event delivery,
   send control, session lifecycle, pairing/restore, binary file transfer.
   All count toward same abuse cap; additional narrower limits may reserve
   a bounded fraction for cleanup/heartbeat/revoke within cap (e.g. 24/240
   physical requests, 18/180 verified route budget), never increase total.
   Authenticated revoke/suspend must not be starved by ordinary traffic;
   explicitly reserve cleanup slots first, while still charging broad edge
   rate before raw parse. File raw transfer currently independent bounded
   budget remains separate; do not use it to hide arbitrary control text.
   Within PC after decrypt, keep per-op existing rates (status/search/page/
   raster) and consider lower burst costs for cheap metadata, higher cost for
   expensive SHA/render; no operation labels added to server ciphertext.
   Estimate/measure allocation overhead and fair queue use. Do not create
   unlimited buckets per untrusted key. Expire rate state, global map cap.
3. On *definitively rejected before AEAD sequence/request mutation* return
   HTTP 429, JSON {ok:false,error:"KR_RATE",retryAfterMs:<bounded integer>,
   retrySafe:true} and standard Retry-After seconds. The server computes
   max applicable wait from denied buckets; generic error contains no key,
   identity or private data. Nonmutating poll/send/response pre-admission
   and direct traffic bucket denials qualify; verify individually.
   If route can mutate before a rejection or receipt is uncertain, omit
   retrySafe; do not promise safe replay. Parser/IP/byte rejection never
   creates queued event, order, or advances application counter. PoP nonce
   may already have been consumed; client must create fresh timestamp,
   nonce and signature when retrying same raw signed body.
4. Browser: distinguish validated 429 KR_RATE+retrySafe from 401/403/
   404/revoked/untrusted errors. Keep approved pin and existing session
   internally while countdown visible "Слишком частые запросы. Продолжим
   через N с" and Cancel/Retry controls; no endless offline/reconnect or
   claiming success. Wait with AbortSignal and capped jitter, recheck owner
   and session generation/absolute expiry before each attempt. Reuse
   **exact** encrypted envelope/requestId/seq bytes only after server
   definite pre-mutation reject; never re-encrypt nonce or repeat a
   possibly accepted request after network timeout/ambiguous 5xx. If
   insufficient time in session/request TTL, end current session, preserve
   approved pin, reconnect/reencrypt fresh session after rate window if
   user still requests; no background after hide/logout/revoke. Draft query
   only stays in ephemeral UI; don't persist private text. If signal
   aborted/consent lost, scrub immediately. A 429 for a cleanup must not
   make local cleanup wait, clear local state first, server TTL remains.
5. PC: RemoteError should carry strictly validated generic rate code and
   retryAfterMs (bounded body or Retry-After header; no raw body logging).
   Poll 429+retrySafe is recoverable: pause current worker network loop with
   stop/command-aware interruptible countdown, check local enabled/lock/
   profile/account, current session/lease expiry; do not drop all sessions
   or reset negotiated capability solely on transient confirmed rate limit.
   A rate-limited response can retry exact saved ciphertext (fresh PoP)
   only while request receipt deadline and authorization live. At most one
   pending encrypted response, no plaintext copy/cache beyond current
   memory, bounded retry count and absolute deadline. On expiry or ambiguous
   delivery, abort that session safely; preserve other approved devices and
   account binding. Never silently advance PC counter after dropping a
   rejected output and continue on same session. Pair/claim/restore rate
   limits may be longer; show availability countdown/explicit retry, don't
   auto-enroll. Terminal revoke/logout/disable always wins.
6. Eliminate unnecessary requests before quota design changes: browser
   wakeable poll for accepted sessions (same nonblocking bounded waiter
   mechanism with current owner SID/CSRF, one waiter per phone/session);
   single heartbeat coalesced with active request/poll, no repeated
   status during file/raster. Maintain final live account/generation
   verification; no stale-client authorization cache. Batch document read
   using verified ordered descriptors and multiple bounded pages/pages
   parts per encrypted reply; keep 128KiB cap or reviewed binary purpose
   protocol distinct from original-file permission. A 1000-page source
   cannot realistically use 1000+ sequential round trips under absolute
   TTL; report constraint and design explicit resumable verified plan
   boundaries, never claim partial as complete.

## Acceptance and measurement

- Per-IP ceiling 240/min and each current strict cap retained under
  attacker stress, unknown identities, many accounts/IPs, proof replay,
  parser raw body limits. Show exact measured admitted/rejected costs and
  control reserve occupancy; no unbounded map/queue.
- At limit, signed valid poll gets bounded rate response; no AEAD mutation
  or queue consumption. During waiting prove natural device-level loop
  reconnects only when necessary, no new pairing/claim, same approved pin.
  Expiry, logout/revoke, local lock, cancellation and account change
  interrupt immediately and prohibit any pending delivery.
- Known rejected send/response retried byte-identically with fresh PoP
  where applicable; exactly once eventual delivery. Unknown network/
  server receipt must NOT retry same nonce/seq; strict new session.
  Rate response body/header malformed or implausible -> fail closed.
- Synthetic actual TLS normal workflow 25/50 results + 5 page reads +
  one 296KB raster + one 2MiB file and repeated sessions. Report total
  requests/account/PC/IP, burst, ciphertext bytes, p50/p95 click-to-paint,
  PC processing and queue times, 20 repetitions per controlled RTT profile.
  No unexpected 429 in normal usage if same existing quotas suffice.
  Stress 250+ combined operations/min must throttle, not bypass.
- Compare old vs wakeable test in same actual fixture. Already observed
  50-op worker test at 30ms synthetic RTT 52.943s old vs 3.514s new
  (p50/p95 1079.5/1088.45ms vs 71.58/76.59ms), not internet promise.
  Separate generated synthetic fixture from real PC/iPhone measurements.
- Keep full adversarial suites and R2 file throughput, no regressions in
  revocation, same-account isolation, idle/absolute TTL, memory cap.
  Implement this as separate reviewed iteration; initial speed patch only
  removes PC polling delay without changing rate semantics.

## R5: Separate-tab page-first PDF reader, without partial-file trust

Goal: a reader window appears immediately on explicit "Open original"
gesture; user can read the selected verified page while complete PDF
arrives. Never pretend partial ciphertext is a verified PDF. This is a
separate design, not code or permission expansion.

- Keep three independently authorized capabilities: verified indexed
  text (ordinary remote read), current raster preview (PC raster opt-in,
  explicit preview purpose), complete original bytes (PC full-file opt-in,
  existing explicit browser confirmation and R2 SHA/size manifest).
  "Open original" button explains if complete-file permission is off:
  offer text/raster preview only and no full-file transfer. Do not convert
  raster permission into file permission or make arbitrary byte-range API.
- Browser gesture synchronously opens a same-origin isolated reader
  shell in a separate tab; status/metadata/progress UI renders immediately.
  No file data or secret in URL/history/referrer/storage. Never send PDF
  to external viewer. The current remote handle is session-bound; cannot
  just copy raw source SHA into a new session. Existing visibility
  scrub on original tab means a hidden opener cannot safely continue data
  transfer. The new **visible** tab should own approved fresh connection
  and transfer lease; old tab scrubs as before.
- Potential handoff protocol, must be independently reviewed: current
  approved PC session creates a one-use random viewTicket solely from
  live selected opaque page handle after owner gesture. Bound on PC to
  same owner/profile/PC/phone signing pin, source SHA/document/edition/
  current revision and page anchor, expiry <=30s, original grant
  generation; carries no path or raw source selector. New same-origin
  tab with same device pin establishes fresh authenticated session and
  consumes `document_view_resume {viewTicket}` exactly once. PC verifies
  same account/pin/generation and live source before minting new handles;
  deny if changed/revoked/expired. Ticket cannot authorize raster/file
  where independent PC permissions are disabled. Closing either tab
  before handoff or failure cancels ticket, revoke/lock clears grant.
  Do not put ticket in URL, local/sessionStorage or clipboard: use
  a direct ephemeral MessageChannel between known same-origin reader
  and opener, exact origin/source validation, then close channel and
  sever opener. No secrets in DOM/log. If browser cannot safely
  complete handoff (popup blocked, context hidden, user switch), show
  explicit retry/reselection; no fallback to general path access.
  Need prove handoff timing vs current visibility teardown. Safer first
  stage is open separate shell with no private data, user reselects
  the same source in new tab, and only after gesture receives preview;
  do not ship as "single click" until real iOS handoff tested.
- In active reader tab show text for requested page first using same
  approved source verification. If raster allowed and explicit preview
  requested, obtain purpose-specific page image (current/next page by
  verified page handle, not arbitrary byte offsets), validate 2MiB cap,
  dimensions/magic, AEAD and page-raster SHA before paint; only visible
  selected page on demand, no speculative dozens of pages. Add previous/
  next + page locator, display "preview" vs "complete original" clearly.
  Full PDF may be transferring concurrently in **visible** reader only
  after owner explicit full-file approval; schedule page previews and
  file batches with bounded backpressure. Existing one transfer per
  session/account may require sequential first raster then full transfer,
  which is preferable initially. Do not parallelize permissions/buffers.
- R2 complete file transfer retains manifest, distinct AES-GCM per frame,
  exact ordered indices/lengths, independently computed final SHA matching
  verified source and total bytes. Browser may buffer encrypted/verified
  frames bounded as today, but no native PDF.js/iframe/Blob preview from
  partial original bytes. No HTTP range proxy, no raw file URL, no
  untrusted path. Only after all frames and final SHA, create object URL
  and open native PDF viewer in reader tab with existing safe save action.
  Keep page-first reader usable on large transfer or disabled permission;
  progress shows received real bytes, no fabricated ETA, cancel button
  cancels transfer but doesn't close approved preview. On mobile where
  Blob size/memory is unsupported, offer verified save/download or
  page-only reader and say complete viewer unavailable.
- Hide/pagehide/logout/account switch/PC lock/revoke/expiry/consent
  removal immediately stops reading/transfer and clears buffers, private
  Blob URLs, ticket and scope, including reader tab. No service worker,
  background upload/download, cached unverified bytes, hidden tab
  exception or new long-term private state. A user may restart explicitly
  with fresh ticket/session/transfer ID. "Background" here means transfer
  while user reads visible verified page, not cross-tab silent work.
- Acceptance: actual iPhone/Chromium 390px (distinguish physical and
  emulated), request source 64MiB with verified current page, measure
  gesture→shell, first verified text, first verified raster, complete
  SHA verified PDF open separately under shaped RTT/throughput. Direct
  page latency p50/p95 and total throughput; first displayed page should
  not wait for full 64MiB. If full-file allowed OFF, verify no file bytes;
  raster OFF no raster; both OFF text only. Wrong-source/ticket replay/
  second tab/account/phone/session, old grant, popup/visibility/reload,
  malformed/partial/corrupt file, grant revoked midflight, lock, abort,
  memory and rate cap: no partial PDF viewer, no file path or plaintext
  leakage. Do not claim speed or successful full viewer until tests pass.

## Final wakeable-poll prototype verification

- Signed relay unit and file-relay suites 15/15 green, including legacy,
  unapproved wait rejection, duplicate/replay, independent account,
  explicit abort/late event preservation, deadline, suspend, one-phone
  generation-only revoke notice and final cleanup.
- Signed in-process enqueue-to-wake diagnostic n=20: p50 0.186ms,
  p95 0.254ms, max 0.293ms (not end-to-end).
- Actual synthetic TLS browser/PC raster full lifecycle PASS 1/1 after
  pacing independent fault scenarios with real 65s idle, total test
  duration 118.641s; no rate cap relaxed. Verified original preview
  click-to-paint in that run 4.270s; earlier measured 1.834s and 1.767s
  but stress sequence hit 429. All actual image byte/hash, permission,
  cancel, pagehide and phone-revoke checks passed in paced run.
- Worker synthetic signed 50 operations with 30ms assumed RTT (B):
  legacy 52.943s vs wake 3.514s, p50/p95 1079.5/1088.45ms vs
  71.58/76.59ms, local operation 8.81/8.89ms. Worker suite 9/9 and
  separate small-file TLS E2E 1/1 green as reported. These measurements
  do not exercise physical iPhone or production internet.
- No deployment or push. Rate recovery and page-first tab delivery
  remain proposed iterations, not implemented in this prototype.

## Implemented bounded recovery prototype (subsequent iteration)

Server marks only pre-mutation normal IP/account/PC/traffic rejection on
PC poll, browser poll, encrypted send and PC event with exact
`KR_RATE,retrySafe:true,retryAfterMs:1000..60000` and Retry-After header.
Enrollment and special file admission limits do not advertise safe replay.
All existing hard caps remain unchanged; weighted fairness/cleanup reserve
and browser wakeable polling remain later work. Browser retries only
poll/send, at most twice, using the exact immutable serialized envelope,
current owner recheck, AbortSignal and operation/session deadline. It
shows localized rate waiting/terminal retry status and retains approved
pin if a session must safely end. Scheduled status coalesces when existing
transport request busy. PC only retries definite poll rate rejection with
fresh PoP; ambiguous/rejected encrypted response retires affected session,
not other approved devices, no replay.

Validation final Node relay/file/browser/adversarial suites 27/27 green.
Real signed saturation test verifies account limit denies before sequence
mutation, exact rejected send can later be accepted once, and duplicate
accepted replay denied. Browser test verifies identical packet after
rate rejection, malformed hint rejected and account change mid-wait
prevents retransmission. Actual TLS synthetic raster lifecycle with a
single deliberately injected definite pre-mutation 429 (1s wait) PASS
1/1, 124.50s total including 65s scenario pacing; verified 296,959B image
click-to-paint 6.450s under forced retry (not normal speed metric).
Cancel, consent removal, pagehide, phone revoke still pass. No production
deployment, no real user data, no physical iPhone test.

## Combined 1147 candidate gate

The frozen acceleration and bounded rate-recovery changes were integrated
with the whole-document/private viewer candidate. Combined Node relay/file
relay/crypto/adversarial 36/36 and browser rate tests 3/3 passed. Actual
HTTPS 390px Chromium raster fixture with one definite pre-mutation rate
rejection passed 1/1 (119.564s test including real 65s pacing); verified
296,959B, 5 chunks, 6.484s click-to-paint with injected 1s retry and
concurrent local load. Independent pair/search, cancellation, consent
removal, pagehide and phone revoke all passed. Test-only module allowlist
includes the new document planner imports. This is a synthetic merged
candidate gate, not a physical iPhone or production internet claim.

## Post-integration file revocation safety correction

A wakeable PC poll can be outstanding when the owner revokes access or
disables remote reading locally. A previously authenticated final encrypted
file batch already buffered at the relay can still arrive before the
signed control cancellation. Its valid AEAD, final SHA and final ACK alone
do not imply current PC permission. Receiver now mandates a fresh
authenticated encrypted status request to the same PC, after final ACK
and before constructing any verified Blob. It requires canDownload=true
and rechecks current owner, session, expiry and UI visibility/epoch.
No missing callback fallback. A cancelled/revoked/disabled/expired PC
or unknown status yields no Blob, even if all encrypted bytes were
received. The UI separately rechecks PC permission before exposing Save
or Open, and still checks at actual save/open gesture. Existing local
flags immediately block affected phone/session; relay signed revoke/suspend
control must complete before claiming remote cancellation in the UI.
Independent receiver tests require no Blob when final authorization
denied/missing or revoked during status verification; 14/14 pass.
Full actual interrupted-transfer scenario must pass before release.
