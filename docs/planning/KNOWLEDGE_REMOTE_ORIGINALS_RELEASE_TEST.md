# R1c remote original page acceptance

Scope: one raster of the active, indexed PDF page, not arbitrary file access, raw PDF, download, upload, OCR or R2 whole-file support. Separate PC consent defaults OFF; existing text sessions remain read-only. Portable client contains the same checked-in dispatcher, source guard, worker, crypto helper and vault; no new packages or local model data. Hosted CI installs the existing pinned raster dependency in an isolated test environment.

## Release gates

- Existing R1/R1b relay, cryptography, PC, browser, package and adversarial gates remain required.
- `python -B tests/knowledge-remote-originals-adversarial.py` for source containment, active revision and consent, chunk order/size/expiry.
- `node --test tests/knowledge-remote-original.test.mjs tests/knowledge-remote-originals-adversarial.mjs` for browser manifest/chunk/hash/magic/dimension and cancellation.
- `node tests/knowledge-remote-originals-adversarial-browser.cjs` and existing browser fixture for actual mobile/desktop Blob scrubbing.
- `node --test tests/knowledge-remote-originals-e2e.cjs`: loopback-only HTTPS, isolated Chromium accounts and actual Python PC worker against disposable indexed PDF. New E2E deliberately not named *.test.cjs so generic unit discovery does not execute it before Chromium installation.

The E2E fixture compares actual decoded Blob SHA-256 and byte length with the independent same verified synthetic PDF raster, checks 1600 px cap, 72 KiB ordered chunks and 2 MiB/120 s bounds, verifies no transfer before explicit user click and separate PC opt-in; checks owner isolation, cancel, consent removal, lifecycle scrub and phone revocation while a chunk is pending. Its artificial one-chunk pause is solely test instrumentation to make races repeatable. Neither fixtures nor production feature expose the original PDF itself or paths. Relay inspection searches for synthetic private markers and raster/source digest, and fixture records temporary numeric measurements only. Physical iPhone and actual production owner/device are NOT exercised. No enablement, push, merge or deployment is implied by a synthetic pass.

Verified local Windows synthetic acceptance: 1/1 passed, fixture test duration 75.33 s; mobile decoded PNG 1600x1152, 296959 bytes, 5 ordered chunks, 7.8 s transfer and exact independent SHA. No private plaintext markers at relay, browser storage or registry; mid-transfer cancel, consent removal, pagehide and revoke passed. Timings are synthetic loopback, not an internet/iPhone performance guarantee.
