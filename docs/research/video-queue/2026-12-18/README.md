# Compact Mediatheque video queue — 3.11.1054

Released 2026-12-18 (Israel), PR #72, implementation `d74bb573`, production merge `820b98d9`.

The mobile dialog now has a compact waterfront header, mint paper surfaces, berry accents and layered shadows. Four tabs fit in one row; search and filter share a row; long candidate and correction explanations are collapsed by default. The result list gets the remaining viewport height, while pagination stays visible.

## Verification

- GitHub smoke, cafe-b-pilot and studio-background checks passed on the implementation commit.
- Production version 3.11.1054, health, database and migrations passed three no-cache samples. All 17 changed public files matched committed SHA-256 hashes; matching shell integrity entries were checked.
- The normal Mediatheque entry point opened all four tabs using production HTML, CSS, locale and JS assets. Paging, search, Enter in search and loading older corrections passed.
- Chromium 1440x740: result list 370px. Chromium 380x740: 459px. WebKit Hebrew RTL 390x740: 447px. No horizontal page overflow.
- Screenshots in this folder are production assets with isolated synthetic API responses. No owner queue or learner data was changed. These are browser emulation checks, not physical iPhone/Android acceptance.
- Pre-release capacity was 7.4 GiB available with no active build or build cache. The latest remote daily backup was confirmed present, with successful Online Backup API/checksum verification recorded in the backup log. Current runtime and previous runtime rollback were retained through post-release cleanup.

## Reproduce

From the repository root, with Playwright browsers installed:

```powershell
node docs/research/video-queue/2026-12-18/verify-browser.cjs --production
python docs/research/video-queue/2026-12-18/verify-production.py
```

The browser runner writes temporary screenshots to `.tmp/`. Without `--production`, it substitutes this checkout's changed UI assets. The production verifier is pinned to release 3.11.1054 and should be run from its checkout; a later deployed release will intentionally fail the version comparison.
