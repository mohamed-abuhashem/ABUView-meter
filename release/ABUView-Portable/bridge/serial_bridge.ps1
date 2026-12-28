param(
  [switch]$SelfTestOnly
)

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::ASCII
[Console]::OutputEncoding = [System.Text.Encoding]::ASCII
Add-Type -AssemblyName System

$sp = $null

function Send-Resp($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}

function Close-ActivePort {
  if ($null -ne $script:sp) {
    try {
      if ($script:sp.IsOpen) { $script:sp.Close() }
    } catch {}
    try { $script:sp.Dispose() } catch {}
    $script:sp = $null
  }
}

function Read-ByteTimeout($port, [int]$waitMs) {
  if ($waitMs -le 0) {
    if ($port.BytesToRead -gt 0) { return $port.ReadByte() }
    return $null
  }
  if ($port.BytesToRead -gt 0) {
    return $port.ReadByte()
  }
  $port.ReadTimeout = [Math]::Max(1, [Math]::Min($waitMs, 5000))
  try {
    return $port.ReadByte()
  } catch [System.TimeoutException] {
    return $null
  }
}

function Bytes-ToHex($list) {
  if ($list.Count -eq 0) { return "" }
  $arr = [byte[]]$list.ToArray()
  return ([System.BitConverter]::ToString($arr)).Replace("-", "")
}

function Get-SerialPortList {
  $names = [System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object -Unique
  $pnp = @{}
  try {
    Get-CimInstance Win32_PnPEntity -Filter "Name LIKE '%(COM%'" -ErrorAction SilentlyContinue | ForEach-Object {
      if ($_.Name -match '\((COM\d+)\)') {
        $pnp[$Matches[1].ToUpper()] = @{
          description = $_.Name
          manufacturer = $_.Manufacturer
          hwid = $_.PNPDeviceID
        }
      }
    }
  } catch {}
  $out = @()
  foreach ($n in $names) {
    $u = $n.ToUpper()
    $meta = $pnp[$u]
    $out += [PSCustomObject]@{
      device = $u
      description = if ($meta) { $meta.description } else { "Serial Port ($u)" }
      manufacturer = if ($meta -and $meta.manufacturer) { $meta.manufacturer } else { "" }
      hwid = if ($meta -and $meta.hwid) { $meta.hwid } else { "" }
    }
  }
  return @($out)
}

function Get-UtcTimestamp {
  return [DateTimeOffset]::UtcNow.ToString("o")
}

function Get-PortState($port) {
  if ($null -eq $port) { return $null }
  return [PSCustomObject]@{
    portName = $port.PortName
    baudRate = $port.BaudRate
    dataBits = $port.DataBits
    parity = $port.Parity.ToString()
    stopBits = $port.StopBits.ToString()
    handshake = $port.Handshake.ToString()
    dtrEnable = $port.DtrEnable
    rtsEnable = $port.RtsEnable
    ctsHolding = if ($port.IsOpen) { $port.CtsHolding } else { $false }
    dsrHolding = if ($port.IsOpen) { $port.DsrHolding } else { $false }
    cdHolding = if ($port.IsOpen) { $port.CDHolding } else { $false }
    isOpen = $port.IsOpen
    bytesToRead = if ($port.IsOpen) { $port.BytesToRead } else { 0 }
    bytesToWrite = if ($port.IsOpen) { $port.BytesToWrite } else { 0 }
    readTimeout = $port.ReadTimeout
    writeTimeout = $port.WriteTimeout
  }
}

function Classify-OpenError($ex, [string]$portName) {
  $msg = $ex.Message
  if ($ex -is [System.UnauthorizedAccessException] -or $msg -match 'Access to the port .* is denied' -or $msg -match 'denied') {
    return @{
      code = 'COM_PORT_ACCESS_DENIED'
      message = "Access denied opening $portName. Another application or previous session may hold the port open, or Windows denied port access. ($msg)"
    }
  }
  if ($ex -is [System.IO.IOException] -and ($msg -match 'does not exist' -or $msg -match 'cannot find' -or $msg -match 'not exist')) {
    return @{
      code = 'COM_PORT_NOT_FOUND'
      message = "Serial port $portName was not found. Verify the Optical Sonda USB probe is connected. ($msg)"
    }
  }
  if ($ex -is [System.InvalidOperationException] -and $msg -match 'already open') {
    return @{
      code = 'COM_PORT_ALREADY_OPEN'
      message = "Serial port $portName is already open. ($msg)"
    }
  }
  return @{
    code = 'COM_PORT_OPEN_FAILURE'
    message = $msg
  }
}

# Emit explicit readiness handshake immediately once .NET SerialPort assembly is loaded
Send-Resp @{
  ok = $true
  ready = $true
  pid = $PID
  psVersion = $PSVersionTable.PSVersion.ToString()
}

if ($SelfTestOnly) {
  exit 0
}

try {
  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    try {
      $req = $line | ConvertFrom-Json
      $cmd = [string]$req.cmd

      if ($cmd -eq 'PING') {
        Send-Resp @{ ok = $true; pong = $true; pid = $PID; portOpen = ($null -ne $sp -and $sp.IsOpen) }
      }
      elseif ($cmd -eq 'LIST_PORTS') {
        $ports = Get-SerialPortList
        Send-Resp @{ ok = $true; ports = $ports }
      }
      elseif ($cmd -eq 'OPEN') {
        Close-ActivePort
        $portName = [string]$req.portName
        $available = [System.IO.Ports.SerialPort]::GetPortNames() | ForEach-Object { $_.ToUpper() }
        if ($available -notcontains $portName.ToUpper()) {
          Send-Resp @{
            ok = $false
            errorCode = 'COM_PORT_NOT_FOUND'
            error = "Serial port $portName not found in available ports: $(if ($available.Count -gt 0) { $available -join ', ' } else { 'none' })."
          }
          continue
        }
        $candidate = New-Object System.IO.Ports.SerialPort
        $candidate.PortName = $portName
        $candidate.BaudRate = [int]$req.baudRate
        $candidate.DataBits = [int]$req.dataBits
        $candidate.Parity = [System.IO.Ports.Parity]::Parse([System.IO.Ports.Parity], [string]$req.parity, $true)
        $candidate.StopBits = [System.IO.Ports.StopBits]::One
        $candidate.Handshake = [System.IO.Ports.Handshake]::None
        $candidate.DtrEnable = $true
        $candidate.RtsEnable = $true
        $candidate.ReadBufferSize = 8192
        $candidate.WriteBufferSize = 4096
        $candidate.ReadTimeout = 200
        $candidate.WriteTimeout = 3000
        try {
          $candidate.Open()
          $candidate.DtrEnable = $true
          $candidate.RtsEnable = $true
          try { $candidate.DiscardInBuffer() } catch {}
          try { $candidate.DiscardOutBuffer() } catch {}
          if (-not $candidate.IsOpen) {
            throw "Serial port $portName failed to enter open state."
          }
          $sp = $candidate
          $portState = Get-PortState $sp
          Send-Resp @{
            ok = $true
            portName = $sp.PortName
            baudRate = $sp.BaudRate
            dataBits = $sp.DataBits
            parity = $sp.Parity.ToString()
            stopBits = $sp.StopBits.ToString()
            handshake = $sp.Handshake.ToString()
            dtrEnable = $sp.DtrEnable
            rtsEnable = $sp.RtsEnable
            isOpen = $sp.IsOpen
            portState = $portState
          }
        } catch {
          $openEx = $_.Exception
          try { $candidate.Dispose() } catch {}
          $classified = Classify-OpenError $openEx $portName
          Send-Resp @{ ok = $false; errorCode = $classified.code; error = $classified.message }
        }
      }
      elseif ($cmd -eq 'GET_PORT_STATE') {
        if ($null -eq $sp -or -not $sp.IsOpen) {
          Send-Resp @{ ok = $false; errorCode = 'COM_PORT_OPEN_FAILURE'; error = 'Serial port is not open.' }
          continue
        }
        Send-Resp @{
          ok = $true
          checkedAt = (Get-UtcTimestamp)
          portState = (Get-PortState $sp)
        }
      }
      elseif ($cmd -eq 'CONFIG') {
        if ($null -eq $sp -or -not $sp.IsOpen) {
          Send-Resp @{ ok = $false; errorCode = 'COM_PORT_OPEN_FAILURE'; error = 'Serial port is not open for reconfiguration.' }
          continue
        }
        try {
          # Ensure any queued TX finishes before changing baud/framing
          $txWaitSw = [System.Diagnostics.Stopwatch]::StartNew()
          while ($sp.BytesToWrite -gt 0 -and $txWaitSw.ElapsedMilliseconds -lt 1000) {
            Start-Sleep -Milliseconds 5
          }
          try { $sp.BaseStream.Flush() } catch {}

          $drained = ""
          if ($req.drainBefore -and $sp.BytesToRead -gt 0) {
            $n = $sp.BytesToRead
            $buf = New-Object byte[] $n
            $got = $sp.Read($buf, 0, $n)
            $drained = ([System.BitConverter]::ToString($buf, 0, $got)).Replace("-", "")
          }
          $reqBaud = [int]$req.baudRate
          $reqDataBits = [int]$req.dataBits
          $reqParity = [System.IO.Ports.Parity]::Parse([System.IO.Ports.Parity], [string]$req.parity, $true)
          $sp.BaudRate = $reqBaud
          $sp.DataBits = $reqDataBits
          $sp.Parity = $reqParity
          $sp.StopBits = [System.IO.Ports.StopBits]::One
          $sp.Handshake = [System.IO.Ports.Handshake]::None
          $sp.DtrEnable = $true
          $sp.RtsEnable = $true

          if ($sp.BaudRate -ne $reqBaud -or $sp.DataBits -ne $reqDataBits -or $sp.Parity -ne $reqParity -or -not $sp.IsOpen) {
            Send-Resp @{
              ok = $false
              errorCode = 'SERIAL_RECONFIGURATION_FAILURE'
              error = "Serial reconfiguration readback mismatch on $($sp.PortName): expected ${reqBaud} ${reqDataBits}$reqParity, got $($sp.BaudRate) $($sp.DataBits)$($sp.Parity)."
            }
            continue
          }

          if ($req.drainAfter) {
            Start-Sleep -Milliseconds 30
            if ($sp.BytesToRead -gt 0) {
              $n2 = $sp.BytesToRead
              $buf2 = New-Object byte[] $n2
              $got2 = $sp.Read($buf2, 0, $n2)
              $drained += ([System.BitConverter]::ToString($buf2, 0, $got2)).Replace("-", "")
            }
          }
          $portState = Get-PortState $sp
          Send-Resp @{
            ok = $true
            drainedHex = $drained
            appliedBaudRate = $sp.BaudRate
            appliedDataBits = $sp.DataBits
            appliedParity = $sp.Parity.ToString()
            appliedStopBits = $sp.StopBits.ToString()
            handshake = $sp.Handshake.ToString()
            dtrEnable = $sp.DtrEnable
            rtsEnable = $sp.RtsEnable
            isOpen = $sp.IsOpen
            configuredAt = (Get-UtcTimestamp)
            portState = $portState
          }
        } catch {
          Send-Resp @{
            ok = $false
            errorCode = 'SERIAL_RECONFIGURATION_FAILURE'
            error = "Serial reconfiguration failed on $($sp.PortName): $($_.Exception.Message)"
          }
        }
      }
      elseif ($cmd -eq 'DRAIN') {
        if ($null -eq $sp -or -not $sp.IsOpen) {
          Send-Resp @{ ok = $false; errorCode = 'COM_PORT_OPEN_FAILURE'; error = 'Serial port is not open.' }
          continue
        }
        $drained = ""
        if ($sp.BytesToRead -gt 0) {
          $n = $sp.BytesToRead
          $buf = New-Object byte[] $n
          $got = $sp.Read($buf, 0, $n)
          $drained = ([System.BitConverter]::ToString($buf, 0, $got)).Replace("-", "")
        }
        Send-Resp @{ ok = $true; drainedHex = $drained }
      }
      elseif ($cmd -eq 'WRITE') {
        if ($null -eq $sp -or -not $sp.IsOpen) {
          Send-Resp @{
            ok = $false
            errorCode = 'COM_PORT_OPEN_FAILURE'
            error = 'Serial port is not open for TX.'
          }
          continue
        }
        $txRequestedAt = Get-UtcTimestamp
        $hex = [string]$req.hex
        $len = [int]($hex.Length / 2)
        $bytes = New-Object byte[] $len
        for ($i = 0; $i -lt $len; $i++) {
          $bytes[$i] = [Convert]::ToByte($hex.Substring($i * 2, 2), 16)
        }
        $bytesToWriteBefore = $sp.BytesToWrite
        $baud = [Math]::Max(300, [int]$sp.BaudRate)
        # 10 bits/byte (1 start + 7 data + 1 parity + 1 stop OR 1 start + 8 data + 1 stop)
        $wireTimeMs = [int][Math]::Ceiling(($len * 10.0 * 1000.0) / $baud)
        $txStartedAt = Get-UtcTimestamp
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        try {
          $sp.Write($bytes, 0, $len)
          $txCompletedAt = Get-UtcTimestamp
          $sp.BaseStream.Flush()
          while ($sp.BytesToWrite -gt 0 -and $sw.ElapsedMilliseconds -lt 3000) {
            Start-Sleep -Milliseconds 5
          }
          if ($sp.BytesToWrite -gt 0) {
            Send-Resp @{
              ok = $false
              errorCode = 'SERIAL_TX_FAILURE'
              error = "Serial TX buffer did not drain on $($sp.PortName) ($($sp.BytesToWrite)B remaining after 3000ms)."
              txRequestedAt = $txRequestedAt
              txStartedAt = $txStartedAt
              txCompletedAt = $txCompletedAt
              bytesRequested = $len
              bytesAccepted = $len
              bytesToWriteBefore = $bytesToWriteBefore
              bytesToWriteAfter = $sp.BytesToWrite
            }
            continue
          }
          if ($req.waitWireDrain) {
            $minDrainMs = $wireTimeMs + 15
            while ($sw.ElapsedMilliseconds -lt $minDrainMs) {
              $remSleep = [int][Math]::Max(1, [Math]::Min(20, $minDrainMs - $sw.ElapsedMilliseconds))
              Start-Sleep -Milliseconds $remSleep
            }
          }
          $txFlushedAt = Get-UtcTimestamp
          $postWriteState = Get-PortState $sp
          Send-Resp @{
            ok = $true
            portName = $sp.PortName
            txRequestedAt = $txRequestedAt
            txStartedAt = $txStartedAt
            txCompletedAt = $txCompletedAt
            txFlushedAt = $txFlushedAt
            bytesRequested = $len
            bytesAccepted = $len
            bytesToWriteBefore = $bytesToWriteBefore
            bytesToWriteAfter = $sp.BytesToWrite
            bytesToReadAfter = $sp.BytesToRead
            flushed = $true
            wireTimeMs = $wireTimeMs
            elapsedMs = [int]$sw.ElapsedMilliseconds
            baudRate = $sp.BaudRate
            dataBits = $sp.DataBits
            parity = $sp.Parity.ToString()
            handshake = $sp.Handshake.ToString()
            dtrEnable = $sp.DtrEnable
            rtsEnable = $sp.RtsEnable
            ctsHolding = $postWriteState.ctsHolding
            dsrHolding = $postWriteState.dsrHolding
            isOpen = $sp.IsOpen
          }
        } catch {
          Send-Resp @{
            ok = $false
            errorCode = 'SERIAL_TX_FAILURE'
            error = "Serial Write failed on $($sp.PortName): $($_.Exception.Message)"
            txRequestedAt = $txRequestedAt
            txStartedAt = $txStartedAt
            bytesRequested = $len
            bytesAccepted = 0
            bytesToWriteBefore = $bytesToWriteBefore
          }
        }
      }
      elseif ($cmd -eq 'READ_LINE') {
        if ($null -eq $sp -or -not $sp.IsOpen) {
          Send-Resp @{ ok = $false; errorCode = 'COM_PORT_OPEN_FAILURE'; error = 'Serial port is not open for RX.' }
          continue
        }
        $timeoutMs = [Math]::Max(100, [int]$req.timeoutMs)
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $out = New-Object System.Collections.Generic.List[byte]
        $sawSlash = $false
        $sawCr = $false
        while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
          $rem = [int]($timeoutMs - $sw.ElapsedMilliseconds)
          if ($sawSlash -and $sawCr) {
            $waitSlice = [Math]::Min(80, $rem)
          } else {
            $waitSlice = [Math]::Min(200, $rem)
          }
          $b = Read-ByteTimeout $sp $waitSlice
          if ($null -eq $b) {
            if ($sawSlash -and $sawCr) { break }
            continue
          }
          $out.Add([byte]$b)
          if (($b -band 0x7F) -eq 0x2F) { $sawSlash = $true }
          if (($b -band 0x7F) -eq 0x0D) { $sawCr = $true }
          if (($b -band 0x7F) -eq 0x0A) { break }
        }
        Send-Resp @{ ok = $true; hex = (Bytes-ToHex $out) }
      }
      elseif ($cmd -eq 'READ_HDLC') {
        if ($null -eq $sp -or -not $sp.IsOpen) {
          Send-Resp @{ ok = $false; errorCode = 'COM_PORT_OPEN_FAILURE'; error = 'Serial port is not open for HDLC RX.' }
          continue
        }
        $timeoutMs = [Math]::Max(500, [int]$req.timeoutMs)
        $overtimeMs = [Math]::Max(500, [int]$req.overtimeMs)
        $rxStartedAt = Get-UtcTimestamp
        $rxBufferBytesAtStart = $sp.BytesToRead
        $activePortSettings = Get-PortState $sp
        $startSw = [System.Diagnostics.Stopwatch]::StartNew()
        $preamble = New-Object System.Collections.Generic.List[byte]
        $allRaw = New-Object System.Collections.Generic.List[byte]
        $firstByteAt = $null
        $resultFrame = $null
        $readErrCode = $null
        $readErrMsg = $null

        while ($null -eq $resultFrame -and $null -eq $readErrMsg) {
          $frame = New-Object System.Collections.Generic.List[byte]
          # 1. Wait for 0x7E
          while ($true) {
            $rem = [int]($timeoutMs - $startSw.ElapsedMilliseconds)
            if ($rem -le 0) {
              $preHex = Bytes-ToHex $preamble
              $readErrCode = 'HDLC_UA_TIMEOUT'
              $readErrMsg = "Timeout ($([Math]::Round($timeoutMs / 1000.0, 2).ToString('0.00'))s) waiting for HDLC start flag (0x7E) from Optical Sonda.$(if ($preHex) { ' Received non-HDLC bytes: ' + $preHex } else { ' No bytes received.' })"
              break
            }
            $b = Read-ByteTimeout $sp ([Math]::Min(200, $rem))
            if ($null -ne $b) {
              if ($null -eq $firstByteAt) { $firstByteAt = Get-UtcTimestamp }
              $allRaw.Add([byte]$b)
              if ($b -eq 0x7E) {
                $frame.Add([byte]$b)
                break
              }
              $preamble.Add([byte]$b)
            }
          }
          if ($null -ne $readErrMsg) { break }

          # 2. Skip consecutive 0x7E and read format byte 1
          $paySw = [System.Diagnostics.Stopwatch]::StartNew()
          $b1 = $null
          while ($true) {
            $rem = [int]($overtimeMs - $paySw.ElapsedMilliseconds)
            if ($rem -le 0) {
              $readErrCode = 'HDLC_NEGOTIATION_FAILURE'
              $readErrMsg = "Timeout waiting for HDLC header. Partial: $(Bytes-ToHex $frame)"
              break
            }
            $b = Read-ByteTimeout $sp ([Math]::Min(200, $rem))
            if ($null -ne $b) {
              if ($null -eq $firstByteAt) { $firstByteAt = Get-UtcTimestamp }
              $allRaw.Add([byte]$b)
              if ($b -ne 0x7E) {
                $b1 = [int]$b
                $frame.Add([byte]$b)
                break
              }
              $paySw.Restart()
            }
          }
          if ($null -ne $readErrMsg) { break }

          if (($b1 -band 0xF0) -ne 0xA0) {
            foreach ($fb in $frame) { $preamble.Add($fb) }
            continue
          }

          # 3. Read format byte 2
          $remLen = [int]($overtimeMs - $paySw.ElapsedMilliseconds)
          $b2 = Read-ByteTimeout $sp ([Math]::Max(200, $remLen))
          if ($null -eq $b2) {
            $readErrCode = 'HDLC_NEGOTIATION_FAILURE'
            $readErrMsg = "Timeout reading HDLC frame length. Partial: $(Bytes-ToHex $frame)"
            break
          }
          $allRaw.Add([byte]$b2)
          $frame.Add([byte]$b2)
          $frameLen = (($b1 -band 0x07) -shl 8) -bor [int]$b2
          $remainingBytes = $frameLen - 2 + 1
          if ($frameLen -lt 5 -or $remainingBytes -lt 1) {
            $readErrCode = 'HDLC_NEGOTIATION_FAILURE'
            $readErrMsg = "Invalid HDLC frame length ($frameLen)."
            break
          }

          # 4. Read payload + closing 0x7E
          $restSw = [System.Diagnostics.Stopwatch]::StartNew()
          $got = 0
          while ($got -lt $remainingBytes) {
            $rem = [int]($overtimeMs - $restSw.ElapsedMilliseconds)
            if ($rem -le 0) {
              $readErrCode = 'HDLC_NEGOTIATION_FAILURE'
              $readErrMsg = "Timeout reading HDLC payload ($got/$remainingBytes bytes). Partial: $(Bytes-ToHex $frame)"
              break
            }
            $b = Read-ByteTimeout $sp ([Math]::Min(200, $rem))
            if ($null -ne $b) {
              $allRaw.Add([byte]$b)
              $frame.Add([byte]$b)
              $got++
              $restSw.Restart()
            }
          }
          if ($null -ne $readErrMsg) { break }

          if ($frame[$frame.Count - 1] -ne 0x7E) {
            $readErrCode = 'HDLC_NEGOTIATION_FAILURE'
            $readErrMsg = "HDLC frame missing closing 0x7E flag. RX: $(Bytes-ToHex $frame)"
            break
          }
          $resultFrame = $frame
        }

        $rxCompletedAt = Get-UtcTimestamp
        $elapsedMs = [int]$startSw.ElapsedMilliseconds
        $rawRxHex = Bytes-ToHex $allRaw

        if ($null -ne $readErrMsg) {
          Send-Resp @{
            ok = $false
            errorCode = $readErrCode
            error = $readErrMsg
            preambleHex = (Bytes-ToHex $preamble)
            rawRxHex = $rawRxHex
            bytesReceived = $allRaw.Count
            rxStartedAt = $rxStartedAt
            firstByteAt = $firstByteAt
            rxCompletedAt = $rxCompletedAt
            elapsedMs = $elapsedMs
            rxBufferBytesAtStart = $rxBufferBytesAtStart
            activePortSettings = $activePortSettings
          }
          continue
        }

        Send-Resp @{
          ok = $true
          frameHex = (Bytes-ToHex $resultFrame)
          preambleHex = (Bytes-ToHex $preamble)
          rawRxHex = $rawRxHex
          bytesReceived = $allRaw.Count
          rxStartedAt = $rxStartedAt
          firstByteAt = $firstByteAt
          rxCompletedAt = $rxCompletedAt
          elapsedMs = $elapsedMs
          rxBufferBytesAtStart = $rxBufferBytesAtStart
          activePortSettings = $activePortSettings
        }
      }
      elseif ($cmd -eq 'CLOSE_PORT') {
        Close-ActivePort
        Send-Resp @{ ok = $true; portClosed = $true }
      }
      elseif ($cmd -eq 'CLOSE') {
        Close-ActivePort
        Send-Resp @{ ok = $true; closed = $true }
        break
      }
      else {
        Send-Resp @{ ok = $false; errorCode = 'BRIDGE_NOT_READY'; error = "Unknown serial command: $cmd" }
      }
    } catch {
      Send-Resp @{ ok = $false; errorCode = 'SERIAL_TX_FAILURE'; error = $_.Exception.Message }
    }
  }
} finally {
  Close-ActivePort
}
