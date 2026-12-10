const { spawn, execFile } = require('child_process');
const EventEmitter = require('events');
const os = require('os');
const path = require('path');
const { ROOT_DIR } = require('./config');

const DAEMON_SCRIPT = path.join(ROOT_DIR, 'scripts', 'telemetry-daemon.ps1');
const OPS_SCRIPT = path.join(ROOT_DIR, 'scripts', 'ps-ops.ps1');

const HISTORY_LIMIT = 180; // 3 minutes of 1-second samples

class TelemetryService extends EventEmitter {
  constructor(getSettings) {
    super();
    this.getSettings = getSettings;
    this.proc = null;
    this.stopping = false;
    this.latest = null;
    this.history = [];
    this.alerts = [];
    this.prevCpus = os.cpus();
    this.systemAzCache = null;
    this.systemAzAt = 0;
    this.lastAlertTimes = {};
  }

  start() {
    this.stopping = false;
    this.#spawnDaemon();
  }

  stop() {
    this.stopping = true;
    if (this.proc) {
      try { this.proc.kill(); } catch {}
      this.proc = null;
    }
  }

  #computePerCoreCpu() {
    const current = os.cpus();
    const cores = [];
    for (let i = 0; i < current.length; i++) {
      const prev = this.prevCpus[i] || current[i];
      const cur = current[i];
      const prevTotal = Object.values(prev.times).reduce((a, b) => a + b, 0);
      const curTotal = Object.values(cur.times).reduce((a, b) => a + b, 0);
      const totalDiff = Math.max(1, curTotal - prevTotal);
      const idleDiff = Math.max(0, cur.times.idle - prev.times.idle);
      const pct = Math.max(0, Math.min(100, ((totalDiff - idleDiff) / totalDiff) * 100));
      cores.push({
        core: i,
        speedMhz: cur.speed,
        pct: Math.round(pct * 10) / 10,
      });
    }
    this.prevCpus = current;
    return cores;
  }

  #spawnDaemon() {
    if (this.stopping) return;
    const ps = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', DAEMON_SCRIPT],
      { windowsHide: true }
    );
    this.proc = ps;

    let buf = '';
    ps.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const data = JSON.parse(trimmed);
          this.#handleTick(data);
        } catch {
          // ignore partial/malformed line
        }
      }
    });

    ps.stderr.on('data', () => {
      // suppress noisy non-fatal warnings
    });

    ps.on('exit', () => {
      this.proc = null;
      if (!this.stopping) {
        setTimeout(() => this.#spawnDaemon(), 2000);
      }
    });
  }

  #handleTick(raw) {
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = Math.max(0, totalMem - freeMem);
    const memPct = totalMem > 0 ? Math.round((usedMem / totalMem) * 1000) / 10 : 0;
    const cores = this.#computePerCoreCpu();
    const avgCoreCpu =
      cores.length > 0
        ? Math.round((cores.reduce((s, c) => s + c.pct, 0) / cores.length) * 10) / 10
        : raw.cpuPct;

    const tick = {
      ts: raw.ts || Date.now(),
      hostname: os.hostname(),
      uptimeSec: Math.floor(os.uptime()),
      cpuPct: raw.cpuPct > 0 ? raw.cpuPct : avgCoreCpu,
      cores,
      cpuModel: os.cpus()[0]?.model?.trim() || 'Unknown CPU',
      ctxSwitches: raw.ctxSwitches || 0,
      mem: {
        total: totalMem,
        used: usedMem,
        free: freeMem,
        pct: memPct,
        avail: raw.memAvail || freeMem,
        commit: raw.memCommit || 0,
        commitLimit: raw.memCommitLimit || totalMem,
        cache: raw.memCache || 0,
      },
      disk: {
        readBps: raw.diskReadBps || 0,
        writeBps: raw.diskWriteBps || 0,
        activePct: raw.diskActivePct || 0,
        volumes: Array.isArray(raw.disks) ? raw.disks : [],
      },
      procCount: raw.procCount || 0,
      threadCount: raw.threadCount || 0,
      handleCount: raw.handleCount || 0,
      net: {
        rxBps: raw.totalRxBps || 0,
        txBps: raw.totalTxBps || 0,
        adapters: Array.isArray(raw.adapters) ? raw.adapters : [],
      },
      tcp: raw.tcp || { established: 0, listen: 0, timeWait: 0, total: 0 },
      firewall: Array.isArray(raw.firewall) ? raw.firewall : [],
    };

    this.latest = tick;
    this.history.push({
      ts: tick.ts,
      cpuPct: tick.cpuPct,
      memPct: tick.mem.pct,
      rxBps: tick.net.rxBps,
      txBps: tick.net.txBps,
      diskReadBps: tick.disk.readBps,
      diskWriteBps: tick.disk.writeBps,
    });
    if (this.history.length > HISTORY_LIMIT) {
      this.history.shift();
    }

    this.#checkAlerts(tick);
    this.emit('tick', tick);
  }

  #checkAlerts(tick) {
    const settings = this.getSettings();
    const alertsCfg = settings.alerts || {};
    const now = Date.now();
    const pushAlert = (key, level, messageKey, value, threshold) => {
      if (now - (this.lastAlertTimes[key] || 0) < 60_000) return;
      this.lastAlertTimes[key] = now;
      const entry = {
        id: `${key}-${now}`,
        ts: now,
        level,
        key,
        messageKey,
        value,
        threshold,
      };
      this.alerts.unshift(entry);
      if (this.alerts.length > 50) this.alerts.pop();
    };

    if (tick.cpuPct >= (alertsCfg.cpuThreshold || 90)) {
      pushAlert('cpu_high', 'warn', 'alert_cpu_high', tick.cpuPct, alertsCfg.cpuThreshold);
    }
    if (tick.mem.pct >= (alertsCfg.ramThreshold || 90)) {
      pushAlert('ram_high', 'warn', 'alert_ram_high', tick.mem.pct, alertsCfg.ramThreshold);
    }
    const netMbps = ((tick.net.rxBps + tick.net.txBps) * 8) / 1_000_000;
    if (netMbps >= (alertsCfg.netMbpsThreshold || 5000)) {
      pushAlert('net_high', 'info', 'alert_net_high', Math.round(netMbps), alertsCfg.netMbpsThreshold);
    }
    for (const v of tick.disk.volumes) {
      if (v.pct >= (alertsCfg.diskThreshold || 90)) {
        pushAlert(`disk_${v.device}`, 'crit', 'alert_disk_high', `${v.device} ${v.pct}%`, alertsCfg.diskThreshold);
      }
    }
  }

  runOp(action, payload = {}, timeoutMs = 25000) {
    return new Promise((resolve, reject) => {
      const b64 = Buffer.from(JSON.stringify(payload || {}), 'utf8').toString('base64');
      const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', OPS_SCRIPT, '-Action', action];
      if (b64) args.push('-PayloadB64', b64);

      execFile(
        'powershell.exe',
        args,
        { windowsHide: true, maxBuffer: 10 * 1024 * 1024, timeout: timeoutMs },
        (err, stdout, stderr) => {
          if (err && !stdout) {
            return reject(new Error(stderr || err.message));
          }
          const lines = (stdout || '').trim().split(/\r?\n/).filter(Boolean);
          const lastLine = lines[lines.length - 1] || '';
          try {
            const parsed = JSON.parse(lastLine);
            resolve(parsed);
          } catch {
            reject(new Error(`Malformed PowerShell response: ${lastLine || stderr}`));
          }
        }
      );
    });
  }

  async getSystemAZ(force = false) {
    const now = Date.now();
    if (!force && this.systemAzCache && now - this.systemAzAt < 60_000) {
      return this.systemAzCache;
    }
    const res = await this.runOp('system-az', {}, 30000);
    if (res && res.ok) {
      this.systemAzCache = res.data;
      this.systemAzAt = now;
      return res.data;
    }
    throw new Error(res?.error || 'Failed to read system info');
  }
}

module.exports = TelemetryService;
