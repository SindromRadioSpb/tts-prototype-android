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
  const preflight = code.indexOf('NEED_BYTES=$(( DB_BYTES * COPIES + MIN_FREE_MB'), firstWrite = code.indexOf('WORK_DIR="$(mktemp');
  assert.ok(preflight > 0 && firstWrite > preflight, 'free-space check precedes the first write');
  assert.match(code, /die "not enough free space/);
  const stale = code.indexOf('rm -f -- "$VOLUME_SRC/$SNAPSHOT_DIR_NAME"/app-*.db');
  assert.ok(stale > 0 && stale < preflight, 'stale snapshots are removed before the space is measured');
  // cleanup must not depend on `docker exec`, which cannot start on a full disk
  const cleanup = code.slice(code.indexOf('cleanup() {'), code.indexOf('trap cleanup'));
  assert.doesNotMatch(cleanup, /docker exec/);
  assert.match(cleanup, /rm -f -- "\$VOLUME_SNAPSHOT"/);
});

// 2026-11-29: the owner chose a Hetzner Storage Box. Its restricted shell has no redirects, so the upload is `dd of=`.
test('remote mode streams to the box, verifies what the box stored, and keeps nothing locally', () => {
  const remote = code.slice(code.indexOf('if [[ -n "$REMOTE" ]]; then\n  REMOTE_TMP='), code.indexOf('exit 0\nfi'));
  assert.ok(remote.length > 500, 'remote block exists');
  assert.match(remote, /\| rsh dd of="\$REMOTE_TMP" bs=1M status=none/);
  assert.doesNotMatch(remote, /rsh "cat >/, 'the box shell has no redirects');
  assert.doesNotMatch(remote, /-czf "\$ARCHIVE_TMP"/, 'no local archive in remote mode');
  assert.match(remote, /REMOTE_ARCHIVE_SHA="\$\(rsh sha256sum "\$REMOTE_TMP"/);
  assert.match(remote, /"\$REMOTE_ARCHIVE_SHA" == "\$LOCAL_ARCHIVE_SHA"/);
  assert.match(remote, /db\.sha256"\)" == "\$SNAPSHOT_SHA256"/);
  assert.ok(remote.indexOf('rsh mv "$REMOTE_TMP" "$REMOTE_FINAL"') > remote.indexOf('REMOTE_ARCHIVE_SHA=='.slice(0, 18)), 'final name only after verification');
  assert.match(code, /COPIES=2; \[\[ -n "\$REMOTE" \]\] && COPIES=1/, 'one database copy of room is enough in remote mode');
  assert.match(code, /\[\[ -n "\$REMOTE_TMP" \]\] && rsh rm -f "\$REMOTE_TMP"/, 'a failed run removes its partial upload');
});
