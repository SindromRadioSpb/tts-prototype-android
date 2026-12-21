# Upgrade only the five revision runtime Python files. Does not stop processes,
# change the ASR engine, touch archives or change the Windows shortcut.
[CmdletBinding()]
param(
    [ValidateSet('Install','Rollback')][string]$Action = 'Install',
    [Parameter(Mandatory)][string]$BackupDirectory,
    [string]$AsrRoot = $(if ($env:LINGUIST_ASR_ROOT) { $env:LINGUIST_ASR_ROOT } else { 'F:\datasets_models\LinguistPro_ASR_Tool' }),
    [switch]$ConfirmNoNewRevisionSelections
)
$ErrorActionPreference = 'Stop'
$target = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'LinguistPro\Playlists'))
$backup = [IO.Path]::GetFullPath($BackupDirectory)
$homeRoot = [IO.Path]::GetFullPath($env:USERPROFILE).TrimEnd('\') + '\'
if (-not $backup.StartsWith($homeRoot,[StringComparison]::OrdinalIgnoreCase) -or
    $backup.StartsWith($target + '\',[StringComparison]::OrdinalIgnoreCase) -or
    $target.StartsWith($backup + '\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Backup must be a separate directory under the current user profile.' }
function Assert-NormalPath([string]$Path) {
    $p = $Path
    while ($p) {
        if (Test-Path -LiteralPath $p) {
            $i = Get-Item -LiteralPath $p -Force
            if ($i.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Reparse path is not allowed: $p" }
        }
        $parent = Split-Path -Parent $p
        if ($parent -eq $p) { break }
        $p = $parent
    }
}
Assert-NormalPath $target
Assert-NormalPath $backup
if (-not (Test-Path -LiteralPath (Join-Path $target 'studio.py') -PathType Leaf)) { throw 'Existing installed Playlists not found.' }
# Any inability to establish process state is a blocker; no forced termination.
$running = @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {
    $_.Name -match '^pythonw?\.exe$' -and $_.CommandLine -and
    $_.CommandLine.IndexOf($target,[StringComparison]::OrdinalIgnoreCase) -ge 0
})
if ($running.Count) { throw 'Close Playlists completely before proceeding; no process was stopped.' }
$files = @('batch_asr.py','mentor.py','ready.py','revision_runner.py','source_revision.py')
$config = Get-Content -LiteralPath (Join-Path $AsrRoot 'local_config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$python = Join-Path $config.venv 'Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python -PathType Leaf)) { throw 'Existing ASR Python not found.' }
function Digest([string]$p) { return (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant() }
function Copy-Checked([string]$from,[string]$to,[string]$sha) {
    Assert-NormalPath $from; Assert-NormalPath $to
    if ((Digest $from) -ne $sha) { throw "Source hash changed: $from" }
    $tmp = "$to.revision-update-$([Guid]::NewGuid().ToString('N')).tmp"
    try {
        Copy-Item -LiteralPath $from -Destination $tmp
        if ((Digest $tmp) -ne $sha) { throw "Copy mismatch: $to" }
        Move-Item -LiteralPath $tmp -Destination $to -Force
        if ((Digest $to) -ne $sha) { throw "Installed hash mismatch: $to" }
    } finally {
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force }
    }
}
$manifestPath = Join-Path $backup 'runtime-install.json'
function Verify-Code([string]$directory) {
    $paths = @($files | ForEach-Object { Join-Path $directory $_ } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })
    & $python -X utf8 -B -c 'import pathlib,sys; [compile(pathlib.Path(p).read_bytes(),p,"exec") for p in sys.argv[1:]]' @paths
    if ($LASTEXITCODE) { throw 'Runtime compile check failed.' }
}
if ($Action -eq 'Install') {
    if (Test-Path -LiteralPath $backup) { throw 'Install requires a new backup directory.' }
    Verify-Code $PSScriptRoot
    $records = @()
    foreach ($name in $files) {
        $source = Join-Path $PSScriptRoot $name
        $dest = Join-Path $target $name
        Assert-NormalPath $source; Assert-NormalPath $dest
        if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Missing release file: $name" }
        $exists = Test-Path -LiteralPath $dest -PathType Leaf
        $records += [ordered]@{name=$name; old_sha256=$(if($exists){Digest $dest}else{$null}); new_sha256=(Digest $source)}
    }
    New-Item -ItemType Directory -Path $backup | Out-Null
    foreach ($r in $records) {
        if ($r.old_sha256) { Copy-Checked (Join-Path $target $r.name) (Join-Path $backup $r.name) $r.old_sha256 }
    }
    [ordered]@{schema=1; target=$target; records=$records} | ConvertTo-Json -Depth 5 |
        Set-Content -LiteralPath $manifestPath -Encoding utf8
    try {
        foreach ($r in $records) {
            Copy-Checked (Join-Path $PSScriptRoot $r.name) (Join-Path $target $r.name) $r.new_sha256
        }
        Verify-Code $target
    } catch {
        # Restore only the controlled files, without modifying application data.
        foreach ($r in $records) {
            $dest = Join-Path $target $r.name
            if ($r.old_sha256) { Copy-Checked (Join-Path $backup $r.name) $dest $r.old_sha256 }
            elseif ((Test-Path -LiteralPath $dest -PathType Leaf) -and (Digest $dest) -eq $r.new_sha256) {
                Remove-Item -LiteralPath $dest -Force
            }
        }
        throw
    }
    Write-Output "Installed exact revision runtime; verified rollback manifest: $manifestPath"
    return
}
# An older binary cannot honor selected revision registries. A maintainer must
# independently establish that none were created; otherwise rollback is unsafe.
if (-not $ConfirmNoNewRevisionSelections) { throw 'Rollback requires verified absence of new revision selections. Otherwise keep transfer disabled and use a forward fix.' }
Assert-NormalPath $manifestPath
$m = Get-Content -LiteralPath $manifestPath -Raw -Encoding utf8 | ConvertFrom-Json
if ($m.schema -ne 1 -or $m.target -ne $target -or
    (@($m.records.name | Sort-Object) -join '|') -ne (@($files | Sort-Object) -join '|')) { throw 'Backup manifest does not match the runtime scope.' }
foreach ($r in $m.records) {
    $dest = Join-Path $target $r.name
    Assert-NormalPath $dest
    if (-not (Test-Path -LiteralPath $dest -PathType Leaf) -or (Digest $dest) -ne $r.new_sha256) { throw "Installed file has changed since upgrade: $($r.name)" }
    if ($r.old_sha256) {
        $from = Join-Path $backup $r.name
        Assert-NormalPath $from
        if ((Digest $from) -ne $r.old_sha256) { throw "Backup hash mismatch: $($r.name)" }
    }
}
foreach ($r in $m.records) {
    $dest = Join-Path $target $r.name
    if ($r.old_sha256) { Copy-Checked (Join-Path $backup $r.name) $dest $r.old_sha256 }
    else { Remove-Item -LiteralPath $dest -Force }
}
Verify-Code $target
Write-Output "Restored original runtime files; application data was untouched."
