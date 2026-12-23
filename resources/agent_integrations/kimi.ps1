# Kimi Code hook for Cosmo: tells the Cosmo terminal this Kimi runs in whether
# it is working, waiting for you or done, and which session it is in.
# Cosmo wrote this file when you installed the integration; installing again
# replaces it and uninstalling deletes it.
# @cosmo-integration kimi 2

param([string]$Report = "")

# Outside a Cosmo terminal there is nobody to tell.
if ($env:COSMO_ENV -ne "1" -or [string]::IsNullOrEmpty($env:COSMO_PANE_ID)) { exit 0 }
if ($Report -notin @("session", "working", "blocked", "idle")) { exit 0 }

# The event arrives as JSON on stdin; read it as UTF-8 whatever the console code page.
$session = $null
try {
    $reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [System.Text.Encoding]::UTF8)
    $payload = $reader.ReadToEnd() | ConvertFrom-Json
    if ($payload.session_id -is [string] -and $payload.session_id) { $session = $payload.session_id }
} catch { }

# Report numbers must grow: 100-nanosecond ticks.
$seq = [DateTime]::UtcNow.Ticks
$cosmo = if ($env:COSMO_BIN_PATH) { $env:COSMO_BIN_PATH } else { "cosmo" }
try {
    if ($Report -eq "session") {
        if (-not $session) { exit 0 }
        & $cosmo report-agent-session --source cosmo:kimi --agent kimi --session $session --seq $seq 2>$null | Out-Null
    } else {
        $more = @()
        if ($session) { $more = @("--session", $session) }
        & $cosmo report-agent --source cosmo:kimi --agent kimi --state $Report --seq $seq @more 2>$null | Out-Null
    }
} catch { }
exit 0
