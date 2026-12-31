#!/usr/bin/env bash
set -Eeuo pipefail

# Consistent production-volume backup for LinguistPro.
#
# The live SQLite database is copied with SQLite's Online Backup API. The
# resulting single-file snapshot replaces live app.db/app.db-wal/app.db-shm in
# the volume archive; every other volume file is preserved unchanged.
#
# Required configuration is read from /etc/linguistpro-backup.env by default:
#   LINGUISTPRO_VOLUME_NAME=<docker-volume-name>
# Optional:
#   LINGUISTPRO_BACKUP_DIR=/opt/backups/linguistpro
#   LINGUISTPRO_BACKUP_KEEP_DAYS=14
#   LINGUISTPRO_BACKUP_EXCLUDE="backups library"   # volume-relative dirs left OUT of a daily archive
#   LINGUISTPRO_BACKUP_KEEP_FULL_DAYS=28   # retention for --full archives
#   LINGUISTPRO_BACKUP_MIN_FREE_MB=2048    # room the live app must keep after the run
#   LINGUISTPRO_BACKUP_REMOTE=uNNN@uNNN.your-storagebox.de   # off-server target (Hetzner Storage Box)
#   LINGUISTPRO_BACKUP_REMOTE_PORT=23
#   LINGUISTPRO_BACKUP_REMOTE_KEY=/root/.ssh/storagebox_ed25519
#   LINGUISTPRO_BACKUP_REMOTE_DIR=linguistpro
#
# With LINGUISTPRO_BACKUP_REMOTE set (2026-11-29, owner chose a Storage Box) the
# archive is streamed straight to the box and never lands on the server: the
# server only needs room for the snapshot. Checksums of the archive and of the
# database inside it are computed while streaming and compared with what the box
# actually stored before the archive gets its final name; retention runs on the box.
#
# Disk budget (2026-11-29 incident: app.db reached 4.4 GB on a 38 GB disk, the old
# run snapshotted into the container's /tmp, copied it out with docker cp and
# extracted it once more for the checksum — ~3x the database at peak; it filled
# the disk at night, the trap could not even start `docker exec` to clean up, and
# the live app answered SQLITE_FULL until someone removed the leftovers by hand).
# Now: the snapshot is written inside the volume and moved (renamed) into the
# work dir, the archived copy is checked by streaming, stale snapshots of a
# killed run are removed first, and a run that would not leave
# LINGUISTPRO_BACKUP_MIN_FREE_MB free refuses before writing anything.
#
# `--full` archives the whole volume with nothing excluded, under the name
# app-data-full-<date>.tar.gz, so a weekly full run and the daily runs retain
# independently. Whatever a daily run leaves out is written into that archive's
# own manifest (excluded=...): a restore must never silently lack something.

PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
umask 077

CONFIG_FILE="${LINGUISTPRO_BACKUP_CONFIG:-/etc/linguistpro-backup.env}"
if [[ -r "$CONFIG_FILE" ]]; then
  # shellcheck disable=SC1090 -- production-only config, root-owned mode 0600.
  source "$CONFIG_FILE"
fi

: "${LINGUISTPRO_VOLUME_NAME:?LINGUISTPRO_VOLUME_NAME is required}"

VOLUME_NAME="$LINGUISTPRO_VOLUME_NAME"
VOLUME_SRC="${LINGUISTPRO_VOLUME_SRC:-/var/lib/docker/volumes/${VOLUME_NAME}/_data}"
DEST="${LINGUISTPRO_BACKUP_DIR:-/opt/backups/linguistpro}"
KEEP_DAYS="${LINGUISTPRO_BACKUP_KEEP_DAYS:-14}"
KEEP_FULL_DAYS="${LINGUISTPRO_BACKUP_KEEP_FULL_DAYS:-28}"
MIN_FREE_MB="${LINGUISTPRO_BACKUP_MIN_FREE_MB:-2048}"
REMOTE="${LINGUISTPRO_BACKUP_REMOTE:-}"
REMOTE_PORT="${LINGUISTPRO_BACKUP_REMOTE_PORT:-23}"
REMOTE_KEY="${LINGUISTPRO_BACKUP_REMOTE_KEY:-/root/.ssh/storagebox_ed25519}"
REMOTE_DIR="${LINGUISTPRO_BACKUP_REMOTE_DIR:-linguistpro}"
REMOTE_TMP=""
# Дневной архив не хранит того, что восстанавливать незачем: вложенный каталог backups/ —
# это снимки ВНУТРИ тома, и каждую ночь они переархивировались заново (замер 2026-09-11:
# 598 МБ в каждой из 8 копий). Полный прогон (--full) не исключает ничего.
# library/ — тексты «Моей библиотеки»: их копия — сами книги на компьютере человека, программа отправит их снова.
EXCLUDE_DEFAULT="backups library"
FULL_RUN=0
for arg in "$@"; do
  case "$arg" in
    --full) FULL_RUN=1 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done
if [[ "$FULL_RUN" -eq 1 ]]; then
  EXCLUDE_LIST=""
else
  EXCLUDE_LIST="${LINGUISTPRO_BACKUP_EXCLUDE-$EXCLUDE_DEFAULT}"
fi
DATE="$(date +%Y%m%d-%H%M%S)"
ARCHIVE_PREFIX="app-data"
[[ "$FULL_RUN" -eq 1 ]] && ARCHIVE_PREFIX="app-data-full"
ARCHIVE="$DEST/$ARCHIVE_PREFIX-$DATE.tar.gz"
ARCHIVE_TMP="$DEST/.$ARCHIVE_PREFIX-$DATE.tar.gz.tmp"
LOCK_FILE="$DEST/.backup.lock"
WORK_DIR=""
CONTAINER_ID=""
# The snapshot lives in the volume (same filesystem as $DEST on the prod host), so the
# host moves it without a copy and removes it without `docker exec`.
SNAPSHOT_DIR_NAME=".online-backup"
CONTAINER_SNAPSHOT="/app/data/$SNAPSHOT_DIR_NAME/app-$DATE.db"
VOLUME_SNAPSHOT="$VOLUME_SRC/$SNAPSHOT_DIR_NAME/app-$DATE.db"

die() {
  echo "$(date -Is) backup ERROR: $*" >&2
  exit 1
}

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  rm -f -- "$VOLUME_SNAPSHOT" "$VOLUME_SNAPSHOT-journal"
  [[ -n "$REMOTE_TMP" ]] && rsh rm -f "$REMOTE_TMP" >/dev/null 2>&1
  [[ -n "$WORK_DIR" ]] && rm -rf -- "$WORK_DIR"
  rm -f -- "$ARCHIVE_TMP"
  exit "$rc"
}
trap cleanup EXIT INT TERM

rsh() { ssh -p "$REMOTE_PORT" -i "$REMOTE_KEY" -o BatchMode=yes -o ConnectTimeout=30 -o ServerAliveInterval=30 "$REMOTE" "$@"; }

[[ "$KEEP_DAYS" =~ ^[0-9]+$ ]] || die "LINGUISTPRO_BACKUP_KEEP_DAYS must be a non-negative integer"
[[ "$KEEP_FULL_DAYS" =~ ^[0-9]+$ ]] || die "LINGUISTPRO_BACKUP_KEEP_FULL_DAYS must be a non-negative integer"
[[ "$MIN_FREE_MB" =~ ^[0-9]+$ ]] || die "LINGUISTPRO_BACKUP_MIN_FREE_MB must be a non-negative integer"
[[ -d "$VOLUME_SRC" ]] || die "volume source not found: $VOLUME_SRC"
mkdir -p -- "$DEST"

exec 9>"$LOCK_FILE"
flock -n 9 || die "another backup run holds $LOCK_FILE"

mapfile -t CONTAINERS < <(docker ps --filter "volume=$VOLUME_NAME" --format '{{.ID}}')
[[ ${#CONTAINERS[@]} -eq 1 ]] || die "expected exactly one running container for volume $VOLUME_NAME, found ${#CONTAINERS[@]}"
CONTAINER_ID="${CONTAINERS[0]}"

if [[ -n "$REMOTE" ]]; then
  [[ "$REMOTE_DIR" =~ ^[A-Za-z0-9._/-]+$ ]] || die "LINGUISTPRO_BACKUP_REMOTE_DIR has unsafe characters"
  rsh mkdir -p "$REMOTE_DIR" || die "remote $REMOTE is not reachable; nothing was written"
  # A killed run's partial upload.
  while read -r stale; do
    [[ "$stale" =~ ^\.app-data-[A-Za-z0-9-]+\.tar\.gz\.tmp$ ]] && rsh rm -f "$REMOTE_DIR/$stale"
  done < <(rsh ls -1a "$REMOTE_DIR" || true)
fi

# Leftovers of a run that was killed (we hold the lock, so none is in progress):
# the volume snapshot dir, and the container /tmp snapshots of the pre-2026-11-29 script.
rm -f -- "$VOLUME_SRC/$SNAPSHOT_DIR_NAME"/app-*.db "$VOLUME_SRC/$SNAPSHOT_DIR_NAME"/app-*.db-journal
rm -f -- "$DEST"/.app-data-*.tar.gz.tmp
rm -rf -- "$DEST"/.backup-work-*
docker exec "$CONTAINER_ID" sh -c 'rm -f /tmp/linguistpro-online-backup-*.db /tmp/linguistpro-online-backup-*.db-journal' >/dev/null 2>&1 || true

# Peak use: the snapshot (≈ app.db) plus the archive (at most ≈ app.db plus the rest
# of the volume, compressed). Refuse up front rather than fill the disk under the live app.
DB_BYTES="$(stat -c '%s' "$VOLUME_SRC/app.db")"
[[ -f "$VOLUME_SRC/app.db-wal" ]] && DB_BYTES=$(( DB_BYTES + $(stat -c '%s' "$VOLUME_SRC/app.db-wal") ))
# With a remote target the archive never lands here: one copy of the database is enough.
COPIES=2; [[ -n "$REMOTE" ]] && COPIES=1
NEED_BYTES=$(( DB_BYTES * COPIES + MIN_FREE_MB * 1024 * 1024 ))
for fs_path in "$VOLUME_SRC" "$DEST"; do
  AVAIL_BYTES="$(df -B1 --output=avail "$fs_path" | tail -1 | tr -d ' ')"
  [[ "$AVAIL_BYTES" -ge "$NEED_BYTES" ]] || die "not enough free space on $(df --output=target "$fs_path" | tail -1): need $(( NEED_BYTES / 1048576 )) MB (${COPIES} x app.db $(( DB_BYTES / 1048576 )) MB + ${MIN_FREE_MB} MB for the live app), have $(( AVAIL_BYTES / 1048576 )) MB; nothing was written"
done

WORK_DIR="$(mktemp -d "$DEST/.backup-work-$DATE.XXXXXX")"
SNAPSHOT="$WORK_DIR/app.db"

# sqlite3's .backup command uses the Online Backup API and produces a
# transactionally consistent single-file snapshot while the app remains live.
docker exec "$CONTAINER_ID" mkdir -p "/app/data/$SNAPSHOT_DIR_NAME"
docker exec "$CONTAINER_ID" sqlite3 -cmd '.timeout 30000' /app/data/app.db ".backup '$CONTAINER_SNAPSHOT'"

INTEGRITY="$(docker exec "$CONTAINER_ID" sqlite3 "$CONTAINER_SNAPSHOT" 'PRAGMA integrity_check;')"
[[ "$INTEGRITY" == "ok" ]] || die "snapshot integrity_check failed: $INTEGRITY"

# Same filesystem on the prod host → a rename, no second copy of the database.
mv -- "$VOLUME_SNAPSHOT" "$SNAPSHOT"

SNAPSHOT_SHA256="$(sha256sum "$SNAPSHOT" | awk '{print $1}')"
SNAPSHOT_BYTES="$(stat -c '%s' "$SNAPSHOT")"
printf '%s  app.db\n' "$SNAPSHOT_SHA256" > "$WORK_DIR/app.db.sha256"
printf '%s\n' \
  'format=linguistpro-volume-online-backup-v1' \
  "created_at=$(date -Is)" \
  'sqlite_method=online_backup_api' \
  'sqlite_integrity_check=ok' \
  "snapshot_bytes=$SNAPSHOT_BYTES" \
  "snapshot_sha256=$SNAPSHOT_SHA256" \
  "archive_kind=$([[ "$FULL_RUN" -eq 1 ]] && echo full || echo daily)" \
  "excluded=${EXCLUDE_LIST:-none}" \
  > "$WORK_DIR/backup-manifest.txt"

# Preserve the rest of the volume, but replace the three live SQLite files with
# the verified snapshot above. tar exit 1 means a non-DB volume file changed
# while being read; retain the current best-effort behavior, but reject >1.
TAR_EXCLUDES=(--exclude='./app.db' --exclude='./app.db-wal' --exclude='./app.db-shm' --exclude="./$SNAPSHOT_DIR_NAME")
for path in $EXCLUDE_LIST; do TAR_EXCLUDES+=("--exclude=./${path#./}"); done
ARCHIVE_LIST="$WORK_DIR/archive-list.txt"
KIND="$([[ "$FULL_RUN" -eq 1 ]] && echo full || echo daily)"

if [[ -n "$REMOTE" ]]; then
  REMOTE_TMP="$REMOTE_DIR/.$ARCHIVE_PREFIX-$DATE.tar.gz.tmp"
  REMOTE_FINAL="$REMOTE_DIR/$ARCHIVE_PREFIX-$DATE.tar.gz"
  # One pass: the gzip stream goes to the box while local readers hash it, list it
  # and hash the database inside it. Each reader writes a .done marker when finished.
  set +e
  tar --warning=no-file-changed -cz \
    -C "$WORK_DIR" app.db app.db.sha256 backup-manifest.txt \
    -C "$VOLUME_SRC" "${TAR_EXCLUDES[@]}" . \
  | tee >(sha256sum | awk '{print $1}' > "$WORK_DIR/archive.sha256"; touch "$WORK_DIR/a.done") \
        >(wc -c > "$WORK_DIR/archive.bytes"; touch "$WORK_DIR/b.done") \
        >(tar -tz > "$ARCHIVE_LIST"; touch "$WORK_DIR/l.done") \
        >(tar -xzO app.db | sha256sum | awk '{print $1}' > "$WORK_DIR/db.sha256"; touch "$WORK_DIR/d.done") \
  | rsh dd of="$REMOTE_TMP" bs=1M status=none
  RCS=("${PIPESTATUS[@]}")
  set -e
  [[ ${RCS[0]} -le 1 ]] || die "tar failed with exit ${RCS[0]}"
  [[ ${RCS[1]} -eq 0 && ${RCS[2]} -eq 0 ]] || die "upload to $REMOTE failed (tee ${RCS[1]}, ssh ${RCS[2]})"
  for _ in $(seq 1 600); do
    [[ -f "$WORK_DIR/a.done" && -f "$WORK_DIR/b.done" && -f "$WORK_DIR/l.done" && -f "$WORK_DIR/d.done" ]] && break
    sleep 1
  done
  [[ -f "$WORK_DIR/d.done" && -f "$WORK_DIR/l.done" ]] || die "local verification of the stream did not finish"
  mapfile -t ROOT_DB_ENTRIES < <(grep -E '^(\./)?app\.db$' "$ARCHIVE_LIST" || true)
  [[ ${#ROOT_DB_ENTRIES[@]} -eq 1 ]] || die "archive must contain exactly one root app.db"
  ! grep -Eq '^(\./)?app\.db-(wal|shm)$' "$ARCHIVE_LIST" || die "archive contains a live root SQLite sidecar"
  [[ "$(cat "$WORK_DIR/db.sha256")" == "$SNAPSHOT_SHA256" ]] || die "archived snapshot checksum mismatch"
  LOCAL_ARCHIVE_SHA="$(cat "$WORK_DIR/archive.sha256")"
  REMOTE_ARCHIVE_SHA="$(rsh sha256sum "$REMOTE_TMP" | awk '{print $1}')"
  [[ -n "$LOCAL_ARCHIVE_SHA" && "$REMOTE_ARCHIVE_SHA" == "$LOCAL_ARCHIVE_SHA" ]] || die "stored archive differs from what was sent (local $LOCAL_ARCHIVE_SHA, remote ${REMOTE_ARCHIVE_SHA:-none})"
  rsh mv "$REMOTE_TMP" "$REMOTE_FINAL"
  REMOTE_TMP=""
  # Retention on the box by the date in the name (the box has no find -mtime).
  CUT_DAILY="$(date -d "-$KEEP_DAYS days" +%Y%m%d)"; CUT_FULL="$(date -d "-$KEEP_FULL_DAYS days" +%Y%m%d)"
  while read -r name; do
    if [[ "$name" =~ ^app-data-([0-9]{8})-[0-9]{6}\.tar\.gz$ ]]; then
      [[ "${BASH_REMATCH[1]}" < "$CUT_DAILY" ]] && rsh rm -f "$REMOTE_DIR/$name"
    elif [[ "$name" =~ ^app-data-full-([0-9]{8})-[0-9]{6}\.tar\.gz$ ]]; then
      [[ "${BASH_REMATCH[1]}" < "$CUT_FULL" ]] && rsh rm -f "$REMOTE_DIR/$name"
    fi
  done < <(rsh ls -1 "$REMOTE_DIR" || true)
  echo "$(date -Is) backup OK: $REMOTE:$REMOTE_FINAL bytes=$(tr -d ' ' < "$WORK_DIR/archive.bytes") archive_sha256=$LOCAL_ARCHIVE_SHA sqlite_snapshot_bytes=$SNAPSHOT_BYTES sqlite_sha256=$SNAPSHOT_SHA256 method=online_backup_api kind=$KIND excluded=${EXCLUDE_LIST:-none} target=remote"
  exit 0
fi

set +e
tar --warning=no-file-changed -czf "$ARCHIVE_TMP" \
  -C "$WORK_DIR" app.db app.db.sha256 backup-manifest.txt \
  -C "$VOLUME_SRC" \
  "${TAR_EXCLUDES[@]}" \
  .
TAR_RC=$?
set -e
[[ $TAR_RC -le 1 ]] || die "tar failed with exit $TAR_RC"

gzip -t "$ARCHIVE_TMP"

tar -tzf "$ARCHIVE_TMP" > "$ARCHIVE_LIST"
mapfile -t ROOT_DB_ENTRIES < <(grep -E '^(\./)?app\.db$' "$ARCHIVE_LIST" || true)
[[ ${#ROOT_DB_ENTRIES[@]} -eq 1 ]] || die "archive must contain exactly one root app.db"
if grep -Eq '^(\./)?app\.db-(wal|shm)$' "$ARCHIVE_LIST"; then
  die "archive contains a live root SQLite sidecar"
fi

# Streamed, not extracted: a second full copy of the database on disk is what the budget above forbids.
EXTRACTED_SHA256="$(tar -xzOf "$ARCHIVE_TMP" "${ROOT_DB_ENTRIES[0]}" | sha256sum | awk '{print $1}')"
[[ "$EXTRACTED_SHA256" == "$SNAPSHOT_SHA256" ]] || die "archived snapshot checksum mismatch"

mv -- "$ARCHIVE_TMP" "$ARCHIVE"
# Дневные и полные архивы чистятся РАЗНЫМИ правилами: шаблон app-data-*.tar.gz накрыл бы и те
# и другие, и недельная история умирала бы вместе с дневной.
find "$DEST" -maxdepth 1 -type f -name 'app-data-[0-9]*.tar.gz' -mtime "+$KEEP_DAYS" -delete
find "$DEST" -maxdepth 1 -type f -name 'app-data-full-*.tar.gz' -mtime "+$KEEP_FULL_DAYS" -delete

ARCHIVE_BYTES="$(stat -c '%s' "$ARCHIVE")"
echo "$(date -Is) backup OK: $(basename "$ARCHIVE") bytes=$ARCHIVE_BYTES sqlite_snapshot_bytes=$SNAPSHOT_BYTES sqlite_sha256=$SNAPSHOT_SHA256 method=online_backup_api kind=$([[ "$FULL_RUN" -eq 1 ]] && echo full || echo daily) excluded=${EXCLUDE_LIST:-none}"
