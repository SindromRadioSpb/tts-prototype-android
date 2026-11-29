'use strict';
// scripts/ops/backup-linguistpro-online.sh disk budget (2026-11-29: the nightly run filled the prod disk with a
// 4 GB snapshot in the container's /tmp, the app answered SQLITE_FULL and «В очередь» failed for everyone).
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'ops', 'backup-linguistpro-online.sh'), 'utf8');
const code = src.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');

test('the snapshot is not written into the container layer nor copied out of it', () => {
  assert.doesNotMatch(code, /CONTAINER_SNAPSHOT="\/tmp\//);
  assert.doesNotMatch(code, /docker cp /);
  assert.match(code, /CONTAINER_SNAPSHOT="\/app\/data\/\$SNAPSHOT_DIR_NAME\//);
  assert.match(code, /mv -- "\$VOLUME_SNAPSHOT" "\$SNAPSHOT"/);
  assert.match(code, /--exclude="\.\/\$SNAPSHOT_DIR_NAME"/, 'the snapshot dir never goes into the archive');
});
test('the archived copy is checked by streaming, not by extracting a second database', () => {
  assert.doesNotMatch(code, /RESTORE_DIR/);
  assert.match(code, /tar -xzOf "\$ARCHIVE_TMP"[^\n]*\| sha256sum/);
});
test('a run refuses before writing when the disk cannot hold it, and clears a killed run first', () => {
  const preflight = code.indexOf('NEED_BYTES=$(( DB_BYTES * 2 + MIN_FREE_MB'), firstWrite = code.indexOf('WORK_DIR="$(mktemp');
  assert.ok(preflight > 0 && firstWrite > preflight, 'free-space check precedes the first write');
  assert.match(code, /die "not enough free space/);
  const stale = code.indexOf('rm -f -- "$VOLUME_SRC/$SNAPSHOT_DIR_NAME"/app-*.db');
  assert.ok(stale > 0 && stale < preflight, 'stale snapshots are removed before the space is measured');
  // cleanup must not depend on `docker exec`, which cannot start on a full disk
  const cleanup = code.slice(code.indexOf('cleanup() {'), code.indexOf('trap cleanup'));
  assert.doesNotMatch(cleanup, /docker exec/);
  assert.match(cleanup, /rm -f -- "\$VOLUME_SNAPSHOT"/);
});
