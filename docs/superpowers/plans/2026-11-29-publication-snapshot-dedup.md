# Publication snapshots stored once — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Store each publication snapshot body once (content-addressed by `snapshot_sha256`) while every reader keeps querying `publication_draft_items` / `published_corpus_edition_items` unchanged.

**Architecture:** Migration 104 renames both item tables to row stores (FKs follow the rename), drops their `snapshot_json` column, adds `snapshot_purged`, moves bodies into `publication_snapshots`, and recreates the old names as views with `INSTEAD OF` triggers. Edition immutability (063/068) moves onto the row table; a GC step deletes a body once no unpurged row references it.

**Tech Stack:** SQLite 3.52 (node `sqlite3`), plain SQL migrations run by `db/migrate.js` (one transaction per file, no BEGIN/COMMIT inside), `node --test`.

**Spec:** `docs/superpowers/specs/2026-11-29-publication-snapshot-dedup-design.md`

## Global Constraints

- Migration file: `migrations/104_publication_snapshot_store.sql`; down: `migrations/down/104_publication_snapshot_store.sql`. No `BEGIN`/`COMMIT` in either.
- Purged body literal is exactly `{"purged":true}` (`PURGED_SNAPSHOT` in `db/publicationRepo.js`).
- New object names: `publication_snapshots`, `publication_draft_item_rows`, `published_corpus_edition_item_rows`.
- Error codes: `PUBLICATION_SNAPSHOT_HASH_CONFLICT`, existing `PUBLICATION_EDITION_ITEM_IMMUTABLE`.
- Views expose exactly the original column list in the original order (063 definitions).
- No reader code in `db/`, `server.js`, `scripts/` changes unless a test proves it must.
- Heavy SQL over snapshot bodies never runs inside the prod container (1.5 GiB limit; OOM 2026-11-29). Rehearsal is local.
- Release rules: version lockstep (`CACHE_VERSION`, `APP_VERSION`, Room footer, `?v=`), pre-push disk ritual (df, coolify-db healthy, rmi previous image, builder prune), one commit per release.

## Review Focus

- A row whose `snapshot_sha256` ≠ sha256(body) and another row with the same sha but a different body → migration must abort with `PUBLICATION_SNAPSHOT_HASH_CONFLICT`, not silently keep one body (Task 1 test).
- Purge of a material that exists in 45 editions and 45 drafts → after the last purge the body is gone from `publication_snapshots` (Task 1 test); purge in one edition while a live draft still holds it → body stays.
- `SELECT *` from the views returns the same keys as before (repo code does `SELECT * FROM publication_draft_items`) (Task 1 test).
- Migration 064/065 applied BEFORE 104 (prod order): FKs from `physics_task_resource_revisions` and the 065 trigger keep working against the row table (Task 1 test inserts a revision after 104).
- ETag/caching keyed on `snapshot_sha256` (`server.js:4885-4942`) unchanged because the column is unchanged (Task 2 full suites).

---

### Task 1: Migration 104 and its contract test

**Files:**
- Create: `migrations/104_publication_snapshot_store.sql`, `migrations/down/104_publication_snapshot_store.sql`
- Test: `tests/publicationSnapshotStore.test.js`

**Interfaces:**
- Produces: tables `publication_snapshots(snapshot_sha256 PK, snapshot_json, bytes, created_at)`, `publication_draft_item_rows`, `published_corpus_edition_item_rows` (063 columns minus `snapshot_json`, plus `snapshot_purged INTEGER NOT NULL DEFAULT 0`); views with the old names; triggers `trg_pdi_view_insert|update|delete`, `trg_pcei_view_insert|update|delete`, `trg_pcei_rows_no_update` (068 rule over row columns: only `snapshot_purged` 0→1 with title `[deleted]`, creator NULL, three allowed flags 0, all else equal, purge record exists), `trg_pcei_rows_no_delete`, GC triggers `trg_pdi_rows_gc_delete` (AFTER DELETE on draft rows).

- [ ] **Step 1: Write the failing tests** in `tests/publicationSnapshotStore.test.js`. DB = in-memory, migrations in numeric order `020_identity, 063, 064, 065, 068` (+ `104` where stated). Seed via the old tables before 104: one corpus with 2 drafts and 2 editions sharing 3 bodies, one body purged in edition 1 (purge record in `published_corpus_edition_purges`), one physics revision pointing at an edition item, one 065 agent-rights fact.
  - `104 keeps every view row identical`: `SELECT * … ORDER BY item_id` / `edition_item_id` before vs after → `deepStrictEqual` (includes `snapshot_json` text and key order).
  - `104 stores each body once`: `SELECT COUNT(*) FROM publication_snapshots` = 3; purged row reads `{"purged":true}`.
  - `insert through the view deduplicates`: insert a draft item with an existing body → snapshot count unchanged; new body → +1.
  - `same hash, different body aborts`: insert with an existing sha and another JSON → rejects with `PUBLICATION_SNAPSHOT_HASH_CONFLICT`; also a pre-104 seed with such a pair makes 104 itself fail with that code.
  - `edition rows stay immutable`: `UPDATE published_corpus_edition_items SET title='x'` → `PUBLICATION_EDITION_ITEM_IMMUTABLE`; `DELETE` → same.
  - `purge removes the last copy of the body`: purge the body in every edition (with purge records) and every draft (`UPDATE publication_draft_items SET snapshot_json='{"purged":true}',title='[deleted]',creator=NULL`) → body row gone; purge while one draft still holds it → body stays.
  - `draft cascade cleans orphan bodies`: delete a draft whose body is used nowhere else → body gone.
  - `children still enforce FKs`: insert `physics_task_resource_revisions` / `published_corpus_assets` row for a missing edition item → FK error; for an existing one → ok.
  - `down migration restores the columns`: apply down 104 → old tables with `snapshot_json` back, row data equal to the pre-104 dump.

- [ ] **Step 2: Run** `node --test tests/publicationSnapshotStore.test.js` — expect FAIL (migration file missing).

- [ ] **Step 3: Write `104_publication_snapshot_store.sql`.** Order: (1) conflict guard `SELECT CASE WHEN EXISTS(sha with >1 distinct non-purged body across both tables) THEN RAISE(ABORT,'PUBLICATION_SNAPSHOT_HASH_CONFLICT') END` — RAISE outside a trigger is not allowed, so do it via a temp table with a CHECK or a one-shot `CREATE TEMP TRIGGER` on a temp table; (2) create `publication_snapshots`, `INSERT OR IGNORE` bodies from both tables (non-purged only), `bytes=length(CAST(json AS BLOB))`; (3) `ALTER TABLE … ADD COLUMN snapshot_purged …`, `UPDATE … SET snapshot_purged=1 WHERE snapshot_json='{"purged":true}'` (drop 063/068 edition-item triggers first); (4) `ALTER TABLE … DROP COLUMN snapshot_json` on both; (5) `ALTER TABLE … RENAME TO …_rows`; (6) views; (7) INSTEAD OF triggers, row-table immutability triggers, GC triggers. Down file reverses: recreate 063 tables via `CREATE TABLE … AS`-free explicit DDL, copy rows joining bodies, drop views/rows/snapshots, recreate 063/068 triggers and indexes.

- [ ] **Step 4: Run** the test file — expect PASS (all 9).

- [ ] **Step 5: Commit** `feat(publication): migration 104 stores each snapshot body once`.

### Task 2: Existing publication suites run on the new storage

**Files:**
- Modify: migration lists in `tests/publicationDomain.test.js`, `tests/mediathequeMaterialCommands.test.js`, `tests/mediathequeCatalogReader.test.js`, `tests/mediathequeArchive.test.js`, `tests/publicationAgentAccess.test.js`, `tests/publishStudySongs.test.js`, `tests/physicsTaskResources.test.js` (main fixture only; its 064 down/up cycle test stays without 104 because 064 re-applied after 104 would point an FK at a view).
- Modify (only if a suite fails for a reason the view cannot cover): `db/publicationRepo.js`.

- [ ] **Step 1:** Append `064`, `065` (where missing, in numeric order) and `104_publication_snapshot_store.sql` to each fixture.
- [ ] **Step 2: Run** those 7 files; record failures. Expected: none, or `stillUsed` (`publicationRepo.js:1191`) slow/incorrect → rewrite it to `SELECT 1 FROM publication_snapshots WHERE snapshot_json LIKE ?` (bodies of purged rows are not in the store).
- [ ] **Step 3:** Fix, re-run until green; then `npm test` (known reds: 2 local-data tests, `newsRelay` O-176).
- [ ] **Step 4: Commit** `test(publication): suites run over migration 104`.

### Task 3: Rehearsal on a copy of the production database

**Files:**
- Create: `scripts/ops/rehearse-publication-snapshot-dedup.js` (args: path to an `app.db` copy; never touches prod).

- [ ] **Step 1:** Get the latest Storage Box archive locally via the server (`ssh prod 'ssh box cat linguistpro/<latest>.tar.gz' | tar -xzO app.db > <scratch>/app.db`), check its sha256 against the backup log line.
- [ ] **Step 2:** Script: dump per-row digests (sha256 of `JSON.stringify(row)` for `SELECT *` of both tables) → run `runMigrations` up to 104 → same digests from the views → compare; print duration, peak `-wal` size, `PRAGMA integrity_check`, `PRAGMA foreign_key_check` (empty), `publication_snapshots` count/bytes, `VACUUM INTO` size.
- [ ] **Step 3: Run** it. Pass = digests equal, integrity `ok`, no FK rows, duration < 120 s, WAL < 2 GB, vacuumed size ≈ 1.6 GB. Record numbers in the spec.
- [ ] **Step 4: Commit** script + spec numbers.

### Task 4: Release, live check, VACUUM

- [ ] **Step 1:** Version bump 3.11.930 (lockstep), full `npm test`, single release commit.
- [ ] **Step 2:** Pre-push ritual; push; watch deploy; `/healthz` migrations ready; open a public work, the Mediatheque catalog and a published media work in the browser (Kapture), compare `snapshot_sha256` ETags with pre-release.
- [ ] **Step 3:** Owner-approved maintenance: `VACUUM` inside the container (`sqlite3 /app/data/app.db 'VACUUM'`, ~1.5 GB temp), then `df -h /` and `/healthz`. Next night's backup should be ≈ 1.2 GB archive.
- [ ] **Step 4:** Close O-177 in `docs/planning/OBSERVATIONS_LOG.md` with numbers; memory note.
