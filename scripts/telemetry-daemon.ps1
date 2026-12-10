$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Init-Counter($cat, $counter, $inst) {
  try {
    if ($null -eq $inst) {
      $c = New-Object System.Diagnostics.PerformanceCounter($cat, $counter)
    } else {
      $c = New-Object System.Diagnostics.PerformanceCounter($cat, $counter, $inst)
    }
    $null = $c.NextValue()
    return $c
  } catch {
    return $null
  }
}

$cpuTotalCounter = Init-Counter "Processor" "% Processor Time" "_Total"
$diskReadCounter = Init-Counter "PhysicalDisk" "Disk Read Bytes/sec" "_Total"
$diskWriteCounter = Init-Counter "PhysicalDisk" "Disk Write Bytes/sec" "_Total"
$diskTimeCounter = Init-Counter "PhysicalDisk" "% Disk Time" "_Total"
$memAvailCounter = Init-Counter "Memory" "Available Bytes" $null
$memCommitCounter = Init-Counter "Memory" "Committed Bytes" $null
$memCommitLimitCounter = Init-Counter "Memory" "Commit Limit" $null
$memCacheCounter = Init-Counter "Memory" "Cache Bytes" $null
$ctxSwitchCounter = Init-Counter "System" "Context Switches/sec" $null

$prevNet = @{}
$prevTick = [DateTime]::UtcNow
$tickCount = 0

# Warmup for delta counters
Start-Sleep -Milliseconds 300

# Initial network snapshot
[System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | ForEach-Object {
  try {
    $st = $_.GetIPStatistics()
    $prevNet[$_.Id] = @{ rx = [double]$st.BytesReceived; tx = [double]$st.BytesSent }
  } catch {}
}

# Initial static IP/DNS cache (refreshed every 10 ticks)
$netMeta = @{}
$disksCache = @()
$firewallCache = @()

function Refresh-SlowMeta {
  $script:netMeta = @{}
  try {
    $ipConfigs = Get-NetIPConfiguration
    foreach ($cfg in $ipConfigs) {
      $ipv4 = @($cfg.IPv4Address | ForEach-Object { @{ ip = $_.IPAddress; prefix = $_.PrefixLength } })
      $ipv6 = @($cfg.IPv6Address | ForEach-Object { @{ ip = $_.IPAddress; prefix = $_.PrefixLength } })
      $gw = @($cfg.IPv4DefaultGateway | ForEach-Object { $_.NextHop })
      $dns = @($cfg.DNSServer | ForEach-Object { $_.ServerAddresses }) | Where-Object { $_ }
      $script:netMeta[$cfg.InterfaceAlias] = @{
        ifIndex = $cfg.InterfaceIndex
        ipv4 = $ipv4
        ipv6 = $ipv6
        gateway = $gw
        dns = $dns
      }
    }
  } catch {}

  try {
    $script:disksCache = @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object {
      $size = [double]$_.Size
      $free = [double]$_.FreeSpace
      $used = $size - $free
      @{
        device = $_.DeviceID
        label = $_.VolumeName
        fs = $_.FileSystem
        size = $size
        free = $free
        used = $used
        pct = if ($size -gt 0) { [math]::Round(($used / $size) * 100, 1) } else { 0 }
      }
    })
  } catch {}

  try {
    $script:firewallCache = @(Get-NetFirewallProfile | ForEach-Object {
      @{
        name = $_.Name
        enabled = [bool]($_.Enabled -eq 1 -or $_.Enabled -eq $true)
      }
    })
  } catch {}
}

Refresh-SlowMeta

while ($true) {
  $now = [DateTime]::UtcNow
  $dt = ($now - $prevTick).TotalSeconds
  if ($dt -le 0.05) { $dt = 1.0 }
  $prevTick = $now
  $tickCount++

  if ($tickCount % 10 -eq 0) {
    Refresh-SlowMeta
  }

  $cpuPct = if ($cpuTotalCounter) { [math]::Round([math]::Min(100, [math]::Max(0, $cpuTotalCounter.NextValue())), 1) } else { 0 }
  $diskReadBps = if ($diskReadCounter) { [math]::Round([math]::Max(0, $diskReadCounter.NextValue()), 0) } else { 0 }
  $diskWriteBps = if ($diskWriteCounter) { [math]::Round([math]::Max(0, $diskWriteCounter.NextValue()), 0) } else { 0 }
  $diskActivePct = if ($diskTimeCounter) { [math]::Round([math]::Min(100, [math]::Max(0, $diskTimeCounter.NextValue())), 1) } else { 0 }
  $memAvail = if ($memAvailCounter) { [double]$memAvailCounter.NextValue() } else { 0 }
  $memCommit = if ($memCommitCounter) { [double]$memCommitCounter.NextValue() } else { 0 }
  $memCommitLimit = if ($memCommitLimitCounter) { [double]$memCommitLimitCounter.NextValue() } else { 0 }
  $memCache = if ($memCacheCounter) { [double]$memCacheCounter.NextValue() } else { 0 }
  $ctxSwitches = if ($ctxSwitchCounter) { [math]::Round($ctxSwitchCounter.NextValue(), 0) } else { 0 }

  $procs = [System.Diagnostics.Process]::GetProcesses()
  $procCount = $procs.Length
  $threadCount = 0
  $handleCount = 0
  foreach ($p in $procs) {
    try {
      $threadCount += $p.Threads.Count
      $handleCount += $p.HandleCount
    } catch {}
  }

  $adapters = @()
  $totalRxBps = 0.0
  $totalTxBps = 0.0

  [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | ForEach-Object {
    try {
      $id = $_.Id
      $name = $_.Name
      $desc = $_.Description
      $type = $_.NetworkInterfaceType.ToString()
      $status = $_.OperationalStatus.ToString()
      $speed = [double]$_.Speed
      $macRaw = $_.GetPhysicalAddress().ToString()
      $mac = if ($macRaw -and $macRaw.Length -eq 12) { ($macRaw -replace '(.{2})(?=.)', '$1:').ToLower() } else { $macRaw }
      $st = $_.GetIPStatistics()
      $rx = [double]$st.BytesReceived
      $tx = [double]$st.BytesSent
      $rxPkts = [double]$st.UnicastPacketsReceived
      $txPkts = [double]$st.UnicastPacketsSent
      $rxErr = [double]$st.IncomingPacketsWithErrors
      $txErr = [double]$st.OutgoingPacketsWithErrors

      $rxBps = 0.0
      $txBps = 0.0
      if ($prevNet.ContainsKey($id)) {
        $dRx = $rx - $prevNet[$id].rx
        $dTx = $tx - $prevNet[$id].tx
        if ($dRx -ge 0) { $rxBps = $dRx / $dt }
        if ($dTx -ge 0) { $txBps = $dTx / $dt }
      }
      $prevNet[$id] = @{ rx = $rx; tx = $tx }

      if ($type -ne 'Loopback' -and $status -eq 'Up') {
        $totalRxBps += $rxBps
        $totalTxBps += $txBps
      }

      $meta = $netMeta[$name]
      $ipProps = $_.GetIPProperties()
      $mtu = 0
      try { $mtu = $ipProps.GetIPv4Properties().Mtu } catch {}

      $adapters += @{
        id = $id
        name = $name
        desc = $desc
        type = $type
        status = $status
        speed = $speed
        mac = $mac
        mtu = $mtu
        rxBytes = $rx
        txBytes = $tx
        rxBps = [math]::Round($rxBps, 1)
        txBps = [math]::Round($txBps, 1)
        rxPkts = $rxPkts
        txPkts = $txPkts
        errors = $rxErr + $txErr
        ifIndex = if ($meta) { $meta.ifIndex } else { 0 }
        ipv4 = if ($meta) { $meta.ipv4 } else { @() }
        ipv6 = if ($meta) { $meta.ipv6 } else { @() }
        gateway = if ($meta) { $meta.gateway } else { @() }
        dns = if ($meta) { $meta.dns } else { @() }
      }
    } catch {}
  }

  $tcpCounts = @{ established = 0; listen = 0; timeWait = 0; total = 0 }
  try {
    $ipGlobal = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
    $conns = $ipGlobal.GetActiveTcpConnections()
    $listeners = $ipGlobal.GetActiveTcpListeners()
    $tcpCounts.listen = $listeners.Length
    foreach ($c in $conns) {
      $tcpCounts.total++
      if ($c.State -eq [System.Net.NetworkInformation.TcpState]::Established) { $tcpCounts.established++ }
      elseif ($c.State -eq [System.Net.NetworkInformation.TcpState]::TimeWait) { $tcpCounts.timeWait++ }
    }
  } catch {}

  $payload = @{
    ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    cpuPct = $cpuPct
    ctxSwitches = $ctxSwitches
    memAvail = $memAvail
    memCommit = $memCommit
    memCommitLimit = $memCommitLimit
    memCache = $memCache
    diskReadBps = $diskReadBps
    diskWriteBps = $diskWriteBps
    diskActivePct = $diskActivePct
    procCount = $procCount
    threadCount = $threadCount
    handleCount = $handleCount
    totalRxBps = [math]::Round($totalRxBps, 1)
    totalTxBps = [math]::Round($totalTxBps, 1)
    tcp = $tcpCounts
    adapters = $adapters
    disks = $disksCache
    firewall = $firewallCache
  }

  $json = $payload | ConvertTo-Json -Depth 5 -Compress
  [Console]::WriteLine($json)
  Start-Sleep -Milliseconds 950
}
