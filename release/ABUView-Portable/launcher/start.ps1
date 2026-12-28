# ABUView Meter Manager - Portable Windows Startup Launcher
# All paths are passed via environment variables to safely support spaces,
# special characters, and Unicode/Arabic folder names.

$ErrorActionPreference = 'Stop'

function Write-Info([string]$Message) {
    Write-Host "[ABUView] $Message" -ForegroundColor Cyan
}

function Write-Ok([string]$Message) {
    Write-Host "[ABUView] $Message" -ForegroundColor Green
}

function Write-Fail([string]$Message) {
    Write-Host "[ERROR] $Message" -ForegroundColor Red
}

function Normalize-Dir([string]$PathValue) {
    if ([string]::IsNullOrWhiteSpace($PathValue)) {
        return ''
    }
    return $PathValue.Trim().TrimEnd('\', '/')
}

function Test-AbuViewHealth([int]$CheckPort) {
    try {
        $uri = "http://127.0.0.1:$CheckPort/api/health"
        $resp = Invoke-RestMethod -Uri $uri -Method Get -TimeoutSec 2 -ErrorAction Stop
        return ($null -ne $resp -and $resp.ok -eq $true -and $resp.service -eq 'abuview-meter-manager')
    } catch {
        return $false
    }
}

function Test-PortListening([int]$CheckPort) {
    try {
        $listeners = Get-NetTCPConnection -LocalPort $CheckPort -State Listen -ErrorAction Stop
        if ($null -ne $listeners -and @($listeners).Count -gt 0) {
            return $true
        }
        return $false
    } catch {
        $client = New-Object System.Net.Sockets.TcpClient
        try {
            $async = $client.BeginConnect('127.0.0.1', $CheckPort, $null, $null)
            $connected = $async.AsyncWaitHandle.WaitOne(350, $false)
            if ($connected -and $client.Connected) {
                $client.EndConnect($async)
                return $true
            }
            return $false
        } catch {
            return $false
        } finally {
            $client.Close()
        }
    }
}

function Open-DefaultBrowser([string]$Url) {
    try {
        Start-Process $Url | Out-Null
    } catch {
        Write-Host "[WARN] Could not open default browser automatically. Please open: $Url" -ForegroundColor Yellow
    }
}

function Show-LogTail([string]$LogPath, [string]$Label) {
    if (Test-Path -LiteralPath $LogPath) {
        try {
            $lines = Get-Content -LiteralPath $LogPath -Tail 20 -ErrorAction Stop
            if ($lines -and @($lines).Count -gt 0) {
                Write-Host ""
                Write-Host "--- $Label ---" -ForegroundColor Yellow
                foreach ($line in $lines) {
                    Write-Host $line
                }
                Write-Host "-------------------" -ForegroundColor Yellow
            }
        } catch {
            # Ignore log read failures
        }
    }
}

try {
    $appDir = Normalize-Dir $env:ABUVIEW_APP_DIR
    if ([string]::IsNullOrWhiteSpace($appDir)) {
        $appDir = Normalize-Dir (Split-Path -Parent $PSScriptRoot)
    }

    if (-not (Test-Path -LiteralPath $appDir -PathType Container)) {
        Write-Fail "Application directory does not exist: $appDir"
        exit 1
    }

    $portRaw = $env:ABUVIEW_PORT
    if ([string]::IsNullOrWhiteSpace($portRaw)) {
        $port = 3000
    } else {
        $parsedPort = 0
        if (-not [int]::TryParse($portRaw.Trim(), [ref]$parsedPort) -or $parsedPort -lt 1 -or $parsedPort -gt 65535) {
            Write-Fail "Invalid PORT value '$portRaw'. Expected an integer between 1 and 65535."
            exit 1
        }
        $port = $parsedPort
    }

    $nodeExe = Join-Path $appDir 'nodejs\node.exe'
    $serverEntry = Join-Path $appDir 'server.mjs'
    $distIndex = Join-Path $appDir 'dist\index.html'
    $runtimeDir = Join-Path $appDir 'runtime'
    $pidFile = Join-Path $runtimeDir 'abuview.pid'
    $stdoutLog = Join-Path $runtimeDir 'server.log'
    $stderrLog = Join-Path $runtimeDir 'server-error.log'
    $appUrl = "http://localhost:$port"

    if (-not (Test-Path -LiteralPath $nodeExe -PathType Leaf)) {
        Write-Fail "Bundled Node.js runtime not found: $nodeExe"
        Write-Host "Please extract the complete ABUView-Portable.zip archive before launching."
        exit 1
    }

    if (-not (Test-Path -LiteralPath $serverEntry -PathType Leaf)) {
        Write-Fail "Backend server bundle not found: $serverEntry"
        Write-Host "Please extract the complete ABUView-Portable.zip archive before launching."
        exit 1
    }

    if (-not (Test-Path -LiteralPath $distIndex -PathType Leaf)) {
        Write-Fail "Production frontend build not found: $distIndex"
        Write-Host "Please extract the complete ABUView-Portable.zip archive before launching."
        exit 1
    }

    # Prevent duplicate instances
    if (Test-AbuViewHealth -CheckPort $port) {
        Write-Ok "ABUView Meter Manager is already running on $appUrl"
        Write-Info "Opening existing instance in your default browser..."
        Open-DefaultBrowser -Url $appUrl
        exit 0
    }

    # Detect port conflict with unrelated application
    if (Test-PortListening -CheckPort $port) {
        Write-Fail "Port $port is already in use by another application."
        Write-Host "Close the application using port $port, or set a different PORT environment variable before running Start-ABUView.bat."
        exit 1
    }

    if (-not (Test-Path -LiteralPath $runtimeDir -PathType Container)) {
        New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
    }

    # Clean stale PID file and previous logs
    foreach ($f in @($pidFile, $stdoutLog, $stderrLog)) {
        if (Test-Path -LiteralPath $f -PathType Leaf) {
            Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue
        }
    }

    Write-Info "Starting ABUView Meter Manager v1.10.0 on $appUrl ..."
    Write-Info "Using bundled runtime: $nodeExe"

    # Configure child environment (inherited cleanly by Start-Process)
    $env:NODE_ENV = 'production'
    $env:PORT = [string]$port
    $env:ABUVIEW_ROOT_DIR = $appDir

    $quotedServer = '"' + $serverEntry + '"'
    $proc = Start-Process `
        -FilePath $nodeExe `
        -ArgumentList $quotedServer `
        -WorkingDirectory $appDir `
        -WindowStyle Hidden `
        -RedirectStandardOutput $stdoutLog `
        -RedirectStandardError $stderrLog `
        -PassThru

    if ($null -eq $proc -or $proc.Id -le 0) {
        Write-Fail "Failed to launch bundled Node.js process."
        exit 1
    }

    $pidPayload = [ordered]@{
        pid       = $proc.Id
        port      = $port
        appDir    = $appDir
        nodePath  = $nodeExe
        startedAt = (Get-Date).ToUniversalTime().ToString('o')
    } | ConvertTo-Json -Depth 3

    [System.IO.File]::WriteAllText($pidFile, $pidPayload, (New-Object System.Text.UTF8Encoding($false)))

    # Wait for server health check (up to 15 seconds)
    $deadline = (Get-Date).AddSeconds(15)
    $healthy = $false

    while ((Get-Date) -lt $deadline) {
        $proc.Refresh()
        if ($proc.HasExited) {
            Write-Fail "Server process exited unexpectedly (exit code $($proc.ExitCode))."
            Show-LogTail -LogPath $stderrLog -Label 'Server Error Log'
            Show-LogTail -LogPath $stdoutLog -Label 'Server Output Log'
            Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
            exit 1
        }

        if (Test-AbuViewHealth -CheckPort $port) {
            $healthy = $true
            break
        }

        Start-Sleep -Milliseconds 250
    }

    if (-not $healthy) {
        Write-Fail "ABUView Meter Manager did not respond on $appUrl within 15 seconds."
        Show-LogTail -LogPath $stderrLog -Label 'Server Error Log'
        Show-LogTail -LogPath $stdoutLog -Label 'Server Output Log'
        try {
            if (-not $proc.HasExited) {
                Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
            }
        } catch {
            # Ignore cleanup error
        }
        Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
        exit 1
    }

    Write-Ok "ABUView Meter Manager is running (PID $($proc.Id)) at $appUrl"
    Write-Info "Opening default browser..."
    Write-Info "To stop the server later, run Stop-ABUView.bat."
    Open-DefaultBrowser -Url $appUrl
    exit 0
} catch {
    Write-Fail "Startup failed: $($_.Exception.Message)"
    exit 1
}
