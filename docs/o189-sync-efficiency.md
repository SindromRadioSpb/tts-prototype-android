# O-189: efficient, recoverable personal sync

## Observed production failure and release boundary

Production 3.11.1061 opens a requested personal lesson before a library restore. That is separate from full cloud restoration. In the live cloud browser the library inventory contained 645 text artifacts, while manual full sync returned `PROJECTION_HEAL_FAILED`. The separate local diagnostics captured `DB_TRANSACTION_ABORTED` during subsequent worker RPCs and a held OPFS lock in `closing-sqlite`. Storage quota was not exhausted. The first underlying failure was not captured; this is not proof of disk corruption or of a cloud-only bug.

This change targets avoidable work and failure propagation. It does not change the server schema, cloud consent, cloud request limit, metadata policy, or the text conflict/tombstone rules for normal complete sync. It never clears storage, forces a backend switch, or releases OPFS by force. Release acceptance must still retest the real owner browser and Muse.

## Changes and correctness

- Non-alias pages append up to 500 events in one atomic SQLite statement. The returned inserted IDs count actual additions, not duplicates. Aliases retain sequential pre-insert semantics. The server cursor must advance forward and its local write must succeed; projection failures leave it replayable.
- Library transfer runs before one-time vocabulary projection repair. If review transport fails but local storage works and the account is unchanged, only missing texts may be downloaded: no local replacements, uploads, deletions, catalog replay or shared state updates in that fallback. Each fallback read is authenticated and bound to the initiating account; only the one expected text bundle is imported and canon-wide reconciliation is disabled. Review failures remain visible.
- Poisoned worker recovery uses the standard cooperative close and reinitialization once per run. An unacknowledged recovery stays single-flight and does not permit another worker. The page-cache transaction quarantine is never disarmed by background recovery unless the worker itself recorded a storage failure. Optional technical logging retains the first typed error and phase without recording source material or SQL.
- The Room displays the phase and remaining text count, and can retry visible productive rate-limited passes after the advertised delay. Already committed versions are skipped; unsuccessful tails are reported, not counted as complete. No parallel request burst or rate-limit bypass.

## Repeatable checks

- `node --test tests/cloudSyncEfficiency.test.js tests/cloudArtifactBulkRetry.test.js tests/diagnosticJournal.test.js`
- `node scripts/premium/o189-sync-batch-smoke.cjs` on genuine Chromium OPFS, with disposable loopback test state. It compares 500 entries through the former per-row path and the batch path, exactly verifies IDs/cursor/no duplicates, and checks an invalid batch leaves no partial write. Do not treat the measured timing as a production benchmark.
- Existing cold open, personal catalog, video/timing, locale, worker ownership and page-cache checks are independent gates.
- Production after approved rollout: no deletion or consent change; verify a known personal lesson opens; compare actual cloud inventory keys and local keys after rate-limit windows; check journal and whether the first typed close error remains; retry from a standard signed-in fresh profile where available. Use aggregate counts only in the report.
