# ABUView Meter Manager - Portable Windows Shutdown Launcher
# Stops only ABUView's own bundled Node.js process and its child workers.
# Never terminates unrelated node.exe processes.

$ErrorActionPreference = 'Stop'

function Write-Info([string]$Message) {
    Write-Host "[ABUView] $Message" -ForegroundColor Cyan
}

function Write-Ok([string]$Message) {
    Write-Host "[ABUView] $Message" -ForegroundColor Green
}

function Write-Warn([string]$Message) {
    Write-Host "[WARN] $Message" -ForegroundColor Yellow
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

function Get-AllProcesses {
    try {
        return @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)
    } catch {
        try {
            return @(Get-WmiObject -Class Win32_Process -ErrorAction Stop)
        } catch {
            return @()
        }
    }
}

function Test-IsAbuViewProcess($ProcInfo, [string]$AppDirLower, [string]$ExpectedNodeExeLower) {
    if ($null -eq $ProcInfo) {
        return $false
    }

    $exePath = ''
    if ($null -ne $ProcInfo.ExecutablePath) {
        $exePath = ([string]$ProcInfo.ExecutablePath).ToLowerInvariant()
    }

    $cmdLine = ''
    if ($null -ne $ProcInfo.CommandLine) {
        $cmdLine = ([string]$ProcInfo.CommandLine).ToLowerInvariant()
    }

    $procName = ''
    if ($null -ne $ProcInfo.Name) {
        $procName = ([string]$ProcInfo.Name).ToLowerInvariant()
    }

    if ($exePath -eq $ExpectedNodeExeLower) {
        if ([string]::IsNullOrWhiteSpace($cmdLine) -or $cmdLine.Contains('server.mjs')) {
            return $true
        }
    }

    if ($procName -eq 'node.exe' -and -not [string]::IsNullOrWhiteSpace($cmdLine)) {
        if ($cmdLine.Contains($AppDirLower) -and $cmdLine.Contains('server.mjs')) {
            return $true
        }
    }

    return $false
}

function Get-DescendantPids([int[]]$RootPids, $AllProcs) {
    $childrenByParent = @{}
    foreach ($p in $AllProcs) {
        $parentId = [int]$p.ParentProcessId
        $childId = [int]$p.ProcessId
        if (-not $childrenByParent.ContainsKey($parentId)) {
            $childrenByParent[$parentId] = New-Object System.Collections.Generic.List[int]
        }
        $childrenByParent[$parentId].Add($childId)
    }

    $result = New-Object System.Collections.Generic.List[int]
    $visited = New-Object System.Collections.Generic.HashSet[int]
    $queue = New-Object System.Collections.Generic.Queue[int]

    foreach ($rootId in $RootPids) {
        if ($visited.Add($rootId)) {
            $queue.Enqueue($rootId)
        }
    }

    while ($queue.Count -gt 0) {
        $current = $queue.Dequeue()
        if ($childrenByParent.ContainsKey($current)) {
            foreach ($child in $childrenByParent[$current]) {
                if ($visited.Add($child)) {
                    $result.Add($child)
                    $queue.Enqueue($child)
                }
            }
        }
    }

    return @($result)
}

function Test-PortListening([int]$CheckPort) {
    try {
        $listeners = Get-NetTCPConnection -LocalPort $CheckPort -State Listen -ErrorAction Stop
        return ($null -ne $listeners -and @($listeners).Count -gt 0)
    } catch {
        $client = New-Object System.Net.Sockets.TcpClient
        try {
            $async = $client.BeginConnect('127.0.0.1', $CheckPort, $null, $null)
            $connected = $async.AsyncWaitHandle.WaitOne(250, $false)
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

try {
    $appDir = Normalize-Dir $env:ABUVIEW_APP_DIR
    if ([string]::IsNullOrWhiteSpace($appDir)) {
        $appDir = Normalize-Dir (Split-Path -Parent $PSScriptRoot)
    }

    $appDirLower = $appDir.ToLowerInvariant()
    $expectedNodeExe = Join-Path $appDir 'nodejs\node.exe'
    $expectedNodeExeLower = $expectedNodeExe.ToLowerInvariant()
    $runtimeDir = Join-Path $appDir 'runtime'
    $pidFile = Join-Path $runtimeDir 'abuview.pid'

    $pidFromFile = $null
    $portFromFile = $null

    if (Test-Path -LiteralPath $pidFile -PathType Leaf) {
        try {
            $rawJson = [System.IO.File]::ReadAllText($pidFile, [System.Text.Encoding]::UTF8)
            $meta = $rawJson | ConvertFrom-Json
            if ($null -ne $meta.pid -and [int]$meta.pid -gt 0) {
                $pidFromFile = [int]$meta.pid
            }
            if ($null -ne $meta.port -and [int]$meta.port -ge 1 -and [int]$meta.port -le 65535) {
                $portFromFile = [int]$meta.port
            }
        } catch {
            Write-Warn "Could not parse runtime\abuview.pid; falling back to verified process scan."
        }
    }

    $port = 3000
    if (-not [string]::IsNullOrWhiteSpace($env:ABUVIEW_PORT)) {
        $parsedPort = 0
        if ([int]::TryParse($env:ABUVIEW_PORT.Trim(), [ref]$parsedPort) -and $parsedPort -ge 1 -and $parsedPort -le 65535) {
            $port = $parsedPort
        }
    } elseif ($null -ne $portFromFile) {
        $port = $portFromFile
    }

    $allProcs = Get-AllProcesses
    $procById = @{}
    foreach ($p in $allProcs) {
        $procById[[int]$p.ProcessId] = $p
    }

    $candidateIds = New-Object System.Collections.Generic.HashSet[int]
    if ($null -ne $pidFromFile) {
        [void]$candidateIds.Add($pidFromFile)
    }

    try {
        $listeners = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Stop
        foreach ($conn in @($listeners)) {
            if ($conn.OwningProcess -gt 0) {
                [void]$candidateIds.Add([int]$conn.OwningProcess)
            }
        }
    } catch {
        # Get-NetTCPConnection unavailable or no listeners
    }

    $verifiedRootPids = New-Object System.Collections.Generic.HashSet[int]

    foreach ($cid in $candidateIds) {
        if ($procById.ContainsKey($cid)) {
            if (Test-IsAbuViewProcess -ProcInfo $procById[$cid] -AppDirLower $appDirLower -ExpectedNodeExeLower $expectedNodeExeLower) {
                [void]$verifiedRootPids.Add($cid)
            }
        }
    }

    # Also catch any orphaned ABUView instance launched from this exact directory
    foreach ($p in $allProcs) {
        $id = [int]$p.ProcessId
        if ($verifiedRootPids.Contains($id)) {
            continue
        }
        if (Test-IsAbuViewProcess -ProcInfo $p -AppDirLower $appDirLower -ExpectedNodeExeLower $expectedNodeExeLower) {
            [void]$verifiedRootPids.Add($id)
        }
    }

    if ($verifiedRootPids.Count -eq 0) {
        if (Test-Path -LiteralPath $pidFile -PathType Leaf) {
            Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
        }
        Write-Info "ABUView Meter Manager is not currently running."
        if (Test-PortListening -CheckPort $port) {
            Write-Warn "Port $port is still in use by another unrelated application. It was not stopped."
        }
        exit 0
    }

    $rootArray = @($verifiedRootPids)
    $childPids = Get-DescendantPids -RootPids $rootArray -AllProcs $allProcs

    # Stop child processes first (e.g. serial_bridge.ps1 workers)
    [array]::Reverse($childPids)
    foreach ($childId in $childPids) {
        try {
            $childProc = Get-Process -Id $childId -ErrorAction Stop
            Write-Info "Stopping ABUView child process (PID $childId - $($childProc.ProcessName))..."
            Stop-Process -Id $childId -Force -ErrorAction Stop
        } catch {
            # Already exited
        }
    }

    # Stop verified ABUView Node.js process(es)
    foreach ($rootId in $rootArray) {
        try {
            $null = Get-Process -Id $rootId -ErrorAction Stop
            Write-Info "Stopping ABUView Meter Manager server (PID $rootId)..."
            Stop-Process -Id $rootId -Force -ErrorAction Stop
        } catch {
            # Already exited
        }
    }

    # Wait briefly for processes to terminate and port to be released
    $deadline = (Get-Date).AddSeconds(5)
    while ((Get-Date) -lt $deadline) {
        $anyAlive = $false
        foreach ($rootId in $rootArray) {
            if ($null -ne (Get-Process -Id $rootId -ErrorAction SilentlyContinue)) {
                $anyAlive = $true
                break
            }
        }
        if (-not $anyAlive -and -not (Test-PortListening -CheckPort $port)) {
            break
        }
        Start-Sleep -Milliseconds 200
    }

    if (Test-Path -LiteralPath $pidFile -PathType Leaf) {
        Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
    }

    $stillAlive = @()
    foreach ($rootId in $rootArray) {
        if ($null -ne (Get-Process -Id $rootId -ErrorAction SilentlyContinue)) {
            $stillAlive += $rootId
        }
    }

    if ($stillAlive.Count -gt 0) {
        Write-Fail "Some ABUView processes could not be stopped (PIDs: $($stillAlive -join ', '))."
        exit 1
    }

    if (Test-PortListening -CheckPort $port) {
        Write-Warn "ABUView was stopped, but port $port is currently held by another process."
    } else {
        Write-Ok "ABUView Meter Manager stopped cleanly and port $port is now free."
    }

    exit 0
} catch {
    Write-Fail "Shutdown failed: $($_.Exception.Message)"
    exit 1
}
