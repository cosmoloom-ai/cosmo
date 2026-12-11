# Authenticode-signs files with a code-signing certificate, when one is given.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File packaging\windows\sign.ps1 <file>...
#
# WINDOWS_CERTIFICATE: the base64 of a .pfx; WINDOWS_CERTIFICATE_PASSWORD: its
# password; WINDOWS_TIMESTAMP_URL (optional): an RFC 3161 timestamp server,
# DigiCert's by default. Without WINDOWS_CERTIFICATE nothing is signed and the
# script succeeds, so unsigned builds work the same way.
#
# A certificate file is the provider-neutral way. A cloud signing service
# (Azure Artifact Signing, SignPath, an HSM) replaces the signtool call below.
param([Parameter(Mandatory = $true, ValueFromRemainingArguments = $true)][string[]]$Files)
$ErrorActionPreference = "Stop"

if (-not $env:WINDOWS_CERTIFICATE) {
    Write-Host "sign: WINDOWS_CERTIFICATE not set, leaving $($Files -join ', ') unsigned"
    exit 0
}

# signtool comes with the Windows SDK (installed on GitHub's Windows runners).
$signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending | Select-Object -First 1
if (-not $signtool) { throw "sign: signtool.exe not found (install the Windows SDK)" }

$timestamp = if ($env:WINDOWS_TIMESTAMP_URL) { $env:WINDOWS_TIMESTAMP_URL } else { "http://timestamp.digicert.com" }
$pfx = Join-Path ([IO.Path]::GetTempPath()) "cosmo-signing-$PID.pfx"
[IO.File]::WriteAllBytes($pfx, [Convert]::FromBase64String($env:WINDOWS_CERTIFICATE))
try {
    foreach ($file in $Files) {
        & $signtool.FullName sign /fd sha256 /td sha256 /tr $timestamp /f $pfx /p $env:WINDOWS_CERTIFICATE_PASSWORD /d "Cosmo" $file
        if ($LASTEXITCODE) { throw "sign: signtool failed on $file" }
        $sig = Get-AuthenticodeSignature $file
        if ($sig.Status -ne "Valid") { throw "sign: $file signature is $($sig.Status): $($sig.StatusMessage)" }
    }
} finally {
    Remove-Item -Force $pfx -ErrorAction SilentlyContinue
}
