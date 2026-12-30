# R1c — independent original page security acceptance

Scope: synthetic PDF fixture and independent Chromium touch viewport. No production access, actual private documents, real account, or actual phone used. R1c is an opt-in image of one indexed PDF page, not original download, attachment, cloud copy, arbitrary path or remote file access. The existing text-only path must continue when disabled.

## Threat and acceptance matrix

| Gate | Negative case | Verified expectation |
|---|---|---|
| P0 | Opt-in default off, revoked/changed consent during transfer | No raster dispatch before opt-in; next chunk rejects; transfer dropped, repeated enable does not restore old image |
| P0 | Extra op keys (path, sha256, anchor, index, URL), generic file/reveal/original, invalid handles | Denied; no arbitrary source/render; only authenticated opaque current page handle |
| P0 | Transfer guessed or from another session, out-of-order index, duplicate frame, expired ID, cancel or close | Denial/no stale data; sequential id/index; completed transfer removed |
| P0 | Current catalog removes document, revision changes, source outside root/symlink/reparse | Denied before completion; live checks every chunk |
| P0 | Mid-transfer same-size/same-mtime source modification | On Windows verified lease denies write/delete; releases on cancel/expiry/close. POSIX final digest must deny completion if persistent mutation slipped through intermediate fast checks. No image displayed from incomplete data |
| P0 | Oversize or forged manifest: >2 MiB, wrong chunk size/count, MIME, SHA, non-string ID, extra fields | Reject strict exact metadata; no remote file URL |
| P0 | Wrong chunk order/transfer/index/final, noncanonical base64, malformed size, extra fields | Reject; no Blob created |
| P0 | Wrong image SHA, magic/MIME mismatch, impossible or >1601 px dimensions | Reject; no Blob created |
| P0 | Actual UI image access/hide/BFCache/account switch/return text/disabled opt-in/Back | Only verified image Blob; object URL revoked and src removed when leaving; late chunks cannot re-display; no local storage/API transfer |
| P0 | Physical iPhone mobile data and actual OS lock/revoke, proxy and operational rollout | Outstanding: separate real-device and production gates; synthetic tests not proof of physical behavior |

## Reproducible independent evidence

- `python -B tests/knowledge-remote-originals-adversarial.py` — 11/11 passed in Windows isolated working tree. Random synthetic RGB image yields multiframe PDF raster; exact comparison with independently rendered selected physical page; verified ≤2 MiB, ≤72 KiB raw frame, no full source bytes. New retained Windows lease blocks same-size/mtime modification and cleanup after cancel, expiry, close; existing strengthened path checks reject outside-root symlink. Current row/revision/catalog removal denies transfer.
- `node --test tests/knowledge-remote-originals-adversarial.mjs` — 6/6 passed; independent real PNG byte generation with CRC and deflate, exact raster, malformed schemas/base64/type/hash/magic/dimensions, delayed stale/abort stops additional chunks, no Blob before complete verification.
- `node tests/knowledge-remote-originals-adversarial-browser.cjs` — passed actual Chromium 390×844 mobile touch viewport with mock transport, generated synthetic valid multiframe PNG, real image decode, text return URL revocation, BFCache persisted event, simulated hide during in-flight delayed chunk, changed owner, disabled opt-in, actual navigation Back, unchanged local DOM sentinel. No content persistence or unauthorized API calls. This tests browser controller and verification, not actual mobile OS/network or integrated relay/worker.

## Limits / remaining gates

R1b durable opt-in is separate from per-PC raster consent; PC lock policy cannot create new trust. Every original transfer must remain scoped to authenticated session and current local grant, max 2 MiB total and max 72 KiB raw/frame. Windows retained handle prevents source mutation until snapshot completion/cleanup. POSIX no mandatory write lock: use final digest check, never display incomplete raster. Whole document access, attachments/archive export, arbitrary paths/SQL/reveal, browser persistent caching and automatic cloud sharing are excluded.

Required before pilot: independent actual worker/relay TLS integration, revocation and disabled original state, physical phone and deployment-specific logs/cache/no-store checks. Do not enable raster on production solely because these isolated fixtures pass.

Additional Chromium negative cases passed: shortened fixture heartbeat interval to exercise server-side revoke and PC raster-consent-off while a verified image is already displayed. Both clear src and revoke object URL; reconnect requires explicit newly opened page. This simulates valid status responses/revocation from transport and remains separate from physical device coverage.
