# Knowledge Remote R1 · wire protocol (pilot)

Base cdf8322a61c2da010824ef67f65b8eab2c2762ae, 30.12.2026. Concrete companion to KNOWLEDGE_REMOTE_ACCESS.md. R1 is an explicitly enabled, read-only private pilot; no automatic production rollout. This protocol does not change local loopback 127.0.0.1:47839.

## Boundary and lifetime

Phone and PC each initiate outbound HTTPS to the LinguistPro origin. Server is a bounded in-memory mailbox and account-authenticated routing authority, not a file proxy. No arbitrary paths, commands, shell, OCR control, original binary or raster; only status, search, page. All requests/responses containing queries, titles, excerpts, source locators or texts are AES-GCM ciphertext at relay. Relay sees routing metadata, account/device IDs, packet length/timing, transport IP. No request-payload storage in database/logs/backups. No direct inbound PC port, LAN permission, browser local network, UPnP or VPN dependency. Default feature OFF and limited allowlist; explicit PC toggle, local approval of registration and each phone. Browser requires current LP auth session; no OAuth/MCP/mentor grants. Exact same owner identity is derived from auth.user.id, not a body owner string.

R1 local and relay registration/approval keys are memory only: no persistent PC identity or phone grant survives a relay restart, PC stop/restart, or registration expiry (24h). Re-enrollment and SAS approval required; UX must say so. No claim secret in URL, console, history/storage, telemetry or logs. Unlocked Windows profile controls local files; risk of compromised OS, browser origin, XSS, malicious delivered JS or extension is not eliminated by E2E. Browser WebCrypto keys are nonextractable, but origin code can use them. For protection against compromised site origin, independently distributed trusted mobile client is future work.

## Exact primitives and encodings

- Base URL pathname prefix: /api/knowledge-remote/v1. All endpoints POST JSON UTF-8, no query strings, no duplicate JSON keys, duplicate auth headers rejected. Envelopes have exact listed fields; reject unknown members. Responses {ok:true,...} or {ok:false,error:"KR_..."}, 400 validation, 401 auth/proof, 403 CSRF/origin, 404 generic unavailability, 409 state, 413 size, 429 rate. Response headers private,no-store and no content-derived error details.
- id: 16 random bytes lower-case hex (32 chars). Hash: SHA-256 lower-case hex (64 chars). Base64url unpadded canonical. JWK exactly {kty:"EC",crv:"P-256",x,y}; x,y 32-byte canonical b64url; no d, arbitrary fields or alternate curve. Verify actual P-256 point. Signature r||s exactly 64-byte IEEE P1363 ECDSA SHA-256, b64url. Timestamp integer UNIX seconds. Generation integer starts 1; any revocation increments and invalidates sessions and queues. Pair salt, nonce and claimSecret 32 random bytes b64url; proof nonce 16 random bytes. Strings and IDs used in signed tuples strictly ASCII, all numeric values safe integers. Byte representation is UTF-8 JSON.stringify(array) with no whitespace, not object serialization, no terminal newline, except POP below.
- Browser auth: cookie session via requireUser(req,res,"account"), exact canonical Origin and HTTPS, X-LP-CSRF via requireCsrf; derive accountBinding=SHA256(UTF8("LinguistPro library/"+auth.user.id)). Bind claim/pair/session to authenticated browser session and revalidate before releasing queued events or response. Unauthorized account cannot enumerate device. Do not accept an accountId, Browser token or claim on behalf of another owner.
- PC all endpoints use raw body proof, registered static signing key, no cookie/token/bearer. Headers X-LP-PC-ID, X-LP-PC-TS, X-LP-PC-Nonce, X-LP-PC-Sig. Signature over UTF-8 lines joined LF, **no final LF**:

  LP-KR-POP1
  POST
  /api/knowledge-remote/v1/pc/poll  (exact pathname of request)
  pcId
  timestamp-as-decimal
  nonce
  SHA256-hex(raw exact request body bytes)

  Timestamp +/-60s server clock, nonce replay cache for 120s, consumed atomically after successful proof, per-PC nonce cap 512, initial claim replay also tracked. No query, auth through body parsing or reserialized JSON. First claim verifies supplied public key; thereafter only stored key. Body hash verifies before acting. The existing local account binding hash is not a credential; only same-account site approval and physical PC approval activate grant.

## Enrollment and device listing

All payloads below are exact body fields; parentheses denote optional. Server returns {ok:true,...}.

| Party | Path suffix | Body / result |
|---|---|---|
| PC | /pc/claim-start | {pcId,profileId,accountBinding,publicKey,claimHash}; claimHash=SHA256(raw decoded claimSecret), response {claimId}. |
| Browser | /claim | {pcId,claimId,claimSecret}; server derives signed-in account binding, matches pending claim, consumes secret atomically. |
| PC | /pc/poll | {}; result {generation,events:[{eventId,kind,payload}]}; claim event payload {claimId,accountBinding}. |
| PC | /pc/claim-approve | {claimId}; explicit local operator click and active browser session check; result {generation,accountBinding}. |
| Browser | /devices | {}; result {devices:[{pcId,profileId,online,enabled,publicKey,generation}]}; enabled PCs for current account only. |

Registration requires local paired-account.json already bound to same owner; user chooses one profile and enables remote. PC creates new ephemeral-in-memory static identity and claim secret; user enters/copies pcId,claimId,claimSecret in logged-in browser. Server initial pending claim 120 seconds, single-use; browser submit is not approval by itself; PC confirms on screen. Only then enabled. PC checks returned accountBinding; PC ID/key and profile ID are independently bound. Browser should clear copied claim; never put secret in URL. Server registration deadline 24h, per-account max3 PC, global max16. Heartbeat/poll online freshness 60s. Restart/removal/feature disabled => not available, fresh explicit claim.

## Phone pairing: commit-reveal and human key authentication

Phone makes separate signing P-256 key and ephemeral ECDH key, new phoneId and salt. PC uses its registered signing identity and creates fresh ephemeral. The relay is not trusted to select peer key; user compares full 64-bit SAS on both trusted screens, manually confirms both. Commit before reveal prevents retrying alternate ephemeral keys adaptively against a short code; pair expiry 120s, limit attempts, never auto-confirm. Pair ID assigned by relay after phone commit, so it is in the final transcript but not in initial commitment.

| From | Route/kind | Body / event payload |
|---|---|---|
| Phone | /pair/start | {pcId,phoneId,phoneSigningKey,phoneCommit}; response {pairId}; PC event pair-start payload {pcId,profileId,accountBinding,phoneId,pairId,phoneSigningKey,phoneCommit,generation}. |
| PC | /pc/event kind pc-commit | {kind,pcId,phoneId,pairId,payload:{pcCommit}}; forwarded to phone. |
| Phone | /pair/message kind phone-reveal | {pcId,phoneId,pairId,kind,payload:{ephemeralPub,salt}}; forwarded to PC. |
| PC | /pc/event kind pc-reveal | {kind,pcId,phoneId,pairId,payload:{ephemeralPub,salt}}; forwarded to phone. |
| Phone | /pair/message kind phone-confirm | {pcId,phoneId,pairId,kind,payload:{signature}}; only after user compares SAS. |
| PC | /pc/event kind pc-confirm | {kind,pcId,phoneId,pairId,payload:{signature}}; only after local human confirmation, verify other confirmation signature before pin. |
| PC | /pc/event kind pair-reject | {kind,pcId,phoneId,pairId,payload:{}}. |
| Phone | /pair/cancel | {pcId,phoneId,pairId}; only pending own initiating session. |
| Phone | /poll | {pcId,phoneId}; {events:[{eventId,kind,payload}]}; payload expands route IDs for pairing/session messages. |

Commit function: SHA256 hex of canonical tuple

    ["LP-KR-COMMIT1", role, pcId, profileId, phoneId,
      signingPub.x, signingPub.y, ephemeralPub.x, ephemeralPub.y, salt]

role="phone" or "pc". Strict chronology phone commitment -> PC commitment -> phone reveal -> PC reveal -> independent confirmations in either order. Both verify revealed commits and exact full transcript:

    ["LP-KR-PAIR1", accountBinding, pcId, profileId, phoneId, pairId, generation,
      phoneSign.x, phoneSign.y, pcSign.x, pcSign.y, phoneCommit, pcCommit,
      phoneEphem.x, phoneEphem.y, phoneSalt, pcEphem.x, pcEphem.y, pcSalt]

Both independently compute P-256 ECDH raw 32 bytes, HKDF SHA256 salt=SHA256(tuple bytes), info="LP-KR-SAS1/compare", length=8 bytes. Display exactly 16 uppercase hex chars grouped XXXX XXXX XXXX XXXX; compare every group. Approve signature ECDSA over full tuple with each device signing key. PC approves only local UI action, phone only actual UI action. Relay verifies both signatures and state; endpoints independently verify commits and peer signature; only after both approval pin exact peer signing public keys in local memory. Reject unknown or expired pairs, repeated confirm, incorrect commit/SAS, wrong profile/generation/account. Stop/cancel cleans pending. Do not disclose query contents on pair path.

## E2E session and request

Fresh ephemeral P-256 ECDH for every session (not pairing ephemeral or signing identity). Phone creates random sessionId/phoneNonce and expiry <= now+600 sec. Sign with pinned approved phone key:

    ["LP-KR-SESSION-START1", accountBinding, pcId, profileId, phoneId, sessionId,
      generation, expiresAt, phoneEphem.x, phoneEphem.y, phoneNonce]

Phone POST /session/start {pcId,phoneId,sessionId,ephemeralPub,phoneNonce,phoneSig,expiresAt}. Relay checks approved mapping and signature, generation and fresh id; forwards session-start event expanded with accountBinding/profileId/generation. PC verifies pinned phone key, own enabled/profile and expiry, creates new ephemeral/pcNonce and signs:

    ["LP-KR-SESSION1", accountBinding, pcId, profileId, phoneId, sessionId,
      generation, expiresAt, phoneEphem.x, phoneEphem.y, phoneNonce,
      pcEphem.x, pcEphem.y, pcNonce]

PC POST /pc/event {kind:"session-accept",pcId,phoneId,sessionId,payload:{ephemeralPub,pcNonce,pcSig}}. Phone poll receives payload expanded with pcId,phoneId,sessionId,generation,expiresAt; verify exact transcript and pinned PC key. No operations until verified. First authenticated seq=0 ciphertext confirms possession of shared key on PC. ECDH raw shared 32 bytes; HKDF salt=SHA256(full session tuple), info labels:

- LP-KR-SESSION1/phone-to-pc/key -> 32-byte nonextractable AES-256 key
- LP-KR-SESSION1/pc-to-phone/key -> 32-byte nonextractable AES-256 key
- LP-KR-SESSION1/phone-to-pc/iv -> 8-byte IV prefix
- LP-KR-SESSION1/pc-to-phone/iv -> 8-byte IV prefix

Per-direction seq starts zero, exactly next uint32, never wrap/reuse. AES-GCM nonce=prefix || uint32 BE seq. AAD bytes canonical:

    ["LP-KR-AAD1", accountBinding, pcId, profileId, phoneId, sessionId,
      generation, requestId, direction, seq]

direction exact "phone-to-pc" or "pc-to-phone". Ciphertext includes final 16-byte GCM tag, unpadded b64url. Object plaintext UTF-8 JSON; no zips/compression. Maximum request 8192 plaintext bytes, response 131072 plaintext bytes. Encrypted request POST /send {pcId,phoneId,sessionId,requestId,seq,ciphertext}; forwarded request event payload same. PC response POST /pc/event {kind:"response",pcId,phoneId,sessionId,requestId,payload:{seq,ciphertext}}; phone response event payload same IDs expanded. Relay tracks requestId uniqueness, expected direction seq and TTL 30s, only matching response to originating active browser session. Endpoint authenticates before interpreting JSON, rejects invalid seq/oversize/tampered tag, closes failed session. No retransmission using same IV. If transport loses a message, discard and renegotiate fresh session/key/requestId; do not roll counters back. Relay queue delivery destructive once, duplicate/missing/reordered events fail closed. Browser /session/end {pcId,phoneId,sessionId} clears mailbox/session. Relay session expires <=600s, idle<=120s, no queued offline request. PC session and approved keys in memory, never logs/exports.

## Plaintext dispatcher (encrypted within session)

R1 accepts only status, search, page. Dispatcher receives exact opcode and validated arguments. Public app envelope convention: {op:"status"}; {op:"search",query,field,mode,offset,limit}; {op:"page",handle}. No additional properties, arbitrary path, URI, SHA, SQL, command, range/locator, model identifier or file name. Local router checks schema and source independently even after crypto. Search query trimmed 1..180 Unicode chars, field title/author/text/all (empty local alias allowed), mode lexical/hybrid/semantic only if model already available, offset 0..500, limit 1..30. No blank catalogue traversal. Return current active hits with title/author, safe metadata, snippet <=300 chars, opaque local 32-char handle, limited page labels and reason, mode/more/offset/limit. Handle scoped to session/page/current revision/expiry120s, max256, server never sees handle, no guessable path or raw hash. Page handle verifies active source and SHA, bounded text <=24k chars and total response cap, prev/next/continuation opaque handles. No original rendering or file transfer. Optional lessonSource provenance only for explicit selected-text consent in existing cloud lesson flow; no automatic transfer. Status read-only from existing cached state and model readiness, no worker startup. Response {ok:true,...result} or {ok:false,error} fixed error code. All private strings inside cipher; UI render text, avoid innerHTML.

## Revocation / traffic bounds / acceptance

Browser /revoke {pcId,phoneId?}, PC /pc/revoke {phoneId?}; one phone invalidated, generation increments, all sessions/queues reset, PC event revoked {generation,phoneId}; missing phoneId disables/removes PC and all phones. Revoke local first, then notify relay; stop even network down. Local button never needs cloud to stop reading. Poll status failure/registration loss/restart requires re-approval; hide data, destroy keys and no stale cached pages. Account-specific session verification on every browser route and again before queued delivery; PC server proof replay cache and signature check each request. Queue max8, per-PC phones <=3, TTL sweep; R1 ordinary short poll with bounded intervals, backoff/jitter offline, no long-held connection dependency. PC operation rate status30/min, search12/min, page30/min; server independently enforces account/IP/PC limits, body max16KiB except PC event response cap (360KiB wire). Device keys expiration/close risk addressed by requiring new ephemeral session. Endpoint never signs arbitrary external strings except strict fixed POP/transcript generated locally.

Implementation module public/js/knowledge/remote-crypto.mjs, WebCrypto Node22 and browser. Exports:
- generateSigningKey(), generateEphemeralKey() -> {privateKey:CryptoKey,publicKey:JWK}; private nonextractable.
- randomId(), randomSecret(n=32), sha256Hex(bytes|string), popText(pathname,pcId,ts,nonce,bodyHash).
- signTuple(privateKey,array|string), verifyTuple(publicJwk,array|string,signature).
- commitPair(role,ctx,signPub,ephemeralPub,salt), pairTranscript(ctx,phone,pc), deriveSas(ephemeralPrivate,peerEphemeral,tuple).
- sessionStartTuple(ctx,phoneEphem,phoneNonce,expiresAt), sessionTranscript(ctx,phoneEphem,phoneNonce,pcEphem,pcNonce,expiresAt).
- deriveSession(ephemeralPrivate,peerEphemeral,tuple,role), encryptEnvelope(session,requestId,object)->{seq,ciphertext}, decryptEnvelope(session,requestId,seq,ciphertext)->object, closeSession(session).
ctx={accountBinding,pcId,profileId,phoneId,pairId or sessionId,generation}; peer pair object={signingKey,commit,ephemeralPub,salt}. Session object opaque; cannot retrieve keys. No additional crypto dependency.
Tests: node --test tests/knowledge-remote-crypto.test.mjs. Independent Node crypto test vectors use fixed P256 private scalar 1 and 2, Node createECDH raw shared, hkdfSync and createCipheriv to independently validate shared browser WebCrypto SAS and AES-GCM ciphertext; P1363 signatures verified with node:crypto. Negative tests verify wrong signature/routing/commit IDs, tampered tag, wrong requestId/direction, replay, size and expiry/close. Additional integration and adversarial acceptance remain required: account B cannot see/claim/read A; no plaintext/log/DB; local listener loopback-only; compare confirm on both PC and physical iPhone, offline/logout/revoke/races, exact current-file containment and SHA, zero arbitrary path/command, no raster/file download. Do not ship until all acceptance and security review pass.

Known limitations: R1 memory-only registry and device trust, manual reapproval upon restart, 24h registry deadline; no background OS service, no wake-from-sleep, no caching remote content. Actual transport response latency and real iPhone behavior must be verified. E2E implementation is not claim of independent audited protocol and does not defend against compromised client/source origin. R2 durable DPAPI-protected identity, optional separately-approved raster, and hardened OS handle validation are separate releases.

## R1b optional remembered device grant (extension to R1a)

R1a in-memory-only behavior above remains available and default. R1b supersedes the 24h/restart re-pair limitation only if owner explicitly enabled "remember this PC" and protected local vault survived. No automatic opt-in migration, no remote connectivity on install or launch unless user explicitly resumes access. Only static **signing** identity, local pinned approved phone public keys and profile/account metadata can persist. Never save session ECDH/AES keys, transcripts, pending pair approvals, claims, nonces, queue contents or requests, browser cookies, relay tokens, plaintext content. Browser pinned identity and nonextractable signing key remain in its account-scoped IndexedDB; logout and restart still require fresh server auth and fresh ephemeral E2E session. Clearing IndexedDB creates new phone requiring SAS approval.

### Trusted PC persistence

The Node-only helper `tools/knowledge-local/remote_crypto.cjs` accepts private IPC from Python parent; never exposes its interface on HTTP, relay, web app or localhost bridge. Browser remote-crypto.mjs has no private-key export path. `init {profileId,accountBinding,remember:true}` generates P-256 static signing identity using Node crypto; exports PKCS8 DER once as unpadded b64url `privateKeyDer` to trusted parent, imports same key as WebCrypto nonextractable ECDSA signing CryptoKey, zeroes mutable DER buffer. If remember omitted/false, no DER leaves helper. The parent immediately seals with Windows DPAPI CurrentUser: no plaintext file, command-line arg, environment, log, cloud backup, crash report or copy; use a per-profile file with current user ACL and atomic replace. DPAPI unavailable/error/tamper/profile/account/key mismatch -> fail closed, offer explicit re-enrollment rather than silently enable on unprotected storage. Zero mutable buffers where possible; no assertion that GC-managed strings are zeroable. Existing unremembered key cannot later be exported. Changing preference to remember requires new enrollment if old key nonexportable; disabling remember fully revokes and removes sealed state, not library/index. Never share the static signing private key between profiles, browser and PC, or use it for ECDH.

Vault state version includes exact pcId,profileId,accountBinding,publicKey,privateKeyDer,generation and pins [{phoneId,phoneSigningKey}]; authentication is DPAPI integrity plus runtime consistency check. Inject no private details into settings/exports/SQLite catalogue. On explicit resume verify existing local Access pairing for same profile/account binding. Node IPC `restore {pcId,profileId,accountBinding,publicKey,privateKeyDer,pins:[...]}`: strict field validation, <=3 exact unique pins, import PKCS8 via createPrivateKey, require EC namedCurve prime256v1, derive public and compare exact x/y to protected public key, import as nonextractable ECDSA key. Return only identity + public key. Reject wrong private/public, malformed input, duplicate pin, unsupported curve, unprotected override. `export-pins {}` yields public approved list only; call only after both signed confirmations were verified, and at revocation; no other export. No pending/unconfirmed key persisted. `prune-pins {phones:[...server]}` can only intersect existing local independently approved phoneId+exact public key, never add pin even if server claims approval; removes changed/missing local pin, returns {phones:[intersection],revoke:[unknown or mismatched server phone IDs]}; clear all live sessions and pending pairs. Worker revokes any unknown/mismatched server grants before remote work, commits updated protected state. Any failed reconciliation blocks service.

### Durable relay state and fresh restore

Server stores only same-account public approval registry (PC ID/profile/account binding, public signing key, generation, approved phone ID/public key, revocation/expiry metadata), transactional/atomic persistence with fail-closed validation and owner/account scope. No claim secret/hash, pending phone handshake, session/key/counters, ciphertext requests/responses, private text or source metadata persisted. Explicit remembered opt-in must be represented in server grant if durability restricted to such PCs; otherwise public grants may remain harmless until TTL/revoke because lost private key cannot restore. Feature flag/allowlist still enforced on every request. On process restart registered devices start offline/non-serving; no stale pending events, browser session IDs or nonce caches resurrected. Revocation durable before acknowledging success, generation updated atomically. Public registry rows must never recreate revoked permissions; invalid state disables remote registry without touching local library or canonical user sessions.

Fresh proof round trip mandatory; timestamps/nonces alone are insufficient across process restart since nonce replay cache is volatile.

| Party | POST suffix | Exact body and result |
|---|---|---|
| PC | /pc/restore-challenge | {pcId,profileId,accountBinding,generation}; raw request PoP signed registered static key. Match exact durable PC/profile/account, offered generation <= durable current, no stale/unknown key. Return {ok:true,challenge}, fresh 32-byte b64url challenge bound to that PC and offered context, expires 60s. |
| PC | /pc/restore | {pcId,profileId,accountBinding,generation,challenge}; new independently signed raw-body PoP, consume this exact challenge once atomically. Return {ok:true,generation,phones:[{phoneId,phoneSigningKey}]}. Challenge memory-only, invalid after restart; expired/replayed/revoked/mismatched denied. |

Restore is only from locally protected identity and explicit resumed consent (or clearly enabled remembered-access option where documented); PC verifies current server generation >= protected generation, same binding, intersection of local and server pins, then signs fresh session for existing paired phone. No approval based solely on server row, no key change silently accepted. Local revocation when network unavailable stops worker before any future access; persistent pending local revocation or removal of protected key prevents automatic restore. On later network availability complete server revoke before any service. Browser requires current account and new session, verifies original PC pinned public key. Old encrypted request cannot replay across restore (unique fresh session ECDH/id/counter and no mailbox). Reconciliation must not revive an approved device locally removed or expired. No automatic recovery of a revoked/changed key from backup.

Acceptance additions: protected vault roundtrip on real Windows current user (test data only); no plaintext private DER/pins/session in project files, logs, settings or backups; tampered vault, wrong profile/account, different Windows user, disabled remember deny. Wrong public/private key, malformed/duplicate pins, unknown server phone pin cannot restore or autoapprove. Signed stale challenge replay after process restart, old nonce, same challenge reused and expired challenge denied; newer generation drops all prior sessions and unknown/revoked phone. Restart relay and PC with remembered profile; no re-pair occurs for exact existing same-account pinned phone, fresh session required; unremembered new claim still works. Logout/account switch/PC revoke/remember-off survive restart. Integration test synthetic sources only. `node --test tests/knowledge-remote-crypto.test.mjs` includes trusted Node IPC restore, PKCS8/public derivation check, public pin intersection, no export-existing-private and fresh POP route proofs; DPAPI and persistence race tests are separate and required before rollout.

PC `/pc/suspend {}` signed PoP preserves remembered durable public grant, immediately marks offline and drops all live sessions/mailboxes. App close, ordinary stop/lock for remembered consent may suspend instead of revoke; no access until owner explicitly resumes and fresh signed restore challenge succeeds. Distinguish suspend from explicit "forget/revoke": latter invalidates grant and generation and prevents restore even if an old sealed local copy is later found.
