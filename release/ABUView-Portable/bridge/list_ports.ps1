$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System
$names = [System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object -Unique
$pnp = @{}
Get-CimInstance Win32_PnPEntity -Filter "Name LIKE '%(COM%'" | ForEach-Object {
  if ($_.Name -match '\((COM\d+)\)') {
    $pnp[$Matches[1].ToUpper()] = @{
      description = $_.Name
      manufacturer = $_.Manufacturer
      hwid = $_.PNPDeviceID
    }
  }
}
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
@($out) | ConvertTo-Json -Compress
