[CmdletBinding()]
param(
    [ValidateSet("Build", "Clean", "Preview")]
    [string]$Action = "Build"
)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$compose = @("compose", "--env-file", (Join-Path $repo ".env"), "-p", "huntdev", "-f", (Join-Path $repo "infrastructure/compose.yaml"), "--profile", "demo")
function Invoke-Docker {
    param([string[]]$Arguments)
    $output = & docker @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Docker command failed; cleanup was stopped." }
    return $output
}
function Remove-OldHuntImages {
    param([bool]$Preview)
    $protectedTags = @("hunt-web:local", "hunt-business-api:local", "hunt-collector:local")
    $used = @{}
    $containers = @(Invoke-Docker -Arguments @("container", "ls", "-aq"))
    foreach ($container in $containers) {
        $info = (Invoke-Docker -Arguments @("container", "inspect", $container) | ConvertFrom-Json)[0]
        $used[$info.Image] = $true
    }
    $imageIds = @(Invoke-Docker -Arguments @("image", "ls", "-aq", "--no-trunc") | Sort-Object -Unique)
    $count = 0
    foreach ($id in $imageIds) {
        $info = (Invoke-Docker -Arguments @("image", "inspect", $id) | ConvertFrom-Json)[0]
        $tags = @($info.RepoTags | Where-Object { $_ -ne "<none>:<none>" -and $_ })
        $owned = $info.Config.Labels.'io.hunt.project' -eq "hunt" -or $info.Config.Labels.'com.docker.compose.project' -eq "huntdev"
        # Explicit historic Hunt tags from this checkout. Infrastructure tags require Hunt's command too.
        $legacyTags = @("hunt-business-api:m3", "hunt-sold-history-collector:m2")
        if ($tags.Count -gt 0 -and @($tags | Where-Object { $_ -notin $legacyTags }).Count -eq 0) { $owned = $true }
        $command = ($info.Config.Cmd -join " ")
        if ($tags.Count -gt 0 -and @($tags | Where-Object { $_ -notmatch '^infrastructure-(collector|worker|business-api):latest$' }).Count -eq 0 -and $command -match 'hunt_(business|collector)') { $owned = $true }
        if (-not $owned -or $used.ContainsKey($info.Id)) { continue }
        if (@($tags | Where-Object { $_ -in $protectedTags }).Count -gt 0) { continue }
        # Retain images with any tag outside this project's known namespaces.
        if (@($tags | Where-Object { $_ -notmatch '^(huntdev-|hunt-|infrastructure-(collector|worker|business-api):)' }).Count -gt 0) { continue }
        $label = if ($tags.Count) { $tags -join ", " } else { $info.Id.Substring(0, 19) }
        if ($Preview) { Write-Host "Would remove unused Hunt image: $label" }
        else {
            $targets = if ($tags.Count) { $tags } else { @($info.Id) }
            foreach ($target in $targets) {
                # No --force: Docker refuses if a container began using it after inspection.
                Invoke-Docker -Arguments @("image", "rm", $target) | Out-Host
            }
        }
        $count++
    }
    Write-Host "Hunt image cleanup candidates: $count. Containers, volumes and build cache retained."
}
if ($Action -eq "Build") {
    # Reuse the running collector's private token without printing it or writing .env.
    if (-not $env:HUNT_COLLECTOR_TOKEN) {
        $ids = @(Invoke-Docker -Arguments @("container", "ls", "-aq", "--filter", "label=com.docker.compose.project=huntdev", "--filter", "label=com.docker.compose.service=collector"))
        if ($ids.Count) {
            $collector = (Invoke-Docker -Arguments @("container", "inspect", $ids[0]) | ConvertFrom-Json)[0]
            $entry = $collector.Config.Env | Where-Object { $_ -like "HUNT_COLLECTOR_TOKEN=*" } | Select-Object -First 1
            if ($entry) { $env:HUNT_COLLECTOR_TOKEN = $entry.Substring("HUNT_COLLECTOR_TOKEN=".Length) }
        }
        if (-not $env:HUNT_COLLECTOR_TOKEN) {
            $bytes = [byte[]]::new(32)
            $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
            try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
            $env:HUNT_COLLECTOR_TOKEN = [Convert]::ToBase64String($bytes)
        }
    }
    if (-not $env:CRON_SECRET) {
        $bytes = [byte[]]::new(32)
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
        $env:CRON_SECRET = [Convert]::ToBase64String($bytes)
    }
    Invoke-Docker -Arguments ($compose + @("build", "migrate", "collector", "web")) | Out-Host
    Invoke-Docker -Arguments ($compose + @("up", "-d", "--no-build", "--wait", "--wait-timeout", "180")) | Out-Host
    Remove-OldHuntImages -Preview $false
} else {
    Remove-OldHuntImages -Preview ($Action -eq "Preview")
}
