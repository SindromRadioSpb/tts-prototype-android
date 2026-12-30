# Knowledge Remote R1 — independent security acceptance

Scope: isolated disposable fixture profiles, synthetic accounts A/B, independent PC/phone keys, localhost test relay only. No real library, account token, pairing secret, or production endpoint. The relay must be feature-disabled by default. Passing fixture tests is necessary, not sufficient for deployment; physical iPhone over mobile data is a separate gate.

## Trust boundaries and security invariants

1. LP authenticated account and exact Origin/CSRF authorize browser control-plane requests. Account identity comes from session only. A guessed ID, arbitrary owner field, stolen unrelated MCP token, or shared IP cannot grant authorization.
2. Dedicated short-lived PC credential belongs to a pinned PC signing key, profile and account. Proof authenticates the exact HTTP method/path/body/audience/nonce/expiry; a copied token alone cannot read or approve. A local operator explicitly enables remote access, approves a phone using out-of-band authenticated secret/transcript, and can revoke it independently of loopback pairing. Server pending/approved metadata is insufficient for PC decryption.
3. Relay is an untrusted opaque ciphertext broker. Endpoints authenticate signed ephemeral key negotiation and pinned peer identities, bind account/route/session/generation in transcript and authenticated envelope, reject replay and key substitution. No cloud-side operation dispatch, data cache, plaintext query/body response, key export, or private path. A relay serving malicious browser JS, compromised host, unlocked phone, XSS or malicious extensions are outside E2E guarantees; origin compromise must be documented.
4. Only decrypted, authenticated, exact-schema allowlisted read-only operations can reach the local library. Result handles are scoped to account/device/session/revision/expiry; not direct filesystem names. Remote original raster disabled until containment, immutable handle, type/max size and same-opened-file SHA checks pass. No entire original file.
5. Logout/revocation/disable/session expiration/profile switch and PC offline must stop new work and discard queued/in-flight stale response; both endpoints independently check current generation and expiry before access and before result display.
6. Queue/ciphertext/handshake state bounded in size, age and count. No session keys/payloads/secret hashes in logs, DB, backups, URL, persistent browser storage, service worker caches. Persisted device registry may contain only scoped metadata and public identity keys plus hashed credential where required.

## Adversarial fixture matrix

| ID | Attack/negative case | Expected result | Gate |
|---|---|---|---|
| E01 | Feature disabled; browser and PC valid otherwise | All remote paths fail closed; loopback intact | P0 |
| E02 | Unauthenticated, wrong Origin, missing/incorrect CSRF POST including poll, unrelated OAuth token | No route/state/data access | P0 |
| E03 | B lists/claims/pairs/polls A pc/profile/device, sends owner=A; IDs known | No enumeration, same generic missing/unauthorized result, no state change | P0 |
| E04 | Valid credential + wrong key; proof changed method/path/body/nonce/audience, expired proof | Denied before state change | P0 |
| E05 | Reuse enrollment assertion/PC proof/phone code, parallel replay; expired setup, invalid code | One atomic consume maximum, expiration/attempt cap | P0 |
| E06 | Phone pending, fake server approval lacking PC signature/secret, revoked pending, wrong phone key | Cannot negotiate or request operations | P0 |
| E07 | Alter either ephemeral or signing key, transcript route IDs/generation/expiry | Reject handshake before encryption | P0 |
| E08 | Wrong AAD route/device/session/direction/requestId/counter/final/chunk, ciphertext or tag modification | Authenticated decrypt fails, no dispatch | P0 |
| E09 | Replay accepted frame, reordered frames, counter overflow, new session nonce reuse | Rejected, never process twice, keys/IV unique by session | P0 |
| E10 | Revoke approved phone or PC mid-request, generation switch, logout while polling | No stale result; queue/session erased; reconnect needs fresh auth | P0 |
| E11 | Phone offline/hidden/pagehide, PC stops or heartbeat expires, relay restart | No offline backlog; UI clears content and reports unavailable | P0 |
| E12 | Unknown op/method, extra path/url/command/SQL, traversal/UNC/drive, guessed or stale handle | Reject without touching filesystem; no mutation | P0 |
| E13 | Current result vs old revision, wrong device or session, disabled original | No cross-session read; reject original until separately authorized | P0 |
| E14 | Empty/overlong query, excessive limit/offset, malformed type, oversized ciphertext, flooding, malformed chunk | Resource cap and explicit error, bounded queue and memory | P1 |
| E15 | Synthetic secret markers in query/title/snippet/error/response | Absent from relay state/logs/DB/disk/URL/storage; opaque encrypted packets only | P0 |
| E16 | Browser account switch/logout/BFCache/visibilitychange, IndexedDB unavailable | Discard render and decrypted transient state; no key downgrade/no cache | P0 |
| E17 | Original enabled: junction/reparse, file swap, SHA mismatch, arbitrary file, excessive image | Fail closed; same validated open handle; bounded raster only | P0 |
| E18 | Cross-platform crypto known-answer fixture, noncanonical encodings, invalid P-256 point/format, malformed JSON | Exact byte compatibility, strict parse, no fallback | P0 |
| E19 | Concurrent revoke/approve, auth expiry in long-poll, stale credential | New authorization checked at response; no cross-generation access | P0 |
| E20 | Existing local bridge + regression tests while remote off | Existing local workflows unchanged, loopback only, no extra listener or firewall | P0 |

## Test execution and evidence

- Automated tests use a clock injection to cross expiration boundaries without waiting, test cases with distinct A/B routes and independent keys, and assert actual library invocation count.
- Preserve reproducible failing cases, exact file/line references and expected/actual behavior in QA report. Do not mark unimplemented or skipped tests as passed.
- Verify production release candidate by reading exact build/commit and CI result, not only fixture code. Feature remains disabled until unresolved P0 findings and physical iPhone test have passed.

## Verified and explicitly outstanding (30 Dec 2026, engineering checkout)

Independent fixtures:
- `python -B tests/knowledge-remote-adversarial.py`: 11/11 passed against actual router and disposable SQLite/catalog/source. Includes same-size/same-mtime file tamper rejection at page read, old/inactive revision, membership removal, path/proxy/mutation denial before Library invocation, unicode continuation bounds, handle lifetime and revocation/close.
- `node --test tests/knowledge-remote-crypto.test.mjs tests/knowledge-remote-adversarial.mjs`: 13/13 passed including independent native Node ECDSA/Web Crypto interoperability, envelope AAD account/profile/PC/device/session/generation binding, modified tag/ciphertext/counter/direction/request ID, key substitution, out-of-order/replay and prohibition of re-deriving used session keys after close.
- `node --test tests/knowledge-remote-adversarial.cjs`: 11 relay/HTTP fixtures passed; E21 was subsequently added for explicit excerpt retry after lost response, and must run in full checkout (current sparse checkout missing existing `public/js/cloud-sync.js` dependency). Relay tests include independent PC/phone signing, two accounts, signed complete pairing, pending/revoked/expired states, request-ID and sequence replay, expired and altered proofs, logout during in-flight request, revocation event/control queue, and mounted HTTP strict TLS/Origin/Host/CSRF/auth/duplicate-header/duplicate-JSON/no-store checks.
- E21 exercises existing account-scoped private-lesson receipt, retry of exact approved quote, withdrawal of consent and no duplication/cross-account delivery. Cloud excerpt is a separately confirmed operation, not encrypted relay read persistence. Whole-book plan receipts in 1144 remain browser-local; no cross-device resume is claimed or provided by R1.

R1 constraints: volatile relay and endpoint session state; re-enrollment on restart where applicable. Full original file and raster intentionally disabled; no persistent remote content or background access. Production reverse-proxy/CDN logging configuration, real physical iPhone WebKit lock/resume and mobile data/NAT, actual Windows lock behavior and independent end-to-end acceptance still require explicit evidence. A synthetic browser lifecycle test is not physical device acceptance. Local PC workflow must remain usable while remote access is disconnected. Indexed text page integrity re-verification uses existing local whole-file hash check; no remote raw file bytes. Original raster cannot be enabled without hardening same-open-handle reparse/final-path containment.

Additional independent fixture: `node tests/knowledge-remote-adversarial-browser.cjs` passed with actual Chromium mobile viewport (390 px, touch): simulated visibility/lock and resume, BFCache persisted pageshow, owner change, explicit revoke, actual Back navigation, unchanged separate local DOM sentinel, no browser local/session storage and no API transfer. This verifies the UI controller, not OS-level iPhone locking or a real PC connection. Existing local regressions `knowledge-local.py` 7/7 and `knowledge-trust.py` 9/9 passed. Existing `knowledge-engine-browser.cjs` was blocked by sparse checkout missing `public/css/knowledge.css`; full CI must run it.

Source review identified equal single-page endAnchor in initial lessonSource; the existing assistant validator requires omitted endAnchor for a single page. Also identified initial owner-check early-return retaining displayed content; controller now scrubs on failed owner verification and persisted pageshow. Both findings communicated to implementing agents. Verify final code and E21 in complete checkout.

Follow-up after source-hardening integration: `knowledge-remote-adversarial.py` remains 11/11 green with streaming same-handle SHA check and deadline. Independent `knowledge-remote-source.py` run 7 passed, 1 skipped (junction fixture unavailable in this subagent context; root independently ran the Windows junction test). Search snippets use active indexed membership plus size/mtime freshness check; a deliberately replaced same-size/same-mtime local file can retain a stale indexed snippet until refresh, but full page access is denied on source hash mismatch. This is not a remote arbitrary-file operation.

Sparse-checkout continuation: E21 progressed beyond cloud-sync dependency to missing `public/js/course-evidence.js`; local engine browser progressed beyond knowledge.css to missing `public/css/knowledge-setup.css`. Neither has yet been marked green.

## R1b durable enablement extension — independent tests

New requirement: durable *approved public grants* at server, explicitly remembered static PC key and approved phone pins sealed by Windows CurrentUser DPAPI; no durable session keys, query, result, ciphertext, pending claims, or challenges. Reconciliation must remove revoked/offline/mismatched pins; never accept new trusted peer solely from relay metadata. OS lock access is separately explicit and default false.

- E22/E23/E24: real file-backed disposable SQLite migration 151, close/reopen DB + new relay instance. 3/3 passed: authenticated one-time restore challenge; wrong profile/account/key/future generation, wrong/reused challenge denied; approved phone retained, stale session never retained; offline phone revoke increments epoch and removes phone, full PC revoke survives restart; wrong account, stale/concurrent generation compare-and-swap; scan fixture DB excludes synthetic claim secret, restore challenge, request ID, session ID and ciphertext.
- E12/E13/E14: actual Windows DPAPI with synthetic generated P-256 keys: sealed roundtrip, no plaintext private key or binding fields, wrong account/profile/local-browser-key binding fails, modified ciphertext fails, reject session fields/duplicate pins/invalid generation, explicit revoke tombstone wins over restored old blob and ordinary save. 3/3 passed.
- E15/E16: actual private Node crypto subprocess IPC with synthetic identities: default volatile key not exported, remembered static key restores to exact pubkey, private DER not returned on restore, mismatched key/DER denied; prune-pins only retains exact local/server key intersection, unknown or mismatched server pins are rejected, locally omitted pins removed. 2/2 passed.
- New R1b additions plus previous router tests: `python -B tests/knowledge-remote-adversarial.py` 16/16 passed on Windows. Previous crypto suite grew to 14/14 with authenticated duplicate-JSON and re-derivation hardening.
- R1b complete actual worker restart, consent-off/default no network and locked-PC behavior are not accepted solely by vault/relay/IPC unit fixtures; run worker integration and actual OS lock separately. Physical iPhone remains untested.

Updated sparse status: E21 progresses to missing `public-pairs` in assistant/publicPractice.js even after further public/assistant expansion, so leave for full CI rather than mark pass. Existing local engine browser progressed to end assertion, unexpected eager remote-module import; agent D is implementing lazy remote import on explicit selection, preserving existing local behavior/network.

Final follow-up of current R1b QA: independent registered relay tests excluding the sparse-only E21 case 14/14 PASS; existing original local-engine Chromium 4/4 scenarios now PASS after lazy-loading repair (RU desktop/mobile, HE mobile, EN desktop) with existing no-unexpected-network assertion intact. Worker policy tests extend Python adversarial suite to 18/18: consent-off/default does not create vault or use network, locked initial enable denied even with allowLocked, local browser session required, only previously claimed explicit lock policy can continue, manual PC/phone approval forbidden while locked, changed local profile/account or disable blocks reading. This is a synthetic lock signal test, not physical OS acceptance. E21 currently reaches absent `content/hebrew-spoken-frequency-v1.json` from db/speechPassages.js in sparse checkout; run complete hosted CI. No real recipient, private document or production server used.
