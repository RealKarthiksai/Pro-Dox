<#
.SYNOPSIS
  Start the Pro-Dox API (with demo data) and the reader on the first free ports, and print the demo tokens.
  Press Ctrl+C to stop; the API is stopped on exit.
#>
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$ServerDir = Join-Path $Root 'server'
$WebDir = Join-Path $Root 'web'

function Get-FreePort([int]$Low, [int]$High) {
    for ($p = $Low; $p -le $High; $p++) {
        # `localhost` tries IPv6 and IPv4: a dev server bound to only one of them still counts as busy.
        $client = New-Object System.Net.Sockets.TcpClient
        try {
            $client.Connect('localhost', $p)
            continue
        }
        catch {
            # nothing is listening
        }
        finally {
            $client.Close()
        }
        $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $p)
        try {
            $listener.Start()
            return $p
        }
        catch {
            continue
        }
        finally {
            $listener.Stop()
        }
    }
    throw "No free port in $Low-$High"
}

function Wait-Health([string]$Url, $Process, [string]$ErrLog) {
    for ($i = 0; $i -lt 120; $i++) {
        if ($Process.HasExited) { throw "The API exited during start-up; see $ErrLog" }
        try {
            $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
            if ($r.StatusCode -eq 200) { return }
        }
        catch {
            Start-Sleep -Milliseconds 500
        }
    }
    throw "The API did not become healthy within 60 seconds; see $ErrLog"
}

function Read-DemoTokens([string]$LogFile) {
    # `prodox serve --demo` prints one indented JSON object first; it ends at the first line that is just "}".
    $lines = @()
    foreach ($line in Get-Content -LiteralPath $LogFile) {
        $lines += $line
        if ($line -eq '}') { break }
    }
    return ($lines -join "`n") | ConvertFrom-Json
}

$apiPort = Get-FreePort 8000 8010
$webPort = Get-FreePort 3000 3010
$apiUrl = "http://127.0.0.1:$apiPort"
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$outLog = Join-Path $env:TEMP "prodox-api-$stamp.out.log"
$errLog = Join-Path $env:TEMP "prodox-api-$stamp.err.log"

Write-Host "==> Starting API on $apiUrl (log: $errLog)"
$api = Start-Process -FilePath 'uv' -ArgumentList @('run', 'prodox', 'serve', '--demo', '--port', "$apiPort") `
    -WorkingDirectory $ServerDir -RedirectStandardOutput $outLog -RedirectStandardError $errLog -WindowStyle Hidden -PassThru
try {
    Wait-Health "$apiUrl/api/health" $api $errLog
    $demo = Read-DemoTokens $outLog
    Write-Host ''
    Write-Host "Reader: http://localhost:$webPort   (paste a token on the start page)"
    Write-Host "API:    $apiUrl"
    foreach ($who in 'alice', 'rita', 'dave') {
        Write-Host ('  {0,-6} {1}' -f $who, $demo.tokens.$who)
    }
    Write-Host '  alice = owner, rita = reviewer, dave = developer'
    Write-Host ''
    $env:NEXT_PUBLIC_PRODOX_API = $apiUrl
    Push-Location $WebDir
    try {
        npm run dev -- -p $webPort
    }
    finally {
        Pop-Location
    }
}
finally {
    if ($api -and -not $api.HasExited) {
        Write-Host '==> Stopping API'
        $ErrorActionPreference = 'Continue'
        taskkill /PID $api.Id /T /F *> $null
    }
}
