# Playlists local upgrade and rollback

This is an app-only Windows upgrade. Run it under the same normal user as
Playlists, only from the separately reviewed, clean follow-up checkout after
matching CI is green, and only after the owner confirms Playlists has finished
its local batch/transfer and is closed. Confirm no Playlists review, preview or
ASR process is still using its files/model. Do not stop an active job.
The scheduled Mediatheque worker, Astra checkout, credentials, ASR runtime,
source audio, archives, and checkpoints are not changed by this procedure.

## Safe backup followed by offline upgrade

Open normal PowerShell. Set `$release` to the clean reviewed checkout and
`$expectedHead` to the exact approved 40-character commit. Verify both values
before running. The program whitelist below must match the installer manifest.
No tokens or connection configuration are read or backed up.

```powershell
$ErrorActionPreference = 'Stop'
$release = 'C:\path\to\separate-reviewed-Playlists-checkout'
$expectedHead = '<approved full commit SHA>'
$actualHead = (git -C $release rev-parse HEAD).Trim()
if ($LASTEXITCODE -or $actualHead -ne $expectedHead) { throw 'Wrong release checkout' }
$changes = @(git -C $release status --porcelain)
if ($LASTEXITCODE -or $changes.Count) { throw 'Release checkout is not clean' }

$target = Join-Path $env:LOCALAPPDATA 'LinguistPro\Playlists'
$shortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'LinguistPro Playlists.lnk'
$backup = Join-Path $env:LOCALAPPDATA ('LinguistPro\Playlists-rollback-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
if (Test-Path -LiteralPath $backup) { throw 'Backup destination already exists' }
$files = @('studio.py','archive.py','batch_asr.py','asr_preflight.py','audio_only_preflight.py',
  'legacy_preflight.py','home-worker-preflight.py','playlist_view.py','preview.py',
  'mentor.py','ready.py','folders.py','playlist_catalog.py','README.md')
$records = @()
New-Item -Path $backup -ItemType Directory | Out-Null
foreach ($name in ($files + 'LinguistPro Playlists.lnk')) {
    $original = if ($name -like '*.lnk') { $shortcut } else { Join-Path $target $name }
    if (-not (Test-Path -LiteralPath $original -PathType Leaf)) {
        $records += [pscustomobject]@{name=$name; sha256=$null}
        continue
    }
    $copy = Join-Path $backup $name
    Copy-Item -LiteralPath $original -Destination $copy
    $sha = (Get-FileHash -LiteralPath $original).Hash
    if ((Get-FileHash -LiteralPath $copy).Hash -ne $sha) { throw 'Backup hash mismatch' }
    $records += [pscustomobject]@{name=$name; sha256=$sha}
}
$records | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $backup 'program-manifest.json') -Encoding UTF8
Write-Output "Verified application backup: $backup"

& (Join-Path $release 'scripts\media\playlist-studio\install.ps1') -Offline
```

`-Offline` fails without downloading if the existing pinned VLC wheel is
absent or changed; it does not install a package. It copies and checks the listed
application files, verifies imports with the already configured local Python and
checks the existing VLC runtime, then recreates the existing desktop shortcut.
It does not launch Playlists, submit any review, run ASR, or touch Task Scheduler.
After successful upgrade, open Playlists only for a visual check: the Ready list
should show bound legacy ZIPs and an unmatched count, with no selection for
transfer. Do not start a real caption/GPU canary without separate authorization.

## Rollback

If install or import fails, keep Playlists closed. Use the backup path printed
above in the same session, or restore `$backup`, `$target`, `$shortcut`, and
the exact `$files` array above in a fresh session. All backups are verified
before the first restore. A file introduced solely by the upgrade is moved to a
quarantine **within the named backup**, not deleted. Existing archives, app
connection files, caches, and the worker are not part of rollback.

```powershell
$ErrorActionPreference = 'Stop'
$records = @(Get-Content -LiteralPath (Join-Path $backup 'program-manifest.json') -Raw | ConvertFrom-Json)
$allow = $files + 'LinguistPro Playlists.lnk'
if ($records.Count -ne $allow.Count -or @($records.name | Sort-Object -Unique).Count -ne $allow.Count) { throw 'Invalid backup manifest' }
foreach ($r in $records) {
    if ($r.name -notin $allow) { throw 'Invalid backup filename' }
    if ($r.sha256 -and (Get-FileHash -LiteralPath (Join-Path $backup $r.name)).Hash -ne $r.sha256) {
        throw 'Backup hash mismatch'
    }
}
$quarantine = Join-Path $backup ('replacement-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
New-Item -Path $quarantine -ItemType Directory | Out-Null
foreach ($r in $records) {
    $destination = if ($r.name -like '*.lnk') { $shortcut } else { Join-Path $target $r.name }
    if (Test-Path -LiteralPath $destination -PathType Leaf) {
        Move-Item -LiteralPath $destination -Destination (Join-Path $quarantine $r.name)
    }
    if ($r.sha256) {
        Copy-Item -LiteralPath (Join-Path $backup $r.name) -Destination $destination
        if ((Get-FileHash -LiteralPath $destination).Hash -ne $r.sha256) { throw 'Restored hash mismatch' }
    }
}
```
