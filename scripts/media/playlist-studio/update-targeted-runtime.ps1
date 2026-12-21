# Transactional targeted evidence UI update. Does not install packages, alter the
# shortcut, stop processes, change tasks, or write any source/library data.
[CmdletBinding()]
param(
    [ValidateSet('Validate','Apply','Rollback')][string]$Action = 'Validate',
    [Parameter(Mandatory)][string]$BackupDirectory,
    [string]$AsrRoot = 'F:\datasets_models\LinguistPro_ASR_Tool',
    [switch]$ConfirmNoTargetedRegistrations
)
$ErrorActionPreference='Stop'
$target=[IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'LinguistPro\Playlists'))
$homeRoot=[IO.Path]::GetFullPath($env:USERPROFILE).TrimEnd('\')+'\'
$backup=[IO.Path]::GetFullPath($BackupDirectory)
if (-not $backup.StartsWith($homeRoot,[StringComparison]::OrdinalIgnoreCase) -or
    $backup.StartsWith($target+'\',[StringComparison]::OrdinalIgnoreCase) -or
    $target.StartsWith($backup+'\',[StringComparison]::OrdinalIgnoreCase) -or
    $backup -eq $target) { throw 'Backup must be a separate directory under the current user profile.' }
function Normal([string]$p) {
    while ($p) {
        if (Test-Path -LiteralPath $p) {
            $i=Get-Item -LiteralPath $p -Force
            if ($i.Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'Reparse path is not allowed.'}
        }
        $parent=Split-Path -Parent $p
        if ($parent -eq $p) {break}
        $p=$parent
    }
}
Normal $target;Normal $backup
function Digest([string]$p) { (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant() }
function ExistingSha([string]$p) {
    Normal $p
    if (Test-Path -LiteralPath $p -PathType Leaf) {return (Digest $p)}
    if (Test-Path -LiteralPath $p) {throw 'Expected a file, not directory.'}
    return $null
}
$files=@('ready.py','targeted_revision.py','targeted_ctc.py','targeted_desktop.py','targeted_dialog.py')
$manifestFile=Join-Path $PSScriptRoot 'targeted-runtime-release.json'
Normal $manifestFile
$release=Get-Content -LiteralPath $manifestFile -Raw -Encoding UTF8 | ConvertFrom-Json
if ($release.schema -ne 1 -or (@($release.records.name | Sort-Object) -join '|') -ne (@($files | Sort-Object) -join '|')) {throw 'Wrong release scope.'}
foreach ($r in $release.records) {
    if ($r.new_sha256 -notmatch '^[a-f0-9]{64}$' -or ($r.old_sha256 -and $r.old_sha256 -notmatch '^[a-f0-9]{64}$')) {throw 'Wrong release fingerprint.'}
    if ((ExistingSha (Join-Path $PSScriptRoot $r.name)) -ne $r.new_sha256) {throw "Release file changed: $($r.name)"}
}
if (-not (Test-Path -LiteralPath (Join-Path $target 'studio.py') -PathType Leaf)) {throw 'Existing Playlists installation not found.'}
$config=Get-Content -LiteralPath (Join-Path $AsrRoot 'local_config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$python=Join-Path $config.venv 'Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {throw 'Existing ASR Python not found.'}
function VerifyCode([string]$dir) {
    $paths=@($files | ForEach-Object { Join-Path $dir $_ } | Where-Object {Test-Path -LiteralPath $_ -PathType Leaf})
    & $python -B -X utf8 -c 'import pathlib,sys; [compile(pathlib.Path(p).read_bytes(),p,''exec'') for p in sys.argv[1:]]' @paths
    if ($LASTEXITCODE) {throw 'Runtime compile check failed.'}
}
function IdleState {
    $list=@(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {
        $_.Name -match '^(pythonw?|node)\.exe$' -and $_.CommandLine -and
        ($_.CommandLine.IndexOf($target,[StringComparison]::OrdinalIgnoreCase) -ge 0 -or
         $_.CommandLine -match 'home-worker(?:-repair|-preflight)?\.(?:js|py)|targeted_(?:revision|ctc)\.py')
    })
    $task=Get-ScheduledTask -TaskName 'LinguistPro media worker' -ErrorAction Stop
    # The scheduled worker could otherwise begin mid-transaction. Maintainer may
    # disable it after verifying it is idle; this script never changes tasks.
    return [ordered]@{processes=@($list | ForEach-Object {[int]$_.ProcessId});task_state=[string]$task.State;safe=($list.Count -eq 0 -and $task.State -eq 'Disabled')}
}
function RequireIdle {
    $idle=IdleState
    if (-not $idle.safe) {throw 'Close Playlists normally, wait for workers to finish, then temporarily pause only the idle media worker task. No process was stopped.'}
}
function CopyChecked([string]$src,[string]$dst,[string]$sha) {
    Normal $src;Normal $dst
    if ((Digest $src) -ne $sha) {throw 'Source fingerprint changed.'}
    $tmp="$dst.targeted-update-$([Guid]::NewGuid().ToString('N')).tmp"
    try {
        Copy-Item -LiteralPath $src -Destination $tmp
        if ((Digest $tmp) -ne $sha) {throw 'Copy fingerprint mismatch.'}
        Move-Item -LiteralPath $tmp -Destination $dst -Force
        if ((Digest $dst) -ne $sha) {throw 'Installed fingerprint mismatch.'}
    } finally {
        if (Test-Path -LiteralPath $tmp -PathType Leaf) {Remove-Item -LiteralPath $tmp -Force}
    }
}
function ExactOld {
    foreach ($r in $release.records) {
        if ((ExistingSha (Join-Path $target $r.name)) -ne $r.old_sha256) {throw "Installed base differs: $($r.name). Do not overwrite."}
    }
    # New code depends on exact prior native runner/GUI APIs.
    foreach ($r in $release.dependencies) {
        if ($r.name -notin @('source_revision.py','revision_runner.py','batch_asr.py','mentor.py','asr_preflight.py','audio_only_preflight.py','folders.py') -or
            (ExistingSha (Join-Path $target $r.name)) -ne $r.sha256) {throw "Installed dependency differs: $($r.name)"}
    }
}
$backupManifest=Join-Path $backup 'targeted-runtime-backup.json'
if ($Action -eq 'Validate') {
    ExactOld;VerifyCode $PSScriptRoot
    $state=IdleState
    [ordered]@{valid=$true;ready_to_apply=$state.safe;target=$target;backup=$backup;state=$state;records=$release.records} | ConvertTo-Json -Depth 6
    return
}
RequireIdle
if ($Action -eq 'Apply') {
    ExactOld;VerifyCode $PSScriptRoot
    if (Test-Path -LiteralPath $backup) {throw 'Apply requires a new backup directory.'}
    New-Item -ItemType Directory -Path $backup | Out-Null
    foreach ($r in $release.records) {
        if ($r.old_sha256) {CopyChecked (Join-Path $target $r.name) (Join-Path $backup $r.name) $r.old_sha256}
    }
    [ordered]@{schema=1;target=$target;release_sha256=(Digest $manifestFile);records=$release.records} |
        ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $backupManifest -Encoding utf8
    $changed=@()
    try {
        RequireIdle
        ExactOld
        # Load dependencies first, change the entry-point ready.py last.
        foreach ($r in ($release.records | Sort-Object @{Expression={if($_.name -eq 'ready.py'){1}else{0}}})) {
            RequireIdle
            $dst=Join-Path $target $r.name
            if ((ExistingSha $dst) -ne $r.old_sha256) {throw 'Concurrent source change.'}
            $changed+=@($r)
            CopyChecked (Join-Path $PSScriptRoot $r.name) $dst $r.new_sha256
        }
        VerifyCode $target
    } catch {
        $original=$_
        foreach ($r in $changed) {
            $dst=Join-Path $target $r.name
            $actual=ExistingSha $dst
            if ($actual -eq $r.old_sha256) {continue}
            if ($actual -ne $r.new_sha256) {throw "Concurrent content at $($r.name); keep Playlists closed; manual recovery from exact backup required."}
            if ($r.old_sha256) {CopyChecked (Join-Path $backup $r.name) $dst $r.old_sha256}
            else {Remove-Item -LiteralPath $dst -Force}
        }
        throw $original
    }
    [ordered]@{installed=$true;backup=$backupManifest;records=$release.records} | ConvertTo-Json -Depth 5
    return
}
if (-not $ConfirmNoTargetedRegistrations) {throw 'Rollback requires verified absence of pending targeted registrations/evidence in all relevant playlists; otherwise forward fix.'}
Normal $backupManifest
$m=Get-Content -LiteralPath $backupManifest -Raw -Encoding UTF8 | ConvertFrom-Json
if ($m.schema -ne 1 -or $m.target -ne $target -or $m.release_sha256 -ne (Digest $manifestFile) -or
    (@($m.records.name | Sort-Object) -join '|') -ne (@($files | Sort-Object) -join '|')) {throw 'Backup is not this release.'}
foreach ($r in $m.records) {
    $expected=$release.records | Where-Object name -eq $r.name
    if ($r.new_sha256 -ne $expected.new_sha256 -or $r.old_sha256 -ne $expected.old_sha256 -or
        (ExistingSha (Join-Path $target $r.name)) -ne $r.new_sha256) {throw 'Rollback fingerprint mismatch.'}
    if ($r.old_sha256 -and (Digest (Join-Path $backup $r.name)) -ne $r.old_sha256) {throw 'Backup fingerprint mismatch.'}
}
RequireIdle
foreach ($r in ($m.records | Sort-Object @{Expression={if($_.name -eq 'ready.py'){0}else{1}}})) {
    RequireIdle
    $dst=Join-Path $target $r.name
    if ((ExistingSha $dst) -ne $r.new_sha256) {throw 'Concurrent content; stop and recover manually.'}
    if ($r.old_sha256) {CopyChecked (Join-Path $backup $r.name) $dst $r.old_sha256}
    else {Remove-Item -LiteralPath $dst -Force}
}
VerifyCode $target
[ordered]@{rolled_back=$true;backup=$backupManifest} | ConvertTo-Json
