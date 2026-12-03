// Controller for AGY Computer Use Powertools-style Settings & Diagnostics page (`src/sidecar/ui/settings.js`).
(function () {
  const BOOT = window.__AGY_CU_BOOT__ || {};
const PARAMS = new URLSearchParams(window.location.search);
const IS_EMBEDDED_HOST = PARAMS.get('embed') === 'host';

function readAndScrubToken() {
  const fromQuery = PARAMS.get('token') || '';
  if (fromQuery) {
    try {
      const clean = new URL(window.location.href);
      clean.searchParams.delete('token');
      window.history.replaceState(null, '', clean.pathname + clean.search + clean.hash);
    } catch {
      // Ignore history restrictions.
    }
  }
  return fromQuery || BOOT.token || '';
}

const TOKEN = readAndScrubToken();

const TAB_META = {
  overview: {
    title: '概览与诊断',
    desc: '查看 cua-driver（trycua/cua）运行状态、macOS 系统权限、CDP 宿主挂载与实时截帧性能。',
  },
  mcp: {
    title: 'MCP 工具精简',
    desc: '动态裁剪暴露给 Antigravity 的桌面工具集，消除浏览器工具冲突并节省上下文 Token。',
  },
  preview: {
    title: '悬浮 PiP 与画质',
    desc: '配置仿 Codex 原生置顶悬浮 PiP 行为、默认帧率、JPEG 压缩质量与分辨率上限。',
  },
  host: {
    title: '虚拟屏与宿主',
    desc: '管理 macOS 虚拟屏默认规格、Antigravity 左侧栏独立入口及自定义驱动路径。',
  },
};

const state = {
  tab: 'overview',
  settings: null,
  defaults: null,
  toolsCatalog: [],
  profileSets: { desktop: [], minimal: [] },
  diagnostics: null,
  searchQuery: '',
};

const $ = (id) => document.getElementById(id);

let toastTimer = null;
let saveBadgeTimer = null;

function showToast(msg) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}

function flashSaved(label = '已保存') {
  const badge = $('save-badge');
  if (!badge) return;
  badge.textContent = label;
  badge.classList.remove('hidden');
  clearTimeout(saveBadgeTimer);
  saveBadgeTimer = setTimeout(() => badge.classList.add('hidden'), 1800);
}

async function apiFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (TOKEN) headers.set('X-Sidecar-Token', TOKEN);
  if (options.body && typeof options.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(url, { ...options, headers });
}

function switchTab(nextTab) {
  if (!TAB_META[nextTab]) return;
  state.tab = nextTab;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    const active = btn.dataset.tab === nextTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('hidden', panel.id !== `tab-${nextTab}`);
  });
  $('section-title').textContent = TAB_META[nextTab].title;
  $('section-desc').textContent = TAB_META[nextTab].desc;
}

function classifyToolCategory(name) {
  if (/^(list_apps|list_windows|launch_app|kill_app|bring_to_front|set_window_frame|agent_display)$/.test(name)) {
    return '窗口与虚拟屏';
  }
  if (/^(get_window_state|get_desktop_state|verify_state|zoom|get_screen_size|get_accessibility_tree|parse_visual_regions)$/.test(name)) {
    return '观察与校验';
  }
  if (/^(run_steps|run_script|click|double_click|right_click|drag|type_text|press_key|hotkey|set_value|scroll|invoke_menu|move_cursor|get_cursor_position)$/.test(name)) {
    return '键鼠与菜单操控';
  }
  if (/^(clipboard_|start_session|end_session|get_session|list_sessions|check_permissions|health_report|get_guide)/.test(name)) {
    return '剪贴板、会话与诊断';
  }
  if (/^(page|get_browser_state|browser_)/.test(name)) {
    return '浏览器（默认裁剪防冲突）';
  }
  if (/^(start_recording|stop_recording|get_recording_state|replay_trajectory|install_ffmpeg)/.test(name)) {
    return '录制与回放';
  }
  return '光标特效与系统配置';
}

function computeEffectiveToolSet(settings) {
  const desktopSet = new Set(state.profileSets.desktop || []);
  const minimalSet = new Set(state.profileSets.minimal || []);
  const extraSet = new Set(settings.extraTools || []);
  const disableSet = new Set(settings.disableTools || []);

  const isBaseAllowed = (name) => {
    if (settings.toolProfile === 'full') return true;
    if (settings.toolProfile === 'minimal') return minimalSet.has(name);
    return desktopSet.has(name);
  };

  return {
    isBaseAllowed,
    isEnabled(name) {
      if (disableSet.has(name)) return false;
      if (extraSet.has(name)) return true;
      return isBaseAllowed(name);
    },
    isOverridden(name) {
      return extraSet.has(name) || disableSet.has(name);
    },
  };
}

function renderToolsSection() {
  if (!state.settings) return;
  const s = state.settings;
  document.querySelectorAll('#profile-segmented .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.profile === s.toolProfile);
  });

  const policy = computeEffectiveToolSet(s);
  const catalog = state.toolsCatalog || [];
  let totalBytes = 0;
  let enabledBytes = 0;
  let enabledCount = 0;

  for (const t of catalog) {
    totalBytes += t.bytes || 0;
    if (policy.isEnabled(t.name)) {
      enabledCount += 1;
      enabledBytes += t.bytes || 0;
    }
  }

  const ratio = totalBytes > 0 ? Math.round((enabledBytes / totalBytes) * 100) : 0;
  const savedPct = totalBytes > 0 ? Math.max(0, 100 - ratio) : 0;
  $('budget-summary').textContent = catalog.length
    ? `当前启用 ${enabledCount} / ${catalog.length} 个工具（约 ${(enabledBytes / 1024).toFixed(1)} KB）`
    : `当前档位：${s.toolProfile}（等待连接驱动获取完整工具目录）`;
  $('budget-savings').textContent = totalBytes > 0 ? `节省 ${savedPct}% Schema` : '--';
  $('budget-fill').style.width = `${Math.max(6, Math.min(100, ratio))}%`;

  const container = $('tool-groups');
  container.innerHTML = '';
  if (catalog.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-note';
    empty.textContent = '未获取到上游工具列表，请确认 cua-driver 已安装并点击右上角「刷新状态」。';
    container.append(empty);
    return;
  }

  const q = state.searchQuery.trim().toLowerCase();
  const grouped = new Map();
  for (const t of catalog) {
    if (q && !t.name.toLowerCase().includes(q)) continue;
    const cat = classifyToolCategory(t.name);
    if (!grouped.has(cat)) grouped.set(cat, []);
    grouped.get(cat).push(t);
  }

  if (grouped.size === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-note';
    empty.textContent = `未找到匹配 "${state.searchQuery}" 的工具。`;
    container.append(empty);
    return;
  }

  for (const [cat, list] of grouped) {
    const sec = document.createElement('div');
    const h = document.createElement('div');
    h.className = 'tool-group-title';
    h.textContent = `${cat} (${list.length})`;
    const grid = document.createElement('div');
    grid.className = 'tool-grid';

    for (const t of list) {
      const enabled = policy.isEnabled(t.name);
      const overridden = policy.isOverridden(t.name);
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `tool-chip${enabled ? ' enabled' : ''}${overridden ? ' overridden' : ''}`;
      chip.title = `${t.name} (${((t.bytes || 0) / 1024).toFixed(1)} KB)`;

      const nameEl = document.createElement('span');
      nameEl.className = 'tool-name';
      nameEl.textContent = t.name;

      const stateEl = document.createElement('span');
      stateEl.className = 'tool-state';
      stateEl.textContent = enabled ? (overridden ? '+自定义' : '启用') : (overridden ? '−已屏蔽' : '关闭');

      chip.append(nameEl, stateEl);
      chip.addEventListener('click', () => toggleSingleTool(t.name));
      grid.append(chip);
    }

    sec.append(h, grid);
    container.append(sec);
  }
}

async function toggleSingleTool(toolName) {
  if (!state.settings) return;
  const s = state.settings;
  const policy = computeEffectiveToolSet(s);
  const currentlyEnabled = policy.isEnabled(toolName);
  const baseAllowed = policy.isBaseAllowed(toolName);

  const extra = new Set(s.extraTools || []);
  const disabled = new Set(s.disableTools || []);

  if (currentlyEnabled) {
    extra.delete(toolName);
    if (baseAllowed) disabled.add(toolName);
  } else {
    disabled.delete(toolName);
    if (!baseAllowed) extra.add(toolName);
  }

  await savePatch({
    extraTools: [...extra],
    disableTools: [...disabled],
  });
}

function renderSettingsControls() {
  if (!state.settings) return;
  const s = state.settings;
  if ($('toggle-auto-pip-overview')) $('toggle-auto-pip-overview').checked = Boolean(s.autoPip);
  if ($('set-auto-pip')) $('set-auto-pip').checked = Boolean(s.autoPip);
  if ($('set-pip-corner')) $('set-pip-corner').value = s.pipCorner || 'top-right';
  if ($('set-pip-size')) $('set-pip-size').value = s.pipSize || 'medium';
  if ($('set-pip-autohide')) {
    const val = String(s.pipAutoHideSec ?? 8);
    const sel = $('set-pip-autohide');
    if ([...sel.options].some((o) => o.value === val)) sel.value = val;
  }

  $('set-fps').value = String(s.defaultFps);
  $('set-format').value = s.streamFormat;
  $('set-quality').value = String(s.jpegQuality);
  $('set-quality-val').textContent = String(s.jpegQuality);
  $('set-compact-dim').value = String(s.compactDimension);
  $('set-expanded-dim').value = String(s.expandedDimension);
  $('set-autofollow').checked = Boolean(s.autoFollow);

  const presetVal = `${s.virtualDisplayWidth}x${s.virtualDisplayHeight}`;
  const presetSelect = $('set-vdisp-preset');
  if ([...presetSelect.options].some((o) => o.value === presetVal)) {
    presetSelect.value = presetVal;
  }
  $('set-vdisp-name').value = s.virtualDisplayName || 'Agent Desktop';
  $('set-left-sidebar').checked = Boolean(s.leftSidebarEntry);
  $('set-driver-path').value = s.customDriverPath || '';
  $('kpi-profile').textContent = s.toolProfile;

  renderToolsSection();
}

function renderDiagnostics() {
  const d = state.diagnostics;
  if (!d) return;

  if ($('nav-version')) {
    $('nav-version').textContent = `v${d.version || BOOT.version || '0.1.0'} · trycua/cua`;
  }

  // Driver KPI
  const drv = d.bridge || {};
  $('kpi-driver').textContent = drv.binaryFound
    ? (drv.serverInfo?.version ? `v${drv.serverInfo.version}` : (d.cliVersion || '已安装'))
    : '未安装';
  $('kpi-driver-sub').textContent = drv.binaryPath || '未检测到 cua-driver';

  // Permissions KPI
  const perms = d.permissions;
  if (d.platform !== 'darwin') {
    $('kpi-perms').textContent = '无需授权';
    $('kpi-perms-sub').textContent = d.platform;
    $('btn-grant-perms').disabled = true;
  } else if (perms) {
    const bothOk = perms.accessibility && perms.screenRecording;
    $('kpi-perms').textContent = bothOk ? '全部就绪 ✅' : '缺少权限 ⚠️';
    $('kpi-perms-sub').textContent = `辅助功能:${perms.accessibility ? '开' : '关'} · 录屏:${perms.screenRecording ? '开' : '关'}`;
  } else {
    $('kpi-perms').textContent = '未知';
    $('kpi-perms-sub').textContent = '驱动未连接';
  }

  // Profile KPI
  const enabledTools = d.policySummary?.enabledCount ?? '--';
  const totalTools = d.policySummary?.totalCount ?? '--';
  $('kpi-profile-sub').textContent = `${enabledTools} / ${totalTools} 工具启用`;

  // Perf KPI
  const cs = d.captureStats || {};
  const savedKb = Math.round((cs.bytesSaved || 0) / 1024);
  $('kpi-perf').textContent = cs.avgLatencyMs ? `${cs.avgLatencyMs} ms` : '空闲待命';
  $('kpi-perf-sub').textContent = `304 省流 ${savedKb} KB · 合并 ${cs.coalescedHits || 0} 次`;

  // Telemetry toggle
  if (typeof d.telemetryEnabled === 'boolean') {
    $('toggle-telemetry').checked = d.telemetryEnabled;
    $('telemetry-detail').textContent = d.telemetryEnabled
      ? '当前状态：已开启（匿名计数，不含内容或路径）'
      : '当前状态：已关闭';
  }

  // CDP status
  const cdp = d.cdp || {};
  const pill = $('cdp-pill');
  if (!cdp.enabled) {
    pill.textContent = '已关闭';
    pill.className = 'status-pill';
    $('cdp-detail').textContent = '已在「虚拟屏与宿主」中关闭左侧栏入口。';
  } else if (cdp.mounted) {
    pill.textContent = `已挂载 :${cdp.cdpPort}`;
    pill.className = 'status-pill ok';
    $('cdp-detail').textContent = `已通过本地 CDP 端口 ${cdp.cdpPort} 零冲突挂载到 Antigravity 左侧栏。`;
  } else {
    pill.textContent = '未检测到调试端口';
    pill.className = 'status-pill warn';
    $('cdp-detail').textContent = cdp.lastError || 'Antigravity 未开启 --remote-debugging-port；仍可在右侧栏点 ⚙ 使用完整设置。';
  }

  if (d.settingsPath) {
    $('settings-path-hint').textContent = `配置文件：${d.settingsPath}`;
  }

  const pip = d.pip || {};
  const pipDetail = $('pip-status-detail');
  if (pipDetail) {
    if (!pip.supported) {
      pipDetail.textContent = '当前平台非 macOS，将回退为独立浏览器浮窗模式。';
    } else if (pip.error) {
      pipDetail.textContent = `原生 PiP 引擎异常：${pip.error}`;
    } else {
      const stateText = pip.visible ? '当前悬浮中' : '待命中（Agent 调用桌面工具时自动弹出）';
      pipDetail.textContent = `${stateText} · 角落 ${pip.corner || 'top-right'} · ${pip.autoHideSec ? `${pip.autoHideSec}s 空闲自动收起` : '手动收起'}`;
    }
  }
}

async function loadAll() {
  try {
    const [setRes, diagRes] = await Promise.all([
      apiFetch('/api/settings'),
      apiFetch('/api/diagnostics'),
    ]);
    const setData = await setRes.json();
    const diagData = await diagRes.json();

    if (setData.ok) {
      state.settings = setData.settings;
      state.defaults = setData.defaults;
      state.toolsCatalog = setData.toolsCatalog || [];
      state.profileSets = setData.profileSets || { desktop: [], minimal: [] };
      renderSettingsControls();
    }
    if (diagData.ok) {
      state.diagnostics = diagData;
      renderDiagnostics();
    }
  } catch (err) {
    showToast(`加载配置失败: ${err.message}`);
  }
}

async function savePatch(patch, toastMsg = '') {
  try {
    const res = await apiFetch('/api/settings', {
      method: 'POST',
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || '保存失败');
    state.settings = data.settings;
    if (data.pip && state.diagnostics) {
      state.diagnostics.pip = data.pip;
      renderDiagnostics();
    }
    renderSettingsControls();
    flashSaved();
    if (toastMsg) showToast(toastMsg);
    // Refresh diagnostics quietly when host/runtime settings change
    if ('leftSidebarEntry' in patch || 'customDriverPath' in patch || 'toolProfile' in patch) {
      const diagRes = await apiFetch('/api/diagnostics');
      const diagData = await diagRes.json();
      if (diagData.ok) {
        state.diagnostics = diagData;
        renderDiagnostics();
      }
    }
  } catch (err) {
    showToast(`保存失败: ${err.message}`);
  }
}

function wireEvents() {
  if (IS_EMBEDDED_HOST) {
    $('btn-back-host')?.classList.remove('hidden');
    $('btn-back-host')?.addEventListener('click', () => {
      window.parent?.postMessage({ type: 'agy-cu-close-settings' }, '*');
    });
  }

  $('btn-open-aux')?.addEventListener('click', () => {
    if (IS_EMBEDDED_HOST) {
      window.parent?.postMessage({ type: 'agy-cu-open-aux-pane' }, '*');
      showToast('已切换回对话并打开右侧栏');
    } else {
      window.location.href = `/?token=${encodeURIComponent(TOKEN)}`;
    }
  });

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('btn-refresh-diag')?.addEventListener('click', async () => {
    await loadAll();
    showToast('已刷新驱动与宿主状态');
  });

  $('btn-grant-perms')?.addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/permissions/grant', { method: 'POST', body: '{}' });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '启动权限引导失败');
      showToast('已启动 Cua Driver 系统权限引导窗口');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('toggle-telemetry')?.addEventListener('change', async (ev) => {
    const enabled = ev.target.checked;
    try {
      const res = await apiFetch('/api/telemetry', {
        method: 'POST',
        body: JSON.stringify({ enabled }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '切换遥测失败');
      flashSaved(enabled ? '已开启遥测' : '已关闭遥测');
      await loadAll();
    } catch (err) {
      ev.target.checked = !enabled;
      showToast(err.message);
    }
  });

  $('btn-copy-diag')?.addEventListener('click', async () => {
    try {
      const text = JSON.stringify(
        { diagnostics: state.diagnostics, settings: state.settings },
        null,
        2,
      );
      await navigator.clipboard.writeText(text);
      showToast('已复制诊断 JSON 到剪贴板');
    } catch {
      showToast('复制失败，请检查剪贴板权限');
    }
  });

  document.querySelectorAll('#profile-segmented .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      savePatch(
        { toolProfile: btn.dataset.profile },
        `已切换为 ${btn.dataset.profile} 档（刷新 MCP 即可同步工具列表）`,
      );
    });
  });

  $('tool-search')?.addEventListener('input', (ev) => {
    state.searchQuery = ev.target.value || '';
    renderToolsSection();
  });

  $('btn-clear-overrides')?.addEventListener('click', () => {
    savePatch({ extraTools: [], disableTools: [] }, '已清除全部单工具自定义覆写');
  });

  async function triggerPipShow() {
    try {
      const res = await apiFetch('/api/pip/show', {
        method: 'POST',
        body: JSON.stringify({ manual: true }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok || !data.shown) {
        throw new Error(data.error || data.reason || '弹出悬浮 PiP 失败');
      }
      showToast('已弹出置顶悬浮 PiP 小窗（可拖拽 / 双击放大）');
      const diagRes = await apiFetch('/api/diagnostics');
      const diagData = await diagRes.json();
      if (diagData.ok) {
        state.diagnostics = diagData;
        renderDiagnostics();
      }
    } catch (err) {
      showToast(`弹出 PiP 失败: ${err.message}`);
    }
  }

  async function triggerPipHide() {
    try {
      await apiFetch('/api/pip/hide', {
        method: 'POST',
        body: JSON.stringify({ userDismissed: true }),
      });
      showToast('已隐藏悬浮 PiP 小窗');
      const diagRes = await apiFetch('/api/diagnostics');
      const diagData = await diagRes.json();
      if (diagData.ok) {
        state.diagnostics = diagData;
        renderDiagnostics();
      }
    } catch (err) {
      showToast(`隐藏 PiP 失败: ${err.message}`);
    }
  }

  $('btn-nav-pip')?.addEventListener('click', triggerPipShow);
  $('btn-overview-pip-test')?.addEventListener('click', triggerPipShow);
  $('btn-overview-pip-hide')?.addEventListener('click', triggerPipHide);
  $('btn-pip-test')?.addEventListener('click', triggerPipShow);
  $('btn-pip-hide')?.addEventListener('click', triggerPipHide);

  const onAutoPipChange = (ev) => {
    savePatch(
      { autoPip: ev.target.checked },
      ev.target.checked ? '已开启自动弹出置顶 PiP' : '已关闭自动弹出 PiP（仍可手动弹出）',
    );
  };
  $('toggle-auto-pip-overview')?.addEventListener('change', onAutoPipChange);
  $('set-auto-pip')?.addEventListener('change', onAutoPipChange);
  $('set-pip-corner')?.addEventListener('change', (ev) => {
    savePatch({ pipCorner: ev.target.value }, '已更新 PiP 停靠角落');
  });
  $('set-pip-size')?.addEventListener('change', (ev) => {
    savePatch({ pipSize: ev.target.value }, '已更新 PiP 小窗尺寸');
  });
  $('set-pip-autohide')?.addEventListener('change', (ev) => {
    savePatch({ pipAutoHideSec: Number(ev.target.value) });
  });

  $('set-fps')?.addEventListener('change', (ev) => {
    savePatch({ defaultFps: Number(ev.target.value) });
  });
  $('set-format')?.addEventListener('change', (ev) => {
    savePatch({ streamFormat: ev.target.value });
  });
  $('set-quality')?.addEventListener('input', (ev) => {
    $('set-quality-val').textContent = ev.target.value;
  });
  $('set-quality')?.addEventListener('change', (ev) => {
    savePatch({ jpegQuality: Number(ev.target.value) });
  });
  $('set-compact-dim')?.addEventListener('change', (ev) => {
    savePatch({ compactDimension: Number(ev.target.value) });
  });
  $('set-expanded-dim')?.addEventListener('change', (ev) => {
    savePatch({ expandedDimension: Number(ev.target.value) });
  });
  $('set-autofollow')?.addEventListener('change', (ev) => {
    savePatch({ autoFollow: ev.target.checked });
  });

  $('set-vdisp-preset')?.addEventListener('change', (ev) => {
    const [w, h] = String(ev.target.value).split('x').map(Number);
    if (w && h) savePatch({ virtualDisplayWidth: w, virtualDisplayHeight: h });
  });
  $('set-vdisp-name')?.addEventListener('change', (ev) => {
    savePatch({ virtualDisplayName: ev.target.value });
  });
  $('set-left-sidebar')?.addEventListener('change', (ev) => {
    savePatch(
      { leftSidebarEntry: ev.target.checked },
      ev.target.checked ? '已开启左侧栏入口' : '已移除左侧栏入口',
    );
  });
  $('btn-save-path')?.addEventListener('click', () => {
    savePatch({ customDriverPath: $('set-driver-path').value }, '已应用自定义驱动路径');
  });

  $('btn-reset-all')?.addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/settings/reset', { method: 'POST', body: '{}' });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '重置失败');
      state.settings = data.settings;
      renderSettingsControls();
      showToast('已恢复全部默认设置');
    } catch (err) {
      showToast(err.message);
    }
  });
}

wireEvents();
loadAll();
})();
