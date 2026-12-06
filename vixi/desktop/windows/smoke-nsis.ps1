# Install the Vixi NSIS installer silently, check what Windows sees, launch the app until its
# local gateway is ready, then uninstall. For a disposable CI runner, never a developer desktop:
# it installs per-user and kills every process that runs from the install directory.
param(
    [Parameter(Mandatory=$true)][string]$Installer,
    [Parameter(Mandatory=$true)][string]$Version,
    [Parameter(Mandatory=$true)][string]$Out,
    [int]$ReadySeconds = 600,
    # Install, identity and uninstall checks only (for a stand-in app that cannot boot a gateway).
    [switch]$SkipLaunch
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$evidence = [ordered]@{ installer = (Resolve-Path -LiteralPath $Installer).Path }
$uninstallKeys = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'

# Callers wrap this in @(): PowerShell unrolls a one-element result into the bare entry.
function Get-VixiEntry {
    @(Get-ItemProperty $uninstallKeys -ErrorAction SilentlyContinue |
        Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -match 'Vixi|Hermes|Nous' })
}

# StrictMode refuses a missing registry value; read optional ones as $null.
function Get-Value($Object, [string]$Name) {
    $property = $Object.PSObject.Properties[$Name]
    if ($property) { $property.Value }
}

function Assert-Branded([string]$Label, [string]$Value) {
    if ($Value -match 'Hermes|Nous') { throw "$Label names upstream: '$Value'" }
}

function Stop-Installed([string]$Root) {
    $prefix = $Root.TrimEnd('\') + '\'
    Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

if (Get-VixiEntry) { throw 'A Vixi or Hermes install already exists on this machine' }
# Outside $Out: the uploaded evidence is the logs and smoke.json, not the whole profile.
$home_ = Join-Path ([IO.Path]::GetTempPath()) 'vixi-smoke-home'
$installRoot = $null
$failed = $false
try {
    $setup = (Get-Item -LiteralPath $evidence.installer).VersionInfo
    $evidence.installerResource = [ordered]@{ ProductName = $setup.ProductName; FileDescription = $setup.FileDescription
        CompanyName = $setup.CompanyName; ProductVersion = $setup.ProductVersion; LegalCopyright = $setup.LegalCopyright }
    foreach ($field in $evidence.installerResource.GetEnumerator()) { Assert-Branded "Installer $($field.Key)" ([string]$field.Value) }
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $p = Start-Process -FilePath $evidence.installer -ArgumentList '/S' -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "Installer exited $($p.ExitCode)" }
    $evidence.installSeconds = [int]$sw.Elapsed.TotalSeconds

    $entries = @(Get-VixiEntry)
    if ($entries.Count -ne 1) { throw "Expected one uninstall entry, found $($entries.Count)" }
    $entry = $entries[0]
    # electron-builder's NSIS entry has no InstallLocation; the uninstaller sits in the install root.
    if ($entry.UninstallString -notmatch '^"([^"]+)"') { throw "Unexpected UninstallString: $($entry.UninstallString)" }
    $installRoot = Split-Path -Parent $Matches[1]
    $evidence.uninstallEntry = [ordered]@{ DisplayName = $entry.DisplayName; DisplayVersion = (Get-Value $entry 'DisplayVersion')
        Publisher = (Get-Value $entry 'Publisher'); InstallRoot = $installRoot; UninstallString = $entry.UninstallString
        URLInfoAbout = (Get-Value $entry 'URLInfoAbout'); HelpLink = (Get-Value $entry 'HelpLink') }
    # electron-builder's default uninstallDisplayName is "<productName> <version>".
    if ($entry.DisplayName -cne "Vixi $Version") { throw "DisplayName is '$($entry.DisplayName)'" }
    if ((Get-Value $entry 'DisplayVersion') -cne $Version) { throw "DisplayVersion is '$((Get-Value $entry 'DisplayVersion'))'" }
    foreach ($field in $evidence.uninstallEntry.GetEnumerator()) { Assert-Branded $field.Key ([string]$field.Value) }

    $exe = Join-Path $installRoot 'Vixi.exe'
    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw "No Vixi.exe in $installRoot" }
    $topLevelExes = @(Get-ChildItem -LiteralPath $installRoot -Filter *.exe | ForEach-Object Name)
    $evidence.topLevelExes = $topLevelExes
    foreach ($name in $topLevelExes) { Assert-Branded 'Executable' $name }
    $info = (Get-Item -LiteralPath $exe).VersionInfo
    $evidence.versionResource = [ordered]@{ ProductName = $info.ProductName; FileDescription = $info.FileDescription
        CompanyName = $info.CompanyName; ProductVersion = $info.ProductVersion; FileVersion = $info.FileVersion
        InternalName = $info.InternalName; OriginalFilename = $info.OriginalFilename; LegalCopyright = $info.LegalCopyright
        LegalTrademarks = $info.LegalTrademarks }
    foreach ($field in $evidence.versionResource.GetEnumerator()) { Assert-Branded $field.Key ([string]$field.Value) }
    if ($SkipLaunch) { return }
    if ($info.ProductName -cne 'Vixi') { throw "ProductName is '$($info.ProductName)'" }
    # A tagged build stamps the exe with the MSIX native quad (scripts/msix-shared.mjs nativeQuad, the
    # release build time), not its semver; the installer and uninstall entry carry the semver.
    if ([string]$info.ProductVersion -notmatch '^\d+\.\d+\.\d+\.\d+$') { throw "ProductVersion is '$($info.ProductVersion)'" }
    if ($setup.ProductVersion -cne $Version) { throw "Installer ProductVersion is '$($setup.ProductVersion)'" }

    # A fresh home: the log the app writes there is the evidence, and nothing touches the runner's.
    New-Item -ItemType Directory -Force -Path $home_ | Out-Null
    $env:HERMES_HOME = $home_
    $log = Join-Path $home_ 'logs\desktop.log'
    $sw.Restart()
    $app = Start-Process -FilePath $exe -PassThru
    $ready = $null
    while ($sw.Elapsed.TotalSeconds -lt $ReadySeconds) {
        if (Test-Path -LiteralPath $log) {
            $ready = Select-String -LiteralPath $log -Pattern '\[backend\] (Vixi|Hermes) gateway is ready' | Select-Object -First 1
            if ($ready) { break }
        }
        if ($app.HasExited) { throw "Vixi.exe exited $($app.ExitCode) before the gateway was ready" }
        Start-Sleep -Seconds 2
    }
    if (-not $ready) { throw "No gateway-ready line within $ReadySeconds s" }
    $evidence.readyLine = $ready.Line
    $evidence.readySeconds = [int]$sw.Elapsed.TotalSeconds
    if ($ready.Line -notmatch 'Vixi gateway is ready') { throw "Ready line is not branded: $($ready.Line)" }
} catch {
    $failed = $true
    $evidence.error = ($_ | Out-String)
    Write-Error $_ -ErrorAction Continue
} finally {
    if ($installRoot) { Stop-Installed $installRoot }
    Start-Sleep -Seconds 3
    if (Test-Path -LiteralPath (Join-Path $home_ 'logs')) {
        Copy-Item -Recurse -Force (Join-Path $home_ 'logs') (Join-Path $Out 'logs')
    }
    try {
        $entries = @(Get-VixiEntry)
        if ($entries.Count) {
            # The NSIS uninstaller copies itself to %TEMP% and returns at once; wait for the entry to go.
            $command = (Get-Value $entries[0] 'QuietUninstallString')
            if (-not $command) { $command = "$($entries[0].UninstallString) /S" }
            $evidence.uninstallCommand = $command
            Start-Process -FilePath cmd.exe -ArgumentList '/c', $command -Wait
            $deadline = (Get-Date).AddMinutes(5)
            while (@(Get-VixiEntry).Count -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 2 }
            if (@(Get-VixiEntry).Count) { throw 'Uninstall entry still present after 5 minutes' }
            if ($installRoot -and (Test-Path -LiteralPath (Join-Path $installRoot 'Vixi.exe'))) { throw 'Vixi.exe still present after uninstall' }
            $evidence.uninstalled = $true
        }
    } catch {
        $failed = $true
        $evidence.uninstallError = ($_ | Out-String)
        Write-Error $_ -ErrorAction Continue
    }
    $evidence | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $Out 'smoke.json') -Encoding utf8
    Get-Content -LiteralPath (Join-Path $Out 'smoke.json')
}
if ($failed) { exit 1 }
