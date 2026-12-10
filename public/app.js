(() => {
  const state = {
    lang: localStorage.getItem('vpsguard_lang') || 'vi',
    user: null,
    csrfToken: null,
    needsSetup: false,
    panelName: 'VPSGUARD',
    panelModel: 'NX25',
    activeView: 'dashboard',
    sidebarCollapsed: localStorage.getItem('vpsguard_sidebar') === '1',
    ws: null,
    wsConnected: false,
    latest: null,
    history: [], // { ts, cpuPct, memPct, rxBps, txBps, diskReadBps, diskWriteBps }
    alerts: [],
    utilTab: 'cpu', // 'cpu' | 'ram' | 'disk'
    azTab: 'os',
    azData: null,
    viewCache: {},
    shellHistory: [],
  };

  function t(key) {
    return (window.I18N[state.lang] && window.I18N[state.lang][key]) || window.I18N.en[key] || key;
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtBytes(bytes) {
    const b = Number(bytes) || 0;
    if (b >= 1024 ** 4) return `${(b / 1024 ** 4).toFixed(2)} TB`;
    if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(2)} GB`;
    if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(2)} MB`;
    if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${Math.round(b)} B`;
  }

  function fmtUptime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return d > 0 ? `${d}d ${pad(h)}:${pad(m)}:${pad(r)}` : `${pad(h)}:${pad(m)}:${pad(r)}`;
  }

  function fmtTime(ts) {
    if (!ts) return '--:--:--';
    const d = new Date(ts);
    return d.toTimeString().slice(0, 8);
  }

  function fmtDateTime(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return String(ts);
    return d.toLocaleString(state.lang === 'vi' ? 'vi-VN' : 'en-US');
  }

  function prefixToMask(prefix) {
    const p = Number(prefix);
    if (Number.isNaN(p) || p < 0 || p > 32) return '—';
    const mask = p === 0 ? 0 : (0xffffffff << (32 - p)) >>> 0;
    return [(mask >>> 24) & 255, (mask >>> 16) & 255, (mask >>> 8) & 255, mask & 255].join('.');
  }

  function toast(msg, kind = 'ok') {
    const box = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), 3800);
  }

  async function api(url, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (opts.body && typeof opts.body !== 'string') {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    if (opts.method && opts.method !== 'GET' && state.csrfToken) {
      headers['X-CSRF-Token'] = state.csrfToken;
    }
    const res = await fetch(url, { ...opts, headers, credentials: 'same-origin' });
    const data = await res.json().catch(() => ({ ok: false, error: 'Invalid response' }));
    if (res.status === 401 && !url.startsWith('/api/auth/')) {
      showAuthScreen();
      throw new Error('Session expired');
    }
    if (!res.ok && data.ok === undefined) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  function luIcon(name, size = 15, cls = '') {
    return `<i data-lucide="${esc(name)}" class="lu-icon ${cls}" style="width:${size}px;height:${size}px"></i>`;
  }

  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  function setMobileDrawer(open) {
    const sb = document.getElementById('sidebar');
    const bd = document.getElementById('sidebar-backdrop');
    if (sb) sb.classList.toggle('mobile-open', open);
    if (bd) bd.classList.toggle('hidden', !open);
  }

  function updateCollapseBtn() {
    const btn = document.getElementById('hide-menu-btn');
    if (!btn) return;
    const iconName = state.sidebarCollapsed ? 'panel-left-open' : 'panel-left-close';
    const label = state.sidebarCollapsed ? t('show_menu') : t('hide_menu');
    btn.innerHTML = `${luIcon(iconName, 15)}<span>${esc(label)}</span>`;
    refreshIcons();
  }

  function openModal({ title, html, footerHtml }) {
    document.getElementById('modal-title').textContent = title;
    document.getElementById('modal-body').innerHTML = html;
    document.getElementById('modal-footer').innerHTML = footerHtml || '';
    document.getElementById('modal-backdrop').classList.remove('hidden');
    refreshIcons();
  }

  function closeModal() {
    document.getElementById('modal-backdrop').classList.add('hidden');
  }

  function confirmModal(message, onConfirm, danger = false) {
    openModal({
      title: t('confirm'),
      html: `<p style="margin:0;color:var(--text)">${esc(message)}</p>`,
      footerHtml: `
        <button id="m-cancel" class="btn btn-ghost">${esc(t('cancel'))}</button>
        <button id="m-ok" class="btn ${danger ? 'btn-danger' : 'btn-primary'}">${esc(t('confirm'))}</button>
      `,
    });
    document.getElementById('m-cancel').onclick = closeModal;
    document.getElementById('m-ok').onclick = async () => {
      closeModal();
      await onConfirm();
    };
  }

  // Language switcher
  function applyLang(lang) {
    state.lang = lang;
    localStorage.setItem('vpsguard_lang', lang);
    document.documentElement.lang = lang;
    document.querySelectorAll('[data-lang-switch]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.langSwitch === lang);
    });
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    updateAuthTexts();
    if (state.user) {
      renderSidebar();
      renderActiveView(true);
    }
  }

  function updateAuthTexts() {
    const titleEl = document.getElementById('auth-title');
    const subEl = document.getElementById('auth-subtitle');
    const btnEl = document.getElementById('auth-submit-btn');
    const confirmGrp = document.getElementById('auth-confirm-group');
    if (state.needsSetup) {
      titleEl.textContent = t('setup_title');
      subEl.textContent = t('setup_subtitle');
      btnEl.textContent = t('setup_btn');
      confirmGrp.classList.remove('hidden');
    } else {
      titleEl.textContent = t('login_title');
      subEl.textContent = t('login_subtitle');
      btnEl.textContent = t('login_btn');
      confirmGrp.classList.add('hidden');
    }
  }

  function showAuthScreen() {
    state.user = null;
    if (state.ws) {
      try { state.ws.close(); } catch {}
      state.ws = null;
    }
    document.getElementById('app-shell').classList.add('hidden');
    document.getElementById('auth-screen').classList.remove('hidden');
    document.getElementById('auth-totp-group').classList.add('hidden');
    document.getElementById('auth-error').classList.add('hidden');
    updateAuthTexts();
  }

  function showAppShell() {
    document.getElementById('auth-screen').classList.add('hidden');
    document.getElementById('app-shell').classList.remove('hidden');
    document.getElementById('top-brand-name').textContent = state.panelName;
    document.getElementById('top-brand-model').textContent = state.panelModel;
    document.getElementById('top-username').textContent = `${state.user.username} (${state.user.role})`;
    const sb = document.getElementById('sidebar');
    sb.classList.toggle('collapsed', state.sidebarCollapsed);
    updateCollapseBtn();
    setMobileDrawer(false);
    renderSidebar();
    connectWebSocket();
    loadSnapshotAndRender();
    refreshIcons();
  }

  async function loadSnapshotAndRender() {
    try {
      const snap = await api('/api/telemetry/snapshot');
      if (snap.latest) state.latest = snap.latest;
      if (Array.isArray(snap.history)) state.history = snap.history;
      if (Array.isArray(snap.alerts)) state.alerts = snap.alerts;
    } catch {}
    renderActiveView(true);
  }

  function connectWebSocket() {
    if (state.ws) {
      try { state.ws.close(); } catch {}
    }
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    state.ws = ws;

    const setLiveStatus = (online) => {
      state.wsConnected = online;
      const pill = document.getElementById('ws-status-pill');
      const txt = document.getElementById('ws-status-text');
      pill.classList.toggle('offline', !online);
      txt.textContent = online ? t('live') : t('offline');
    };

    ws.onopen = () => setLiveStatus(true);
    ws.onclose = () => {
      setLiveStatus(false);
      if (state.user) {
        setTimeout(() => {
          if (state.user && (!state.ws || state.ws.readyState === WebSocket.CLOSED)) {
            connectWebSocket();
          }
        }, 2500);
      }
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'init') {
          if (msg.latest) state.latest = msg.latest;
          if (Array.isArray(msg.history)) state.history = msg.history;
          if (Array.isArray(msg.alerts)) state.alerts = msg.alerts;
          renderActiveView(true);
        } else if (msg.type === 'tick' && msg.tick) {
          state.latest = msg.tick;
          state.history.push({
            ts: msg.tick.ts,
            cpuPct: msg.tick.cpuPct,
            memPct: msg.tick.mem.pct,
            rxBps: msg.tick.net.rxBps,
            txBps: msg.tick.net.txBps,
            diskReadBps: msg.tick.disk.readBps,
            diskWriteBps: msg.tick.disk.writeBps,
          });
          if (state.history.length > 180) state.history.shift();
          if (Array.isArray(msg.alerts)) state.alerts = msg.alerts;
          updateLiveMetricsInPlace();
        }
      } catch {}
    };
  }

  // Sidebar structure matching Keenetic NX31 (Lucide icons)
  const NAV_SECTIONS = [
    {
      titleKey: 'sec_status',
      icon: 'layout-dashboard',
      items: [
        { id: 'dashboard', labelKey: 'nav_dashboard', icon: 'gauge' },
        { id: 'traffic', labelKey: 'nav_traffic', icon: 'arrow-up-down' },
        { id: 'cpu-ram', labelKey: 'nav_cpu_ram', icon: 'activity' },
      ],
    },
    {
      titleKey: 'sec_network',
      icon: 'globe',
      items: [
        { id: 'adapters', labelKey: 'nav_adapters', icon: 'network' },
        { id: 'connections', labelKey: 'nav_connections', icon: 'cable' },
        { id: 'diag', labelKey: 'nav_diag', icon: 'radar' },
      ],
    },
    {
      titleKey: 'sec_resources',
      icon: 'cpu',
      items: [
        { id: 'storage', labelKey: 'nav_storage', icon: 'hard-drive' },
        { id: 'processes', labelKey: 'nav_processes', icon: 'list-tree' },
        { id: 'services', labelKey: 'nav_services', icon: 'cog' },
        { id: 'system-az', labelKey: 'nav_system_az', icon: 'info' },
      ],
    },
    {
      titleKey: 'sec_security',
      icon: 'shield-check',
      items: [
        { id: 'firewall', labelKey: 'nav_firewall', icon: 'shield' },
        { id: 'users-rdp', labelKey: 'nav_users_rdp', icon: 'users' },
        { id: 'events', labelKey: 'nav_events', icon: 'file-text' },
        { id: 'shell', labelKey: 'nav_shell', icon: 'terminal', adminOnly: true },
        { id: 'auth', labelKey: 'nav_auth', icon: 'key-round' },
        { id: 'settings', labelKey: 'nav_settings', icon: 'sliders-horizontal', adminOnly: true },
      ],
    },
  ];

  function renderSidebar() {
    const nav = document.getElementById('sidebar-nav');
    const isAdmin = state.user?.role === 'admin';
    nav.innerHTML = NAV_SECTIONS.map((sec) => {
      const itemsHtml = sec.items
        .filter((it) => !it.adminOnly || isAdmin)
        .map((it) => `
          <button type="button" class="nav-item ${state.activeView === it.id ? 'active' : ''}" data-view="${it.id}">
            <span class="nav-icon">${luIcon(it.icon, 15)}</span>
            <span class="nav-label">${esc(t(it.labelKey))}</span>
          </button>
        `)
        .join('');
      return `
        <div class="nav-section">
          <div class="nav-section-header">
            ${luIcon(sec.icon, 13)}
            <span class="nav-section-title">${esc(t(sec.titleKey))}</span>
          </div>
          ${itemsHtml}
        </div>
      `;
    }).join('');

    nav.querySelectorAll('.nav-item').forEach((btn) => {
      btn.onclick = () => {
        state.activeView = btn.dataset.view;
        setMobileDrawer(false);
        renderSidebar();
        renderActiveView(true);
      };
    });
    refreshIcons();
  }

  function updateHeaderIndicators() {
    if (state.latest?.hostname) {
      document.getElementById('top-hostname').textContent = state.latest.hostname;
    }
    const chip = document.getElementById('alert-indicator');
    const cnt = document.getElementById('alert-count');
    if (state.alerts.length > 0) {
      chip.classList.remove('hidden');
      cnt.textContent = String(state.alerts.length);
    } else {
      chip.classList.add('hidden');
    }
  }

  function updateLiveMetricsInPlace() {
    updateHeaderIndicators();
    if (state.activeView === 'dashboard') updateDashboardLive();
    else if (state.activeView === 'traffic') updateTrafficLive();
    else if (state.activeView === 'cpu-ram') updateCpuRamLive();
    else if (state.activeView === 'storage') updateStorageLive();
  }

  // Pick primary active non-loopback adapter
  function getPrimaryAdapter(tick) {
    if (!tick?.net?.adapters?.length) return null;
    return (
      tick.net.adapters.find((a) => a.type !== 'Loopback' && a.status === 'Up' && a.ipv4?.length) ||
      tick.net.adapters.find((a) => a.type !== 'Loopback') ||
      tick.net.adapters[0]
    );
  }

  function getNetPointsBits() {
    return state.history.map((h) => ({
      ts: h.ts,
      rxBits: (h.rxBps || 0) * 8,
      txBits: (h.txBps || 0) * 8,
    }));
  }

  function renderDashboardView() {
    const tick = state.latest;
    const primary = getPrimaryAdapter(tick);
    const others = (tick?.net?.adapters || []).filter((a) => !primary || a.id !== primary.id);
    const fwEnabled = (tick?.firewall || []).some((f) => f.enabled);
    const ipv4 = primary?.ipv4?.[0];
    const ipv6 = primary?.ipv6?.[0];
    const isAdmin = state.user?.role === 'admin';

    const main = document.getElementById('main-content');
    main.innerHTML = `
      <div class="dashboard-grid">
        <!-- LEFT COLUMN (Keenetic INTERNET style) -->
        <div class="dash-col">
          <section class="k-card">
            <div class="k-card-header">
              <span class="k-card-title">${esc(t('card_network_internet'))}</span>
              <span class="drag-dots">${luIcon('grip-vertical', 14)}</span>
            </div>

            <div class="nic-hero">
              <div class="nic-hero-left">
                <label class="switch" title="${esc(primary?.name || '')}">
                  <input type="checkbox" id="dash-primary-nic-toggle" ${primary?.status === 'Up' ? 'checked' : ''} ${!isAdmin ? 'disabled' : ''}>
                  <span class="slider"></span>
                </label>
                <div class="nic-icon-box">${luIcon('globe', 17)}</div>
                <div style="min-width:0">
                  <div class="nic-title" id="d-nic-name">${esc(primary?.name || 'Ethernet')}</div>
                  <div class="nic-subtitle" id="d-nic-desc">${esc(primary?.desc || 'Windows Network Adapter')}</div>
                  <span id="d-nic-badge" class="status-pill ${primary?.status === 'Up' ? 'up' : 'down'}">
                    ● ${esc(primary?.status === 'Up' ? t('connected') : t('disconnected'))} <span id="d-uptime">${fmtUptime(tick?.uptimeSec)}</span>
                  </span>
                </div>
              </div>
              <div class="nic-actions">
                <button class="square-icon-btn" id="dash-go-traffic" title="${esc(t('nav_traffic'))}">${luIcon('trending-up', 14)}</button>
                <button class="square-icon-btn" id="dash-go-adapters" title="${esc(t('nav_adapters'))}">${luIcon('layout-grid', 14)}</button>
              </div>
            </div>

            <div class="chart-box">
              <div class="chart-canvas-wrap">
                <canvas id="dash-net-canvas"></canvas>
              </div>
              <div class="chart-meta-row">
                <span id="d-chart-t0">--:--:--</span>
                <div class="chart-legend">
                  <span><span class="legend-dot" style="background:#22c55e"></span>${esc(t('upload'))}: <strong id="d-up-rate">0 bit/s</strong></span>
                  <span><span class="legend-dot" style="background:#38bdf8"></span>${esc(t('download'))}: <strong id="d-down-rate">0 bit/s</strong></span>
                </div>
                <span id="d-chart-t1">--:--:--</span>
              </div>
            </div>

            <div class="kv-3col">
              <div>
                <div class="kv-item">
                  <div class="kv-label">${esc(t('firewall_status'))}</div>
                  <div class="kv-value">
                    <span id="d-fw-status" style="color:${fwEnabled ? 'var(--green)' : 'var(--red)'}">${esc(fwEnabled ? t('enabled') : t('disabled'))}</span>
                    · <span class="link" id="d-fw-config" style="color:var(--cyan-soft);cursor:pointer">${esc(t('configure'))}</span>
                  </div>
                </div>
                <div class="kv-item">
                  <div class="kv-label">${esc(t('link_capacity'))}</div>
                  <div class="meter-bar"><div class="meter-fill" id="d-link-bar" style="width:${primary?.status === 'Up' ? '100' : '0'}%"></div></div>
                </div>
                <div class="kv-item">
                  <div class="kv-label">${esc(t('ip_address'))}</div>
                  <div class="kv-value mono" id="d-ipv4">${esc(ipv4?.ip || '—')}</div>
                </div>
                <div class="kv-item">
                  <div class="kv-label">${esc(t('gateway'))}</div>
                  <div class="kv-value mono" id="d-gw">${esc((primary?.gateway || [])[0] || '—')}</div>
                </div>
                <div class="kv-item">
                  <div class="kv-label">${esc(t('subnet_mask'))}</div>
                  <div class="kv-value mono" id="d-mask">${esc(ipv4 ? prefixToMask(ipv4.prefix) : '—')}</div>
                </div>
              </div>

              <div>
                <div class="kv-item">
                  <div class="kv-label">${esc(t('adapter_name'))}</div>
                  <div class="kv-value" id="d-ifname">${esc(primary?.name || '—')}</div>
                </div>
                <div class="kv-item">
                  <div class="kv-label">${esc(t('if_index'))}</div>
                  <div class="kv-value mono" id="d-ifindex">${esc(primary?.ifIndex || '—')}</div>
                </div>
                <div class="kv-item">
                  <div class="kv-label">${esc(t('link_speed'))}</div>
                  <div class="kv-value mono" id="d-linkspeed">${primary?.speed ? window.KeenCharts.formatBitRate(primary.speed) : '—'}</div>
                </div>
                <div class="kv-item">
                  <div class="kv-label">${esc(t('mtu'))}</div>
                  <div class="kv-value mono" id="d-mtu">${esc(primary?.mtu || '—')}</div>
                </div>
                <div class="kv-item">
                  <div class="kv-label">${esc(t('mac_address'))}</div>
                  <div class="kv-value mono" id="d-mac">${esc(primary?.mac || '—')}</div>
                </div>
              </div>

              <div>
                <div class="kv-item">
                  <div class="kv-label">${esc(t('download'))}</div>
                  <div class="kv-value mono" id="d-down-kv">0 bit/s</div>
                </div>
                <div class="kv-item">
                  <div class="kv-label">${esc(t('upload'))}</div>
                  <div class="kv-value mono" id="d-up-kv">0 bit/s</div>
                </div>
                <div class="kv-item">
                  <div class="kv-label">${esc(t('received'))}</div>
                  <div class="kv-value mono" id="d-rx-total">${fmtBytes(primary?.rxBytes)}</div>
                </div>
                <div class="kv-item">
                  <div class="kv-label">${esc(t('sent'))}</div>
                  <div class="kv-value mono" id="d-tx-total">${fmtBytes(primary?.txBytes)}</div>
                </div>
                <div class="kv-item">
                  <div class="kv-label">${esc(t('dns_servers'))}</div>
                  <div class="kv-value mono link" id="d-dns">${(primary?.dns || []).map(esc).join('<br>') || '—'}</div>
                </div>
              </div>
            </div>

            ${others.map((a) => `
              <div class="sub-nic-row">
                <div class="sub-nic-left">
                  <label class="switch">
                    <input type="checkbox" class="sub-nic-toggle" data-nic="${esc(a.name)}" ${a.status === 'Up' ? 'checked' : ''} ${!isAdmin || a.type === 'Loopback' ? 'disabled' : ''}>
                    <span class="slider"></span>
                  </label>
                  <div>
                    <div style="font-weight:600;color:var(--text-bright)">${esc(a.name)}</div>
                    <div style="font-size:11px;color:var(--text-muted)">${esc(a.desc)} · ${esc(a.type)}</div>
                    <span class="status-pill ${a.status === 'Up' ? 'up' : 'down'}" style="margin-top:4px">● ${esc(a.status)}</span>
                  </div>
                </div>
                <div class="nic-actions">
                  <span class="mono" style="font-size:11px;color:var(--text-muted)">${esc(a.ipv4?.[0]?.ip || '')}</span>
                </div>
              </div>
            `).join('')}
          </section>

          <section class="k-card">
            <div class="k-card-header">
              <span class="k-card-title">${esc(t('card_quick_actions'))}</span>
              <span class="drag-dots">${luIcon('grip-vertical', 14)}</span>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:8px">
              <button class="btn btn-ghost" id="qa-flush-dns" ${!isAdmin ? 'disabled' : ''}>${luIcon('refresh-cw', 13)} ${esc(t('flush_dns'))}</button>
              <button class="btn btn-ghost" id="qa-clear-temp" ${!isAdmin ? 'disabled' : ''}>${luIcon('trash-2', 13)} ${esc(t('clear_temp'))}</button>
              <button class="btn btn-ghost" id="qa-az">${luIcon('file-search', 13)} ${esc(t('nav_system_az'))}</button>
              <button class="btn btn-danger" id="qa-reboot" ${!isAdmin ? 'disabled' : ''}>${luIcon('rotate-ccw', 13)} ${esc(t('reboot_vps'))}</button>
              <button class="btn btn-danger" id="qa-shutdown" ${!isAdmin ? 'disabled' : ''}>${luIcon('power', 13)} ${esc(t('shutdown_vps'))}</button>
            </div>
          </section>
        </div>

        <!-- RIGHT COLUMN (Keenetic MY RESOURCES + UTILIZATION + TRAFFIC MONITOR) -->
        <div class="dash-col">
          <section class="k-card">
            <div class="k-card-header">
              <span class="k-card-title">${esc(t('card_my_resources'))}</span>
              <span class="drag-dots">${luIcon('grip-vertical', 14)}</span>
            </div>

            <div class="kv-item">
              <div style="display:flex;justify-content:space-between;align-items:center">
                <strong style="color:var(--text-bright)">${esc(t('cpu_processor'))}</strong>
                <span class="mono" id="d-cpu-pct" style="font-size:15px;font-weight:700;color:var(--cyan-soft)">0%</span>
              </div>
              <div style="font-size:11px;color:var(--text-muted);margin:2px 0 4px" id="d-cpu-model">${esc(tick?.cpuModel || '')}</div>
              <div class="meter-bar"><div class="meter-fill" id="d-cpu-bar" style="width:0%"></div></div>
              <div style="display:flex;gap:14px;font-size:11px;color:var(--text-muted);margin-top:6px" class="mono">
                <span>${esc(t('cores_label'))}: <strong id="d-cores-cnt" style="color:var(--text)">${tick?.cores?.length || 0}</strong></span>
                <span>${esc(t('processes_label'))}: <strong id="d-proc-cnt" style="color:var(--text)">0</strong></span>
                <span>${esc(t('threads_label'))}: <strong id="d-thread-cnt" style="color:var(--text)">0</strong></span>
              </div>
            </div>

            <div class="divider-line"></div>

            <div class="kv-item">
              <div style="display:flex;justify-content:space-between;align-items:center">
                <strong style="color:var(--text-bright)">${esc(t('memory_ram'))}</strong>
                <span class="mono" id="d-ram-pct" style="font-size:15px;font-weight:700;color:var(--green)">0%</span>
              </div>
              <div class="meter-bar"><div class="meter-fill green" id="d-ram-bar" style="width:0%"></div></div>
              <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-muted);margin-top:6px" class="mono">
                <span id="d-ram-used">Used: —</span>
                <span id="d-ram-free">Free: —</span>
              </div>
            </div>

            <div class="divider-line"></div>

            <div class="kv-item" style="margin-bottom:0">
              <div style="display:flex;justify-content:space-between;font-size:12px">
                <span style="color:var(--text-muted)">${esc(t('commit_memory'))}</span>
                <span class="mono" id="d-commit-val">—</span>
              </div>
              <div style="display:flex;justify-content:space-between;font-size:12px;margin-top:5px">
                <span style="color:var(--text-muted)">${esc(t('disk_io'))}</span>
                <span class="mono" id="d-disk-io">R: 0 B/s · W: 0 B/s</span>
              </div>
            </div>
          </section>

          <!-- UTILIZATION MONITOR (Keenetic WI-FI MONITOR style) -->
          <section class="k-card">
            <div class="k-card-header">
              <span class="k-card-title">${esc(t('card_util_monitor'))}</span>
              <span class="drag-dots">${luIcon('grip-vertical', 14)}</span>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
              <div class="seg-tabs">
                <button class="seg-tab ${state.utilTab === 'cpu' ? 'active' : ''}" data-util-tab="cpu">CPU</button>
                <button class="seg-tab ${state.utilTab === 'ram' ? 'active' : ''}" data-util-tab="ram">RAM</button>
                <button class="seg-tab ${state.utilTab === 'disk' ? 'active' : ''}" data-util-tab="disk">DISK</button>
              </div>
              <div class="util-legend">
                <span>Load, %:</span>
                <span class="util-swatch" style="background:#5b9bd5">&lt;10</span>
                <span class="util-swatch" style="background:#22c55e">&lt;50</span>
                <span class="util-swatch" style="background:#eab308">&lt;70</span>
                <span class="util-swatch" style="background:#ef4444">&gt;70</span>
              </div>
            </div>
            <div id="d-heatbar" class="heatbar-strip"></div>
            <div class="chart-meta-row" style="margin-top:6px">
              <span id="d-heat-t0">--:--:--</span>
              <span id="d-heat-label">CPU Load</span>
              <span id="d-heat-t1">--:--:--</span>
            </div>
          </section>

          <!-- TRAFFIC MONITOR (Keenetic bottom-right card) -->
          <section class="k-card">
            <div class="k-card-header">
              <span class="k-card-title">${esc(t('card_traffic_monitor'))}</span>
              <span class="drag-dots">${luIcon('grip-vertical', 14)}</span>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;font-size:12px">
              <span style="color:var(--text-muted)">${esc(t('total_traffic_3m'))}:</span>
              <span class="mono" style="font-weight:700;color:var(--text-bright)" id="d-3m-totals">↓ 0 MB  ↑ 0 MB</span>
            </div>
          </section>

          <!-- STORAGE & SESSIONS -->
          <section class="k-card">
            <div class="k-card-header">
              <span class="k-card-title">${esc(t('card_storage_sessions'))}</span>
              <span class="drag-dots">${luIcon('grip-vertical', 14)}</span>
            </div>
            <div id="d-volumes-list"></div>
            <div class="divider-line"></div>
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px 12px;font-size:12px" class="mono">
              <span>TCP EST: <strong id="d-tcp-est" style="color:var(--green)">0</strong></span>
              <span>LISTEN: <strong id="d-tcp-listen" style="color:var(--cyan-soft)">0</strong></span>
              <span>TIME_WAIT: <strong id="d-tcp-tw" style="color:var(--amber)">0</strong></span>
            </div>
          </section>
        </div>
      </div>
    `;

    // Bind events
    document.getElementById('dash-go-traffic').onclick = () => { state.activeView = 'traffic'; renderSidebar(); renderActiveView(true); };
    document.getElementById('dash-go-adapters').onclick = () => { state.activeView = 'adapters'; renderSidebar(); renderActiveView(true); };
    document.getElementById('d-fw-config').onclick = () => { state.activeView = 'firewall'; renderSidebar(); renderActiveView(true); };
    document.getElementById('d-dns').onclick = () => openDnsModal(primary);
    document.getElementById('qa-az').onclick = () => { state.activeView = 'system-az'; renderSidebar(); renderActiveView(true); };

    const priToggle = document.getElementById('dash-primary-nic-toggle');
    if (priToggle && primary) {
      priToggle.onchange = () => {
        const next = priToggle.checked;
        confirmModal(t('confirm_danger'), async () => {
          const res = await api('/api/network/nic-toggle', { method: 'POST', body: { name: primary.name, enabled: next } });
          toast(res.ok ? `${primary.name}: ${next ? 'Enabled' : 'Disabled'}` : res.error, res.ok ? 'ok' : 'err');
        }, true);
      };
    }

    main.querySelectorAll('.sub-nic-toggle').forEach((chk) => {
      chk.onchange = async () => {
        const res = await api('/api/network/nic-toggle', { method: 'POST', body: { name: chk.dataset.nic, enabled: chk.checked } });
        toast(res.ok ? 'Updated adapter' : res.error, res.ok ? 'ok' : 'err');
      };
    });

    main.querySelectorAll('[data-util-tab]').forEach((btn) => {
      btn.onclick = () => {
        state.utilTab = btn.dataset.utilTab;
        main.querySelectorAll('[data-util-tab]').forEach((b) => b.classList.toggle('active', b === btn));
        updateDashboardLive();
      };
    });

    document.getElementById('qa-flush-dns').onclick = async () => {
      const r = await api('/api/network/flush-dns', { method: 'POST', body: {} });
      toast(r.ok ? r.message || 'DNS Flushed' : r.error, r.ok ? 'ok' : 'err');
    };
    document.getElementById('qa-clear-temp').onclick = async () => {
      const r = await api('/api/power/action', { method: 'POST', body: { op: 'clear-temp' } });
      toast(r.ok ? r.message : r.error, r.ok ? 'ok' : 'err');
    };
    document.getElementById('qa-reboot').onclick = () => confirmModal(t('confirm_danger'), async () => {
      const r = await api('/api/power/action', { method: 'POST', body: { op: 'restart' } });
      toast(r.message || 'Restarting...', 'ok');
    }, true);
    document.getElementById('qa-shutdown').onclick = () => confirmModal(t('confirm_danger'), async () => {
      const r = await api('/api/power/action', { method: 'POST', body: { op: 'shutdown' } });
      toast(r.message || 'Shutting down...', 'ok');
    }, true);

    updateDashboardLive();
    refreshIcons();
  }

  function utilColor(pct) {
    if (pct < 10) return '#5b9bd5';
    if (pct < 50) return '#22c55e';
    if (pct < 70) return '#eab308';
    return '#ef4444';
  }

  function meterColorClass(pct) {
    if (pct >= 85) return 'red';
    if (pct >= 65) return 'amber';
    return '';
  }

  function updateDashboardLive() {
    const tick = state.latest;
    if (!tick) return;
    const primary = getPrimaryAdapter(tick);

    const setTxt = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };

    const downBits = (tick.net.rxBps || 0) * 8;
    const upBits = (tick.net.txBps || 0) * 8;
    const downStr = window.KeenCharts.formatBitRate(downBits);
    const upStr = window.KeenCharts.formatBitRate(upBits);

    setTxt('d-uptime', fmtUptime(tick.uptimeSec));
    setTxt('d-up-rate', upStr);
    setTxt('d-down-rate', downStr);
    setTxt('d-up-kv', upStr);
    setTxt('d-down-kv', downStr);
    if (primary) {
      setTxt('d-rx-total', fmtBytes(primary.rxBytes));
      setTxt('d-tx-total', fmtBytes(primary.txBytes));
      if (primary.ipv4?.[0]) setTxt('d-ipv4', primary.ipv4[0].ip);
    }

    if (state.history.length > 0) {
      setTxt('d-chart-t0', fmtTime(state.history[0].ts));
      setTxt('d-chart-t1', fmtTime(state.history[state.history.length - 1].ts));
      setTxt('d-heat-t0', fmtTime(state.history[0].ts));
      setTxt('d-heat-t1', fmtTime(state.history[state.history.length - 1].ts));

      let sumRx = 0;
      let sumTx = 0;
      for (const h of state.history) {
        sumRx += h.rxBps || 0;
        sumTx += h.txBps || 0;
      }
      setTxt('d-3m-totals', `↓ ${fmtBytes(sumRx)}   ↑ ${fmtBytes(sumTx)}`);
    }

    // Draw Network chart
    const canvas = document.getElementById('dash-net-canvas');
    if (canvas) {
      window.KeenCharts.drawDualSeries(canvas, {
        points: getNetPointsBits(),
        seriesA: { key: 'rxBits', color: '#38bdf8', fill: 'rgba(56, 189, 248, 0.16)' },
        seriesB: { key: 'txBits', color: '#22c55e', fill: 'rgba(34, 197, 94, 0.14)' },
        minScale: 100_000,
        unitFormatter: window.KeenCharts.formatBitRate,
      });
    }

    // CPU & RAM
    setTxt('d-cpu-pct', `${tick.cpuPct}%`);
    const cpuBar = document.getElementById('d-cpu-bar');
    if (cpuBar) {
      cpuBar.style.width = `${tick.cpuPct}%`;
      cpuBar.className = `meter-fill ${meterColorClass(tick.cpuPct)}`;
    }
    setTxt('d-proc-cnt', String(tick.procCount));
    setTxt('d-thread-cnt', String(tick.threadCount));

    setTxt('d-ram-pct', `${tick.mem.pct}%`);
    const ramBar = document.getElementById('d-ram-bar');
    if (ramBar) {
      ramBar.style.width = `${tick.mem.pct}%`;
      ramBar.className = `meter-fill ${meterColorClass(tick.mem.pct) || 'green'}`;
    }
    setTxt('d-ram-used', `Used: ${fmtBytes(tick.mem.used)} / ${fmtBytes(tick.mem.total)}`);
    setTxt('d-ram-free', `Free: ${fmtBytes(tick.mem.free)}`);
    setTxt('d-commit-val', `${fmtBytes(tick.mem.commit)} / ${fmtBytes(tick.mem.commitLimit)}`);
    setTxt('d-disk-io', `R: ${window.KeenCharts.formatByteRate(tick.disk.readBps)} · W: ${window.KeenCharts.formatByteRate(tick.disk.writeBps)} (${tick.disk.activePct}%)`);

    // Heatbar
    const heatEl = document.getElementById('d-heatbar');
    if (heatEl) {
      if (state.utilTab === 'cpu') {
        setTxt('d-heat-label', `CPU (${tick.cpuPct}%)`);
        const slice = state.history.slice(-30);
        heatEl.innerHTML = slice.map((h) => `<div class="heatbar-cell" style="background:${utilColor(h.cpuPct)}" title="${h.cpuPct}%"></div>`).join('');
      } else if (state.utilTab === 'ram') {
        setTxt('d-heat-label', `RAM (${tick.mem.pct}%)`);
        const slice = state.history.slice(-30);
        heatEl.innerHTML = slice.map((h) => `<div class="heatbar-cell" style="background:${utilColor(h.memPct)}" title="${h.memPct}%"></div>`).join('');
      } else {
        setTxt('d-heat-label', `DISK ACTIVE (${tick.disk.activePct}%)`);
        heatEl.innerHTML = (tick.disk.volumes || []).map((v) => `
          <div class="heatbar-cell" style="background:${utilColor(v.pct)}">${esc(v.device)} ${v.pct}%</div>
        `).join('');
      }
    }

    // Volumes
    const volEl = document.getElementById('d-volumes-list');
    if (volEl) {
      volEl.innerHTML = (tick.disk.volumes || []).map((v) => `
        <div class="kv-item">
          <div style="display:flex;justify-content:space-between;font-size:12px">
            <strong>${esc(v.device)} ${esc(v.label || '')} <span style="color:var(--text-muted);font-weight:400">(${esc(v.fs)})</span></strong>
            <span class="mono">${fmtBytes(v.used)} / ${fmtBytes(v.size)} (${v.pct}%)</span>
          </div>
          <div class="meter-bar"><div class="meter-fill ${meterColorClass(v.pct)}" style="width:${v.pct}%"></div></div>
        </div>
      `).join('');
    }

    setTxt('d-tcp-est', String(tick.tcp?.established ?? 0));
    setTxt('d-tcp-listen', String(tick.tcp?.listen ?? 0));
    setTxt('d-tcp-tw', String(tick.tcp?.timeWait ?? 0));
  }

  // TRAFFIC MONITOR VIEW
  function renderTrafficView() {
    const main = document.getElementById('main-content');
    main.innerHTML = `
      <div class="page-header">
        <h2 class="page-title">${esc(t('nav_traffic'))}</h2>
        <span class="mono" id="tr-3m" style="color:var(--cyan-soft)"></span>
      </div>
      <div class="k-card" style="margin-bottom:16px">
        <div class="k-card-header">
          <span class="k-card-title">REAL-TIME BANDWIDTH (DOWNLOAD / UPLOAD)</span>
          <span class="mono" id="tr-live-rates"></span>
        </div>
        <div class="chart-canvas-wrap tall"><canvas id="tr-net-canvas"></canvas></div>
      </div>
      <div class="k-card" style="margin-bottom:16px">
        <div class="k-card-header">
          <span class="k-card-title">DISK THROUGHPUT (READ / WRITE)</span>
          <span class="mono" id="tr-disk-rates"></span>
        </div>
        <div class="chart-canvas-wrap"><canvas id="tr-disk-canvas"></canvas></div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Adapter</th><th>Status</th><th>Speed</th><th>Download</th><th>Upload</th><th>Received</th><th>Sent</th><th>Errors</th>
            </tr>
          </thead>
          <tbody id="tr-nic-tbody"></tbody>
        </table>
      </div>
    `;
    updateTrafficLive();
  }

  function updateTrafficLive() {
    const tick = state.latest;
    if (!tick) return;
    const rxRate = window.KeenCharts.formatBitRate((tick.net.rxBps || 0) * 8);
    const txRate = window.KeenCharts.formatBitRate((tick.net.txBps || 0) * 8);
    const elRates = document.getElementById('tr-live-rates');
    if (elRates) elRates.textContent = `↓ ${rxRate}   ↑ ${txRate}`;
    const elDiskRates = document.getElementById('tr-disk-rates');
    if (elDiskRates) elDiskRates.textContent = `R: ${window.KeenCharts.formatByteRate(tick.disk.readBps)}   W: ${window.KeenCharts.formatByteRate(tick.disk.writeBps)}`;

    let sumRx = 0, sumTx = 0;
    for (const h of state.history) { sumRx += h.rxBps || 0; sumTx += h.txBps || 0; }
    const el3m = document.getElementById('tr-3m');
    if (el3m) el3m.textContent = `${t('total_traffic_3m')}: ↓ ${fmtBytes(sumRx)}  ↑ ${fmtBytes(sumTx)}`;

    window.KeenCharts.drawDualSeries(document.getElementById('tr-net-canvas'), {
      points: getNetPointsBits(),
      seriesA: { key: 'rxBits', color: '#38bdf8', fill: 'rgba(56, 189, 248, 0.18)' },
      seriesB: { key: 'txBits', color: '#22c55e', fill: 'rgba(34, 197, 94, 0.14)' },
      minScale: 100_000,
      unitFormatter: window.KeenCharts.formatBitRate,
    });

    window.KeenCharts.drawDualSeries(document.getElementById('tr-disk-canvas'), {
      points: state.history,
      seriesA: { key: 'diskReadBps', color: '#38bdf8', fill: 'rgba(56, 189, 248, 0.15)' },
      seriesB: { key: 'diskWriteBps', color: '#f59e0b', fill: 'rgba(245, 158, 11, 0.14)' },
      minScale: 1024 * 100,
      unitFormatter: window.KeenCharts.formatByteRate,
    });

    const tbody = document.getElementById('tr-nic-tbody');
    if (tbody) {
      tbody.innerHTML = (tick.net.adapters || []).map((a) => `
        <tr>
          <td><strong>${esc(a.name)}</strong><div style="font-size:11px;color:var(--text-muted)">${esc(a.desc)}</div></td>
          <td><span class="status-pill ${a.status === 'Up' ? 'up' : 'down'}">${esc(a.status)}</span></td>
          <td class="mono">${a.speed ? window.KeenCharts.formatBitRate(a.speed) : '—'}</td>
          <td class="mono" style="color:var(--cyan-soft)">${window.KeenCharts.formatBitRate((a.rxBps || 0) * 8)}</td>
          <td class="mono" style="color:var(--green)">${window.KeenCharts.formatBitRate((a.txBps || 0) * 8)}</td>
          <td class="mono">${fmtBytes(a.rxBytes)}</td>
          <td class="mono">${fmtBytes(a.txBytes)}</td>
          <td class="mono">${a.errors || 0}</td>
        </tr>
      `).join('');
    }
  }

  // CPU & RAM VIEW
  function renderCpuRamView() {
    const main = document.getElementById('main-content');
    main.innerHTML = `
      <div class="page-header">
        <h2 class="page-title">${esc(t('nav_cpu_ram'))}</h2>
      </div>
      <div class="stat-row-4">
        <div class="stat-mini-card"><div class="stat-mini-label">CPU</div><div class="stat-mini-val" id="cr-cpu">0%</div></div>
        <div class="stat-mini-card"><div class="stat-mini-label">RAM</div><div class="stat-mini-val" id="cr-ram">0%</div></div>
        <div class="stat-mini-card"><div class="stat-mini-label">${esc(t('processes_label'))}</div><div class="stat-mini-val" id="cr-procs">0</div></div>
        <div class="stat-mini-card"><div class="stat-mini-label">Context Switches/s</div><div class="stat-mini-val" id="cr-ctx">0</div></div>
      </div>
      <div class="k-card" style="margin-bottom:16px">
        <div class="k-card-header">
          <span class="k-card-title">CPU % & RAM % REAL-TIME</span>
          <div class="chart-legend" style="font-size:11px">
            <span><span class="legend-dot" style="background:#38bdf8"></span>CPU %</span>
            <span><span class="legend-dot" style="background:#22c55e"></span>RAM %</span>
          </div>
        </div>
        <div class="chart-canvas-wrap tall"><canvas id="cr-canvas"></canvas></div>
      </div>
      <div class="grid-2">
        <div class="k-card">
          <div class="k-card-header"><span class="k-card-title">PER-CORE UTILIZATION</span></div>
          <div class="core-grid" id="cr-cores"></div>
        </div>
        <div class="k-card">
          <div class="k-card-header"><span class="k-card-title">MEMORY BREAKDOWN</span></div>
          <div id="cr-mem-detail"></div>
        </div>
      </div>
    `;
    updateCpuRamLive();
  }

  function updateCpuRamLive() {
    const tick = state.latest;
    if (!tick) return;
    const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    set('cr-cpu', `${tick.cpuPct}%`);
    set('cr-ram', `${tick.mem.pct}%`);
    set('cr-procs', String(tick.procCount));
    set('cr-ctx', String(tick.ctxSwitches));

    window.KeenCharts.drawDualSeries(document.getElementById('cr-canvas'), {
      points: state.history,
      seriesA: { key: 'cpuPct', color: '#38bdf8', fill: 'rgba(56, 189, 248, 0.16)' },
      seriesB: { key: 'memPct', color: '#22c55e', fill: 'rgba(34, 197, 94, 0.12)' },
      maxFixed: 100,
      unitFormatter: (v) => `${Math.round(v)}%`,
    });

    const coresEl = document.getElementById('cr-cores');
    if (coresEl) {
      coresEl.innerHTML = (tick.cores || []).map((c) => `
        <div class="core-pill">
          <div class="core-pill-top"><span>Core ${c.core}</span><strong>${c.pct}%</strong></div>
          <div class="meter-bar"><div class="meter-fill ${meterColorClass(c.pct)}" style="width:${c.pct}%"></div></div>
        </div>
      `).join('');
    }

    const memEl = document.getElementById('cr-mem-detail');
    if (memEl) {
      memEl.innerHTML = `
        <div class="kv-item"><div class="kv-label">Total Physical RAM</div><div class="kv-value mono">${fmtBytes(tick.mem.total)}</div></div>
        <div class="kv-item"><div class="kv-label">Used Physical RAM</div><div class="kv-value mono">${fmtBytes(tick.mem.used)} (${tick.mem.pct}%)</div></div>
        <div class="kv-item"><div class="kv-label">Available / Free</div><div class="kv-value mono">${fmtBytes(tick.mem.avail)}</div></div>
        <div class="kv-item"><div class="kv-label">System Cache</div><div class="kv-value mono">${fmtBytes(tick.mem.cache)}</div></div>
        <div class="kv-item"><div class="kv-label">Committed / Limit</div><div class="kv-value mono">${fmtBytes(tick.mem.commit)} / ${fmtBytes(tick.mem.commitLimit)}</div></div>
        <div class="kv-item"><div class="kv-label">Handles / Threads</div><div class="kv-value mono">${tick.handleCount} / ${tick.threadCount}</div></div>
      `;
    }
  }

  // DNS Modal
  function openDnsModal(adapter) {
    if (!adapter) return;
    const isAdmin = state.user?.role === 'admin';
    openModal({
      title: `DNS — ${adapter.name}`,
      html: `
        <div class="form-group">
          <label>${esc(t('dns_servers'))} (comma separated, empty = DHCP)</label>
          <input id="dns-input" type="text" value="${esc((adapter.dns || []).join(', '))}" placeholder="1.1.1.1, 8.8.8.8" ${!isAdmin ? 'disabled' : ''}>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-sm btn-ghost dns-preset" data-val="1.1.1.1, 1.0.0.1">Cloudflare (1.1.1.1)</button>
          <button type="button" class="btn btn-sm btn-ghost dns-preset" data-val="8.8.8.8, 8.8.4.4">Google (8.8.8.8)</button>
          <button type="button" class="btn btn-sm btn-ghost dns-preset" data-val="">DHCP Auto</button>
        </div>
      `,
      footerHtml: `
        <button class="btn btn-ghost" id="dns-cancel">${esc(t('cancel'))}</button>
        ${isAdmin ? `<button class="btn btn-primary" id="dns-save">${esc(t('save'))}</button>` : ''}
      `,
    });
    document.querySelectorAll('.dns-preset').forEach((b) => {
      b.onclick = () => { document.getElementById('dns-input').value = b.dataset.val; };
    });
    document.getElementById('dns-cancel').onclick = closeModal;
    const saveBtn = document.getElementById('dns-save');
    if (saveBtn) {
      saveBtn.onclick = async () => {
        const list = document.getElementById('dns-input').value.split(',').map((s) => s.trim()).filter(Boolean);
        const r = await api('/api/network/dns', { method: 'POST', body: { name: adapter.name, dns: list } });
        toast(r.ok ? 'DNS updated' : r.error, r.ok ? 'ok' : 'err');
        closeModal();
      };
    }
  }

  // NETWORK ADAPTERS VIEW
  function renderAdaptersView() {
    const tick = state.latest;
    const isAdmin = state.user?.role === 'admin';
    const adapters = tick?.net?.adapters || [];
    document.getElementById('main-content').innerHTML = `
      <div class="page-header">
        <h2 class="page-title">${esc(t('nav_adapters'))}</h2>
        <button class="btn btn-ghost" id="nic-flush-btn" ${!isAdmin ? 'disabled' : ''}>${luIcon('refresh-cw', 13)} ${esc(t('flush_dns'))}</button>
      </div>
      <div class="dash-col">
        ${adapters.map((a) => `
          <div class="k-card">
            <div class="nic-hero">
              <div class="nic-hero-left">
                <label class="switch">
                  <input type="checkbox" class="nic-toggle-inp" data-nic="${esc(a.name)}" ${a.status === 'Up' ? 'checked' : ''} ${!isAdmin || a.type === 'Loopback' ? 'disabled' : ''}>
                  <span class="slider"></span>
                </label>
                <div>
                  <div class="nic-title">${esc(a.name)} <span class="status-pill ${a.status === 'Up' ? 'up' : 'down'}" style="margin-left:8px">${esc(a.status)}</span></div>
                  <div class="nic-subtitle">${esc(a.desc)} · ${esc(a.type)} · Index #${esc(a.ifIndex)}</div>
                </div>
              </div>
              <button class="btn btn-sm btn-ghost nic-dns-btn" data-nic="${esc(a.name)}">DNS ${esc(t('configure'))}</button>
            </div>
            <div class="kv-3col">
              <div>
                <div class="kv-item"><div class="kv-label">${esc(t('ip_address'))}</div><div class="kv-value mono">${(a.ipv4 || []).map((x) => `${esc(x.ip)}/${x.prefix}`).join('<br>') || '—'}</div></div>
                <div class="kv-item"><div class="kv-label">${esc(t('gateway'))}</div><div class="kv-value mono">${esc((a.gateway || []).join(', ') || '—')}</div></div>
              </div>
              <div>
                <div class="kv-item"><div class="kv-label">${esc(t('mac_address'))}</div><div class="kv-value mono">${esc(a.mac || '—')}</div></div>
                <div class="kv-item"><div class="kv-label">${esc(t('link_speed'))} / MTU</div><div class="kv-value mono">${a.speed ? window.KeenCharts.formatBitRate(a.speed) : '—'} / ${a.mtu || '—'}</div></div>
              </div>
              <div>
                <div class="kv-item"><div class="kv-label">${esc(t('dns_servers'))}</div><div class="kv-value mono">${esc((a.dns || []).join(', ') || '—')}</div></div>
                <div class="kv-item"><div class="kv-label">RX / TX</div><div class="kv-value mono">${fmtBytes(a.rxBytes)} / ${fmtBytes(a.txBytes)}</div></div>
              </div>
            </div>
          </div>
        `).join('')}
      </div>
    `;
    document.getElementById('nic-flush-btn').onclick = async () => {
      const r = await api('/api/network/flush-dns', { method: 'POST', body: {} });
      toast(r.ok ? 'DNS cache cleared' : r.error, r.ok ? 'ok' : 'err');
    };
    document.querySelectorAll('.nic-dns-btn').forEach((btn) => {
      btn.onclick = () => openDnsModal(adapters.find((x) => x.name === btn.dataset.nic));
    });
    document.querySelectorAll('.nic-toggle-inp').forEach((chk) => {
      chk.onchange = async () => {
        const r = await api('/api/network/nic-toggle', { method: 'POST', body: { name: chk.dataset.nic, enabled: chk.checked } });
        toast(r.ok ? 'Adapter updated' : r.error, r.ok ? 'ok' : 'err');
      };
    });
    refreshIcons();
  }

  // CONNECTIONS & PORTS VIEW
  async function renderConnectionsView() {
    const main = document.getElementById('main-content');
    main.innerHTML = `
      <div class="page-header">
        <h2 class="page-title">${esc(t('nav_connections'))}</h2>
        <div class="toolbar">
          <input type="text" id="conn-search" placeholder="${esc(t('search'))}">
          <select id="conn-state">
            <option value="">${esc(t('all'))}</option>
            <option value="Established">ESTABLISHED</option>
            <option value="Listen">LISTEN</option>
            <option value="TimeWait">TIME_WAIT</option>
          </select>
          <button class="btn btn-primary" id="conn-refresh">${esc(t('refresh'))}</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr>
            <th>${esc(t('proto'))}</th><th>${esc(t('local_addr'))}</th><th>${esc(t('remote_addr'))}</th>
            <th>${esc(t('state'))}</th><th>${esc(t('pid'))}</th><th>${esc(t('process'))}</th><th>${esc(t('actions'))}</th>
          </tr></thead>
          <tbody id="conn-tbody"><tr><td colspan="7">Loading...</td></tr></tbody>
        </table>
      </div>
    `;
    let rows = [];
    const draw = () => {
      const q = document.getElementById('conn-search').value.toLowerCase();
      const st = document.getElementById('conn-state').value;
      const isAdmin = state.user?.role === 'admin';
      const filtered = rows.filter((r) => {
        if (st && r.state !== st) return false;
        if (q) {
          const hay = `${r.proto} ${r.localAddr}:${r.localPort} ${r.remoteAddr}:${r.remotePort} ${r.process} ${r.pid}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      }).slice(0, 300);

      document.getElementById('conn-tbody').innerHTML = filtered.map((r) => {
        const canBlock = isAdmin && r.remoteAddr && !['0.0.0.0', '::', '127.0.0.1', '::1', '*'].includes(r.remoteAddr);
        return `
          <tr>
            <td class="mono">${esc(r.proto)}</td>
            <td class="mono">${esc(r.localAddr)}:${r.localPort}</td>
            <td class="mono">${esc(r.remoteAddr)}:${r.remotePort}</td>
            <td><span class="status-pill ${r.state === 'Established' ? 'up' : r.state === 'Listen' ? 'warn' : 'down'}">${esc(r.state)}</span></td>
            <td class="mono">${r.pid}</td>
            <td>${esc(r.process)}</td>
            <td>
              ${canBlock ? `<button class="btn btn-sm btn-danger block-ip-btn" data-ip="${esc(r.remoteAddr)}">${esc(t('block_ip'))}</button>` : ''}
              ${isAdmin && r.pid > 4 ? `<button class="btn btn-sm btn-ghost kill-pid-btn" data-pid="${r.pid}" data-name="${esc(r.process)}">Kill</button>` : ''}
            </td>
          </tr>
        `;
      }).join('');

      document.querySelectorAll('.block-ip-btn').forEach((b) => {
        b.onclick = () => confirmModal(`Block ${b.dataset.ip} in Windows Firewall?`, async () => {
          const res = await api('/api/firewall/rule/add', {
            method: 'POST',
            body: { displayName: `VPSGuard-Block-${b.dataset.ip}`, direction: 'Inbound', action: 'Block', protocol: 'Any', remoteAddress: b.dataset.ip },
          });
          toast(res.ok ? `Blocked ${b.dataset.ip}` : res.error, res.ok ? 'ok' : 'err');
        }, true);
      });
      document.querySelectorAll('.kill-pid-btn').forEach((b) => {
        b.onclick = () => confirmModal(`Kill PID ${b.dataset.pid} (${b.dataset.name})?`, async () => {
          const res = await api('/api/processes/kill', { method: 'POST', body: { pid: Number(b.dataset.pid), name: b.dataset.name } });
          toast(res.ok ? 'Process killed' : res.error, res.ok ? 'ok' : 'err');
          load();
        }, true);
      });
    };

    const load = async () => {
      const res = await api('/api/connections');
      rows = res.data || [];
      draw();
    };
    document.getElementById('conn-search').oninput = draw;
    document.getElementById('conn-state').onchange = draw;
    document.getElementById('conn-refresh').onclick = load;
    await load();
  }

  // NETWORK DIAGNOSTICS VIEW
  function renderDiagView() {
    document.getElementById('main-content').innerHTML = `
      <div class="page-header"><h2 class="page-title">${esc(t('nav_diag'))}</h2></div>
      <div class="k-card" style="margin-bottom:16px">
        <div class="toolbar">
          <select id="diag-tool">
            <option value="ping">Ping (ICMP)</option>
            <option value="port">TCP Port Check</option>
            <option value="dns">DNS Lookup</option>
            <option value="tracert">Traceroute</option>
          </select>
          <input id="diag-target" type="text" value="1.1.1.1" placeholder="Host / IP (e.g. 1.1.1.1 or google.com)" style="min-width:240px">
          <input id="diag-port" type="number" value="443" placeholder="Port" style="width:95px" class="hidden">
          <button id="diag-run" class="btn btn-primary">${esc(t('run_command'))}</button>
        </div>
      </div>
      <div id="diag-out" class="terminal-out">Ready. Select a diagnostic tool and target host/IP.</div>
    `;
    const toolSel = document.getElementById('diag-tool');
    const portInp = document.getElementById('diag-port');
    toolSel.onchange = () => portInp.classList.toggle('hidden', toolSel.value !== 'port');
    document.getElementById('diag-run').onclick = async () => {
      const out = document.getElementById('diag-out');
      out.textContent = 'Running diagnostic...';
      try {
        const res = await api('/api/network/diag', {
          method: 'POST',
          body: { tool: toolSel.value, target: document.getElementById('diag-target').value.trim(), port: Number(portInp.value) || 80 },
        });
        out.textContent = res.output || res.error || 'Done';
      } catch (e) {
        out.textContent = e.message;
      }
    };
  }

  // STORAGE & DISKS VIEW
  function renderStorageView() {
    document.getElementById('main-content').innerHTML = `
      <div class="page-header"><h2 class="page-title">${esc(t('nav_storage'))}</h2></div>
      <div class="k-card" style="margin-bottom:16px">
        <div class="k-card-header">
          <span class="k-card-title">REAL-TIME DISK I/O (READ / WRITE)</span>
          <span class="mono" id="st-io-rate"></span>
        </div>
        <div class="chart-canvas-wrap"><canvas id="st-canvas"></canvas></div>
      </div>
      <div class="k-card">
        <div class="k-card-header"><span class="k-card-title">LOGICAL VOLUMES</span></div>
        <div id="st-vols"></div>
      </div>
    `;
    updateStorageLive();
  }

  function updateStorageLive() {
    const tick = state.latest;
    if (!tick) return;
    const rateEl = document.getElementById('st-io-rate');
    if (rateEl) rateEl.textContent = `R: ${window.KeenCharts.formatByteRate(tick.disk.readBps)} | W: ${window.KeenCharts.formatByteRate(tick.disk.writeBps)} | Active: ${tick.disk.activePct}%`;

    window.KeenCharts.drawDualSeries(document.getElementById('st-canvas'), {
      points: state.history,
      seriesA: { key: 'diskReadBps', color: '#38bdf8', fill: 'rgba(56, 189, 248, 0.16)' },
      seriesB: { key: 'diskWriteBps', color: '#f59e0b', fill: 'rgba(245, 158, 11, 0.15)' },
      minScale: 1024 * 100,
      unitFormatter: window.KeenCharts.formatByteRate,
    });

    const volsEl = document.getElementById('st-vols');
    if (volsEl) {
      volsEl.innerHTML = (tick.disk.volumes || []).map((v) => `
        <div class="kv-item">
          <div style="display:flex;justify-content:space-between">
            <strong>${esc(v.device)} ${esc(v.label || '')} (${esc(v.fs)})</strong>
            <span class="mono">${fmtBytes(v.used)} / ${fmtBytes(v.size)} (${v.pct}% — Free ${fmtBytes(v.free)})</span>
          </div>
          <div class="meter-bar"><div class="meter-fill ${meterColorClass(v.pct)}" style="width:${v.pct}%"></div></div>
        </div>
      `).join('');
    }
  }

  // PROCESSES MANAGER VIEW
  async function renderProcessesView() {
    const main = document.getElementById('main-content');
    main.innerHTML = `
      <div class="page-header">
        <h2 class="page-title">${esc(t('nav_processes'))}</h2>
        <div class="toolbar">
          <input type="text" id="proc-search" placeholder="${esc(t('search'))}">
          <select id="proc-sort">
            <option value="memBytes">Sort: RAM</option>
            <option value="cpuTime">Sort: CPU Time</option>
            <option value="threads">Sort: Threads</option>
            <option value="name">Sort: Name</option>
          </select>
          <button class="btn btn-primary" id="proc-refresh">${esc(t('refresh'))}</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr>
            <th>${esc(t('pid'))}</th><th>${esc(t('name'))}</th><th>${esc(t('ram_used'))}</th>
            <th>${esc(t('cpu_time'))}</th><th>${esc(t('threads'))}</th><th>${esc(t('handles'))}</th>
            <th>${esc(t('path'))}</th><th>${esc(t('actions'))}</th>
          </tr></thead>
          <tbody id="proc-tbody"><tr><td colspan="8">Loading...</td></tr></tbody>
        </table>
      </div>
    `;
    let procs = [];
    const draw = () => {
      const q = document.getElementById('proc-search').value.toLowerCase();
      const sortKey = document.getElementById('proc-sort').value;
      const isAdmin = state.user?.role === 'admin';
      const list = procs
        .filter((p) => !q || `${p.name} ${p.pid} ${p.path || ''}`.toLowerCase().includes(q))
        .sort((a, b) => (sortKey === 'name' ? String(a.name).localeCompare(String(b.name)) : (b[sortKey] || 0) - (a[sortKey] || 0)))
        .slice(0, 200);

      document.getElementById('proc-tbody').innerHTML = list.map((p) => `
        <tr>
          <td class="mono">${p.pid}</td>
          <td><strong>${esc(p.name)}</strong></td>
          <td class="mono">${fmtBytes(p.memBytes)}</td>
          <td class="mono">${p.cpuTime}s</td>
          <td class="mono">${p.threads}</td>
          <td class="mono">${p.handles}</td>
          <td class="mono" style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(p.cmd || p.path || '')}">${esc(p.path || '—')}</td>
          <td>
            ${isAdmin && p.pid > 4 ? `<button class="btn btn-sm btn-danger kill-proc-btn" data-pid="${p.pid}" data-name="${esc(p.name)}">${esc(t('kill'))}</button>` : ''}
          </td>
        </tr>
      `).join('');

      document.querySelectorAll('.kill-proc-btn').forEach((btn) => {
        btn.onclick = () => confirmModal(`Terminate ${btn.dataset.name} (PID ${btn.dataset.pid})?`, async () => {
          const r = await api('/api/processes/kill', { method: 'POST', body: { pid: Number(btn.dataset.pid), name: btn.dataset.name } });
          toast(r.ok ? 'Process terminated' : r.error, r.ok ? 'ok' : 'err');
          await load();
        }, true);
      });
    };

    const load = async () => {
      const res = await api('/api/processes');
      procs = res.data || [];
      draw();
    };
    document.getElementById('proc-search').oninput = draw;
    document.getElementById('proc-sort').onchange = draw;
    document.getElementById('proc-refresh').onclick = load;
    await load();
  }

  // SERVICES CONTROL VIEW
  async function renderServicesView() {
    const main = document.getElementById('main-content');
    main.innerHTML = `
      <div class="page-header">
        <h2 class="page-title">${esc(t('nav_services'))}</h2>
        <div class="toolbar">
          <input type="text" id="svc-search" placeholder="${esc(t('search'))}">
          <select id="svc-filter">
            <option value="">${esc(t('all'))}</option>
            <option value="Running">Running</option>
            <option value="Stopped">Stopped</option>
          </select>
          <button class="btn btn-primary" id="svc-refresh">${esc(t('refresh'))}</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr>
            <th>Display Name</th><th>Service Name</th><th>${esc(t('status'))}</th>
            <th>${esc(t('start_type'))}</th><th>Account</th><th>${esc(t('actions'))}</th>
          </tr></thead>
          <tbody id="svc-tbody"><tr><td colspan="6">Loading...</td></tr></tbody>
        </table>
      </div>
    `;
    let svcs = [];
    const draw = () => {
      const q = document.getElementById('svc-search').value.toLowerCase();
      const flt = document.getElementById('svc-filter').value;
      const isAdmin = state.user?.role === 'admin';
      const list = svcs.filter((s) => {
        if (flt && s.state !== flt) return false;
        if (q && !`${s.name} ${s.displayName}`.toLowerCase().includes(q)) return false;
        return true;
      });

      document.getElementById('svc-tbody').innerHTML = list.map((s) => `
        <tr>
          <td><strong>${esc(s.displayName)}</strong></td>
          <td class="mono">${esc(s.name)}</td>
          <td><span class="status-pill ${s.state === 'Running' ? 'up' : 'down'}">${esc(s.state)}</span></td>
          <td class="mono">${esc(s.startMode)}</td>
          <td class="mono" style="font-size:11px">${esc(s.account || '')}</td>
          <td style="white-space:nowrap">
            ${isAdmin ? `
              ${s.state !== 'Running' ? `<button class="btn btn-sm btn-success svc-op" data-name="${esc(s.name)}" data-op="start">${esc(t('start'))}</button>` : ''}
              ${s.state === 'Running' ? `<button class="btn btn-sm btn-danger svc-op" data-name="${esc(s.name)}" data-op="stop">${esc(t('stop'))}</button>` : ''}
              <button class="btn btn-sm btn-ghost svc-op" data-name="${esc(s.name)}" data-op="restart">${esc(t('restart'))}</button>
            ` : ''}
          </td>
        </tr>
      `).join('');

      document.querySelectorAll('.svc-op').forEach((b) => {
        b.onclick = async () => {
          b.disabled = true;
          const r = await api('/api/services/action', { method: 'POST', body: { name: b.dataset.name, op: b.dataset.op } });
          toast(r.ok ? `${b.dataset.name}: ${r.state}` : r.error, r.ok ? 'ok' : 'err');
          await load();
        };
      });
    };

    const load = async () => {
      const res = await api('/api/services');
      svcs = res.data || [];
      draw();
    };
    document.getElementById('svc-search').oninput = draw;
    document.getElementById('svc-filter').onchange = draw;
    document.getElementById('svc-refresh').onclick = load;
    await load();
  }

  // SYSTEM INFO A-Z VIEW
  async function renderSystemAZView(force = false) {
    const main = document.getElementById('main-content');
    main.innerHTML = `
      <div class="page-header">
        <h2 class="page-title">${esc(t('nav_system_az'))}</h2>
        <div class="toolbar">
          <button class="btn btn-ghost" id="az-export">${luIcon('download', 13)} ${esc(t('export_json'))}</button>
          <button class="btn btn-primary" id="az-refresh">${luIcon('refresh-cw', 13)} ${esc(t('refresh'))}</button>
        </div>
      </div>
      <div class="tab-bar">
        <button class="tab-btn ${state.azTab === 'os' ? 'active' : ''}" data-az="os">OS & Hardware</button>
        <button class="tab-btn ${state.azTab === 'cpu' ? 'active' : ''}" data-az="cpu">CPU & RAM DIMMs</button>
        <button class="tab-btn ${state.azTab === 'disks' ? 'active' : ''}" data-az="disks">Disks & GPU</button>
        <button class="tab-btn ${state.azTab === 'routes' ? 'active' : ''}" data-az="routes">Routes & Hotfixes</button>
        <button class="tab-btn ${state.azTab === 'sec' ? 'active' : ''}" data-az="sec">Security & Startup</button>
        <button class="tab-btn ${state.azTab === 'env' ? 'active' : ''}" data-az="env">Environment Vars</button>
      </div>
      <div id="az-body" class="k-card">Loading comprehensive A-Z Windows VPS inventory...</div>
    `;

    const drawTab = () => {
      const d = state.azData;
      if (!d) return;
      const body = document.getElementById('az-body');
      if (state.azTab === 'os') {
        body.innerHTML = `
          <div class="kv-3col">
            <div>
              <div class="kv-item"><div class="kv-label">Operating System</div><div class="kv-value">${esc(d.os.caption)}</div></div>
              <div class="kv-item"><div class="kv-label">Version / Build</div><div class="kv-value mono">${esc(d.os.version)} (Build ${esc(d.os.build)})</div></div>
              <div class="kv-item"><div class="kv-label">Architecture</div><div class="kv-value">${esc(d.os.arch)}</div></div>
              <div class="kv-item"><div class="kv-label">Hostname</div><div class="kv-value mono">${esc(d.os.hostname)}</div></div>
              <div class="kv-item"><div class="kv-label">Install Date</div><div class="kv-value">${fmtDateTime(d.os.installDate)}</div></div>
            </div>
            <div>
              <div class="kv-item"><div class="kv-label">Last Boot Time</div><div class="kv-value">${fmtDateTime(d.os.lastBoot)}</div></div>
              <div class="kv-item"><div class="kv-label">Windows Directory</div><div class="kv-value mono">${esc(d.os.winDir)}</div></div>
              <div class="kv-item"><div class="kv-label">TimeZone / Locale</div><div class="kv-value">${esc(d.os.tz)} (${esc(d.os.locale)})</div></div>
              <div class="kv-item"><div class="kv-label">Serial Number</div><div class="kv-value mono">${esc(d.os.serial)}</div></div>
              <div class="kv-item"><div class="kv-label">Registered User</div><div class="kv-value">${esc(d.os.registeredUser || '—')}</div></div>
            </div>
            <div>
              <div class="kv-item"><div class="kv-label">Manufacturer / Model</div><div class="kv-value">${esc(d.hardware.manufacturer)} — ${esc(d.hardware.model)}</div></div>
              <div class="kv-item"><div class="kv-label">Hypervisor Present</div><div class="kv-value">${d.hardware.hypervisor ? 'Yes (Virtual Machine)' : 'No (Bare Metal)'}</div></div>
              <div class="kv-item"><div class="kv-label">BIOS Vendor / Version</div><div class="kv-value mono">${esc(d.hardware.biosVendor)} (${esc(d.hardware.biosVersion)})</div></div>
              <div class="kv-item"><div class="kv-label">Motherboard</div><div class="kv-value">${esc(d.hardware.boardVendor)} ${esc(d.hardware.boardProduct)}</div></div>
              <div class="kv-item"><div class="kv-label">Domain / Workgroup</div><div class="kv-value mono">${esc(d.hardware.domain)}</div></div>
            </div>
          </div>
        `;
      } else if (state.azTab === 'cpu') {
        body.innerHTML = `
          <h4 style="margin-top:0;color:var(--cyan-soft)">Processors</h4>
          ${(d.cpus || []).map((c) => `
            <div class="kv-3col" style="margin-bottom:14px">
              <div><div class="kv-label">Name</div><div class="kv-value">${esc(c.name)}</div></div>
              <div><div class="kv-label">Cores / Logical</div><div class="kv-value mono">${c.cores}C / ${c.logical}T · ${c.currentClockMhz}/${c.maxClockMhz} MHz</div></div>
              <div><div class="kv-label">Cache / Socket</div><div class="kv-value mono">L2 ${c.l2CacheKb}KB · L3 ${c.l3CacheKb}KB · ${esc(c.socket)}</div></div>
            </div>
          `).join('')}
          <div class="divider-line"></div>
          <h4 style="color:var(--cyan-soft)">Physical Memory Modules</h4>
          <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Locator</th><th>Bank</th><th>Capacity</th><th>Speed</th><th>Manufacturer</th><th>Part</th></tr></thead>
            <tbody>
              ${(d.memoryModules || []).map((m) => `
                <tr><td class="mono">${esc(m.locator)}</td><td>${esc(m.bank || '—')}</td><td class="mono">${fmtBytes(m.capacity)}</td><td class="mono">${m.speedMhz || '—'} MHz</td><td>${esc(m.manufacturer || '—')}</td><td class="mono">${esc(m.partNumber || '—')}</td></tr>
              `).join('')}
            </tbody>
          </table>
          </div>
        `;
      } else if (state.azTab === 'disks') {
        body.innerHTML = `
          <h4 style="margin-top:0;color:var(--cyan-soft)">Physical Disks</h4>
          <div class="table-wrap" style="margin-bottom:16px">
          <table class="data-table">
            <thead><tr><th>Name</th><th>Media</th><th>Bus</th><th>Size</th><th>Health</th><th>Status</th></tr></thead>
            <tbody>
              ${(d.physicalDisks || []).map((p) => `
                <tr><td>${esc(p.name)}</td><td>${esc(p.mediaType)}</td><td>${esc(p.busType)}</td><td class="mono">${fmtBytes(p.size)}</td><td><span class="status-pill up">${esc(p.health)}</span></td><td>${esc(p.status)}</td></tr>
              `).join('')}
            </tbody>
          </table>
          </div>
          <h4 style="color:var(--cyan-soft)">Display / Video Controllers</h4>
          ${(d.gpus || []).map((g) => `<div class="kv-item"><div class="kv-value">${esc(g.name)} — Driver ${esc(g.driver)} (${esc(g.mode || 'Headless')})</div></div>`).join('')}
        `;
      } else if (state.azTab === 'routes') {
        body.innerHTML = `
          <h4 style="margin-top:0;color:var(--cyan-soft)">IPv4 Routing Table</h4>
          <div class="table-wrap" style="margin-bottom:16px">
          <table class="data-table">
            <thead><tr><th>Destination</th><th>Next Hop</th><th>Interface</th><th>Metric</th></tr></thead>
            <tbody>
              ${(d.routes || []).map((r) => `<tr><td class="mono">${esc(r.dest)}</td><td class="mono">${esc(r.nextHop)}</td><td>${esc(r.iface)}</td><td class="mono">${r.metric}</td></tr>`).join('')}
            </tbody>
          </table>
          </div>
          <h4 style="color:var(--cyan-soft)">Installed Windows Updates (Hotfixes)</h4>
          <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>HotFix ID</th><th>Description</th><th>Installed On</th><th>By</th></tr></thead>
            <tbody>
              ${(d.hotfixes || []).map((h) => `<tr><td class="mono">${esc(h.id)}</td><td>${esc(h.desc)}</td><td>${fmtDateTime(h.installedOn)}</td><td>${esc(h.installedBy || '—')}</td></tr>`).join('')}
            </tbody>
          </table>
          </div>
        `;
      } else if (state.azTab === 'sec') {
        const def = d.security?.defender;
        body.innerHTML = `
          <div class="kv-3col" style="margin-bottom:16px">
            <div><div class="kv-label">Windows Defender</div><div class="kv-value">${def ? (def.realtimeProtection ? 'Active (Real-Time ON)' : 'Antivirus Disabled') : 'Not Installed'}</div></div>
            <div><div class="kv-label">RDP Status / Port / NLA</div><div class="kv-value mono">${d.security?.rdp?.enabled ? 'Enabled' : 'Disabled'} · Port ${d.security?.rdp?.port} · NLA=${d.security?.rdp?.nla}</div></div>
            <div><div class="kv-label">UAC (User Account Control)</div><div class="kv-value">${d.security?.uacEnabled ? 'Enabled' : 'Disabled'}</div></div>
          </div>
          <h4 style="color:var(--cyan-soft)">Startup Commands</h4>
          <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Name</th><th>Command</th><th>User</th></tr></thead>
            <tbody>
              ${(d.startup || []).map((s) => `<tr><td>${esc(s.name)}</td><td class="mono" style="font-size:11px">${esc(s.command)}</td><td>${esc(s.user)}</td></tr>`).join('')}
            </tbody>
          </table>
          </div>
        `;
      } else if (state.azTab === 'env') {
        body.innerHTML = `
          <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Variable</th><th>Value</th></tr></thead>
            <tbody>
              ${(d.env || []).map((e) => `<tr><td class="mono">${esc(e.name)}</td><td class="mono" style="word-break:break-all">${esc(e.value)}</td></tr>`).join('')}
            </tbody>
          </table>
          </div>
        `;
      }
    };

    main.querySelectorAll('[data-az]').forEach((b) => {
      b.onclick = () => {
        state.azTab = b.dataset.az;
        main.querySelectorAll('[data-az]').forEach((x) => x.classList.toggle('active', x === b));
        drawTab();
      };
    });

    document.getElementById('az-refresh').onclick = () => renderSystemAZView(true);
    document.getElementById('az-export').onclick = () => {
      if (!state.azData) return;
      const blob = new Blob([JSON.stringify(state.azData, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `vps-system-az-${Date.now()}.json`;
      a.click();
    };

    if (!state.azData || force) {
      const res = await api(`/api/system-az${force ? '?force=1' : ''}`);
      state.azData = res.data;
    }
    drawTab();
  }

  // WINDOWS FIREWALL VIEW
  async function renderFirewallView() {
    const isAdmin = state.user?.role === 'admin';
    const main = document.getElementById('main-content');
    main.innerHTML = `
      <div class="page-header">
        <h2 class="page-title">${esc(t('nav_firewall'))}</h2>
        <div class="toolbar">
          <input type="text" id="fw-search" placeholder="${esc(t('search'))}">
          ${isAdmin ? `<button class="btn btn-primary" id="fw-add-btn">${luIcon('plus', 13)} ${esc(t('add_rule'))}</button>` : ''}
        </div>
      </div>
      <div class="grid-3" id="fw-profiles"></div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr>
            <th>Name</th><th>Direction</th><th>Action</th><th>Protocol</th><th>Port</th><th>Remote</th><th>Status</th><th>${esc(t('actions'))}</th>
          </tr></thead>
          <tbody id="fw-tbody"><tr><td colspan="8">Loading...</td></tr></tbody>
        </table>
      </div>
    `;

    let rules = [];
    const draw = () => {
      const q = document.getElementById('fw-search').value.toLowerCase();
      const filtered = rules.filter((r) => !q || `${r.displayName} ${r.localPort} ${r.remoteAddr} ${r.protocol}`.toLowerCase().includes(q));
      document.getElementById('fw-tbody').innerHTML = filtered.map((r) => `
        <tr>
          <td><strong>${esc(r.displayName)}</strong></td>
          <td>${esc(r.direction)}</td>
          <td><span class="status-pill ${r.action === 'Allow' ? 'up' : 'danger'}">${esc(r.action)}</span></td>
          <td class="mono">${esc(r.protocol)}</td>
          <td class="mono">${esc(r.localPort)}</td>
          <td class="mono">${esc(r.remoteAddr)}</td>
          <td><span class="status-pill ${r.enabled ? 'up' : 'down'}">${r.enabled ? 'ON' : 'OFF'}</span></td>
          <td style="white-space:nowrap">
            ${isAdmin ? `
              <button class="btn btn-sm btn-ghost fw-tog" data-name="${esc(r.name)}" data-en="${r.enabled ? '0' : '1'}">${r.enabled ? 'Disable' : 'Enable'}</button>
              <button class="btn btn-sm btn-danger fw-del" data-name="${esc(r.name)}">${esc(t('delete'))}</button>
            ` : ''}
          </td>
        </tr>
      `).join('');

      document.querySelectorAll('.fw-tog').forEach((b) => {
        b.onclick = async () => {
          const r = await api('/api/firewall/rule/toggle', { method: 'POST', body: { name: b.dataset.name, enabled: b.dataset.en === '1' } });
          toast(r.ok ? 'Rule updated' : r.error, r.ok ? 'ok' : 'err');
          await load();
        };
      });
      document.querySelectorAll('.fw-del').forEach((b) => {
        b.onclick = () => confirmModal(`Delete firewall rule "${b.dataset.name}"?`, async () => {
          const r = await api('/api/firewall/rule/delete', { method: 'POST', body: { name: b.dataset.name } });
          toast(r.ok ? 'Rule deleted' : r.error, r.ok ? 'ok' : 'err');
          await load();
        }, true);
      });
    };

    const load = async () => {
      const res = await api('/api/firewall');
      rules = res.rules || [];
      document.getElementById('fw-profiles').innerHTML = (res.profiles || []).map((p) => `
        <div class="stat-mini-card" style="display:flex;justify-content:space-between;align-items:center">
          <div>
            <div class="stat-mini-label">${esc(p.name)} Profile</div>
            <div style="font-size:12px;margin-top:4px;color:${p.enabled ? 'var(--green)' : 'var(--red)'}">${p.enabled ? 'PROTECTED (ON)' : 'OFF'}</div>
          </div>
          <label class="switch">
            <input type="checkbox" class="fw-prof-chk" data-prof="${esc(p.name)}" ${p.enabled ? 'checked' : ''} ${!isAdmin ? 'disabled' : ''}>
            <span class="slider"></span>
          </label>
        </div>
      `).join('');

      document.querySelectorAll('.fw-prof-chk').forEach((c) => {
        c.onchange = async () => {
          const r = await api('/api/firewall/profile', { method: 'POST', body: { profile: c.dataset.prof, enabled: c.checked } });
          toast(r.ok ? `Profile ${c.dataset.prof} updated` : r.error, r.ok ? 'ok' : 'err');
          await load();
        };
      });
      draw();
    };

    document.getElementById('fw-search').oninput = draw;
    const addBtn = document.getElementById('fw-add-btn');
    if (addBtn) {
      addBtn.onclick = () => {
        openModal({
          title: t('add_rule'),
          html: `
            <div class="form-group"><label>${esc(t('rule_name'))}</label><input id="fwr-name" type="text" placeholder="Allow Web 8080"></div>
            <div class="grid-2">
              <div class="form-group"><label>${esc(t('direction'))}</label><select id="fwr-dir"><option>Inbound</option><option>Outbound</option></select></div>
              <div class="form-group"><label>${esc(t('action'))}</label><select id="fwr-act"><option>Allow</option><option>Block</option></select></div>
            </div>
            <div class="grid-2">
              <div class="form-group"><label>${esc(t('protocol'))}</label><select id="fwr-proto"><option>TCP</option><option>UDP</option><option>Any</option></select></div>
              <div class="form-group"><label>${esc(t('port'))}</label><input id="fwr-port" type="text" placeholder="80,443 or 3000-3010"></div>
            </div>
            <div class="form-group"><label>${esc(t('remote_ip'))}</label><input id="fwr-ip" type="text" placeholder="Any or 1.2.3.4/24"></div>
          `,
          footerHtml: `<button class="btn btn-ghost" id="fwr-c">${esc(t('cancel'))}</button><button class="btn btn-primary" id="fwr-s">${esc(t('save'))}</button>`,
        });
        document.getElementById('fwr-c').onclick = closeModal;
        document.getElementById('fwr-s').onclick = async () => {
          const r = await api('/api/firewall/rule/add', {
            method: 'POST',
            body: {
              displayName: document.getElementById('fwr-name').value.trim(),
              direction: document.getElementById('fwr-dir').value,
              action: document.getElementById('fwr-act').value,
              protocol: document.getElementById('fwr-proto').value,
              localPort: document.getElementById('fwr-port').value.trim(),
              remoteAddress: document.getElementById('fwr-ip').value.trim() || 'Any',
            },
          });
          toast(r.ok ? 'Firewall rule added' : r.error, r.ok ? 'ok' : 'err');
          closeModal();
          await load();
        };
      };
    }

    await load();
  }

  // USERS & RDP VIEW
  async function renderUsersRdpView() {
    const isAdmin = state.user?.role === 'admin';
    const main = document.getElementById('main-content');
    main.innerHTML = `
      <div class="page-header">
        <h2 class="page-title">${esc(t('nav_users_rdp'))}</h2>
        <button class="btn btn-primary" id="rdp-refresh">${esc(t('refresh'))}</button>
      </div>
      <div class="k-card" style="margin-bottom:16px">
        <div class="k-card-header"><span class="k-card-title">${esc(t('rdp_sessions'))}</span></div>
        <div class="table-wrap" id="rdp-sessions-wrap">Loading...</div>
      </div>
      <div class="k-card">
        <div class="k-card-header"><span class="k-card-title">${esc(t('local_users'))}</span></div>
        <div class="table-wrap" id="win-users-wrap">Loading...</div>
      </div>
    `;
    const load = async () => {
      const res = await api('/api/users-rdp');
      document.getElementById('rdp-sessions-wrap').innerHTML = `
        <table class="data-table">
          <thead><tr><th>ID</th><th>Session</th><th>User</th><th>State</th><th>${esc(t('actions'))}</th></tr></thead>
          <tbody>
            ${(res.sessions || []).map((s) => `
              <tr>
                <td class="mono">${s.id}</td>
                <td class="mono">${esc(s.sessionName)}</td>
                <td><strong>${esc(s.username || '—')}</strong></td>
                <td><span class="status-pill ${s.state === 'Active' ? 'up' : 'down'}">${esc(s.state)}</span></td>
                <td>
                  ${isAdmin && s.id > 0 && s.username ? `
                    <button class="btn btn-sm btn-ghost rdp-op" data-op="disconnect" data-id="${s.id}">${esc(t('disconnect'))}</button>
                    <button class="btn btn-sm btn-danger rdp-op" data-op="logoff" data-id="${s.id}">${esc(t('logoff'))}</button>
                  ` : ''}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
      document.getElementById('win-users-wrap').innerHTML = `
        <table class="data-table">
          <thead><tr><th>Username</th><th>Status</th><th>Last Logon</th><th>Description</th><th>${esc(t('actions'))}</th></tr></thead>
          <tbody>
            ${(res.users || []).map((u) => `
              <tr>
                <td><strong>${esc(u.name)}</strong></td>
                <td><span class="status-pill ${u.enabled ? 'up' : 'down'}">${u.enabled ? 'Enabled' : 'Disabled'}</span></td>
                <td>${fmtDateTime(u.lastLogon)}</td>
                <td style="font-size:11px;color:var(--text-muted)">${esc(u.description || '')}</td>
                <td>
                  ${isAdmin ? `
                    <button class="btn btn-sm btn-ghost win-u-op" data-op="${u.enabled ? 'disable-user' : 'enable-user'}" data-user="${esc(u.name)}">${u.enabled ? 'Disable' : 'Enable'}</button>
                  ` : ''}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
      document.querySelectorAll('.rdp-op').forEach((b) => {
        b.onclick = () => confirmModal(`${b.dataset.op} session #${b.dataset.id}?`, async () => {
          const r = await api('/api/users-rdp/action', { method: 'POST', body: { op: b.dataset.op, id: Number(b.dataset.id) } });
          toast(r.ok ? 'Done' : r.error, r.ok ? 'ok' : 'err');
          await load();
        }, true);
      });
      document.querySelectorAll('.win-u-op').forEach((b) => {
        b.onclick = () => confirmModal(`${b.dataset.op} ${b.dataset.user}?`, async () => {
          const r = await api('/api/users-rdp/action', { method: 'POST', body: { op: b.dataset.op, username: b.dataset.user } });
          toast(r.ok ? 'Done' : r.error, r.ok ? 'ok' : 'err');
          await load();
        }, true);
      });
    };
    document.getElementById('rdp-refresh').onclick = load;
    await load();
  }

  // EVENT LOGS VIEW
  async function renderEventsView() {
    const main = document.getElementById('main-content');
    main.innerHTML = `
      <div class="page-header">
        <h2 class="page-title">${esc(t('nav_events'))}</h2>
        <div class="toolbar">
          <select id="ev-log">
            <option value="System">System</option>
            <option value="Application">Application</option>
            <option value="Security">Security</option>
          </select>
          <input type="text" id="ev-search" placeholder="${esc(t('search'))}">
          <button class="btn btn-primary" id="ev-refresh">${esc(t('refresh'))}</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Time</th><th>Level</th><th>ID</th><th>Provider</th><th>Message</th></tr></thead>
          <tbody id="ev-tbody"><tr><td colspan="5">Loading...</td></tr></tbody>
        </table>
      </div>
    `;
    let events = [];
    const draw = () => {
      const q = document.getElementById('ev-search').value.toLowerCase();
      const filtered = events.filter((e) => !q || `${e.id} ${e.level} ${e.provider} ${e.message}`.toLowerCase().includes(q));
      document.getElementById('ev-tbody').innerHTML = filtered.map((e) => {
        const cls = e.level === 'Error' || e.level === 'Critical' ? 'danger' : e.level === 'Warning' ? 'warn' : 'up';
        return `
          <tr>
            <td class="mono" style="white-space:nowrap">${fmtDateTime(e.time)}</td>
            <td><span class="status-pill ${cls}">${esc(e.level || 'Info')}</span></td>
            <td class="mono">${e.id}</td>
            <td style="font-size:11px">${esc(e.provider)}</td>
            <td style="font-size:12px">${esc(e.message)}</td>
          </tr>
        `;
      }).join('');
    };
    const load = async () => {
      const log = document.getElementById('ev-log').value;
      const res = await api(`/api/event-logs?log=${encodeURIComponent(log)}&limit=70`);
      events = res.data || [];
      draw();
    };
    document.getElementById('ev-log').onchange = load;
    document.getElementById('ev-search').oninput = draw;
    document.getElementById('ev-refresh').onclick = load;
    await load();
  }

  // QUICK POWERSHELL VIEW
  function renderShellView() {
    document.getElementById('main-content').innerHTML = `
      <div class="page-header"><h2 class="page-title">${esc(t('nav_shell'))}</h2></div>
      <div class="alert-banner warn">Admin PowerShell Console — All executed commands are recorded in the Security Audit Log.</div>
      <div class="k-card" style="margin-bottom:14px">
        <div style="display:flex;gap:8px">
          <input id="sh-cmd" type="text" class="mono" placeholder="Get-NetIPAddress | Select InterfaceAlias, IPAddress" autofocus>
          <button id="sh-run" class="btn btn-primary">${esc(t('run_command'))}</button>
        </div>
      </div>
      <div id="sh-out" class="terminal-out">PS C:\\> Ready...</div>
    `;
    const run = async () => {
      const cmd = document.getElementById('sh-cmd').value.trim();
      if (!cmd) return;
      const out = document.getElementById('sh-out');
      out.textContent = `PS> ${cmd}\nRunning...`;
      try {
        const r = await api('/api/shell/exec', { method: 'POST', body: { command: cmd } });
        out.textContent = `PS> ${cmd}\n\n${r.ok ? r.output || '(no output)' : r.error}`;
      } catch (e) {
        out.textContent = `Error: ${e.message}`;
      }
    };
    document.getElementById('sh-run').onclick = run;
    document.getElementById('sh-cmd').onkeydown = (e) => { if (e.key === 'Enter') run(); };
  }

  // AUTH & SECURITY VIEW
  async function renderAuthView() {
    const isAdmin = state.user?.role === 'admin';
    const [meRes, sessRes, auditRes, usersRes] = await Promise.all([
      api('/api/auth/me'),
      api('/api/auth/sessions'),
      api('/api/auth/audit'),
      isAdmin ? api('/api/auth/users') : Promise.resolve({ users: [] }),
    ]);
    const me = meRes.user;
    document.getElementById('main-content').innerHTML = `
      <div class="page-header"><h2 class="page-title">${esc(t('nav_auth'))}</h2></div>
      <div class="grid-2" style="margin-bottom:16px">
        <div class="k-card">
          <div class="k-card-header"><span class="k-card-title">${esc(t('change_password'))}</span></div>
          <div class="form-group"><label>${esc(t('current_password'))}</label><input id="pw-cur" type="password"></div>
          <div class="form-group"><label>${esc(t('new_password'))}</label><input id="pw-new" type="password"></div>
          <button class="btn btn-primary" id="pw-save">${esc(t('change_password'))}</button>
        </div>

        <div class="k-card">
          <div class="k-card-header"><span class="k-card-title">${esc(t('two_factor'))}</span></div>
          <p style="color:var(--text-muted);margin-top:0">Status: <strong style="color:${me?.totpEnabled ? 'var(--green)' : 'var(--amber)'}">${me?.totpEnabled ? 'ENABLED' : 'DISABLED'}</strong></p>
          <div id="totp-box">
            ${!me?.totpEnabled
              ? `<button class="btn btn-primary" id="totp-begin">${esc(t('enable_2fa'))}</button>`
              : `<div class="form-group"><label>${esc(t('password'))}</label><input id="totp-dis-pw" type="password"></div>
                 <button class="btn btn-danger" id="totp-disable">${esc(t('disable_2fa'))}</button>`}
          </div>
        </div>
      </div>

      <div class="k-card" style="margin-bottom:16px">
        <div class="k-card-header"><span class="k-card-title">${esc(t('active_sessions'))}</span></div>
        <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>User</th><th>Role</th><th>IP</th><th>Created</th><th>Last Seen</th><th>${esc(t('actions'))}</th></tr></thead>
          <tbody>
            ${(sessRes.sessions || []).map((s) => `
              <tr>
                <td><strong>${esc(s.username)}</strong> ${s.current ? '<span class="status-pill up">Current</span>' : ''}</td>
                <td>${esc(s.role)}</td>
                <td class="mono">${esc(s.ip)}</td>
                <td>${fmtDateTime(s.createdAt)}</td>
                <td>${fmtDateTime(s.lastSeenAt)}</td>
                <td>${isAdmin && !s.current ? `<button class="btn btn-sm btn-danger rev-sess" data-id="${esc(s.id)}">${esc(t('revoke'))}</button>` : ''}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
        </div>
      </div>

      ${isAdmin ? `
        <div class="k-card" style="margin-bottom:16px">
          <div class="k-card-header">
            <span class="k-card-title">${esc(t('user_management'))}</span>
            <button class="btn btn-sm btn-primary" id="u-add-btn">${luIcon('plus', 13)} ${esc(t('create_user'))}</button>
          </div>
          <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Username</th><th>Role</th><th>2FA</th><th>Last Login</th><th>${esc(t('actions'))}</th></tr></thead>
            <tbody>
              ${(usersRes.users || []).map((u) => `
                <tr>
                  <td><strong>${esc(u.username)}</strong></td>
                  <td>${esc(u.role)}</td>
                  <td>${u.totpEnabled ? '2FA ON' : 'OFF'}</td>
                  <td>${fmtDateTime(u.lastLoginAt)}</td>
                  <td>${u.id !== me.id ? `<button class="btn btn-sm btn-danger del-user" data-id="${esc(u.id)}">${esc(t('delete'))}</button>` : ''}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
          </div>
        </div>
      ` : ''}

      <div class="k-card">
        <div class="k-card-header"><span class="k-card-title">${esc(t('audit_log'))}</span></div>
        <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Time</th><th>Actor</th><th>IP</th><th>Action</th><th>Target</th><th>Status</th><th>Details</th></tr></thead>
          <tbody>
            ${(auditRes.logs || []).slice(0, 60).map((l) => `
              <tr>
                <td class="mono" style="white-space:nowrap">${fmtDateTime(l.ts)}</td>
                <td>${esc(l.actor)}</td>
                <td class="mono">${esc(l.ip)}</td>
                <td class="mono">${esc(l.action)}</td>
                <td class="mono">${esc(l.target)}</td>
                <td><span class="status-pill ${l.status === 'ok' ? 'up' : 'danger'}">${esc(l.status)}</span></td>
                <td style="font-size:11px;color:var(--text-muted)">${esc(l.details)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
        </div>
      </div>
    `;

    document.getElementById('pw-save').onclick = async () => {
      try {
        const r = await api('/api/auth/password', {
          method: 'POST',
          body: { currentPassword: document.getElementById('pw-cur').value, newPassword: document.getElementById('pw-new').value },
        });
        toast(r.ok ? 'Password changed' : r.error, r.ok ? 'ok' : 'err');
      } catch (e) { toast(e.message, 'err'); }
    };

    const totpBegin = document.getElementById('totp-begin');
    if (totpBegin) {
      totpBegin.onclick = async () => {
        const r = await api('/api/auth/totp/begin', { method: 'POST', body: {} });
        document.getElementById('totp-box').innerHTML = `
          <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap">
            <img src="${esc(r.qrDataUrl)}" style="background:#fff;padding:6px;border-radius:4px" width="140" height="140">
            <div style="flex:1;min-width:180px">
              <div style="font-size:11px;color:var(--text-muted)">Secret Key:</div>
              <div class="mono" style="margin:4px 0 10px;color:var(--cyan-soft);word-break:break-all">${esc(r.secret)}</div>
              <div class="form-group"><label>6-Digit Code</label><input id="totp-verify-code" type="text" maxlength="6" placeholder="123456"></div>
              <button class="btn btn-success" id="totp-confirm-btn">Verify & Enable 2FA</button>
            </div>
          </div>
        `;
        document.getElementById('totp-confirm-btn').onclick = async () => {
          const v = await api('/api/auth/totp/enable', { method: 'POST', body: { code: document.getElementById('totp-verify-code').value } });
          toast(v.ok ? '2FA Enabled!' : v.error, v.ok ? 'ok' : 'err');
          if (v.ok) renderAuthView();
        };
      };
    }

    const totpDis = document.getElementById('totp-disable');
    if (totpDis) {
      totpDis.onclick = async () => {
        const v = await api('/api/auth/totp/disable', { method: 'POST', body: { password: document.getElementById('totp-dis-pw').value } });
        toast(v.ok ? '2FA Disabled' : v.error, v.ok ? 'ok' : 'err');
        if (v.ok) renderAuthView();
      };
    }

    document.querySelectorAll('.rev-sess').forEach((b) => {
      b.onclick = async () => {
        await api('/api/auth/sessions/revoke', { method: 'POST', body: { sessionId: b.dataset.id } });
        toast('Session revoked');
        renderAuthView();
      };
    });

    const addUBtn = document.getElementById('u-add-btn');
    if (addUBtn) {
      addUBtn.onclick = () => {
        openModal({
          title: t('create_user'),
          html: `
            <div class="form-group"><label>${esc(t('username'))}</label><input id="nu-name" type="text"></div>
            <div class="form-group"><label>${esc(t('password'))}</label><input id="nu-pass" type="password"></div>
            <div class="form-group"><label>${esc(t('role'))}</label><select id="nu-role"><option value="viewer">Viewer (Read-Only)</option><option value="admin">Administrator</option></select></div>
          `,
          footerHtml: `<button class="btn btn-ghost" id="nu-c">${esc(t('cancel'))}</button><button class="btn btn-primary" id="nu-s">${esc(t('create_user'))}</button>`,
        });
        document.getElementById('nu-c').onclick = closeModal;
        document.getElementById('nu-s').onclick = async () => {
          const r = await api('/api/auth/users/create', {
            method: 'POST',
            body: {
              username: document.getElementById('nu-name').value,
              password: document.getElementById('nu-pass').value,
              role: document.getElementById('nu-role').value,
            },
          });
          toast(r.ok ? 'User created' : r.error, r.ok ? 'ok' : 'err');
          if (r.ok) { closeModal(); renderAuthView(); }
        };
      };
    }

    document.querySelectorAll('.del-user').forEach((b) => {
      b.onclick = () => confirmModal('Delete this user account?', async () => {
        const r = await api('/api/auth/users/delete', { method: 'POST', body: { userId: b.dataset.id } });
        toast(r.ok ? 'User deleted' : r.error, r.ok ? 'ok' : 'err');
        renderAuthView();
      }, true);
    });
  }

  // PANEL SETTINGS VIEW
  async function renderSettingsView() {
    const res = await api('/api/settings');
    const s = res.settings;
    document.getElementById('main-content').innerHTML = `
      <div class="page-header"><h2 class="page-title">${esc(t('nav_settings'))}</h2></div>
      <div class="grid-2">
        <div class="k-card">
          <div class="k-card-header"><span class="k-card-title">GENERAL & SECURITY</span></div>
          <div class="form-group"><label>Panel Name</label><input id="set-pname" type="text" value="${esc(s.panelName)}"></div>
          <div class="form-group"><label>Panel Model Tag</label><input id="set-pmodel" type="text" value="${esc(s.panelModel)}"></div>
          <div class="form-group"><label>Session TTL (hours)</label><input id="set-ttl" type="number" value="${s.sessionTtlHours}"></div>
          <div class="grid-2">
            <div class="form-group"><label>Max Login Attempts</label><input id="set-maxtry" type="number" value="${s.maxLoginAttempts}"></div>
            <div class="form-group"><label>Lockout (minutes)</label><input id="set-lock" type="number" value="${s.lockoutMinutes}"></div>
          </div>
          <div class="form-group"><label>IP Allowlist (comma separated CIDR/IP, blank = all)</label><input id="set-ips" type="text" value="${esc((s.ipAllowlist || []).join(', '))}" placeholder="127.0.0.1, 192.168.1.0/24"></div>
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:12px">
            <input type="checkbox" id="set-shell" ${s.allowQuickShell ? 'checked' : ''}> Enable Admin Quick PowerShell Console
          </label>
        </div>
        <div class="k-card">
          <div class="k-card-header"><span class="k-card-title">ALERT THRESHOLDS</span></div>
          <div class="form-group"><label>CPU Alert (%)</label><input id="set-acpu" type="number" value="${s.alerts.cpuThreshold}"></div>
          <div class="form-group"><label>RAM Alert (%)</label><input id="set-aram" type="number" value="${s.alerts.ramThreshold}"></div>
          <div class="form-group"><label>Disk Alert (%)</label><input id="set-adisk" type="number" value="${s.alerts.diskThreshold}"></div>
          <div class="form-group"><label>Network Spike Alert (Mbit/s)</label><input id="set-anet" type="number" value="${s.alerts.netMbpsThreshold}"></div>
          <button class="btn btn-primary" id="set-save">${esc(t('save'))}</button>
        </div>
      </div>
    `;
    document.getElementById('set-save').onclick = async () => {
      const r = await api('/api/settings', {
        method: 'POST',
        body: {
          panelName: document.getElementById('set-pname').value,
          panelModel: document.getElementById('set-pmodel').value,
          sessionTtlHours: Number(document.getElementById('set-ttl').value),
          maxLoginAttempts: Number(document.getElementById('set-maxtry').value),
          lockoutMinutes: Number(document.getElementById('set-lock').value),
          ipAllowlist: document.getElementById('set-ips').value.split(',').map((x) => x.trim()).filter(Boolean),
          allowQuickShell: document.getElementById('set-shell').checked,
          alerts: {
            cpuThreshold: Number(document.getElementById('set-acpu').value),
            ramThreshold: Number(document.getElementById('set-aram').value),
            diskThreshold: Number(document.getElementById('set-adisk').value),
            netMbpsThreshold: Number(document.getElementById('set-anet').value),
          },
        },
      });
      if (r.ok) {
        state.panelName = r.settings.panelName;
        state.panelModel = r.settings.panelModel;
        document.getElementById('top-brand-name').textContent = state.panelName;
        document.getElementById('top-brand-model').textContent = state.panelModel;
        toast('Settings saved');
      } else {
        toast(r.error, 'err');
      }
    };
  }

  async function renderActiveView(full = false) {
    if (!full) return updateLiveMetricsInPlace();
    switch (state.activeView) {
      case 'dashboard': renderDashboardView(); break;
      case 'traffic': renderTrafficView(); break;
      case 'cpu-ram': renderCpuRamView(); break;
      case 'adapters': renderAdaptersView(); break;
      case 'connections': await renderConnectionsView(); break;
      case 'diag': renderDiagView(); break;
      case 'storage': renderStorageView(); break;
      case 'processes': await renderProcessesView(); break;
      case 'services': await renderServicesView(); break;
      case 'system-az': await renderSystemAZView(false); break;
      case 'firewall': await renderFirewallView(); break;
      case 'users-rdp': await renderUsersRdpView(); break;
      case 'events': await renderEventsView(); break;
      case 'shell': renderShellView(); break;
      case 'auth': await renderAuthView(); break;
      case 'settings': await renderSettingsView(); break;
      default: renderDashboardView();
    }
    refreshIcons();
  }

  // Bootstrap & Global Listeners
  async function init() {
    document.querySelectorAll('[data-lang-switch]').forEach((btn) => {
      btn.onclick = () => applyLang(btn.dataset.langSwitch);
    });
    document.getElementById('modal-close-btn').onclick = closeModal;
    document.getElementById('modal-backdrop').onclick = (e) => {
      if (e.target.id === 'modal-backdrop') closeModal();
    };
    document.getElementById('hide-menu-btn').onclick = () => {
      state.sidebarCollapsed = !state.sidebarCollapsed;
      localStorage.setItem('vpsguard_sidebar', state.sidebarCollapsed ? '1' : '0');
      document.getElementById('sidebar').classList.toggle('collapsed', state.sidebarCollapsed);
      updateCollapseBtn();
    };
    document.getElementById('mobile-menu-btn').onclick = () => {
      const sb = document.getElementById('sidebar');
      setMobileDrawer(!sb.classList.contains('mobile-open'));
    };
    document.getElementById('sidebar-backdrop').onclick = () => setMobileDrawer(false);
    window.addEventListener('resize', () => {
      if (window.innerWidth > 780) setMobileDrawer(false);
      updateLiveMetricsInPlace();
    });
    document.getElementById('top-settings-btn').onclick = () => {
      state.activeView = state.user?.role === 'admin' ? 'settings' : 'auth';
      renderSidebar();
      renderActiveView(true);
    };
    document.getElementById('alert-indicator').onclick = () => {
      openModal({
        title: 'Active System Alerts',
        html: state.alerts.length
          ? state.alerts.map((a) => `<div class="alert-banner ${a.level === 'crit' ? 'error' : 'warn'}"><strong>${esc(t(a.messageKey))}</strong>: ${esc(a.value)} (threshold ${esc(a.threshold)}) — ${fmtDateTime(a.ts)}</div>`).join('')
          : '<p>No recent alerts.</p>',
        footerHtml: `<button class="btn btn-primary" id="al-close">${esc(t('close'))}</button>`,
      });
      document.getElementById('al-close').onclick = closeModal;
    };

    document.getElementById('quick-search-btn').onclick = () => {
      const items = NAV_SECTIONS.flatMap((s) => s.items.filter((i) => !i.adminOnly || state.user?.role === 'admin'));
      openModal({
        title: 'Quick Jump',
        html: `
          <input id="qj-inp" type="text" placeholder="Type view name..." autofocus>
          <div id="qj-list" style="margin-top:10px;display:flex;flex-direction:column;gap:4px"></div>
        `,
      });
      const drawList = () => {
        const q = document.getElementById('qj-inp').value.toLowerCase();
        document.getElementById('qj-list').innerHTML = items
          .filter((i) => t(i.labelKey).toLowerCase().includes(q) || i.id.includes(q))
          .map((i) => `<button class="btn btn-ghost qj-item" data-v="${i.id}" style="justify-content:flex-start">${luIcon(i.icon, 14)} ${esc(t(i.labelKey))}</button>`)
          .join('');
        refreshIcons();
        document.querySelectorAll('.qj-item').forEach((b) => {
          b.onclick = () => {
            closeModal();
            state.activeView = b.dataset.v;
            renderSidebar();
            renderActiveView(true);
          };
        });
      };
      document.getElementById('qj-inp').oninput = drawList;
      drawList();
    };

    document.getElementById('logout-btn').onclick = async () => {
      await api('/api/auth/logout', { method: 'POST', body: {} });
      showAuthScreen();
    };

    document.getElementById('auth-form').onsubmit = async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('auth-error');
      errBox.classList.add('hidden');
      const username = document.getElementById('auth-username').value.trim();
      const password = document.getElementById('auth-password').value;
      const totpCode = document.getElementById('auth-totp').value.trim();

      try {
        if (state.needsSetup) {
          const confirmPw = document.getElementById('auth-password-confirm').value;
          if (password !== confirmPw) {
            errBox.textContent = t('password_mismatch');
            errBox.classList.remove('hidden');
            return;
          }
          const r = await api('/api/auth/setup', { method: 'POST', body: { username, password } });
          if (!r.ok) throw new Error(r.error);
          state.needsSetup = false;
          state.user = r.user;
          state.csrfToken = r.csrfToken;
          showAppShell();
          return;
        }

        const r = await api('/api/auth/login', { method: 'POST', body: { username, password, totpCode } });
        if (r.requireTotp) {
          document.getElementById('auth-totp-group').classList.remove('hidden');
          document.getElementById('auth-totp').focus();
          if (r.error) {
            errBox.textContent = r.error;
            errBox.classList.remove('hidden');
          }
          return;
        }
        if (!r.ok) throw new Error(r.error);
        state.user = r.user;
        state.csrfToken = r.csrfToken;
        showAppShell();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      }
    };

    const status = await api('/api/auth/status');
    state.needsSetup = status.needsSetup;
    state.panelName = status.panelName || 'VPSGUARD';
    state.panelModel = status.panelModel || 'NX25';
    document.getElementById('auth-brand-name').textContent = state.panelName;
    document.getElementById('auth-brand-model').textContent = state.panelModel;
    if (!localStorage.getItem('vpsguard_lang') && status.defaultLang) {
      state.lang = status.defaultLang;
    }
    applyLang(state.lang);
    refreshIcons();

    if (status.authenticated && status.user) {
      state.user = status.user;
      state.csrfToken = status.csrfToken;
      showAppShell();
    } else {
      showAuthScreen();
    }
  }

  init();
})();
