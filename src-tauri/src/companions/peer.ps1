$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$r = [Console]::In.ReadToEnd() | ConvertFrom-Json
if ($r.platform -ne 'windows') { throw 'platform' }
$base = "$env:LOCALAPPDATA\PanePals"
$app = "$env:LOCALAPPDATA\Programs\PanePals\PanePals.exe"
function Test-PlainPath($path) {
    while ($path -and $path -ne $env:USERPROFILE) {
        if ((Test-Path -LiteralPath $path) -and ((Get-Item -Force -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'linked path' }
        $path = Split-Path $path
    }
}
function Read-Digest($path) {
    if ([IO.File]::Exists($path)) {
        return (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
    }
}
Test-PlainPath $app
Test-PlainPath $base
$running = @(Get-Process -Name PanePals -ErrorAction SilentlyContinue)
if (!$r.stage) {
    $hashes = @{}
    foreach ($dir in $r.directories) {
        $directory = Join-Path $base $dir
        Test-PlainPath $directory
        if (![IO.Directory]::Exists($directory)) { continue }
        foreach ($p in [IO.Directory]::EnumerateFiles($directory)) {
            if ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) { throw 'linked file' }
            $file = [IO.Path]::GetFileName($p)
            if ($file -match '^(pet\.json|spritesheet\.webp|[a-z0-9-]+\.png)$') {
                $hashes["$dir/$file"] = Read-Digest $p
            }
        }
    }
    $disk = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($base))
    @{files=$hashes; installed=[string](Read-Digest $app); running=($running.Count -gt 0); free=$disk.AvailableFreeSpace} | ConvertTo-Json -Compress
    exit
}
if ($r.stage -notmatch '^AppData/Local/Temp/ssot-pp-[a-f0-9]{32}$') { throw 'stage' }
$stage = Join-Path $env:USERPROFILE $r.stage
Test-PlainPath $stage
if ($r.mode -eq 'prepare') {
    New-Item -ItemType Directory -Path $stage | Out-Null
} elseif ($r.mode -eq 'clean') {
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
} else {
    $zip = Join-Path $stage 'changes.zip'
    if (($running.Count -gt 0) -ne $r.running) { throw 'changed process' }
    if ((Read-Digest $zip) -ne $r.archive -or [string](Read-Digest $app) -ne $r.installed) { throw 'changed' }
    if ($r.program) {
        $source = Join-Path $stage $r.program
        if ((Read-Digest $source) -ne $r.digest) { throw 'program' }
    }
    $manifest = Join-Path $stage 'manifest.json'
    if ((Read-Digest $manifest) -ne $r.manifest) { throw 'manifest' }
    $delta = Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json
    $names = @($delta.psobject.Properties | ForEach-Object { $_.Name })
    if ($names.Count) { Expand-Archive -LiteralPath $zip -DestinationPath "$stage\files" }
    foreach ($name in $names) {
        $dst = Join-Path $base $name
        Test-PlainPath $dst
        if ((Read-Digest $dst) -ne $delta.$name) { throw 'changed file' }
    }
    $job = 'PanePalsUpdate-' + [guid]::NewGuid().ToString('N')
    if ($running.Count) {
        $sessions = @(Get-Process explorer | Where-Object SessionId -gt 0 | Select-Object -ExpandProperty SessionId -Unique)
        if ($sessions.Count -ne 1 -or $running.Count -ne 1 -or $running[0].Path -ne $app -or $running[0].SessionId -ne $sessions[0]) { throw 'session' }
        $who = [Security.Principal.WindowsIdentity]::GetCurrent().Name
        $principal = New-ScheduledTaskPrincipal -UserId $who -LogonType Interactive -RunLevel Limited
        $action = New-ScheduledTaskAction -Execute $app -WorkingDirectory (Split-Path $app)
        $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
        Register-ScheduledTask -TaskName $job -Principal $principal -Action $action -Settings $settings | Out-Null
    }
    try {
        foreach ($p in $running) { Stop-Process -Id $p.Id -Force; $p.WaitForExit() }
        if ($source) {
            New-Item -ItemType Directory -Force -Path (Split-Path $app) | Out-Null
            Move-Item -LiteralPath $source -Destination $app -Force
        }
        foreach ($name in $names) {
            $dst = Join-Path $base $name
            New-Item -ItemType Directory -Force -Path (Split-Path $dst) | Out-Null
            Move-Item -LiteralPath (Join-Path "$stage\files" $name) -Destination $dst -Force
        }
    } finally {
        if ($running.Count) {
            try { Start-ScheduledTask -TaskName $job; Start-Sleep 4 }
            finally { Unregister-ScheduledTask -TaskName $job -Confirm:$false }
        }
    }
}
Write-Output '{}'
