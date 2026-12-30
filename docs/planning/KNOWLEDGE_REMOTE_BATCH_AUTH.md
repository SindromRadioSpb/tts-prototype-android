# Remote full-file batch authorization consolidation

Scope: R2 file receiver only, base d7bb8509. No relay/PC gates, byte/session limits, native viewer checks or stored permissions changed. Every `file-pull` and `file-ack` remains a credentialed same-origin POST with a **fresh** `/api/auth/me` and exact owner+CSRF check. Relay checks actual authenticated account/session/CSRF before and after parsing and rechecks the session before binary delivery; E2E grant and route checks remain. Browser calls fresh `verifyOwner()` after each response, before using ciphertext/ACK, and `isCurrent()` at each await/read/decrypt boundary. Visibility, AbortSignal, active session object/serial, session expiry and current UI file epoch/permission fence are checked synchronously. An aborted stream is cancelled, not resumed. The initial transfer acceptance, final digest/size, final ACK, final fresh encrypted PC status, final fresh owner check, and explicit save/open gates all remain unchanged.

Only the real remote UI opting into `batchLocalChecks:true` with an explicit synchronous `isCurrent()` callback and AbortSignal uses the consolidation. All other callers retain the original conservative callback path. The pre-round-trip owner API duplicate is replaced by that round-trip's exact fresh `/api/auth/me`; the local-only receiver boundaries no longer repeat two network owner checks. No cross-operation owner/CSRF cache exists, no authorization TTL extension, no binary replay or new public route. This does not optimize control polling, alter UI permission semantics, or prove physical iPhone throughput.

## Synthetic measurements (2026-12-30)

Same independent HTTPS fixture and iPhone-sized Chromium viewport (390×844, DPR 3, touch, iPhone UA), CDP added 50 ms latency and no imposed throughput limit, exact 16 and 64 MiB valid padded PDFs. Verified original/saved SHA and size, no partial file. Baseline and candidate both use existing byte caps/PC implementation; candidate ran alongside isolated adversarial fixture, so timings are indicative rather than precise device benchmark.

| Size | Baseline confirm→verified | Candidate | Baseline /auth/me | Candidate /auth/me | Protected operations |
|---|---:|---:|---:|---:|---:|
| 16 MiB | 12.458 s | 6.719 s | 168 | 81 | 23 / 23 |
| 64 MiB | 37.215 s | 16.948 s | 505 | 180 | 71 / 72 (one empty pull) |

No physical iPhone or real WAN throughput was measured. Do not treat Chromium emulation as device acceptance; owner must separately consent to remote original transfer from an actual PC/profile.
