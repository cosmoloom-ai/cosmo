# Grok CLI hook for Cosmo: when a Grok session starts, tells the Cosmo
# terminal it runs in which session that is (so Cosmo can resume it).
# Cosmo wrote this file when you installed the integration; installing again
# replaces it and uninstalling deletes it.
# @cosmo-integration grok 2

param([string]$Report = "")

$payload = $null
try {
    $reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [System.Text.Encoding]::UTF8)
    $payload = $reader.ReadToEnd() | ConvertFrom-Json
} catch { }

if ($Report -ne "session") { exit 0 }
if ($env:COSMO_ENV -ne "1" -or [string]::IsNullOrEmpty($env:COSMO_PANE_ID)) { exit 0 }

# Only session starts (snake, Pascal or camel case event names).
$name = $null
if ($payload) {
    foreach ($key in @("hook_event_name", "hookEventName")) {
        if ($payload.$key -is [string]) { $name = $payload.$key; break }
    }
}
if ($name -and $name -notin @("session_start", "SessionStart", "sessionStart")) { exit 0 }

# Grok puts the session id in every hook's environment; the payload has it too.
$session = $env:GROK_SESSION_ID
if (-not $session -and $payload) {
    foreach ($key in @("session_id", "sessionId")) {
        if ($payload.$key -is [string] -and $payload.$key) { $session = $payload.$key; break }
    }
}
if (-not $session) { exit 0 }

$cosmo = if ($env:COSMO_BIN_PATH) { $env:COSMO_BIN_PATH } else { "cosmo" }
try {
    & $cosmo report-agent-session --source cosmo:grok --agent grok --session $session --seq ([DateTime]::UtcNow.Ticks) 2>$null | Out-Null
} catch { }
exit 0
