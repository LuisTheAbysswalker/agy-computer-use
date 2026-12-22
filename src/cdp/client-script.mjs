// Self-contained, namespaced DOM script injected into Antigravity's Hub renderer via CDP (`src/cdp/client-script.mjs`).
// Zero React/router private-symbol monkey-patching — coexists cleanly with agy-powertools and host upgrades.

export const HOST_SCRIPT_REV = 18;

// Monochrome Material-Symbols-style 16x16 desktop + pointer icon matching Antigravity's native sidebar aesthetic.
const COMPACT_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true" style="flex-shrink:0"><path d="M340-140v-60h110v-80H180q-33 0-56.5-23.5T100-360v-380q0-33 23.5-56.5T180-820h600q33 0 56.5 23.5T860-740v380q0 33-23.5 56.5T780-280H510v80h110v60H340ZM180-340h600q8 0 14-6t6-14v-380q0-8-6-14t-14-6H180q-8 0-14 6t-6 14v380q0 8 6 14t14 6Zm210-310 215 112-86 24-28 86-101-222Z"/></svg>`;

// Pure read-only probe so PiP content-area anchoring works even when leftSidebarEntry is disabled.
export function buildContentBoundsProbeScript() {
  return `(() => {
    try {
      const viaHost = globalThis.__agyComputerUseHost?.getContentScreenBounds?.();
      if (viaHost && viaHost.width >= 300 && viaHost.height >= 180) return viaHost;
      if (document.visibilityState === 'hidden') return null;
      const candidates = [
        ...document.querySelectorAll('div.flex-1.min-w-0.h-full'),
        ...document.querySelectorAll('main'),
      ];
      let best = null;
      let bestArea = 0;
      for (const el of candidates) {
        if (!el || el.closest('[data-agy-cu-root]')) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 320 || r.height < 240) continue;
        const area = r.width * r.height;
        if (area > bestArea) {
          bestArea = area;
          best = el;
        }
      }
      if (!best) return null;
      const r = best.getBoundingClientRect();
      const chromeTop = Math.max(0, Math.round((window.outerHeight || 0) - (window.innerHeight || 0)));
      const chromeLeft = Math.max(0, Math.round(((window.outerWidth || 0) - (window.innerWidth || 0)) / 2));
      const topInset = r.top < 36 ? Math.max(0, Math.round(40 - r.top)) : 0;
      const width = Math.round(r.width);
      const height = Math.round(r.height - topInset);
      if (width < 300 || height < 180) return null;
      return {
        x: Math.round((window.screenX || 0) + chromeLeft + r.left),
        y: Math.round((window.screenY || 0) + chromeTop + r.top + topInset),
        width,
        height,
        focused: typeof document.hasFocus === 'function' ? document.hasFocus() : false,
        visible: document.visibilityState === 'visible',
      };
    } catch {
      return null;
    }
  })();`;
}

// Standalone CDP script to expand Antigravity's Right Aux Pane & activate AGY Computer Use
// even if the user disabled leftSidebarEntry (falls back gracefully when mounted host helper is absent).
export function buildOpenAuxPaneScript({
  pluginId = 'agy-computer-use',
  sidecarId = 'live_pane',
  displayName = 'AGY Computer Use',
} = {}) {
  const cfg = JSON.stringify({
    pluginId: String(pluginId),
    sidecarId: String(sidecarId),
    displayName: String(displayName),
  });
  return `(async () => {
    try {
      if (typeof globalThis.__agyComputerUseHost?.openAuxPane === 'function') {
        return await globalThis.__agyComputerUseHost.openAuxPane();
      }
      const CFG = ${cfg};
      const waitForDom = (pred, timeoutMs = 800, intervalMs = 40) =>
        new Promise((resolve) => {
          const first = pred();
          if (first) { resolve(first); return; }
          const deadline = Date.now() + timeoutMs;
          const timer = setInterval(() => {
            const hit = pred();
            if (hit || Date.now() >= deadline) {
              clearInterval(timer);
              resolve(hit || null);
            }
          }, intervalMs);
        });
      const isVisible = () => {
        for (const f of document.querySelectorAll('iframe')) {
          const src = String(f.getAttribute('src') || '');
          if (!src.includes(CFG.pluginId + '--' + CFG.sidecarId) || src.includes('/settings')) continue;
          const r = f.getBoundingClientRect();
          if (r.width > 120 && r.height > 120) return true;
        }
        return false;
      };
      const toggleBtn = document.querySelector('[data-testid="toggle-aux-sidebar"]');
      if (!toggleBtn) return { opened: false, reason: 'no_aux_sidebar' };
      const collapsed =
        toggleBtn.getAttribute('aria-expanded') === 'false' ||
        toggleBtn.getAttribute('aria-pressed') === 'false';
      if (collapsed) {
        toggleBtn.click();
        await waitForDom(
          () =>
            toggleBtn.getAttribute('aria-expanded') === 'true' ||
            toggleBtn.getAttribute('aria-pressed') === 'true' ||
            isVisible() ||
            Boolean(document.querySelector('[data-testid="side-panel-new-tab-view"], [data-testid="side-panel-new-tab-button"]')),
          700,
        );
      }
      if (isVisible()) return { opened: true, via: 'already_active' };
      const targetName = CFG.displayName.trim().toLowerCase();
      for (const btn of document.querySelectorAll('button, [role="tab"]')) {
        const r = btn.getBoundingClientRect();
        if (r.width < 12 || r.height < 12 || r.top < 0 || r.top > 52 || r.left < window.innerWidth * 0.35) continue;
        const title = String(btn.getAttribute('title') || btn.getAttribute('aria-label') || '').trim().toLowerCase();
        const text = String(btn.textContent || '').trim().toLowerCase();
        if (title.startsWith('close ') || title.includes('关闭')) continue;
        if (title === targetName || text === targetName) {
          btn.click();
          if (await waitForDom(isVisible, 700)) return { opened: true, via: 'existing_tab' };
          break;
        }
      }
      let extCard = document.querySelector('[data-testid="new-tab-card-extensions"]');
      if (!extCard || extCard.getBoundingClientRect().width < 10) {
        const newTabBtn = document.querySelector('[data-testid="side-panel-new-tab-button"]');
        if (newTabBtn) {
          newTabBtn.click();
          extCard = await waitForDom(() => {
            const el = document.querySelector('[data-testid="new-tab-card-extensions"]');
            return el && el.getBoundingClientRect().width > 10 ? el : null;
          }, 700);
        }
      }
      if (extCard) {
        extCard.click();
        const item = await waitForDom(() => {
          for (const el of document.querySelectorAll('[data-testid="plugins-submenu-item"], [role="menuitem"]')) {
            const r = el.getBoundingClientRect();
            if (r.width < 12 || r.height < 12 || r.left < window.innerWidth * 0.35) continue;
            const label = (String(el.textContent || '') + ' ' + String(el.getAttribute('title') || '')).toLowerCase();
            if (label.includes(targetName) || label.includes('computer use')) return el;
          }
          return null;
        }, 700);
        if (item) {
          item.click();
          if (await waitForDom(isVisible, 900)) return { opened: true, via: 'plugins_submenu' };
        }
      }
      return { opened: isVisible(), via: 'panel_toggled' };
    } catch {
      return { opened: false, reason: 'eval_error' };
    }
  })();`;
}

export function buildHostClientScript({
  port,
  token,
  version,
  pluginId = 'agy-computer-use',
  sidecarId = 'live_pane',
  displayName = 'AGY Computer Use',
  updateNotice = null,
}) {
  const cfg = JSON.stringify({
    rev: HOST_SCRIPT_REV,
    port: Number(port),
    token: String(token || ''),
    version: String(version || '0.7.0'),
    pluginId: String(pluginId),
    sidecarId: String(sidecarId),
    displayName: String(displayName),
    iconSvg: COMPACT_ICON_SVG,
    updateNotice: updateNotice && typeof updateNotice === 'object' ? updateNotice : null,
  });

  return `(() => {
    const CFG = ${cfg};
    const prev = globalThis.__agyComputerUseHost;
    if (prev && prev.rev === CFG.rev && prev.version === CFG.version && prev.port === CFG.port && prev.token === CFG.token && prev.isAlive?.()) {
      prev.ensureMounted?.();
      if (CFG.updateNotice) prev.setUpdateNotice?.(CFG.updateNotice);
      return { status: 'already_mounted', version: CFG.version, rev: CFG.rev };
    }
    const prevWasOpen = Boolean(prev?.isOpen?.());
    try { prev?.dispose?.(); } catch {}

    const NAV_ATTR = 'sidebar-nav';
    const OVERLAY_ATTR = 'settings-overlay';
    const STYLE_ATTR = 'sidebar-style';
    const THEME_VARS = [
      '--background', '--foreground', '--card', '--card-foreground', '--card-border',
      '--popover', '--popover-foreground', '--primary', '--primary-foreground', '--cta-foreground',
      '--secondary', '--secondary-foreground', '--muted', '--muted-foreground',
      '--accent', '--accent-foreground', '--success', '--warning', '--error', '--destructive', '--link',
      '--border', '--glass-border',
      '--input', '--ring', '--sidebar', '--color-sidebar', '--sidebar-foreground',
      '--sidebar-secondary', '--sidebar-muted',
      '--sidebar-accent', '--sidebar-accent-foreground', '--sidebar-border'
    ];

    let disposed = false;
    let overlayOpen = false;
    let navWrap = null;
    let navBtn = null;
    let updatePillEl = null;
    let updateNotice = CFG.updateNotice || null;
    let pendingFocusUpdate = false;
    let overlayEl = null;
    let overlayStatusEl = null;
    let iframeEl = null;
    let iframeReady = false;
    let iframePort = 0;
    let iframeRetryCount = 0;
    let iframeWatchdogTimer = null;
    let iframeRetryTimer = null;
    let iframeLoadToken = 0;
    let mainHostEl = null;
    let mainHostOrigPosition = '';
    let lastPath = location.pathname + location.search;
    let lastHostLang = '';
    let lastLangCheckAt = 0;
    let lastReportedConv = null;
    let sidebarCollapsed = false;
    let styleMounted = false;
    let mutationRaf = 0;
    let pathTimer = null;
    let domObserver = null;
    let themeObserver = null;
    let navResizeObserver = null;

    function detectThemePayload() {
      const rootStyle = getComputedStyle(document.documentElement);
      const bodyStyle = document.body ? getComputedStyle(document.body) : rootStyle;
      const cssVariables = {};
      for (const name of THEME_VARS) {
        const val = rootStyle.getPropertyValue(name).trim() || bodyStyle.getPropertyValue(name).trim();
        if (val) cssVariables[name] = val;
      }
      const cls = document.documentElement.className || '';
      const attrTheme = (document.documentElement.getAttribute('data-theme') || '').toLowerCase();
      const colorScheme = String(rootStyle.colorScheme || '').trim().toLowerCase();
      let theme = 'dark';
      if (attrTheme === 'light' || attrTheme === 'dark') {
        theme = attrTheme;
      } else if (/\\blight\\b/i.test(cls) && !/\\bdark\\b/i.test(cls)) {
        theme = 'light';
      } else if (colorScheme === 'light' || colorScheme === 'dark') {
        theme = colorScheme;
      } else if (document.body) {
        const bg = getComputedStyle(document.body).backgroundColor || '';
        const m = bg.match(/rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)/i);
        if (m) {
          const lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
          theme = lum > 145 ? 'light' : 'dark';
        }
      }
      return { theme, cssVariables };
    }

    function pushThemeToIframe() {
      const msg = { type: 'theme-change', payload: detectThemePayload() };
      const targets = new Set();
      if (iframeEl && iframeEl.contentWindow) targets.add(iframeEl.contentWindow);
      document.querySelectorAll('iframe').forEach((f) => {
        if (isOwnPluginFrameUrl(f.getAttribute('src')) && f.contentWindow) {
          targets.add(f.contentWindow);
        }
      });
      targets.forEach((win) => {
        try {
          win.postMessage(msg, '*');
        } catch {}
      });
    }

    function isZhLang(lang) {
      return String(lang || '').trim().toLowerCase().startsWith('zh');
    }

    function detectHostLanguage() {
      // 1. Live Powertools localization runtime (updates immediately when toggled in Powertools)
      const ptLive = globalThis.__agyLocalization?.language;
      if (typeof ptLive === 'string' && ptLive.trim()) return ptLive.trim();
      // 2. Persisted Powertools language key in localStorage
      try {
        const ptStored = localStorage.getItem('agy-powertools-language');
        if (typeof ptStored === 'string' && ptStored.trim()) return ptStored.trim();
      } catch {}
      // 3. Visible Antigravity sidebar navigation label
      const customText = (document.querySelector('a[href="/customizations"]')?.textContent || '').trim();
      if (customText) {
        if (/[\\u4e00-\\u9fff]/.test(customText)) return 'zh-CN';
        if (/^[A-Za-z\\s-]+$/.test(customText)) return 'en';
      }
      // 4. Browser / OS fallback
      const nav = navigator.language || (Array.isArray(navigator.languages) ? navigator.languages[0] : '') || '';
      if (nav) return nav;
      return document.documentElement.lang || 'en';
    }

    function isOwnPluginFrameUrl(src) {
      const s = String(src || '').trim();
      if (!s) return false;
      const pluginSchemePrefix = 'plugin://' + CFG.pluginId + '--' + CFG.sidecarId;
      if (s.startsWith(pluginSchemePrefix)) {
        const nextCh = s.charAt(pluginSchemePrefix.length);
        return nextCh === '' || nextCh === '-' || nextCh === '/' || nextCh === '?';
      }
      const localPrefix = 'http://127.0.0.1:' + CFG.port;
      if (s.startsWith(localPrefix)) {
        const nextCh = s.charAt(localPrefix.length);
        return nextCh === '' || nextCh === '/' || nextCh === '?';
      }
      return false;
    }

    function isPluginIframeSource(srcWin) {
      if (!srcWin) return false;
      if (iframeEl && iframeEl.contentWindow && srcWin === iframeEl.contentWindow) return true;
      const frames = document.querySelectorAll('iframe');
      for (const f of frames) {
        if (!f || f.contentWindow !== srcWin) continue;
        if (isOwnPluginFrameUrl(f.getAttribute('src'))) return true;
      }
      return false;
    }

    function pushLangToIframe(langOverride) {
      const lang = langOverride || detectHostLanguage();
      lastHostLang = lang;
      if (navBtn) {
        navBtn.title = isZhLang(lang) ? 'AGY Computer Use 设置与诊断' : 'AGY Computer Use Settings & Diagnostics';
        updateNavButtonState();
      }
      const msg = { type: 'agy-cu-host-lang', lang };
      const targets = new Set();
      if (iframeEl && iframeEl.contentWindow) targets.add(iframeEl.contentWindow);
      document.querySelectorAll('iframe').forEach((f) => {
        if (isOwnPluginFrameUrl(f.getAttribute('src')) && f.contentWindow) {
          targets.add(f.contentWindow);
        }
      });
      targets.forEach((win) => {
        try {
          win.postMessage(msg, '*');
        } catch {}
      });
    }

    function extractConversationId(pathname = location.pathname) {
      const p = String(pathname || '');
      if (!p.startsWith('/c/')) return '';
      const seg = p.slice(3).split('/')[0] || '';
      return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(seg) ? seg : '';
    }

    function pushCdpHostEvent(payload) {
      if (typeof globalThis.__agyCuEvent !== 'function') return false;
      try {
        globalThis.__agyCuEvent(JSON.stringify(payload));
        return true;
      } catch {
        return false;
      }
    }

    function pushHostContextToIframes(force = false) {
      const convId = extractConversationId(location.pathname);
      if (!force && convId === lastReportedConv) return;
      lastReportedConv = convId;
      pushCdpHostEvent({
        type: 'host_context',
        conversationId: convId,
        path: location.pathname,
      });
      const msg = {
        type: 'agy-cu-host-context',
        conversationId: convId,
        path: location.pathname,
      };
      const targets = new Set();
      if (iframeEl && iframeEl.contentWindow) targets.add(iframeEl.contentWindow);
      document.querySelectorAll('iframe').forEach((f) => {
        if (isOwnPluginFrameUrl(f.getAttribute('src')) && f.contentWindow) {
          targets.add(f.contentWindow);
        }
      });
      targets.forEach((win) => {
        try {
          win.postMessage(msg, '*');
        } catch {}
      });
    }

    function syncHostLanguageIfChanged() {
      const curLang = detectHostLanguage();
      if (curLang && curLang !== lastHostLang) {
        pushLangToIframe(curLang);
      }
    }

    function resolveSettingsIframeUrl(retryAttempt = 0) {
      const hasPluginIframes = [...document.querySelectorAll('iframe')].some((f) =>
        String(f.getAttribute('src') || '').startsWith('plugin://'),
      );
      const hostLang = detectHostLanguage();
      const qs =
        'token=' +
        encodeURIComponent(CFG.token) +
        '&embed=host' +
        (hostLang ? '&lang=' + encodeURIComponent(hostLang) : '') +
        (retryAttempt > 0 ? '&_r=' + String(retryAttempt) + '_' + String(Date.now()) : '');
      if (hasPluginIframes || location.protocol === 'https:') {
        return 'plugin://' + CFG.pluginId + '--' + CFG.sidecarId + '-' + CFG.port + '/settings?' + qs;
      }
      return 'http://127.0.0.1:' + CFG.port + '/settings?' + qs;
    }

    function isHorizontalFlexRow(el) {
      if (!el || typeof getComputedStyle !== 'function') return false;
      try {
        const cs = getComputedStyle(el);
        const disp = String(cs.display || '');
        const dir = String(cs.flexDirection || '');
        return (disp === 'flex' || disp === 'inline-flex') && (dir === 'row' || dir === 'row-reverse');
      } catch {
        return false;
      }
    }

    function findSidebarAnchor() {
      const customLink = document.querySelector('a[href="/customizations"]');
      // Prefer Antigravity's vertical navigation list ([data-testid="sidebar-navigation-items"]):
      // in Antigravity 2.38.0+, a[href="/customizations"] sits inside a horizontal group/plugin-row flex-row wrapper.
      const navList =
        customLink?.closest?.('[data-testid="sidebar-navigation-items"]') ||
        document.querySelector('[data-testid="sidebar-navigation-items"]');
      if (navList && !isHorizontalFlexRow(navList)) {
        return { container: navList };
      }
      // Fallback for older/future layouts without that testid: walk up past any horizontal flex-row wrapper.
      let cur = customLink?.parentElement || null;
      for (let depth = 0; cur && depth < 4; depth += 1) {
        if (!isHorizontalFlexRow(cur)) return { container: cur };
        cur = cur.parentElement;
      }
      return navList ? { container: navList } : null;
    }

    function findMainContentHost() {
      const candidates = [
        ...document.querySelectorAll('div.flex-1.min-w-0.h-full'),
        ...document.querySelectorAll('main'),
      ];
      let best = null;
      let bestArea = 0;
      for (const el of candidates) {
        if (!el || el.closest('[data-agy-cu-root]')) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 320 || r.height < 240) continue;
        const area = r.width * r.height;
        if (area > bestArea) {
          bestArea = area;
          best = el;
        }
      }
      return best;
    }

    function isOverlayActuallyVisible() {
      return Boolean(
        overlayOpen &&
        overlayEl &&
        overlayEl.isConnected &&
        overlayEl.style.display !== 'none'
      );
    }

    function updateNavButtonState(widthOverride = null) {
      if (!navBtn) return;
      const active = isOverlayActuallyVisible();
      navBtn.setAttribute('aria-current', active ? 'page' : 'false');
      navBtn.style.background = active ? 'var(--sidebar-muted, rgba(148,163,184,0.16))' : '';
      navBtn.style.color = active ? 'var(--foreground)' : '';
      if (typeof widthOverride === 'number' && widthOverride > 0) {
        sidebarCollapsed = widthOverride < 96;
      } else if (typeof ResizeObserver !== 'function') {
        const rect = navBtn.getBoundingClientRect();
        if (rect.width > 0) sidebarCollapsed = rect.width < 96;
      }
      const collapsed = sidebarCollapsed;
      const labelEl = navBtn.querySelector('[data-agy-cu-label]');
      if (labelEl) {
        labelEl.style.display = collapsed ? 'none' : '';
        navBtn.style.justifyContent = collapsed ? 'center' : 'flex-start';
      }
      if (updatePillEl) {
        const hasUpd = Boolean(updateNotice && updateNotice.hasUpdate && updateNotice.latestVersion);
        if (hasUpd && !collapsed) {
          const zh = isZhLang(lastHostLang || detectHostLanguage());
          updatePillEl.textContent = zh ? '新版' : 'New';
          updatePillEl.title = zh
            ? '发现新版本 v' + updateNotice.latestVersion + '，点击前往更新'
            : 'Update v' + updateNotice.latestVersion + ' available. Click to open updates.';
          updatePillEl.style.display = 'inline-flex';
        } else {
          updatePillEl.style.display = 'none';
        }
      }
    }

    function setUpdateNotice(next) {
      if (!next || typeof next !== 'object') {
        updateNotice = null;
      } else {
        updateNotice = {
          hasUpdate: Boolean(next.hasUpdate),
          latestVersion: String(next.latestVersion || ''),
          currentVersion: String(next.currentVersion || CFG.version),
        };
      }
      updateNavButtonState();
      return updateNotice;
    }

    function ensureSidebarOrderStyle() {
      if (styleMounted && document.querySelector('style[data-agy-cu-root="' + STYLE_ATTR + '"]')) return;
      if (document.querySelector('style[data-agy-cu-root="' + STYLE_ATTR + '"]')) {
        styleMounted = true;
        return;
      }
      const style = document.createElement('style');
      style.dataset.agyCuRoot = STYLE_ATTR;
      // Plugin-agnostic structural CSS + native-harmonious sidebar update badge (matching Antigravity & Powertools).
      // Explicitly exclude rows containing a[href="/customizations"] so Antigravity 2.38.0+ group/plugin-row never reorders below nav items.
      style.textContent =
        'div:has(> [data-agy-cu-root="' +
        NAV_ATTR +
        '"]) > :not([data-agy-cu-root]):not(:has(a[href="/customizations"])):has(> section, > div, > ul, > nav) { order: 10; }' +
        '[data-agy-cu-root="' +
        NAV_ATTR +
        '"]{order:5}' +
        '@keyframes agyCuSpin{to{transform:rotate(360deg)}}' +
        '.agy-cu-sidebar-update-pill{margin-left:auto;flex:none;display:inline-flex;align-items:center;height:16px;padding:0 6px;border-radius:9999px;font-size:10px;line-height:1;font-weight:var(--agy-fw-semibold,600);white-space:nowrap;cursor:pointer;background:color-mix(in srgb,var(--primary,#8b5cf6) 15%,transparent);color:var(--primary,#a78bfa);border:1px solid color-mix(in srgb,var(--primary,#8b5cf6) 28%,transparent);transition:background 120ms ease,border-color 120ms ease}' +
        '.agy-cu-sidebar-update-pill:hover{background:color-mix(in srgb,var(--primary,#8b5cf6) 24%,transparent);border-color:color-mix(in srgb,var(--primary,#8b5cf6) 42%,transparent)}';
      (document.head || document.documentElement).appendChild(style);
      styleMounted = true;
    }

    function ensureNavMounted() {
      if (disposed) return false;
      const anchor = findSidebarAnchor();
      if (!anchor) return false;
      ensureSidebarOrderStyle();

      // Once mounted inside the sidebar container, never detach/re-insert on mutation ticks so clicks are never cancelled.
      if (navWrap && navWrap.isConnected && navWrap.parentElement === anchor.container) {
        updateNavButtonState();
        return true;
      }

      // Clean any orphaned prior nodes
      document.querySelectorAll('[data-agy-cu-root="' + NAV_ATTR + '"]').forEach((n) => n.remove());

      navWrap = document.createElement('span');
      navWrap.dataset.agyCuRoot = NAV_ATTR;
      navWrap.className = 'block w-full';

      navBtn = document.createElement('button');
      navBtn.type = 'button';
      navBtn.dataset.agyCuNav = 'settings';
      navBtn.title = isZhLang(detectHostLanguage())
        ? 'AGY Computer Use 设置与诊断'
        : 'AGY Computer Use Settings & Diagnostics';
      navBtn.className =
        'flex w-full items-center justify-start min-w-0 gap-2 px-2.5 py-1.5 rounded-lg text-foreground hover:bg-sidebar-muted transition-colors duration-150 cursor-pointer border-0 bg-transparent';
      navBtn.innerHTML = CFG.iconSvg + '<span data-agy-cu-label="1" class="truncate">Computer Use</span>';

      updatePillEl = document.createElement('span');
      updatePillEl.dataset.agyCuUpdatePill = '1';
      updatePillEl.setAttribute('role', 'button');
      updatePillEl.tabIndex = 0;
      updatePillEl.className = 'agy-cu-sidebar-update-pill';
      updatePillEl.style.display = 'none';
      const jumpToUpdate = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        openSettings({ focusUpdate: true });
      };
      updatePillEl.addEventListener('click', jumpToUpdate);
      updatePillEl.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') jumpToUpdate(ev);
      });
      navBtn.appendChild(updatePillEl);

      navBtn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (isOverlayActuallyVisible()) closeSettings();
        else openSettings();
      });

      navWrap.appendChild(navBtn);
      anchor.container.appendChild(navWrap);
      if (typeof ResizeObserver === 'function') {
        navResizeObserver?.disconnect();
        navResizeObserver = new ResizeObserver((entries) => {
          const entry = entries?.[0];
          const w = entry?.borderBoxSize?.[0]?.inlineSize ?? entry?.contentRect?.width;
          if (typeof w === 'number' && w > 0) {
            const nextCollapsed = w < 96;
            if (nextCollapsed !== sidebarCollapsed) {
              updateNavButtonState(w);
            }
          }
        });
        navResizeObserver.observe(navBtn);
      }
      const initialW = navBtn.getBoundingClientRect().width;
      updateNavButtonState(initialW > 0 ? initialW : null);
      syncDomObserverScope();
      return true;
    }

    function sendFocusUpdateToIframe() {
      if (!pendingFocusUpdate || !iframeEl || !iframeEl.contentWindow) return;
      pendingFocusUpdate = false;
      try {
        iframeEl.contentWindow.postMessage({ type: 'agy-cu-focus-update' }, '*');
      } catch {}
    }

    function clearIframeTimers() {
      if (iframeWatchdogTimer) {
        clearTimeout(iframeWatchdogTimer);
        iframeWatchdogTimer = null;
      }
      if (iframeRetryTimer) {
        clearTimeout(iframeRetryTimer);
        iframeRetryTimer = null;
      }
    }

    function renderOverlayStatus(mode, attempt = 0) {
      if (!overlayStatusEl) return;
      const zh = isZhLang(lastHostLang || detectHostLanguage());
      overlayStatusEl.style.display = 'flex';
      overlayStatusEl.innerHTML = '';
      const card = document.createElement('div');
      card.style.cssText =
        'display:flex;flex-direction:column;align-items:center;gap:12px;max-width:360px;padding:22px 24px;border-radius:14px;text-align:center;color:var(--foreground,#eef2f7);background:var(--card,rgba(255,255,255,0.04));border:1px solid var(--border,rgba(255,255,255,0.12));box-shadow:0 12px 32px rgba(0,0,0,0.28);';

      if (mode === 'loading') {
        const spin = document.createElement('div');
        spin.style.cssText =
          'width:24px;height:24px;border-radius:50%;border:2px solid var(--border,rgba(255,255,255,0.18));border-top-color:var(--primary,#38bdf8);animation:agyCuSpin 0.85s linear infinite;';
        const title = document.createElement('div');
        title.style.cssText = 'font-size:13px;font-weight:600;';
        title.textContent = attempt > 0
          ? (zh ? '正在重新连接 Computer Use 设置…' : 'Reconnecting Computer Use Settings…')
          : (zh ? '正在加载 Computer Use 设置…' : 'Loading Computer Use Settings…');
        const desc = document.createElement('div');
        desc.style.cssText = 'font-size:11.5px;color:var(--muted-foreground,#94a3b8);';
        desc.textContent = attempt > 0
          ? (zh ? '检测到插件刚更新或重启，正在自动同步新端口' : 'Plugin restarted; waiting for the refreshed sidecar route')
          : 'v' + CFG.version;
        card.appendChild(spin);
        card.appendChild(title);
        card.appendChild(desc);
      } else {
        const title = document.createElement('div');
        title.style.cssText = 'font-size:13.5px;font-weight:600;';
        title.textContent = zh ? '设置服务正在重启或端口已更新' : 'Settings service is restarting or refreshed';
        const desc = document.createElement('div');
        desc.style.cssText = 'font-size:12px;line-height:1.5;color:var(--muted-foreground,#94a3b8);';
        desc.textContent = zh
          ? '插件刚完成更新或重启，页面将自动重连；也可以手动点击下方重试。'
          : 'The plugin sidecar recently updated or restarted. Click Retry to reload settings.';
        const actions = document.createElement('div');
        actions.style.cssText = 'display:flex;gap:8px;margin-top:4px;';
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.textContent = zh ? '重试连接' : 'Retry';
        retryBtn.style.cssText =
          'padding:6px 14px;border-radius:8px;border:0;cursor:pointer;font-size:12px;font-weight:600;background:var(--primary,#38bdf8);color:var(--primary-foreground,#0b1120);';
        retryBtn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          reloadSettingsIframe(0);
        });
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.textContent = zh ? '关闭' : 'Close';
        closeBtn.style.cssText =
          'padding:6px 14px;border-radius:8px;border:1px solid var(--border,rgba(255,255,255,0.16));cursor:pointer;font-size:12px;background:transparent;color:var(--foreground,#eef2f7);';
        closeBtn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          closeSettings({ destroy: true });
        });
        actions.appendChild(retryBtn);
        actions.appendChild(closeBtn);
        card.appendChild(title);
        card.appendChild(desc);
        card.appendChild(actions);
      }
      overlayStatusEl.appendChild(card);
    }

    function markSettingsIframeReady() {
      if (disposed || !iframeEl) return;
      iframeReady = true;
      iframePort = CFG.port;
      iframeRetryCount = 0;
      clearIframeTimers();
      if (overlayStatusEl) overlayStatusEl.style.display = 'none';
      iframeEl.style.opacity = '1';
      iframeEl.style.pointerEvents = 'auto';
      pushThemeToIframe();
      pushLangToIframe();
      pushHostContextToIframes(true);
      sendFocusUpdateToIframe();
    }

    function scheduleSettingsRetryIfUnready(expectedToken) {
      if (disposed || !overlayOpen || iframeReady || expectedToken !== iframeLoadToken) return;
      const MAX_AUTO_RETRIES = 3;
      const RETRY_DELAYS_MS = [450, 950, 1800];
      if (iframeRetryCount < MAX_AUTO_RETRIES) {
        const nextAttempt = iframeRetryCount + 1;
        const delayMs = RETRY_DELAYS_MS[iframeRetryCount] || 1500;
        iframeRetryCount = nextAttempt;
        renderOverlayStatus('loading', nextAttempt);
        clearIframeTimers();
        iframeRetryTimer = setTimeout(() => {
          iframeRetryTimer = null;
          if (disposed || !overlayOpen || iframeReady || expectedToken !== iframeLoadToken) return;
          reloadSettingsIframe(nextAttempt);
        }, delayMs);
        return;
      }
      renderOverlayStatus('error');
    }

    function reloadSettingsIframe(attempt = 0) {
      if (disposed || !iframeEl) return;
      clearIframeTimers();
      iframeReady = false;
      iframePort = CFG.port;
      iframeRetryCount = attempt;
      const myToken = ++iframeLoadToken;
      const themeInfo = detectThemePayload();
      iframeEl.style.colorScheme = themeInfo.theme === 'light' ? 'light' : 'dark';
      iframeEl.style.opacity = '0';
      iframeEl.style.pointerEvents = 'none';
      renderOverlayStatus('loading', attempt);
      iframeEl.src = resolveSettingsIframeUrl(attempt);
      iframeWatchdogTimer = setTimeout(() => {
        iframeWatchdogTimer = null;
        scheduleSettingsRetryIfUnready(myToken);
      }, 2200);
    }

    function openSettings(opts = {}) {
      if (disposed) return false;
      if (opts && opts.focusUpdate) pendingFocusUpdate = true;
      lastPath = location.pathname + location.search;
      ensureNavMounted();
      const host = findMainContentHost();
      if (!host) return false;

      if (overlayEl && overlayEl.isConnected && mainHostEl === host && iframeEl) {
        overlayEl.style.display = 'flex';
        overlayEl.style.visibility = 'visible';
        overlayEl.style.opacity = '1';
        overlayOpen = true;
        updateNavButtonState();
        if (!iframeReady || iframePort !== CFG.port) {
          reloadSettingsIframe(0);
          return true;
        }
        pushThemeToIframe();
        pushLangToIframe();
        sendFocusUpdateToIframe();
        return true;
      }

      closeSettings({ destroy: true });
      mainHostEl = host;
      mainHostOrigPosition = host.style.position || '';
      if (getComputedStyle(host).position === 'static') {
        host.style.position = 'relative';
      }

      const hostTop = host.getBoundingClientRect().top;
      const topInset = hostTop < 36 ? Math.max(0, Math.round(40 - hostTop)) : 0;

      overlayEl = document.createElement('div');
      overlayEl.dataset.agyCuRoot = OVERLAY_ATTR;
      overlayEl.style.cssText =
        'position:absolute;left:0;right:0;bottom:0;top:' + topInset + 'px;z-index:45;background:var(--background,#111319);display:flex;flex-direction:column;overflow:hidden;';

      overlayStatusEl = document.createElement('div');
      overlayStatusEl.dataset.agyCuOverlayStatus = '1';
      overlayStatusEl.style.cssText =
        'position:absolute;inset:0;z-index:2;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--background,#111319);';

      iframeEl = document.createElement('iframe');
      iframeEl.dataset.agyCuFrame = 'settings';
      iframeEl.style.cssText =
        'position:relative;z-index:1;width:100%;height:100%;border:0;display:block;background:transparent;opacity:0;pointer-events:none;transition:opacity 120ms ease;';
      iframeEl.addEventListener('load', () => {
        const loadTokenAtEvent = iframeLoadToken;
        pushThemeToIframe();
        pushLangToIframe();
        pushHostContextToIframes(true);
        sendFocusUpdateToIframe();
        // If Electron's plugin:// handler returned a 0-byte 404/401 empty document, settings.js will never
        // post 'agy-cu-settings-ready'; trigger self-healing retry quickly instead of sticking on blank white.
        if (!iframeReady) {
          clearIframeTimers();
          iframeWatchdogTimer = setTimeout(() => {
            iframeWatchdogTimer = null;
            scheduleSettingsRetryIfUnready(loadTokenAtEvent);
          }, 420);
        }
      });
      iframeEl.addEventListener('error', () => {
        scheduleSettingsRetryIfUnready(iframeLoadToken);
      });

      overlayEl.appendChild(iframeEl);
      overlayEl.appendChild(overlayStatusEl);
      host.appendChild(overlayEl);
      overlayOpen = true;
      updateNavButtonState();
      reloadSettingsIframe(0);
      return true;
    }

    function closeSettings({ destroy = false } = {}) {
      overlayOpen = false;
      clearIframeTimers();
      if (overlayEl) {
        if (destroy) {
          overlayEl.remove();
          overlayEl = null;
          overlayStatusEl = null;
          iframeEl = null;
          iframeReady = false;
          iframePort = 0;
          iframeRetryCount = 0;
          if (mainHostEl) {
            mainHostEl.style.position = mainHostOrigPosition;
            mainHostEl = null;
            mainHostOrigPosition = '';
          }
        } else {
          overlayEl.style.display = 'none';
        }
      }
      updateNavButtonState();
    }

    function onDocumentClickCapture(ev) {
      if (!overlayOpen || disposed) return;
      const target = ev.target;
      if (!(target instanceof Element)) return;
      if (target.closest('[data-agy-cu-root]')) return;
      const anchor = findSidebarAnchor();
      const sidebarRoot =
        anchor?.container?.closest('aside, nav, .bg-sidebar') ||
        anchor?.container?.parentElement?.parentElement ||
        anchor?.container?.parentElement;
      if (sidebarRoot && sidebarRoot.contains(target) && target.closest('a, button, [role="button"]')) {
        closeSettings();
      }
    }

    let lastHostEscAt = 0;

    function onKeyDown(ev) {
      if (ev.key !== 'Escape') return;
      if (overlayOpen) {
        closeSettings();
        lastHostEscAt = 0;
        return;
      }
      if (ev.repeat || ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
      // Cross-platform emergency Double-Esc pause inside Antigravity Hub (parity for Windows/Linux & macOS).
      const now = Date.now();
      if (lastHostEscAt > 0 && now - lastHostEscAt <= 400) {
        lastHostEscAt = 0;
        const sentViaCdp = pushCdpHostEvent({ type: 'double_esc' });
        if (!sentViaCdp) {
          document.querySelectorAll('iframe').forEach((f) => {
            if (isOwnPluginFrameUrl(f.getAttribute('src')) && f.contentWindow) {
              try {
                f.contentWindow.postMessage({ type: 'agy-cu-host-double-esc' }, '*');
              } catch {}
            }
          });
        }
      } else {
        lastHostEscAt = now;
      }
    }

    function getContentScreenBounds() {
      if (document.visibilityState === 'hidden') return null;
      const host = findMainContentHost();
      if (!host) return null;
      const r = host.getBoundingClientRect();
      if (r.width < 300 || r.height < 220) return null;
      const chromeTop = Math.max(0, Math.round((window.outerHeight || 0) - (window.innerHeight || 0)));
      const chromeLeft = Math.max(0, Math.round(((window.outerWidth || 0) - (window.innerWidth || 0)) / 2));
      const topInset = r.top < 36 ? Math.max(0, Math.round(40 - r.top)) : 0;
      const width = Math.round(r.width);
      const height = Math.round(r.height - topInset);
      if (width < 300 || height < 180) return null;
      return {
        x: Math.round((window.screenX || 0) + chromeLeft + r.left),
        y: Math.round((window.screenY || 0) + chromeTop + r.top + topInset),
        width,
        height,
        focused: typeof document.hasFocus === 'function' ? document.hasFocus() : false,
        visible: document.visibilityState === 'visible',
      };
    }

    function waitForDom(predicate, timeoutMs = 800, intervalMs = 40) {
      return new Promise((resolve) => {
        const initial = predicate();
        if (initial) {
          resolve(initial);
          return;
        }
        const deadline = Date.now() + timeoutMs;
        const timer = setInterval(() => {
          const hit = predicate();
          if (hit || Date.now() >= deadline) {
            clearInterval(timer);
            resolve(hit || null);
          }
        }, intervalMs);
      });
    }

    function isLivePaneIframeVisible() {
      const frames = document.querySelectorAll('iframe');
      for (const f of frames) {
        const src = String(f.getAttribute('src') || '');
        if (!src.includes(CFG.pluginId + '--' + CFG.sidecarId)) continue;
        if (src.includes('/settings')) continue;
        const r = f.getBoundingClientRect();
        if (r.width > 120 && r.height > 120) return true;
      }
      return false;
    }

    function findOpenLivePaneTabButton() {
      const targetName = String(CFG.displayName || 'AGY Computer Use').trim().toLowerCase();
      const btns = document.querySelectorAll('button, [role="tab"]');
      for (const btn of btns) {
        if (btn.closest('[data-agy-cu-root]')) continue;
        const r = btn.getBoundingClientRect();
        if (r.width < 12 || r.height < 12 || r.top < 0 || r.top > 52) continue;
        if (r.left < window.innerWidth * 0.35) continue;
        const title = String(btn.getAttribute('title') || btn.getAttribute('aria-label') || '').trim().toLowerCase();
        const text = String(btn.textContent || '').trim().toLowerCase();
        if (title.startsWith('close ') || title.includes('关闭')) continue;
        if (title === targetName || text === targetName) return btn;
      }
      return null;
    }

    function findPluginSubmenuItem() {
      const targetName = String(CFG.displayName || 'AGY Computer Use').trim().toLowerCase();
      const items = document.querySelectorAll('[data-testid="plugins-submenu-item"], [role="menuitem"]');
      for (const el of items) {
        if (el.closest('[data-agy-cu-root]')) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 12 || r.height < 12 || r.left < window.innerWidth * 0.35) continue;
        const title = String(el.getAttribute('title') || el.getAttribute('aria-label') || '').trim().toLowerCase();
        const text = String(el.textContent || '').trim().toLowerCase();
        if (title.startsWith('close ') || title.includes('关闭')) continue;
        if (text.includes(targetName) || text.includes('computer use') || title.includes(targetName)) {
          return el;
        }
      }
      return null;
    }

    async function openAuxLivePane() {
      const toggleBtn = document.querySelector('[data-testid="toggle-aux-sidebar"]');
      if (!toggleBtn) {
        return { opened: false, reason: 'no_aux_sidebar' };
      }

      const isCollapsed =
        toggleBtn.getAttribute('aria-expanded') === 'false' ||
        toggleBtn.getAttribute('aria-pressed') === 'false';
      if (isCollapsed) {
        toggleBtn.click();
        await waitForDom(
          () =>
            toggleBtn.getAttribute('aria-expanded') === 'true' ||
            toggleBtn.getAttribute('aria-pressed') === 'true' ||
            isLivePaneIframeVisible() ||
            Boolean(document.querySelector('[data-testid="side-panel-new-tab-view"], [data-testid="side-panel-new-tab-button"]')),
          700,
        );
      }

      if (isLivePaneIframeVisible()) {
        pushThemeToIframe();
        pushLangToIframe();
        return { opened: true, via: 'already_active' };
      }

      const existingTab = findOpenLivePaneTabButton();
      if (existingTab) {
        existingTab.click();
        const visible = await waitForDom(() => isLivePaneIframeVisible(), 700);
        if (visible) {
          pushThemeToIframe();
          pushLangToIframe();
          return { opened: true, via: 'existing_tab' };
        }
      }

      let extCard = document.querySelector('[data-testid="new-tab-card-extensions"]');
      if (!extCard || extCard.getBoundingClientRect().width < 10) {
        const newTabBtn = document.querySelector('[data-testid="side-panel-new-tab-button"]');
        if (newTabBtn) {
          newTabBtn.click();
          extCard = await waitForDom(() => {
            const el = document.querySelector('[data-testid="new-tab-card-extensions"]');
            return el && el.getBoundingClientRect().width > 10 ? el : null;
          }, 700);
        }
      }

      if (extCard) {
        extCard.click();
        const cuItem = await waitForDom(() => findPluginSubmenuItem(), 700);
        if (cuItem) {
          cuItem.click();
          const visible = await waitForDom(() => isLivePaneIframeVisible(), 900);
          if (visible) {
            pushThemeToIframe();
            pushLangToIframe();
            return { opened: true, via: 'plugins_submenu' };
          }
        }
      }

      const finalVisible = isLivePaneIframeVisible();
      if (finalVisible) {
        pushThemeToIframe();
        pushLangToIframe();
      }
      return { opened: finalVisible, via: 'panel_toggled' };
    }

    function onWindowMessage(ev) {
      if (!ev.data || typeof ev.data !== 'object') return;
      if (ev.data.type === 'agy-cu-settings-ready') {
        if (iframeEl && iframeEl.contentWindow && ev.source === iframeEl.contentWindow) {
          markSettingsIframeReady();
        }
      } else if (ev.data.type === 'agy-cu-close-settings') {
        if (!isPluginIframeSource(ev.source)) return;
        closeSettings();
      } else if (ev.data.type === 'agy-cu-update-notice') {
        if (!isPluginIframeSource(ev.source)) return;
        setUpdateNotice(ev.data.notice || null);
      } else if (ev.data.type === 'agy-cu-open-aux-pane') {
        if (!isPluginIframeSource(ev.source)) return;
        const toggleBtn = document.querySelector('[data-testid="toggle-aux-sidebar"]');
        if (!toggleBtn) {
          try {
            ev.source?.postMessage({ type: 'agy-cu-open-aux-result', opened: false, reason: 'no_aux_sidebar' }, '*');
          } catch {}
          return;
        }
        closeSettings();
        void openAuxLivePane();
      } else if (ev.data.type === 'agy-cu-request-theme') {
        if (!isPluginIframeSource(ev.source)) return;
        try {
          ev.source.postMessage({ type: 'theme-change', payload: detectThemePayload() }, '*');
        } catch {}
      } else if (ev.data.type === 'agy-cu-request-host-context') {
        if (!isPluginIframeSource(ev.source)) return;
        const convId = extractConversationId(location.pathname);
        lastReportedConv = convId;
        try {
          ev.source.postMessage(
            {
              type: 'agy-cu-host-context',
              conversationId: convId,
              path: location.pathname,
            },
            '*',
          );
        } catch {}
      }
    }

    let domObserverTarget = null;

    function syncDomObserverScope() {
      if (disposed || !domObserver) return;
      // Narrow observer to navWrap's direct parent (childList only, NO subtree) once mounted so
      // Antigravity LLM token streaming generates zero Blink MutationRecord allocations.
      const desiredTarget = navWrap && navWrap.isConnected && navWrap.parentElement ? navWrap.parentElement : document.body;
      if (!desiredTarget || desiredTarget === domObserverTarget) return;
      domObserver.disconnect();
      domObserverTarget = desiredTarget;
      if (desiredTarget === document.body) {
        domObserver.observe(document.body, { childList: true, subtree: true });
      } else {
        domObserver.observe(desiredTarget, { childList: true });
      }
    }

    function scheduleSync() {
      // Fast O(1) guard: never trigger rAF, DOM queries, or layout reflows during LLM streaming while already mounted!
      if (disposed || mutationRaf) return;
      if (navWrap && navWrap.isConnected) {
        syncDomObserverScope();
        return;
      }
      syncDomObserverScope();
      mutationRaf = requestAnimationFrame(() => {
        mutationRaf = 0;
        ensureNavMounted();
        syncDomObserverScope();
      });
    }

    function onPopState() {
      pushHostContextToIframes();
    }

    function onStorageOrVisibility() {
      if (!disposed) syncHostLanguageIfChanged();
    }

    document.addEventListener('click', onDocumentClickCapture, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('message', onWindowMessage);
    window.addEventListener('popstate', onPopState);
    window.addEventListener('storage', onStorageOrVisibility);
    document.addEventListener('visibilitychange', onStorageOrVisibility);

    domObserver = new MutationObserver(scheduleSync);
    syncDomObserverScope();

    themeObserver = new MutationObserver(() => {
      if (!disposed) pushThemeToIframe();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme'],
    });

    pathTimer = setInterval(() => {
      const cur = location.pathname + location.search;
      if (cur !== lastPath) {
        lastPath = cur;
        if (overlayOpen) closeSettings();
        pushHostContextToIframes();
      }
      const now = Date.now();
      if (now - lastLangCheckAt >= 1500) {
        lastLangCheckAt = now;
        syncHostLanguageIfChanged();
      }
    }, 250);

    const mountedNow = ensureNavMounted();
    pushThemeToIframe();
    pushLangToIframe();
    pushHostContextToIframes(true);
    if (prevWasOpen) {
      openSettings();
    }

    globalThis.__agyComputerUseHost = {
      rev: CFG.rev,
      version: CFG.version,
      port: CFG.port,
      token: CFG.token,
      isAlive: () => !disposed,
      isMounted: () => Boolean(navWrap && navWrap.isConnected),
      isOpen: () => isOverlayActuallyVisible(),
      ensureMounted: ensureNavMounted,
      setUpdateNotice,
      openSettings,
      closeSettings,
      openAuxPane: openAuxLivePane,
      getContentScreenBounds,
      getActiveConversationId: () => extractConversationId(location.pathname),
      dispose() {
        if (disposed) return;
        disposed = true;
        if (mutationRaf) cancelAnimationFrame(mutationRaf);
        if (pathTimer) clearInterval(pathTimer);
        domObserver?.disconnect();
        domObserverTarget = null;
        themeObserver?.disconnect();
        navResizeObserver?.disconnect();
        document.removeEventListener('click', onDocumentClickCapture, true);
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('message', onWindowMessage);
        window.removeEventListener('popstate', onPopState);
        window.removeEventListener('storage', onStorageOrVisibility);
        document.removeEventListener('visibilitychange', onStorageOrVisibility);
        closeSettings({ destroy: true });
        document.querySelectorAll('[data-agy-cu-root]').forEach((n) => n.remove());
        if (globalThis.__agyComputerUseHost?.rev === CFG.rev && globalThis.__agyComputerUseHost?.port === CFG.port) {
          delete globalThis.__agyComputerUseHost;
        }
      },
    };

    return { status: mountedNow ? 'mounted' : 'waiting_sidebar', version: CFG.version, rev: CFG.rev };
  })();`;
}
