param(
  [Parameter(Mandatory=$true)][string]$Action,
  [string]$PayloadB64 = ""
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$payload = @{}
if ($PayloadB64) {
  try {
    $jsonStr = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PayloadB64))
    $parsed = $jsonStr | ConvertFrom-Json
    foreach ($p in $parsed.PSObject.Properties) {
      $payload[$p.Name] = $p.Value
    }
  } catch {
    Write-Output (@{ ok = $false; error = "Invalid payload" } | ConvertTo-Json -Compress)
    exit 0
  }
}

function Out-Json($obj) {
  [Console]::WriteLine(($obj | ConvertTo-Json -Depth 6 -Compress))
}

function Safe-Date($d) {
  if ($null -eq $d) { return $null }
  try { return ([DateTime]$d).ToString("o") } catch { return "$d" }
}

try {
  switch ($Action) {
    "system-az" {
      $os = Get-CimInstance Win32_OperatingSystem | Select-Object -First 1
      $cs = Get-CimInstance Win32_ComputerSystem | Select-Object -First 1
      $bios = Get-CimInstance Win32_BIOS | Select-Object -First 1
      $board = Get-CimInstance Win32_BaseBoard | Select-Object -First 1
      $cpus = @(Get-CimInstance Win32_Processor | ForEach-Object {
        @{
          name = $_.Name
          manufacturer = $_.Manufacturer
          socket = $_.SocketDesignation
          cores = $_.NumberOfCores
          logical = $_.NumberOfLogicalProcessors
          maxClockMhz = $_.MaxClockSpeed
          currentClockMhz = $_.CurrentClockSpeed
          l2CacheKb = $_.L2CacheSize
          l3CacheKb = $_.L3CacheSize
          virtEnabled = $_.VirtualizationFirmwareEnabled
          processorId = $_.ProcessorId
        }
      })
      $memModules = @(Get-CimInstance Win32_PhysicalMemory | ForEach-Object {
        @{
          bank = $_.BankLabel
          locator = $_.DeviceLocator
          capacity = [double]$_.Capacity
          speedMhz = $_.Speed
          manufacturer = $_.Manufacturer
          partNumber = if ($_.PartNumber) { "$($_.PartNumber)".Trim() } else { "" }
        }
      })
      $physDisks = @()
      try {
        $physDisks = @(Get-PhysicalDisk | ForEach-Object {
          @{
            name = $_.FriendlyName
            mediaType = $_.MediaType.ToString()
            busType = $_.BusType.ToString()
            size = [double]$_.Size
            health = $_.HealthStatus.ToString()
            status = $_.OperationalStatus.ToString()
            serial = $_.SerialNumber
          }
        })
      } catch {
        $physDisks = @(Get-CimInstance Win32_DiskDrive | ForEach-Object {
          @{
            name = $_.Model
            mediaType = $_.MediaType
            busType = $_.InterfaceType
            size = [double]$_.Size
            health = $_.Status
            status = $_.Status
            serial = $_.SerialNumber
          }
        })
      }
      $logicalDisks = @(Get-CimInstance Win32_LogicalDisk | ForEach-Object {
        @{
          device = $_.DeviceID
          label = $_.VolumeName
          fs = $_.FileSystem
          driveType = $_.DriveType
          size = [double]$_.Size
          free = [double]$_.FreeSpace
        }
      })
      $gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object {
        @{
          name = $_.Name
          ram = [double]$_.AdapterRAM
          driver = $_.DriverVersion
          mode = $_.VideoModeDescription
        }
      })
      $hotfixes = @(Get-HotFix | Sort-Object -Property InstalledOn -Descending | Select-Object -First 20 | ForEach-Object {
        @{
          id = $_.HotFixID
          desc = $_.Description
          installedOn = Safe-Date $_.InstalledOn
          installedBy = $_.InstalledBy
        }
      })
      $routes = @(Get-NetRoute -AddressFamily IPv4 | Sort-Object -Property RouteMetric | Select-Object -First 25 | ForEach-Object {
        @{
          dest = $_.DestinationPrefix
          nextHop = $_.NextHop
          iface = $_.InterfaceAlias
          metric = $_.RouteMetric
        }
      })
      $startup = @(Get-CimInstance Win32_StartupCommand | Select-Object -First 25 | ForEach-Object {
        @{
          name = $_.Name
          command = $_.Command
          location = $_.Location
          user = $_.User
        }
      })
      $defender = $null
      try {
        $mp = Get-MpComputerStatus
        $defender = @{
          antivirusEnabled = $mp.AntivirusEnabled
          realtimeProtection = $mp.RealTimeProtectionEnabled
          signatureVersion = $mp.AntivirusSignatureVersion
          lastUpdated = Safe-Date $mp.AntivirusSignatureLastUpdated
        }
      } catch {}

      $rdpInfo = @{ enabled = $true; port = 3389; nla = $true }
      try {
        $ts = Get-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server"
        $rdpTcp = Get-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp"
        $rdpInfo.enabled = ($ts.fDenyTSConnections -eq 0)
        $rdpInfo.port = $rdpTcp.PortNumber
        $rdpInfo.nla = ($rdpTcp.UserAuthentication -eq 1)
      } catch {}

      $uacEnabled = $true
      try {
        $uac = Get-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System"
        $uacEnabled = ($uac.EnableLUA -eq 1)
      } catch {}

      $envVars = @()
      Get-ChildItem Env: | Sort-Object Name | ForEach-Object {
        $val = $_.Value
        if ($_.Name -match 'PASS|SECRET|TOKEN|KEY|AUTH|CRED|PWD') {
          $val = '********'
        }
        $envVars += @{ name = $_.Name; value = $val }
      }

      Out-Json @{
        ok = $true
        data = @{
          os = @{
            caption = $os.Caption
            version = $os.Version
            build = $os.BuildNumber
            arch = $os.OSArchitecture
            hostname = $os.CSName
            installDate = Safe-Date $os.InstallDate
            lastBoot = Safe-Date $os.LastBootUpTime
            serial = $os.SerialNumber
            registeredUser = $os.RegisteredUser
            winDir = $os.WindowsDirectory
            tz = [System.TimeZoneInfo]::Local.DisplayName
            locale = [System.Globalization.CultureInfo]::CurrentCulture.Name
          }
          hardware = @{
            manufacturer = $cs.Manufacturer
            model = $cs.Model
            systemType = $cs.SystemType
            domain = $cs.Domain
            partOfDomain = $cs.PartOfDomain
            totalRam = [double]$cs.TotalPhysicalMemory
            sockets = $cs.NumberOfProcessors
            logicalCpus = $cs.NumberOfLogicalProcessors
            hypervisor = $cs.HypervisorPresent
            biosVendor = $bios.Manufacturer
            biosVersion = $bios.SMBIOSBIOSVersion
            biosDate = Safe-Date $bios.ReleaseDate
            biosSerial = $bios.SerialNumber
            boardVendor = $board.Manufacturer
            boardProduct = $board.Product
          }
          cpus = $cpus
          memoryModules = $memModules
          physicalDisks = $physDisks
          logicalDisks = $logicalDisks
          gpus = $gpus
          hotfixes = $hotfixes
          routes = $routes
          startup = $startup
          security = @{
            defender = $defender
            rdp = $rdpInfo
            uacEnabled = $uacEnabled
          }
          env = $envVars
        }
      }
    }

    "processes" {
      $procs = @(Get-CimInstance Win32_Process | ForEach-Object {
        $p = $_
        @{
          pid = [int]$p.ProcessId
          ppid = [int]$p.ParentProcessId
          name = $p.Name
          threads = [int]$p.ThreadCount
          handles = [int]$p.HandleCount
          memBytes = [double]$p.WorkingSetSize
          privateBytes = [double]$p.PrivatePageCount
          cpuTime = [math]::Round(([double]$p.KernelModeTime + [double]$p.UserModeTime) / 10000000.0, 2)
          path = $p.ExecutablePath
          cmd = if ($p.CommandLine -and $p.CommandLine.Length -gt 200) { $p.CommandLine.Substring(0, 200) + "..." } else { $p.CommandLine }
        }
      }) | Sort-Object -Property memBytes -Descending
      Out-Json @{ ok = $true; data = $procs }
    }

    "kill-process" {
      $targetPid = [int]$payload["pid"]
      if ($targetPid -le 4) { throw "Cannot terminate critical system process (PID <= 4)" }
      Stop-Process -Id $targetPid -Force
      Out-Json @{ ok = $true; message = "Process $targetPid terminated" }
    }

    "services" {
      $svcs = @(Get-CimInstance Win32_Service | Select-Object Name, DisplayName, State, StartMode, ProcessId, PathName, StartName | Sort-Object DisplayName | ForEach-Object {
        @{
          name = $_.Name
          displayName = $_.DisplayName
          state = $_.State
          startMode = $_.StartMode
          pid = $_.ProcessId
          path = $_.PathName
          account = $_.StartName
        }
      })
      Out-Json @{ ok = $true; data = $svcs }
    }

    "service-action" {
      $name = [string]$payload["name"]
      $op = [string]$payload["op"]
      if (-not $name -or $name -notmatch '^[a-zA-Z0-9_.\- ]+$') { throw "Invalid service name" }
      $svc = Get-Service -Name $name -ErrorAction Stop
      switch ($op) {
        "start" { Start-Service -Name $svc.Name }
        "stop" { Stop-Service -Name $svc.Name -Force }
        "restart" { Restart-Service -Name $svc.Name -Force }
        "auto" { Set-Service -Name $svc.Name -StartupType Automatic }
        "manual" { Set-Service -Name $svc.Name -StartupType Manual }
        "disabled" { Set-Service -Name $svc.Name -StartupType Disabled }
        default { throw "Unsupported service operation" }
      }
      $updated = Get-Service -Name $svc.Name
      Out-Json @{ ok = $true; state = $updated.Status.ToString(); startType = $updated.StartType.ToString() }
    }

    "connections" {
      $procMap = @{}
      Get-Process | ForEach-Object { $procMap[$_.Id] = $_.ProcessName }
      $tcp = @(Get-NetTCPConnection | ForEach-Object {
        $pName = $procMap[[int]$_.OwningProcess]
        @{
          proto = "TCP"
          localAddr = $_.LocalAddress
          localPort = $_.LocalPort
          remoteAddr = $_.RemoteAddress
          remotePort = $_.RemotePort
          state = $_.State.ToString()
          pid = $_.OwningProcess
          process = if ($pName) { $pName } else { "System" }
        }
      })
      $udp = @(Get-NetUDPEndpoint | ForEach-Object {
        $pName = $procMap[[int]$_.OwningProcess]
        @{
          proto = "UDP"
          localAddr = $_.LocalAddress
          localPort = $_.LocalPort
          remoteAddr = "*"
          remotePort = 0
          state = "Listen"
          pid = $_.OwningProcess
          process = if ($pName) { $pName } else { "System" }
        }
      })
      Out-Json @{ ok = $true; data = @($tcp + $udp) }
    }

    "firewall" {
      $profiles = @(Get-NetFirewallProfile | ForEach-Object {
        @{
          name = $_.Name
          enabled = [bool]($_.Enabled -eq 1 -or $_.Enabled -eq $true)
          defaultInbound = $_.DefaultInboundAction.ToString()
          defaultOutbound = $_.DefaultOutboundAction.ToString()
        }
      })
      $fw = New-Object -ComObject HNetCfg.FwPolicy2
      $protoMap = @{ 6 = "TCP"; 17 = "UDP"; 256 = "Any"; 1 = "ICMPv4"; 58 = "ICMPv6"; 47 = "GRE" }
      $rules = @($fw.Rules | Sort-Object -Property Enabled -Descending | Select-Object -First 400 | ForEach-Object {
        $pNum = [int]$_.Protocol
        $pStr = if ($protoMap.ContainsKey($pNum)) { $protoMap[$pNum] } else { "$pNum" }
        @{
          name = $_.Name
          displayName = $_.Name
          direction = if ($_.Direction -eq 1) { "Inbound" } else { "Outbound" }
          action = if ($_.Action -eq 1) { "Allow" } else { "Block" }
          enabled = [bool]$_.Enabled
          profile = "$($_.Profiles)"
          protocol = $pStr
          localPort = if ($_.LocalPorts) { $_.LocalPorts } else { "Any" }
          remoteAddr = if ($_.RemoteAddresses) { $_.RemoteAddresses } else { "Any" }
        }
      })
      Out-Json @{ ok = $true; profiles = $profiles; rules = $rules }
    }

    "firewall-profile" {
      $profileName = [string]$payload["profile"]
      $enabled = [bool]$payload["enabled"]
      if ($profileName -notin @("Domain","Private","Public")) { throw "Invalid profile" }
      Set-NetFirewallProfile -Profile $profileName -Enabled $(if ($enabled) { "True" } else { "False" })
      Out-Json @{ ok = $true }
    }

    "firewall-rule-add" {
      $displayName = [string]$payload["displayName"]
      $direction = [string]$payload["direction"]
      $action = [string]$payload["action"]
      $protocol = [string]$payload["protocol"]
      $localPort = [string]$payload["localPort"]
      $remoteAddress = [string]$payload["remoteAddress"]
      if (-not $displayName -or $displayName.Length -gt 80) { throw "Invalid rule name" }
      if ($direction -notin @("Inbound","Outbound")) { throw "Invalid direction" }
      if ($action -notin @("Allow","Block")) { throw "Invalid action" }
      if ($protocol -notin @("TCP","UDP","Any")) { throw "Invalid protocol" }

      $params = @{
        DisplayName = $displayName
        Direction = $direction
        Action = $action
        Enabled = "True"
        Profile = "Any"
      }
      if ($protocol -ne "Any") {
        $params["Protocol"] = $protocol
        if ($localPort -and $localPort -match '^[0-9,\-]+$') {
          $params["LocalPort"] = $localPort
        }
      }
      if ($remoteAddress -and $remoteAddress -ne "Any") {
        if ($remoteAddress -notmatch '^[0-9a-fA-F.:/,]+$') { throw "Invalid remote IP/CIDR" }
        $params["RemoteAddress"] = $remoteAddress
      }
      New-NetFirewallRule @params | Out-Null
      Out-Json @{ ok = $true }
    }

    "firewall-rule-toggle" {
      $name = [string]$payload["name"]
      $enabled = [bool]$payload["enabled"]
      if (-not $name) { throw "Missing rule name" }
      $fw = New-Object -ComObject HNetCfg.FwPolicy2
      $matched = $false
      foreach ($r in $fw.Rules) {
        if ($r.Name -eq $name) {
          $r.Enabled = $enabled
          $matched = $true
          break
        }
      }
      if (-not $matched) {
        if ($enabled) { Enable-NetFirewallRule -Name $name }
        else { Disable-NetFirewallRule -Name $name }
      }
      Out-Json @{ ok = $true }
    }

    "firewall-rule-delete" {
      $name = [string]$payload["name"]
      if (-not $name) { throw "Missing rule name" }
      $fw = New-Object -ComObject HNetCfg.FwPolicy2
      $fw.Rules.Remove($name)
      Out-Json @{ ok = $true }
    }

    "nic-toggle" {
      $name = [string]$payload["name"]
      $enabled = [bool]$payload["enabled"]
      if (-not $name) { throw "Missing adapter name" }
      if ($enabled) { Enable-NetAdapter -Name $name -Confirm:$false }
      else { Disable-NetAdapter -Name $name -Confirm:$false }
      Out-Json @{ ok = $true }
    }

    "nic-dns" {
      $name = [string]$payload["name"]
      $dnsList = @($payload["dns"] | Where-Object { $_ -match '^[0-9a-fA-F.:]+$' })
      if (-not $name) { throw "Missing adapter name" }
      if ($dnsList.Count -eq 0) {
        Set-DnsClientServerAddress -InterfaceAlias $name -ResetServerAddresses
      } else {
        Set-DnsClientServerAddress -InterfaceAlias $name -ServerAddresses $dnsList
      }
      Out-Json @{ ok = $true }
    }

    "flush-dns" {
      Clear-DnsClientCache
      Out-Json @{ ok = $true; message = "DNS cache cleared" }
    }

    "users-rdp" {
      $users = @(Get-LocalUser | ForEach-Object {
        @{
          name = $_.Name
          enabled = $_.Enabled
          description = $_.Description
          lastLogon = Safe-Date $_.LastLogon
          passwordRequired = $_.PasswordRequired
          sid = $_.SID.Value
        }
      })
      $sessions = @()
      try {
        $raw = qwinsta 2>$null
        foreach ($line in $raw) {
          if ($line -match '^\s*SESSIONNAME' -or -not $line.Trim()) { continue }
          $clean = $line.TrimStart('>')
          if ($clean -match '^(\S*)\s+(\S+)\s+(\d+)\s+(\S+)(?:\s+(\S+))?' -or $clean -match '^\s+(\S*)\s+(\d+)\s+(Disc|Listen|Down|Active)\s*(.*)$') {
            $parts = ($clean -replace '\s{2,}', '|').Split('|') | Where-Object { $_ -ne '' }
            if ($parts.Count -ge 3) {
              # Standard qwinsta format: [SESSIONNAME] [USERNAME] ID STATE [TYPE]
              $idIdx = -1
              for ($i = 0; $i -lt $parts.Count; $i++) {
                if ($parts[$i] -match '^\d+$') { $idIdx = $i; break }
              }
              if ($idIdx -ge 0) {
                $sessName = if ($idIdx -ge 1) { $parts[0].Trim() } else { "" }
                $userName = if ($idIdx -ge 2) { $parts[1].Trim() } else { "" }
                $sessId = [int]$parts[$idIdx]
                $state = if ($idIdx + 1 -lt $parts.Count) { $parts[$idIdx + 1].Trim() } else { "" }
                $sessions += @{
                  sessionName = $sessName
                  username = $userName
                  id = $sessId
                  state = $state
                }
              }
            }
          }
        }
      } catch {}
      Out-Json @{ ok = $true; users = $users; sessions = $sessions }
    }

    "rdp-action" {
      $op = [string]$payload["op"]
      if ($op -eq "logoff") {
        $id = [int]$payload["id"]
        logoff $id
      } elseif ($op -eq "disconnect") {
        $id = [int]$payload["id"]
        tsdiscon $id
      } elseif ($op -eq "enable-user") {
        $u = [string]$payload["username"]
        Enable-LocalUser -Name $u
      } elseif ($op -eq "disable-user") {
        $u = [string]$payload["username"]
        Disable-LocalUser -Name $u
      } else {
        throw "Unsupported RDP/user operation"
      }
      Out-Json @{ ok = $true }
    }

    "event-logs" {
      $logName = [string]$payload["logName"]
      if ($logName -notin @("System","Application","Security")) { $logName = "System" }
      $limit = [int]($payload["limit"])
      if ($limit -le 0 -or $limit -gt 150) { $limit = 60 }
      $events = @(Get-WinEvent -LogName $logName -MaxEvents $limit -ErrorAction SilentlyContinue | ForEach-Object {
        $msg = $_.Message
        if ($msg -and $msg.Length -gt 300) { $msg = $msg.Substring(0, 300) + "..." }
        @{
          time = Safe-Date $_.TimeCreated
          id = $_.Id
          level = $_.LevelDisplayName
          provider = $_.ProviderName
          message = $msg
        }
      })
      Out-Json @{ ok = $true; data = $events }
    }

    "net-diag" {
      $tool = [string]$payload["tool"]
      $target = [string]$payload["target"]
      $port = [int]$payload["port"]
      if (-not $target -or $target -notmatch '^[a-zA-Z0-9.\-:]+$') { throw "Invalid target host/IP" }
      $output = ""
      switch ($tool) {
        "ping" {
          $output = (ping.exe -n 4 $target | Out-String)
        }
        "tracert" {
          $output = (tracert.exe -d -h 15 -w 1000 $target | Out-String)
        }
        "dns" {
          $output = (Resolve-DnsName -Name $target -ErrorAction Stop | Format-Table -AutoSize | Out-String)
        }
        "port" {
          if ($port -lt 1 -or $port -gt 65535) { throw "Invalid TCP port" }
          $res = Test-NetConnection -ComputerName $target -Port $port -InformationLevel Detailed
          $output = ($res | Out-String)
        }
        default { throw "Unsupported diagnostic tool" }
      }
      Out-Json @{ ok = $true; output = $output }
    }

    "power-action" {
      $op = [string]$payload["op"]
      switch ($op) {
        "clear-temp" {
          $deleted = 0
          Get-ChildItem -Path $env:TEMP -Force -ErrorAction SilentlyContinue | ForEach-Object {
            try { Remove-Item $_.FullName -Recurse -Force -ErrorAction Stop; $deleted++ } catch {}
          }
          Out-Json @{ ok = $true; message = "Cleaned $deleted temp items" }
        }
        "restart" {
          shutdown.exe /r /t 5 /c "Restart requested from VPSGuard Web Panel"
          Out-Json @{ ok = $true; message = "VPS restarting in 5 seconds" }
        }
        "shutdown" {
          shutdown.exe /s /t 5 /c "Shutdown requested from VPSGuard Web Panel"
          Out-Json @{ ok = $true; message = "VPS shutting down in 5 seconds" }
        }
        default { throw "Unsupported power operation" }
      }
    }

    "quick-shell" {
      $cmd = [string]$payload["command"]
      if (-not $cmd) { throw "Empty command" }
      $sb = [scriptblock]::Create($cmd)
      $out = (& $sb 2>&1 | Out-String)
      Out-Json @{ ok = $true; output = $out }
    }

    default {
      Out-Json @{ ok = $false; error = "Unknown action: $Action" }
    }
  }
} catch {
  Out-Json @{ ok = $false; error = $_.Exception.Message }
}
