# Data Protection System (DATA-PROTECT-01)

This document describes the backup, recovery, and integrity checking mechanisms for the Local Workspace SQLite database.

## Overview

The data protection system provides:

1. **Automatic Backups** - Before migrations and large imports
2. **WAL Mode** - Better crash recovery and concurrent access
3. **Integrity Checks** - Startup verification of database health
4. **CLI Tools** - Manual backup, restore, and integrity operations
5. **Bundle Export/Import** - User-facing transfer path for library, notes, audio files, and metadata

## Automatic Backups

### Production Volume Backup

Production uses `scripts/ops/backup-linguistpro-online.sh`. Unlike a hot tar of
the three live SQLite files, it uses SQLite's Online Backup API to create one
transactionally consistent `app.db` while the application remains running.

The resulting archive contains:
- the verified Online Backup snapshot as root `app.db`;
- `app.db.sha256` and `backup-manifest.txt`;
- all other volume content, minus whatever `LINGUISTPRO_BACKUP_EXCLUDE` names
  (default `backups` — the volume's own pre-migrate snapshots, which a daily
  archive would otherwise re-archive every night);
- no live root `app.db-wal` or `app.db-shm`.

What a daily run leaves out is never silent: the archive's own
`backup-manifest.txt` carries `archive_kind=daily|full` and `excluded=...`, and
the same pair is printed in the run's log line. A weekly `--full` run excludes
nothing, is named `app-data-full-<date>.tar.gz`, and retains independently
(`LINGUISTPRO_BACKUP_KEEP_FULL_DAYS`, default 28) — daily and full archives are
pruned by separate patterns so a weekly history cannot die with the daily one.

The script refuses publication unless the snapshot passes `PRAGMA
integrity_check`, the gzip stream is valid, exactly one root `app.db` exists,
root SQLite sidecars are absent, and the extracted snapshot checksum matches.
The temporary archive is atomically renamed only after these gates pass;
retention runs only after success.

Host-specific coordinates are not stored in git. They are supplied through a
root-owned configuration file (default `/etc/linguistpro-backup.env`):

```bash
LINGUISTPRO_VOLUME_NAME=<docker-volume-name>
LINGUISTPRO_BACKUP_DIR=<external-backup-directory>
LINGUISTPRO_BACKUP_KEEP_DAYS=14
LINGUISTPRO_BACKUP_EXCLUDE="backups"      # optional; volume-relative dirs kept out of a daily
LINGUISTPRO_BACKUP_KEEP_FULL_DAYS=28      # optional; retention for --full archives
```

Schedule in production (2026-09-11): daily at 03:00 UTC, weekly full on Sunday
at 04:30 UTC.

**Measured on 2026-09-11** (why the exclusion exists): the backup directory held
13 GB — 8 dailies of ~1.26 GB plus a `milestones/` subdirectory of 3.4 GB that
retention never touches (`-maxdepth 1`). The 2.6 GB volume is dominated by
`audio-cache` (747 MB, regenerable TTS output), the nested `backups/` directory
(598 MB, a single 2026-07-30 pre-WAL-truncate snapshot) and `benyehuda`
(386 MB). Excluding only the nested `backups/` brought a daily from 1.265 GB to
1.202 GB; excluding `audio-cache` as well would roughly halve it, at the price
of re-synthesising server-side TTS audio after a restore — that trade-off is the
owner's call and is NOT applied by default.

`library/` (texts of the account library «Моя библиотека», one SQLite file per person) is left out as well:
the books themselves stay on the person's computer, and the PC program or the site sends them again.
Reading places, orders and lessons live in `app.db` and are in every archive.

Before replacing the installed script, keep a rollback copy. The mandatory
installation proof is: `bash -n` → one real run → snapshot integrity → `gzip -t`
→ archive-entry/checksum verification → freshness, health, and disk checks.

### Pre-Migration Backups

Every time `npm run db:migrate` runs, a backup is automatically created:
- Location: `DATA_DIR/backups/app.<timestamp>.pre-migrate.db`
- Includes WAL/SHM files if present
- Old backups auto-cleaned (keeps last 10)

To skip backup (not recommended):
```bash
NO_BACKUP=1 npm run db:migrate
```

### Pre-Import Backups

When importing >10 texts via `/api/library/import` or large bundle import, a backup is created:
- Location: `DATA_DIR/backups/app.<timestamp>.pre-import*.db`
- Non-blocking: import continues even if backup fails

## WAL Mode

SQLite is configured with Write-Ahead Logging (WAL) mode, which provides:
- Better crash recovery (WAL survives crashes)
- Concurrent read access
- Faster writes

WAL creates additional files alongside the database:
- `DATA_DIR/app.db-wal` - Write-ahead log
- `DATA_DIR/app.db-shm` - Shared memory file

**Important:** These files are part of the database. Do not delete them while the server is running.

## CLI Commands

### Create Backup
```bash
npm run db:backup               # Create manual backup
npm run db:backup -- pre-deploy # Create labeled backup
```

### List Backups
```bash
npm run db:backup:list
```

### Cleanup Old Backups
```bash
npm run db:backup:cleanup       # Keep last 10
npm run db:backup:cleanup -- 5  # Keep last 5
```

### Restore from Backup
```bash
# List available backups first
npm run db:restore list

# Restore (requires --force)
npm run db:restore -- "data/backups/app.2026-01-18T12-00-00.pre-migrate.db" --force
```

**Note:** Restore automatically creates a pre-restore backup for safety.

### Check Integrity
```bash
npm run db:integrity
```

This checks:
1. SQLite integrity (PRAGMA integrity_check)
2. Core tables exist (v3_bootstrap, texts, sentences, text_progress)
3. Optional tables exist
4. Database statistics (text/sentence/note counts)

## Recovery Procedures

### Scenario 1: Migration Failed

1. Check the error message
2. List available backups:
   ```bash
   npm run db:backup:list
   ```
3. Restore the pre-migrate backup:
   ```bash
   npm run db:restore -- "data/backups/app.<timestamp>.pre-migrate.db" --force
   ```
4. Fix the migration issue and retry

### Scenario 2: Data Corruption Suspected

1. Stop the server
2. Run integrity check:
   ```bash
   npm run db:integrity
   ```
3. If issues found, restore from the most recent clean backup:
   ```bash
   npm run db:backup:list
   npm run db:restore -- "<backup-path>" --force
   ```

### Scenario 3: Accidental Data Loss (Bad Import)

1. Immediately create a backup of current state:
   ```bash
   npm run db:backup -- post-incident
   ```
2. List pre-import backups:
   ```bash
   npm run db:backup:list
   ```
3. Restore the pre-import backup:
   ```bash
   npm run db:restore -- "data/backups/app.<timestamp>.pre-import.db" --force
   ```

### Scenario 4: Complete Recovery (Fresh Start)

1. Stop the server
2. Remove the database:
   ```bash
   rm data/app.db data/app.db-wal data/app.db-shm
   ```
3. Run migrations to create fresh schema:
   ```bash
   npm run db:migrate
   ```
4. If you have a backup to restore:
   ```bash
   npm run db:restore -- "<backup-path>" --force
   ```

## File Locations

| File | Purpose |
|------|---------|
| `DATA_DIR/app.db` | Main database file |
| `DATA_DIR/app.db-wal` | WAL file (auto-created) |
| `DATA_DIR/app.db-shm` | Shared memory file (auto-created) |
| `DATA_DIR/audio-cache/*.mp3` | Local TTS audio payloads |
| `DATA_DIR/*.json` | Local settings, usage counters, quotas, and uploaded service keys |
| `DATA_DIR/backups/*.db` | Backup files |
| `DATA_DIR/backups/*.db-wal` | Backup WAL files |
| `DATA_DIR/backups/*.db-shm` | Backup SHM files |

## Best Practices

1. **Before Major Changes**
   ```bash
   npm run db:backup -- pre-<description>
   ```

2. **Regular Health Checks**
   ```bash
   npm run db:integrity
   ```

3. **Monitor Backup Directory**
   - Backups are auto-cleaned to 10 most recent
   - For critical data, copy backups to external storage

4. **Don't Delete WAL Files**
   - Let SQLite manage them
   - Server must be stopped for clean backup/restore

## Troubleshooting

### "Database is locked"
- Another process is using the database
- Stop the server and try again

### "WAL files missing after restore"
- This is normal if the backup didn't have WAL files
- SQLite will recreate them on next write

### "Integrity check failed"
- Database may be corrupted
- Restore from the most recent clean backup
- If no backup available, may need to start fresh

### "Backup failed: permission denied"
- Check write permissions on `data/backups/`
- On Windows, ensure no file locks

## Architecture Notes

- All backup operations are synchronous (fs.copyFileSync)
- Backup failures are non-blocking (logged but don't stop operations)
- WAL mode is enabled once in `initDb()` and persists
- Integrity checks run at startup but don't block the server
