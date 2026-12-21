# Install the local Windows UI. The existing ASR launcher, queue task and You2Mate are untouched.
param([switch]$Offline)
$ErrorActionPreference = 'Stop'
$asrRoot = if ($env:LINGUIST_ASR_ROOT) { $env:LINGUIST_ASR_ROOT } else { 'F:\datasets_models\LinguistPro_ASR_Tool' }
$config = Get-Content -LiteralPath (Join-Path $asrRoot 'local_config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$python = Join-Path $config.venv 'Scripts\python.exe'
$pythonw = Join-Path $config.venv 'Scripts\pythonw.exe'
foreach ($file in @($python, $pythonw, $config.ffmpeg, (Join-Path $asrRoot 'asr_tool.py'), (Join-Path $asrRoot 'windowed_backend.py'))) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing $file" }
}
Get-Command 'yt-dlp.exe' -ErrorAction Stop | Out-Null
$target = Join-Path $env:LOCALAPPDATA 'LinguistPro\Playlists'
if (-not $Offline) { New-Item -Path $target -ItemType Directory -Force | Out-Null }
$wheel = Join-Path $target 'python_vlc-3.0.21203-py3-none-any.whl'
$vlcHash = '1613451a31b692ec276296ceeae0c0ba82bfc2d094dabf9aceb70f58944a6320'
if (-not (Test-Path -LiteralPath $wheel) -or (Get-FileHash -LiteralPath $wheel).Hash -ne $vlcHash) {
    if ($Offline) { throw 'Offline install requires the existing verified VLC wheel. No download was attempted.' }
    $download = Join-Path $target 'python-vlc.tmp'
    Invoke-WebRequest -UseBasicParsing -Uri 'https://files.pythonhosted.org/packages/5b/ee/7d76eb3b50ccb1397621f32ede0fb4d17aa55a9aa2251bc34e6b9929fdce/python_vlc-3.0.21203-py3-none-any.whl' -OutFile $download -TimeoutSec 30
    if ((Get-FileHash -LiteralPath $download).Hash -ne $vlcHash) { throw 'VLC binding checksum mismatch' }
    Move-Item -LiteralPath $download -Destination $wheel -Force
}
$files = @('studio.py', 'archive.py', 'batch_asr.py', 'asr_preflight.py', 'audio_only_preflight.py', 'legacy_preflight.py', 'source_revision.py', 'revision_runner.py', 'targeted_revision.py', 'targeted_ctc.py', 'targeted_desktop.py', 'targeted_dialog.py', 'home-worker-preflight.py', 'playlist_view.py', 'preview.py', 'mentor.py', 'ready.py', 'folders.py', '..\..\..\mediaqueue\playlist_catalog.py', 'README.md')
foreach ($file in $files) {
    $source = Join-Path $PSScriptRoot $file
    $name = Split-Path -Leaf $source
    $dest = Join-Path $target $name
    Copy-Item -LiteralPath $source -Destination $dest
    if ((Get-FileHash -LiteralPath $dest).Hash -ne (Get-FileHash -LiteralPath $source).Hash) { throw "Copy failed for $name" }
}
Push-Location -LiteralPath $target
try {
    & $python -X utf8 -B -c "import studio, archive, playlist_catalog, batch_asr, preview, ready, legacy_preflight; assert batch_asr.tool.PARAMS['language']=='he'; assert batch_asr.windows.POLICY['core_seconds']==15; player = preview.vlc_instance(); player.release()"
    if ($LASTEXITCODE) { throw 'ASR or UI import failed' }
} finally { Pop-Location }
$desktop = [Environment]::GetFolderPath('Desktop')
$shortcut = Join-Path $desktop 'LinguistPro Playlists.lnk'
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
$link.TargetPath = $pythonw
$link.Arguments = '-B -X utf8 "' + (Join-Path $target 'studio.py') + '"'
$link.WorkingDirectory = $target
$link.Description = 'LinguistPro Playlists | YouTube + Hebrew ASR'
$link.IconLocation = "$env:SystemRoot\System32\shell32.dll,116"
$link.Save()
Get-Item -LiteralPath $shortcut | Select-Object FullName, Length
