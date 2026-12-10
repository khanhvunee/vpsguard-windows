# VPSGUARD NX25 — Windows VPS Monitor & Control Panel

A real-time, Keenetic NX31-inspired monitoring and full administration web panel for **Windows VPS / Windows Server** (bilingual **English / Tiếng Việt**, responsive on desktop & mobile).

> Looking for the Linux version? See **[vpsguard-linux](https://github.com/khanhvunee/vpsguard-linux)**.

## Key Features
- **Real-time 1-Second Telemetry (WebSocket)**:
  - **Network**: Download / Upload (`bit/s`), total RX/TX bytes, 3-minute rolling traffic totals, IPv4/IPv6, Gateway, Subnet Mask, MTU, MAC, Link Speed, DNS.
  - **CPU & Memory**: Total CPU % + per-core utilization, Processes/Threads/Handles, Context Switches/s, Physical RAM, System Cache, Commit Charge.
  - **Disk I/O & Storage**: Real-time Read/Write throughput (`B/s`, `MB/s`), % active time, Logical Volumes (`C:\`, etc.).
  - **TCP Connections & Alerts**: Live `ESTABLISHED`, `LISTEN`, `TIME_WAIT` counters and configurable threshold alerts.
- **System Info (A–Z)**: OS/Build, Hardware/BIOS/Motherboard, Hypervisor detection, CPU & Physical Memory DIMMs, Physical/Logical Disks, GPUs, IPv4 Routing Table, Hotfixes (KB), Windows Defender/RDP/UAC status, Startup commands, Environment Variables (sensitive keys masked), JSON export.
- **Full VPS Management**:
  - Network Adapters (Enable/Disable NIC, Configure DNS, Flush DNS Cache)
  - Active TCP/UDP Connections + 1-click IP Block / Kill Process
  - Network Diagnostics (`Ping`, `TCP Port Check`, `DNS Lookup`, `Traceroute`)
  - Processes Manager (Search, Sort, Kill Process)
  - Windows Services Control (`Start`, `Stop`, `Restart`)
  - Windows Firewall (Profile switches, Add/Toggle/Delete rules)
  - Users & RDP Sessions (Disconnect/Logoff RDP, Enable/Disable local accounts)
  - Event Logs (`System`, `Application`, `Security`) + Admin Quick PowerShell Console
  - Maintenance & Power (Clear Temp, Restart/Shutdown VPS)
- **Security & Authentication**:
  - First-run Admin Setup Wizard (no hardcoded default credentials)
  - `scrypt` password hashing + `HttpOnly; SameSite=Strict` HMAC-SHA256 cookies + CSRF (`X-CSRF-Token`)
  - Optional **2FA / TOTP** (Google Authenticator / Authy compatible with QR code)
  - Brute-force rate limiting & lockout + CIDR IP Allowlist + Session Revocation + Audit Log

---

## Quick Install (1-Click Standalone Setup)
Download **`VPSGuard-Setup.exe`** from **[Releases](https://github.com/khanhvunee/vpsguard-windows/releases/latest)** and run it as Administrator.
- **Zero dependencies**: Node.js is bundled inside the installer.
- Bilingual GUI wizard (**Tiếng Việt / English**).
- Automatically opens the chosen port in Windows Firewall and registers auto-start on boot (`VPSGuardNX25` Scheduled Task).

## Run from Source
Requires Node.js >= 18 on Windows:
```powershell
git clone https://github.com/khanhvunee/vpsguard-windows.git
cd vpsguard-windows
npm install
npm start
```
Then open `http://localhost:3080` in your browser to create your first Admin account.

### Build Standalone Installer
```powershell
npm run build-setup
```

## License
MIT License — see [LICENSE](LICENSE).
