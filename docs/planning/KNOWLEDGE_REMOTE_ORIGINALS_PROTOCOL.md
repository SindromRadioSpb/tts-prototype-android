# Knowledge Remote Originals · R1c page image and R2 whole-file transfer protocol

30.12.2026. Base b557b3a9d51016aadf034d7958dc909dc4a1e798, branch feat/knowledge-remote-originals-1230. R1c acceptance contract + **R2 design proposal**, not an implementation or production permission. References: KNOWLEDGE_REMOTE_ACCESS.md, KNOWLEDGE_REMOTE_PROTOCOL.md. Existing 127.0.0.1:47839 loopback remains unchanged. All communication originates outbound from PC via authenticated TLS.

## 1. R1c: preview current indexed page, not whole file

Separate PC explicit opt-in for page originals, default off. R1 text remains functional without image permission. Only opaque current indexed handle (random, session/revision/expiry-bound), current active catalog member, verified source SHA. Render locally using safe source handle, no arbitrary path/hash/URL or historical revision. Encoded rendered image cap 2MiB and bounded pixels (target long edge ≤1600). No PDF or source file bytes. R1c implementation supports PDF pages only; DOCX images are future separately checked scope. Current profile + remote enabled + grant + image permission + session checked before each chunk and before response. Revoke, PC lock/offline, profile switch, index revision change, cancel, expiry, failed read => drop transfer. Never write image to cloud storage/logs/backups.

Use existing R1 authenticated command envelope and directional AES-GCM sequence. No new external endpoints for R1c. Exact encrypted plaintext op schemas:

| operation | request | success result |
|---|---|---|
| original_start | {op:"original_start",handle} | {ok:true,transferId,mime,totalBytes,sha256,chunkBytes,count} |
| original_chunk | {op:"original_chunk",transferId,index} | {ok:true,transferId,index,base64,final} |
| original_cancel | {op:"original_cancel",transferId} | {ok:true,cancelled:true} |

Fixed failure category without private path information. Exact object keys, reject extra selectors/commands. One image transfer per session, TTL120s, max 2,097,152 bytes. transferId random 24 bytes canonical unpadded base64url (32 chars); sha256 lower hex64 over rendered image, not source; mime exact image/png or image/jpeg (both implemented). Validate image magic and dimensions. Raw chunkBytes=73,728 (72KiB), count=ceil(totalBytes/chunkBytes), 1..29. Index strictly next zero-based integer, no arbitrary ranges/reuse. Inner standard base64 canonical, raw length chunkBytes except final = totalBytes - index*chunkBytes; final boolean iff index=count-1. Browser checks transferId/index/aggregate size/SHA/format before Blob URL. Error discards partial bytes and best-effort cancel; no retry under same IV. Revoke Blob URL on page selection/navigation, visibility loss, logout/account switch, disconnect/revoke; no IndexedDB/service-worker caching. UI shows progress, busy/cancel/unavailable. Rate-limit render separately, bounded 29 chunks per current transfer.

Cap proof: 73,728 raw bytes -> 98,304 inner base64 chars. JSON metadata under 256 bytes, plaintext <98,560 bytes vs AES-GCM 131,072 max; GCM tag16 + outer unpadded base64url <=131,435 bytes, plus small envelope well below PC 256KiB outbound cap. Generic limits need no increase. 2MiB /72KiB=28.44, at most 29 serial chunks. Appropriate for occasional previews, not books.

Acceptance: default off; authorized current handle succeeds; wrong account/profile/session, guessed/expired handle, stale source SHA/revision, invalid/out-of-order chunk, wrong mime/size/count/base64/final/SHA/tag/seq/replay, cancel/revoke during render or chunk, disconnect, excess bytes/dimensions all fail closed. No path or complete source/PDF bytes. Test real iPhone + desktop and older text-only fallback. Synthetic images only in CI. Verify actual router/browser names match contract before rollout.

## 2. R2 proposal: fast whole original transfer

Current 128KiB plaintext and double base64 overhead unsuitable: 64MiB /72KiB = ~911 requests, ~114MiB encoded traffic, 1.2s poll/frame alone ~18min and 10MiB/min cap + 600s session fail. Raising generic cap to 64MiB is unsafe. Use **dedicated binary AEAD frame batches** with tight credit/backpressure and same account/PoP/AEAD identity; unchanged R1 and R1c command caps. Separate transfer-specific byte budget, not shared general relay limits.

### Consent and source binding

Separate PC checkbox **Allow downloading whole originals**, default OFF, not inherited from preview permission/account role. Explain private file leaves PC to approved phone, relay does not persist. Phone user initiates from current authenticated source page, gets encrypted manifest, then explicitly confirms **Скачать файл**. No agent background transfer. PC resolves only opaque current handle from its own router, revalidates active catalogue/revision/profile/grant and expected source SHA; reject paths/URIs/filenames/hashes as selector. Size <=64MiB (67,108,864 bytes), indexed formats PDF/EPUB/DOCX/TXT/HTML only if allowed in catalogue/local rights, private use not publication. Reject unsupported/oversize before transfer.

Source safety: open one OS descriptor under registered root; reject reparse/junction/symlink/path escape, check final handle path containment, regular file, size. Windows share-read only (deny concurrent writes/deletes), fail on incompatible share. Hash source SHA-256 from same handle before streaming, compare active catalogue SHA and size/revision, seek same handle. Recheck active revision and consent before each batch; verify running hash/size at completion. Any short read/change -> abort. Where immutable handle safety unavailable, fail closed (future audited owner-private confirmed snapshot may be alternative). No arbitrary files, no full buffering at PC or relay.

### Control plane: existing encrypted operations

| operation | request | encrypted result |
|---|---|---|
| file_prepare | {op:"file_prepare",handle} | {ok:true,transferId,totalBytes,sha256,filename,mime,chunkBytes,count,expiresAt} |
| file_accept | {op:"file_accept",transferId,manifestSha256} | {ok:true,transferId}; PC opens slot only after explicit confirmation and matching manifest. |
| file_cancel | {op:"file_cancel",transferId} | {ok:true}; closes local source handle/key/buffer and relay slot. |

transferId random16 lower hex32 PC, single-use within E2E session, never reused. Manifest hash SHA256 UTF8 JSON array ["LP-KR-FILE-MANIFEST2",transferId,totalBytes,sha256,filename,mime,chunkBytes,count,expiresAt] with exact received UTF-8 strings; no normalization. Filename safe basename only, max180 UTF-8 bytes, reject separators/null/control/bidi override/leading trailing dot or space/DOS reserved names; known indexed-format extension, never executable. Filename/hash inside encrypted manifest; relay sees only size/count and random IDs. chunkBytes 262,144 (256KiB), count=ceil(totalBytes/chunkBytes), 1..256. expiresAt UNIX seconds and purpose-bound transfer lease max20min, idle60s; parent signed E2E session must be active at creation. Transfer lease can survive normal 10min command-session TTL only for this accepted file, without granting any new search/page/control capabilities; browser same active account session, pinned PC/phone and durable generation, PC explicit enable + consent rechecked throughout. Explicit session-end/logout/revoke/account switch invalidates even a live transfer, and keys are memory-only. Slow connection exceeding lease fails safely with explicit retry, no auto persistence or resume. If separate lease not implemented, cap to parent 600s and tell user the 64MiB limit depends on connection speed.

### Dedicated transfer encryption

Extend shared crypto after review to retain nonextractable HKDF root in opaque E2E session WeakMap (from existing signed ephemeral session DH transcript). Do not use generic command AES key or increase its max plaintext. Derive transfer-specific AES256 key and IV prefix with HKDF-SHA256 same transcript hash salt, distinct labels:
- LP-KR-FILE2/<transferId>/<manifestSha256>/pc-to-phone/key ->32 bytes
- LP-KR-FILE2/<transferId>/<manifestSha256>/pc-to-phone/iv ->8 bytes

One derivation per transfer ID per session. Drop CryptoKey references on completion/cancel, no export. Frame index i IV=8-byte prefix || uint32BE(i); GCM tag128, raw binary plaintext. AAD UTF8 canonical JSON array ASCII:
["LP-KR-FILE-CHUNK2",accountBinding,pcId,profileId,phoneId,sessionId,generation,transferId,manifestSha256,index,count,totalBytes,chunkBytes]

Only PC encrypts file frames. Phone validates exact index and expected ciphertext length=expected raw+16, tag, running SHA/count. Control seq separate, never skip/reuse. Wrong tag/index/context/generation/manifest/size -> cancel. No retry with newly encrypted same nonce/index. If transport loses a batch or uncertain delivery, abort and explicitly prepare new transferId/key and normally new parent session. No HTTP range/resume in R2 pilot. No plaintext fallback.

## 3. Dedicated binary relay channel (proposed)

Same origin HTTPS, no new listener. Bounded volatile transfer state keyed account+pcId+phoneId+sessionId+transferId+originating browser sid. PC opens only after decrypted explicit file_accept. Browser authenticated same account/sid + exact Origin/CSRF every POST, PC raw body PoP on fixed allowlisted paths. Explicit PC enabled/profile/generation/approved phone/session verified before each batch and again after waits. One active transfer per account/PC/phone, global max4. **One outstanding batch per transfer**, up to8 frames (~2.1MiB), global pending max ~8.1MiB + bounded overhead and hard 16MiB memory ceiling. Server never buffers entire file, no filenames/SHA/content/plaintext logs or storage/backup, no compression. Separate R2 cap 64MiB/file, max2 completed files/hour/account, total128MiB/hour/account; dedicated byte speed limit measured (e.g. 96MiB/min, not ordinary 10MiB/min). Existing text/preview caps unchanged. 64MiB file ≤256 frames /32 batches, no per-frame 1.2s delay. Real time dominated by PC uplink and phone receive speed; measure it, don't promise fixed runtime.

All POST no query. Single-level PC path names within dedicated PoP allowlist:

| endpoint | authenticated body / result |
|---|---|
| /pc/file-open | JSON {pcId,phoneId,sessionId,transferId,requestId,totalBytes,chunkBytes,count,expiresAt}; outstanding encrypted file_accept requestId in same active browser sid/generation; validate limits and one slot. {ok:true}. |
| /file-ready | JSON {pcId,phoneId,sessionId,transferId}; browser same sid following accepted encrypted consent. Mark consumer ready; event to PC. |
| /pc/file-put | application/octet-stream raw signed binary batch (header below). One batch outstanding, firstIndex==nextAck, frameCount 1..8, only ready consumer; {ok:true,nextAck}. |
| /file-pull | JSON {pcId,phoneId,sessionId,transferId,expectedIndex}; same sid. 200 octet-stream batch or 204 not ready. Mark delivered, no duplicate accepted as new. Optional bounded wait<=15s outside global relay serialized lock, max1 waiter/transfer. |
| /file-ack | JSON {pcId,phoneId,sessionId,transferId,nextIndex}; after successful decrypt/length; server validates exact delivered end index, atomically discards batch, updates nextAck, sends PC event. Final ack only after full SHA/size validation. |
| /file-cancel | JSON {pcId,phoneId,sessionId,transferId}; drops buffers/waiters, notifies PC. |
| /pc/file-cancel | Signed JSON {pcId,phoneId,sessionId,transferId}; same drop on PC error/abort. |

file-open must bind to outstanding control request before sending its successful response. Relay cannot inspect encrypted op, so exact same requestId/authenticated browser sid and subsequent browser ready required; PC is content trust boundary. No new bearer. Extend PoP path allowlist exact file-open/file-put/file-cancel. Binary proof existing SHA256(rawBody) signed over actual body bytes, caps enforced before parse. Reject extra/duplicate headers/content-encoding, unbounded bodies. No auth IDs in URL. Verify current durable grant/generation, active phone/browser sid on upload/pull/ack and after any asynchronous wait. Stop/revoke/logout/offline/session expiration cancels slot, frees memory and never releases stale batch. Do not hold global registry lock while waiting; bounded per-transfer waiter, atomic generation recheck upon wake. Browser ACK immediately after local auth; PC uses short 100–250ms ack event check or dedicated long wait and sends next batch promptly; no 1.2s sleep when data ready. If connection interrupted discard transfer and require new explicit download; no automatic resending.

Binary batch header fixed big endian:
- magic 4 bytes ASCII KRF2.
- raw 16-byte transferId, 16-byte phoneId, 16-byte sessionId (canonical hex decoded).
- uint64BE generation <=MAX_SAFE_INTEGER, uint32BE firstIndex, uint16BE frameCount 1..8.
- Each frame sequential index: uint32BE ciphertextLength, raw ciphertext including 16-byte tag. Exact length expectedRaw+16, no trailing bytes/padding.
Header 66 bytes, max wire batch 66+8*(4+262144+16)=2,097,378 bytes. Server validates expected count/size from registered slot, firstIndex==nextAck, generation matches current registry/session. AAD binds encrypted manifest and route independently. No filename/hash/content. Strict parse length/overflow before allocation; malformed/truncated/extra bytes denied. Body cap 2,100,000 bytes for file-put only; generic raw parser unchanged.

## 4. iPhone download safety

Hold only validated chunks in bounded session memory, no cache/IndexedDB/partial download. Incremental SHA-256 audited implementation or WebCrypto digest over capped 64MiB allocation with physical iPhone memory tests. Final exact total/hash verifies before UI shows **Сохранить проверенный файл**, user gesture downloads sanitized name. Blob type application/octet-stream for save, don't inline execute HTML/documents or navigate arbitrary source URLs, revoke URL after use or cancel/account switch/logout. Browser file APIs differ; Safari async gesture and memory require actual device tests, lower cap if necessary. Later streaming to user-chosen temporary file only if API supports safe finalize-on-SHA and cancel/delete partial; not needed initial cross-browser pilot. On visibility/disconnect clear buffers. Endpoint-local screenshots/copies remain user-device responsibility.

## 5. Acceptance before real R2 rollout

- Synthetic 1B, exact 256KiB, 256KiB+1, multi-batch, 64MiB files; independent full SHA/size identical, <=32 batches each <=8 frames; >64MiB unsupported rejected before bytes. Real uplink/mobile throughput, CPU/memory tracked, no artificial per-frame poll delays. No path/hash/filename/plaintext in relay/log/disk.
- Permission/consent disabled, invalid/guessed/expired handle, stale revision, wrong root/reparse/symlink/junction, changing file SHA/size, unsupported format, injected path/URL denied. Same verified source descriptor, current revision/consent check. Cancel manifest yields zero transmitted bytes.
- Independent Node/browser AES-GCM vectors per-transfer HKDF/IV/AAD; separate control keys, distinct IDs; reject wrong index/context/tag/manifest/chunk/generation/account/session, malformed/truncated/extra binary header and frame count/length, duplicate/reorder/wrong ACK, final digest mismatch. No partial Blob finalized.
- Cross-account/browser sid attack, invalid PC raw-body PoP, nonce replay/timestamp, stale generation, logout between pull&ack, PC revoke/stop/offline during batch, cancel/TTL/connection loss free slot, volatile relay restart drops all. No automatic resume/IV reuse.
- Backpressure: slow/unconnected consumer <=1 batch/transfer and global byte/rate/concurrency cap; malformed MiB-size rejected before parse; waiter cap, other routes stay responsive, no global lock deadlock. Logs codes/metadata only, packet trace opaque ciphertext.
- Physical iPhone Safari/Chrome WebKit, Android, desktop: explicit prompt, byte progress, cancel, save only after digest, filename sanitization/no inline HTML, logout/disconnect cleanup, actual memory cap. R1c previews and R1 text unaffected. Feature default OFF, separate PC opt-in + kill switch, independent security review, CI/adversarial/regression.

First finish R1c, test real device under existing limits. R2 separate implementation after contract approval: (a) same safe local source and manifest, (b) binary AEAD fixtures, (c) bounded relay and signed raw binary PoP, (d) browser verified download/real network+device tests, staged rollout. Estimate 4–7 focused engineering days plus independent security review and physical-device acceptance. This document does not authorize implementation/deployment or open ports.
