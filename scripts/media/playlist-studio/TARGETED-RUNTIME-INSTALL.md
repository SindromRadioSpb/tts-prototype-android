# Targeted ASR local runtime update — verified installed base

The release changes only Ready ASR UI plus four new Python modules:
ready.py, targeted_revision.py, targeted_ctc.py, targeted_desktop.py,
targeted_dialog.py. It does not change the ASR engine/model, source archives,
ordinary queue, Windows shortcut, credentials, or existing source-revision
registry. home-worker-repair.js is a separate explicit CLI in the reviewed
checkout, not part of the installed Playlists application. No update to the
scheduled normal media-worker executable is required for desktop first-ingress.

targeted-runtime-release.json pins exact tested new bytes, exact old installed
ready.py, and the seven existing dependency hashes. If a file is changed after
review, do not edit the expected hash merely to bypass the verifier. If Git
changes LF/CRLF on checkout, verify normalized committed blob equals the
reviewed working bytes and use the reviewed exact bytes. Do not install a
different or merged version with this manifest.

## Before update

1. Server integration CI green and deployed (feature flag initially off until
   reviewed). Verify the staged local commit and these file hashes. Existing
   app may remain running for Validate only.
2. Run read-only:

       powershell -NoProfile -File update-targeted-runtime.ps1 -Action Validate -BackupDirectory "$env:USERPROFILE\lp-targeted-runtime-backup-NEW"

   The actual installed baseline was validated: exact ready.py and dependencies
   match; actual installed ASR Python compiles release. While Playlists runs,
   output valid=true but ready_to_apply=false. This creates no backup.
3. Wait for active ASR/transfer/diagnostic work to finish, verify normal GPU
   worker idle. Close Playlists normally (two related Python processes), no
   forced termination. Verify scheduled task LinguistPro media worker is not
   Running. Temporarily pause only that idle task to eliminate a start race.
   Do not pause C14 news or other scheduled work. Re-run Validate: both
   ready_to_apply and valid must be true. If not, don't install.

## Apply

Use a new backup directory, identical approved release directory and actual
Windows user context (not an isolated sandbox's redirected LOCALAPPDATA):

       powershell -NoProfile -File update-targeted-runtime.ps1 -Action Apply -BackupDirectory "$env:USERPROFILE\lp-targeted-runtime-backup-NEW"

Script refuses a running application/worker or unpaused worker task; backs up
only the affected previous files, stores exact fingerprints, installs new
modules before switching ready.py, verifies each hash and compiles the target.
An ordinary failure restores only already-switched files from exact backup.
Unexpected concurrent bytes require app to remain closed and explicit recovery,
never arbitrary overwrite. Preserve the backup indefinitely until acceptance.
Do not run full install.ps1, pip, or model downloads.

Re-enable only the same scheduled task (restore original Ready state), start
Playlists via existing Desktop shortcut, verify ordinary readiness and existing
status, then open one selected source's Targeted Review dialog. With capability
off or absent, server transfer must be disabled while local review remains
available. On approved first-ingress production pilot, verify exact receipt
and owner review status; no automatic admission/publication. The UI exposes
editorial correction as distinct from native ASR replacement: original source
row, source word timings and row bounds remain unchanged; display text
proposal has no independent karaoke timing. On server approval it is row-only
unless a separately verified policy explicitly says otherwise.

## Rollback

Prefer forward fix if any new targeted registration or evidence has been
created. Old UI does not know those pending registrations; no ordinary transfer
may proceed until the owner resolves them. Verify no pending registrations or
new evidence across relevant playlists before explicit rollback. Close normally,
pause only idle media worker as above, then:

       powershell -NoProfile -File update-targeted-runtime.ps1 -Action Rollback -BackupDirectory "$env:USERPROFILE\lp-targeted-runtime-backup-NEW" -ConfirmNoTargetedRegistrations

Exact backup release binding and installed new fingerprints required.
Rollback removes only known newly installed Python files, restores ready.py,
and compiles the runtime. No archive, evidence, or user data deletion.
Re-enable the original task and restart via existing shortcut.
