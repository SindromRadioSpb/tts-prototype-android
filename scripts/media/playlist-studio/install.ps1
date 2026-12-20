# Install the local Windows UI. The existing ASR launcher, queue task and You2Mate are untouched.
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
New-Item -Path $target -ItemType Directory -Force | Out-Null
$files = @('studio.py', 'archive.py', 'batch_asr.py', '..\..\..\mediaqueue\playlist_catalog.py', 'README.md')
foreach ($file in $files) {
    $source = Join-Path $PSScriptRoot $file
    $name = Split-Path -Leaf $source
    $dest = Join-Path $target $name
    Copy-Item -LiteralPath $source -Destination $dest
    if ((Get-FileHash -LiteralPath $dest).Hash -ne (Get-FileHash -LiteralPath $source).Hash) { throw "Copy failed for $name" }
}
Push-Location -LiteralPath $target
try {
    & $python -X utf8 -B -c "import studio, archive, playlist_catalog, batch_asr; assert batch_asr.tool.PARAMS['language']=='he'; assert batch_asr.windows.POLICY['core_seconds']==15"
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
