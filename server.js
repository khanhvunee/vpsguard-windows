const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const { ROOT_DIR, loadSettings, saveSettings } = require('./src/config');
const AuthService = require('./src/auth');
const TelemetryService = require('./src/telemetry');

const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const COOKIE_NAME = 'vpsguard_sid';

let settings = loadSettings();
const getSettings = () => settings;

const auth = new AuthService(getSettings);
const telemetry = new TelemetryService(getSettings);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function getClientIp(req) {
  const addr = req.socket?.remoteAddress || '';
  return addr.replace(/^::ffff:/, '');
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

function readJsonBody(req, limitBytes = 1024 * 256) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:;"
  );
}

function buildSetCookie(value, maxAgeSec) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
  ];
  if (typeof maxAgeSec === 'number') parts.push(`Max-Age=${maxAgeSec}`);
  return parts.join('; ');
}

function serveStatic(req, res, urlPath) {
  let cleanPath = urlPath === '/' ? '/index.html' : urlPath;
  cleanPath = path.normalize(cleanPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, cleanPath);
  if ((fullPath !== PUBLIC_DIR && !fullPath.startsWith(PUBLIC_DIR + path.sep)) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    const fallback = path.join(PUBLIC_DIR, 'index.html');
    if (fs.existsSync(fallback)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return fs.createReadStream(fallback).pipe(res);
    }
    res.writeHead(404);
    return res.end('Not found');
  }
  const ext = path.extname(fullPath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=300',
  });
  fs.createReadStream(fullPath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  setSecurityHeaders(res);
  const ip = getClientIp(req);

  if (!auth.isIpAllowed(ip)) {
    return sendJson(res, 403, { ok: false, error: 'Access denied by IP allowlist' });
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;
  const method = req.method.toUpperCase();

  if (!pathname.startsWith('/api/')) {
    return serveStatic(req, res, pathname);
  }

  const cookies = parseCookies(req);
  const session = auth.verifySignedCookie(cookies[COOKIE_NAME]);

  // Public auth endpoints
  if (pathname === '/api/auth/status' && method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      needsSetup: auth.needsSetup(),
      authenticated: Boolean(session),
      user: session ? { id: session.userId, username: session.username, role: session.role } : null,
      csrfToken: session ? session.csrfToken : null,
      panelName: settings.panelName,
      panelModel: settings.panelModel,
      defaultLang: settings.defaultLang,
    });
  }

  if (pathname === '/api/auth/setup' && method === 'POST') {
    if (!auth.needsSetup()) {
      return sendJson(res, 403, { ok: false, error: 'Initial setup already completed' });
    }
    try {
      const body = await readJsonBody(req);
      const user = auth.createUser({
        username: body.username,
        password: body.password,
        role: 'admin',
      });
      const loginRes = auth.login({
        username: body.username,
        password: body.password,
        ip,
        userAgent: req.headers['user-agent'],
      });
      auth.recordAudit({
        actor: user.username,
        ip,
        action: 'AUTH_INITIAL_SETUP',
        status: 'ok',
        details: 'Created primary administrator account',
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          user: loginRes.user,
          csrfToken: loginRes.session.csrfToken,
        },
        { 'Set-Cookie': buildSetCookie(loginRes.cookieValue, settings.sessionTtlHours * 3600) }
      );
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = auth.login({
        username: body.username,
        password: body.password,
        totpCode: body.totpCode,
        ip,
        userAgent: req.headers['user-agent'],
      });
      if (!result.ok) {
        return sendJson(res, result.status || 401, {
          ok: false,
          error: result.error || 'Authentication failed',
          requireTotp: Boolean(result.requireTotp),
          waitSec: result.waitSec,
        });
      }
      return sendJson(
        res,
        200,
        {
          ok: true,
          user: result.user,
          csrfToken: result.session.csrfToken,
        },
        { 'Set-Cookie': buildSetCookie(result.cookieValue, settings.sessionTtlHours * 3600) }
      );
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    if (session) {
      auth.revokeSession(session.id);
      auth.recordAudit({ actor: session.username, ip, action: 'AUTH_LOGOUT', status: 'ok' });
    }
    return sendJson(
      res,
      200,
      { ok: true },
      { 'Set-Cookie': buildSetCookie('', 0) }
    );
  }

  // Require authentication for all remaining endpoints
  if (!session) {
    return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
  }

  // CSRF check on mutating requests
  if (method !== 'GET' && method !== 'HEAD') {
    const csrfHeader = req.headers['x-csrf-token'];
    if (!csrfHeader || csrfHeader !== session.csrfToken) {
      return sendJson(res, 403, { ok: false, error: 'Invalid or missing CSRF token' });
    }
  }

  const requireAdmin = () => {
    if (session.role !== 'admin') {
      sendJson(res, 403, { ok: false, error: 'Administrator privileges required' });
      return false;
    }
    return true;
  };

  try {
    // Auth & Security Management
    if (pathname === '/api/auth/me' && method === 'GET') {
      const fullUser = auth.users.find((u) => u.id === session.userId);
      return sendJson(res, 200, {
        ok: true,
        user: fullUser ? auth.sanitizeUser(fullUser) : null,
        csrfToken: session.csrfToken,
      });
    }

    if (pathname === '/api/auth/password' && method === 'POST') {
      const body = await readJsonBody(req);
      auth.changePassword(session.userId, body.currentPassword, body.newPassword);
      auth.recordAudit({ actor: session.username, ip, action: 'AUTH_PASSWORD_CHANGE', status: 'ok' });
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/auth/totp/begin' && method === 'POST') {
      const data = auth.beginTotpSetup(session.userId);
      const qrDataUrl = await QRCode.toDataURL(data.otpauthUrl, { width: 180, margin: 1 });
      return sendJson(res, 200, { ok: true, ...data, qrDataUrl });
    }

    if (pathname === '/api/auth/totp/enable' && method === 'POST') {
      const body = await readJsonBody(req);
      auth.enableTotp(session.userId, body.code);
      auth.recordAudit({ actor: session.username, ip, action: 'AUTH_2FA_ENABLE', status: 'ok' });
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/auth/totp/disable' && method === 'POST') {
      const body = await readJsonBody(req);
      auth.disableTotp(session.userId, body.password);
      auth.recordAudit({ actor: session.username, ip, action: 'AUTH_2FA_DISABLE', status: 'ok' });
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/auth/sessions' && method === 'GET') {
      return sendJson(res, 200, { ok: true, sessions: auth.listSessions(session.id) });
    }

    if (pathname === '/api/auth/sessions/revoke' && method === 'POST') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      auth.revokeSession(body.sessionId);
      auth.recordAudit({ actor: session.username, ip, action: 'SESSION_REVOKE', target: body.sessionId, status: 'ok' });
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/auth/users' && method === 'GET') {
      if (!requireAdmin()) return;
      return sendJson(res, 200, { ok: true, users: auth.listUsers() });
    }

    if (pathname === '/api/auth/users/create' && method === 'POST') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const created = auth.createUser({ username: body.username, password: body.password, role: body.role });
      auth.recordAudit({
        actor: session.username,
        ip,
        action: 'USER_CREATE',
        target: created.username,
        status: 'ok',
        details: `role=${created.role}`,
      });
      return sendJson(res, 200, { ok: true, user: created });
    }

    if (pathname === '/api/auth/users/delete' && method === 'POST') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      auth.deleteUser(body.userId, session.userId);
      auth.recordAudit({ actor: session.username, ip, action: 'USER_DELETE', target: body.userId, status: 'ok' });
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/auth/audit' && method === 'GET') {
      return sendJson(res, 200, { ok: true, logs: auth.getAuditLogs(150) });
    }

    // Panel Settings
    if (pathname === '/api/settings' && method === 'GET') {
      return sendJson(res, 200, { ok: true, settings });
    }

    if (pathname === '/api/settings' && method === 'POST') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const allowedPatch = {};
      if (typeof body.panelName === 'string' && body.panelName.trim()) allowedPatch.panelName = body.panelName.trim().slice(0, 24);
      if (typeof body.panelModel === 'string' && body.panelModel.trim()) allowedPatch.panelModel = body.panelModel.trim().slice(0, 24);
      if (body.defaultLang === 'en' || body.defaultLang === 'vi') allowedPatch.defaultLang = body.defaultLang;
      if (typeof body.sessionTtlHours === 'number') allowedPatch.sessionTtlHours = Math.max(1, Math.min(168, body.sessionTtlHours));
      if (typeof body.maxLoginAttempts === 'number') allowedPatch.maxLoginAttempts = Math.max(3, Math.min(20, body.maxLoginAttempts));
      if (typeof body.lockoutMinutes === 'number') allowedPatch.lockoutMinutes = Math.max(1, Math.min(120, body.lockoutMinutes));
      if (Array.isArray(body.ipAllowlist)) allowedPatch.ipAllowlist = body.ipAllowlist.map((s) => String(s).trim()).filter(Boolean);
      if (typeof body.allowQuickShell === 'boolean') allowedPatch.allowQuickShell = body.allowQuickShell;
      if (body.alerts && typeof body.alerts === 'object') {
        allowedPatch.alerts = {
          cpuThreshold: Math.max(10, Math.min(100, Number(body.alerts.cpuThreshold) || 90)),
          ramThreshold: Math.max(10, Math.min(100, Number(body.alerts.ramThreshold) || 90)),
          diskThreshold: Math.max(10, Math.min(100, Number(body.alerts.diskThreshold) || 90)),
          netMbpsThreshold: Math.max(10, Math.min(100000, Number(body.alerts.netMbpsThreshold) || 5000)),
        };
      }
      settings = saveSettings(allowedPatch);
      auth.recordAudit({ actor: session.username, ip, action: 'SETTINGS_UPDATE', status: 'ok' });
      return sendJson(res, 200, { ok: true, settings });
    }

    // Telemetry Snapshot
    if (pathname === '/api/telemetry/snapshot' && method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        latest: telemetry.latest,
        history: telemetry.history,
        alerts: telemetry.alerts,
      });
    }

    // System A-Z
    if (pathname === '/api/system-az' && method === 'GET') {
      const force = parsedUrl.searchParams.get('force') === '1';
      const data = await telemetry.getSystemAZ(force);
      return sendJson(res, 200, { ok: true, data });
    }

    // Processes
    if (pathname === '/api/processes' && method === 'GET') {
      const resOp = await telemetry.runOp('processes');
      return sendJson(res, 200, resOp);
    }

    if (pathname === '/api/processes/kill' && method === 'POST') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const pid = Number(body.pid);
      if (!Number.isInteger(pid) || pid <= 4 || pid === process.pid) {
        return sendJson(res, 400, { ok: false, error: 'Protected or invalid PID' });
      }
      const resOp = await telemetry.runOp('kill-process', { pid });
      auth.recordAudit({
        actor: session.username,
        ip,
        action: 'PROCESS_KILL',
        target: `PID ${pid} (${body.name || ''})`,
        status: resOp.ok ? 'ok' : 'fail',
        details: resOp.error || '',
      });
      return sendJson(res, resOp.ok ? 200 : 400, resOp);
    }

    // Services
    if (pathname === '/api/services' && method === 'GET') {
      const resOp = await telemetry.runOp('services');
      return sendJson(res, 200, resOp);
    }

    if (pathname === '/api/services/action' && method === 'POST') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const resOp = await telemetry.runOp('service-action', { name: body.name, op: body.op });
      auth.recordAudit({
        actor: session.username,
        ip,
        action: `SERVICE_${String(body.op || '').toUpperCase()}`,
        target: body.name,
        status: resOp.ok ? 'ok' : 'fail',
        details: resOp.error || '',
      });
      return sendJson(res, resOp.ok ? 200 : 400, resOp);
    }

    // Connections
    if (pathname === '/api/connections' && method === 'GET') {
      const resOp = await telemetry.runOp('connections');
      return sendJson(res, 200, resOp);
    }

    // Firewall
    if (pathname === '/api/firewall' && method === 'GET') {
      const resOp = await telemetry.runOp('firewall');
      return sendJson(res, 200, resOp);
    }

    if (pathname === '/api/firewall/profile' && method === 'POST') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const resOp = await telemetry.runOp('firewall-profile', { profile: body.profile, enabled: Boolean(body.enabled) });
      auth.recordAudit({
        actor: session.username,
        ip,
        action: 'FIREWALL_PROFILE',
        target: `${body.profile}=${body.enabled}`,
        status: resOp.ok ? 'ok' : 'fail',
      });
      return sendJson(res, resOp.ok ? 200 : 400, resOp);
    }

    if (pathname === '/api/firewall/rule/add' && method === 'POST') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const resOp = await telemetry.runOp('firewall-rule-add', body);
      auth.recordAudit({
        actor: session.username,
        ip,
        action: 'FIREWALL_RULE_ADD',
        target: `${body.displayName} (${body.action} ${body.direction} ${body.protocol}:${body.localPort || 'Any'})`,
        status: resOp.ok ? 'ok' : 'fail',
        details: resOp.error || '',
      });
      return sendJson(res, resOp.ok ? 200 : 400, resOp);
    }

    if (pathname === '/api/firewall/rule/toggle' && method === 'POST') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const resOp = await telemetry.runOp('firewall-rule-toggle', { name: body.name, enabled: Boolean(body.enabled) });
      auth.recordAudit({
        actor: session.username,
        ip,
        action: 'FIREWALL_RULE_TOGGLE',
        target: `${body.name}=${body.enabled}`,
        status: resOp.ok ? 'ok' : 'fail',
      });
      return sendJson(res, resOp.ok ? 200 : 400, resOp);
    }

    if (pathname === '/api/firewall/rule/delete' && method === 'POST') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const resOp = await telemetry.runOp('firewall-rule-delete', { name: body.name });
      auth.recordAudit({
        actor: session.username,
        ip,
        action: 'FIREWALL_RULE_DELETE',
        target: body.name,
        status: resOp.ok ? 'ok' : 'fail',
      });
      return sendJson(res, resOp.ok ? 200 : 400, resOp);
    }

    // Network Actions & Diagnostics
    if (pathname === '/api/network/nic-toggle' && method === 'POST') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const resOp = await telemetry.runOp('nic-toggle', { name: body.name, enabled: Boolean(body.enabled) });
      auth.recordAudit({
        actor: session.username,
        ip,
        action: 'NIC_TOGGLE',
        target: `${body.name}=${body.enabled}`,
        status: resOp.ok ? 'ok' : 'fail',
      });
      return sendJson(res, resOp.ok ? 200 : 400, resOp);
    }

    if (pathname === '/api/network/dns' && method === 'POST') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const resOp = await telemetry.runOp('nic-dns', { name: body.name, dns: Array.isArray(body.dns) ? body.dns : [] });
      auth.recordAudit({
        actor: session.username,
        ip,
        action: 'NIC_DNS_UPDATE',
        target: `${body.name}: ${(body.dns || []).join(',') || 'DHCP'}`,
        status: resOp.ok ? 'ok' : 'fail',
      });
      return sendJson(res, resOp.ok ? 200 : 400, resOp);
    }

    if (pathname === '/api/network/flush-dns' && method === 'POST') {
      if (!requireAdmin()) return;
      const resOp = await telemetry.runOp('flush-dns');
      auth.recordAudit({ actor: session.username, ip, action: 'FLUSH_DNS', status: resOp.ok ? 'ok' : 'fail' });
      return sendJson(res, resOp.ok ? 200 : 400, resOp);
    }

    if (pathname === '/api/network/diag' && method === 'POST') {
      const body = await readJsonBody(req);
      const resOp = await telemetry.runOp('net-diag', {
        tool: body.tool,
        target: body.target,
        port: Number(body.port) || 80,
      }, 35000);
      return sendJson(res, resOp.ok ? 200 : 400, resOp);
    }

    // Users & RDP
    if (pathname === '/api/users-rdp' && method === 'GET') {
      const resOp = await telemetry.runOp('users-rdp');
      return sendJson(res, 200, resOp);
    }

    if (pathname === '/api/users-rdp/action' && method === 'POST') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const resOp = await telemetry.runOp('rdp-action', body);
      auth.recordAudit({
        actor: session.username,
        ip,
        action: `RDP_${String(body.op || '').toUpperCase()}`,
        target: body.username || `Session ${body.id}`,
        status: resOp.ok ? 'ok' : 'fail',
        details: resOp.error || '',
      });
      return sendJson(res, resOp.ok ? 200 : 400, resOp);
    }

    // Event Logs
    if (pathname === '/api/event-logs' && method === 'GET') {
      const logName = parsedUrl.searchParams.get('log') || 'System';
      const limit = Number(parsedUrl.searchParams.get('limit')) || 60;
      const resOp = await telemetry.runOp('event-logs', { logName, limit });
      return sendJson(res, 200, resOp);
    }

    // Power & Maintenance
    if (pathname === '/api/power/action' && method === 'POST') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const resOp = await telemetry.runOp('power-action', { op: body.op });
      auth.recordAudit({
        actor: session.username,
        ip,
        action: `POWER_${String(body.op || '').toUpperCase()}`,
        status: resOp.ok ? 'ok' : 'fail',
      });
      return sendJson(res, resOp.ok ? 200 : 400, resOp);
    }

    // Admin Quick PowerShell Console
    if (pathname === '/api/shell/exec' && method === 'POST') {
      if (!requireAdmin()) return;
      if (!settings.allowQuickShell) {
        return sendJson(res, 403, { ok: false, error: 'Quick PowerShell console is disabled in settings' });
      }
      const body = await readJsonBody(req);
      const resOp = await telemetry.runOp('quick-shell', { command: body.command }, 30000);
      auth.recordAudit({
        actor: session.username,
        ip,
        action: 'QUICK_SHELL',
        target: String(body.command || '').slice(0, 120),
        status: resOp.ok ? 'ok' : 'fail',
      });
      return sendJson(res, resOp.ok ? 200 : 400, resOp);
    }

    return sendJson(res, 404, { ok: false, error: 'API route not found' });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: err.message });
  }
});

// WebSocket server with cookie authentication on upgrade
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const ip = getClientIp(req);
  if (!auth.isIpAllowed(ip)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (parsedUrl.pathname !== '/ws') {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }
  const cookies = parseCookies(req);
  const session = auth.verifySignedCookie(cookies[COOKIE_NAME]);
  if (!session) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.sessionId = session.id;
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', (ws) => {
  ws.send(
    JSON.stringify({
      type: 'init',
      latest: telemetry.latest,
      history: telemetry.history,
      alerts: telemetry.alerts,
    })
  );
});

telemetry.on('tick', (tick) => {
  if (wss.clients.size === 0) return;
  const msg = JSON.stringify({
    type: 'tick',
    tick,
    alerts: telemetry.alerts.slice(0, 10),
  });
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(msg);
    }
  }
});

telemetry.start();

server.listen(settings.port, settings.host, () => {
  console.log(`[VPSGuard] Listening on http://${settings.host}:${settings.port}`);
  if (auth.needsSetup()) {
    console.log('[VPSGuard] First-run setup required: open the Web UI to create your Admin account.');
  }
});

process.on('SIGINT', () => {
  telemetry.stop();
  server.close(() => process.exit(0));
});
process.on('SIGTERM', () => {
  telemetry.stop();
  server.close(() => process.exit(0));
});
