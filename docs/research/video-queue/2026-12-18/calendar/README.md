# Calendar grouping inside the existing Video Queue

Approved by the owner on 2026-12-18: retain the four-tab dialog and its Mediatheque styling; add expandable days, current work, search disclosure and reading-position restoration. Released as 3.11.1055 via PR #73: implementation `64c16beb`, production merge `16baa9fa`, base `13ef13b2`.

## Behavior

- Queue: unfinished and failed jobs remain in an always expanded **Now** section. History uses the immutable date added. The owner API includes active jobs even outside the recent history window.
- Candidates: local video publication date. Corrections: local correction date. Channels remain a plain list. Footers explicitly identify each date's meaning; missing dates have an explicit bucket.
- The latest populated day opens initially. Multiple days can remain open; each full heading is clickable and keyboard operable. Four records per day initially, with **More from this day**; seven dates initially, with **Earlier dates**.
- Search and status filtering reveal matching dates automatically. Clearing search restores manual expansion. Existing older-correction loading remains available.
- Session view state holds the selected tab, filters, expanded days, loaded windows and an anchor to the visible record; no material bodies are stored. Reopening/reloading restores the view. Relative day headings remain stable during a visit across midnight; a later visit can open the new latest day.
- Polls preserve the reading anchor when records arrive. An unchanged list is not replaced. Existing candidate previews, correction details and translation-review behavior remain supported.

## Verification

- 125 focused unit, repository, route and shell wiring/integrity tests passed. The API regression fixture proves old active and failed tasks survive a limited recent history window.
- 233 localization/version checks passed (Russian, Hebrew and English).
- `verify-browser.cjs` passed with production-page entry and local candidate assets, isolated synthetic owner API responses, zero POST/PUT mutations: Chromium 380px Russian, WebKit 390px Hebrew RTL, Chromium desktop 1440px, Chromium 320px English.
- Browser cases: independent days, per-day loading, earlier dates, matching hidden dates, Enter in search, clearing search, position on new-record polling, full-page return, midnight stability, restoration of older corrections, unchanged channel list, keyboard disclosure, dark theme and no horizontal overflow. Nearest-day fallback when today is empty passed at 320px.
- Screenshots/results in `local/` use synthetic records. They are not physical-device or owner-data acceptance.

Run from the repository root:

```powershell
node --test tests/mediathequeVideoQueue.test.js tests/mediaQueueRepo.test.js tests/mediaQueueRoutes.test.js tests/shellModuleWiring.test.js tests/shellIntegrityPrecacheParity.test.js
node tests/i18n.smoke.js
node docs/research/video-queue/2026-12-18/calendar/verify-browser.cjs
```

Add `--production` to the browser runner to verify served assets with the same isolated records.

## Production acceptance

- Coolify finished deployment on 2026-12-18 at 00:48:23 UTC. All three GitHub checks passed before merge.
- Three no-cache samples confirmed 3.11.1055 and healthy database/migrations. All 17 changed public assets matched the implementation commit and relevant shell integrity entries. Both changed server-side queue files also matched SHA-256 inside the runtime container.
- The complete browser matrix passed against served assets; see `production/results.json` and screenshots. The initial attempt timed out after 20 seconds while reopening the Mediatheque entry. A repeat using a 60-second navigation-control timeout passed all four contexts, including repeated reload/restore cases; no app code was changed to obtain that result.
- Browser checks use isolated synthetic API responses and block all non-GET/HEAD requests. Owner records, learning state and provider jobs were not mutated. Physical iPhone/Android acceptance was not performed.
- Post-release cleanup retained runtime `16baa9fa`, rollback `820b98d9`, containers, volumes and backups; available space returned to 6.2G. Build headroom observation is recorded under O-055.
- `verify-production.py` pins version 3.11.1055 and implementation `64c16beb`; run it from the repository root. It intentionally fails after a later release replaces the served assets.
