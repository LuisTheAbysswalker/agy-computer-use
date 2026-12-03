// Self-contained, namespaced DOM script injected into Antigravity's Hub renderer via CDP (`src/cdp/client-script.mjs`).
// Zero React/router private-symbol monkey-patching — coexists cleanly with agy-powertools and host upgrades.

const HOST_SCRIPT_REV = 7;

// Monochrome Material-Symbols-style 16x16 desktop + pointer icon matching Antigravity's native sidebar aesthetic.
const COMPACT_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true" style="flex-shrink:0"><path d="M340-140v-60h110v-80H180q-33 0-56.5-23.5T100-360v-380q0-33 23.5-56.5T180-820h600q33 0 56.5 23.5T860-740v380q0 33-23.5 56.5T780-280H510v80h110v60H340ZM180-340h600q8 0 14-6t6-14v-380q0-8-6-14t-14-6H180q-8 0-14 6t-6 14v380q0 8 6 14t14 6Zm210-310 215 112-86 24-28 86-101-222Z"/></svg>`;

export function buildHostClientScript({ port, token, version, pluginId = 'agy-computer-use', sidecarId = 'live_pane' }) {
  const cfg = JSON.stringify({
    rev: HOST_SCRIPT_REV,
    port: Number(port),
    token: String(token || ''),
    version: String(version || '0.1.0'),
    pluginId: String(pluginId),
    sidecarId: String(sidecarId),
    iconSvg: COMPACT_ICON_SVG,
  });

  return `(() => {
    const CFG = ${cfg};
    const prev = globalThis.__agyComputerUseHost;
    if (prev && prev.rev === CFG.rev && prev.version === CFG.version && prev.port === CFG.port && prev.token === CFG.token && prev.isAlive?.()) {
      prev.ensureMounted?.();
      return { status: 'already_mounted', version: CFG.version, rev: CFG.rev };
    }
    try { prev?.dispose?.(); } catch {}

    const NAV_ATTR = 'sidebar-nav';
    const OVERLAY_ATTR = 'settings-overlay';
    const STYLE_ATTR = 'sidebar-style';
    const THEME_VARS = [
      '--background', '--foreground', '--card', '--card-foreground',
      '--popover', '--popover-foreground', '--primary', '--primary-foreground',
      '--secondary', '--secondary-foreground', '--muted', '--muted-foreground',
      '--accent', '--accent-foreground', '--destructive', '--border',
      '--input', '--ring', '--sidebar', '--sidebar-foreground',
      '--sidebar-accent', '--sidebar-accent-foreground', '--sidebar-border'
    ];

    let disposed = false;
    let overlayOpen = false;
    let navWrap = null;
    let navBtn = null;
    let overlayEl = null;
    let iframeEl = null;
    let mainHostEl = null;
    let mainHostOrigPosition = '';
    let lastPath = location.pathname + location.search;
    let lastHostLang = '';
    let mutationRaf = 0;
    let pathTimer = null;
    let domObserver = null;
    let themeObserver = null;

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
      let theme = 'dark';
      if (attrTheme === 'light' || attrTheme === 'dark') {
        theme = attrTheme;
      } else if (/\\blight\\b/i.test(cls) && !/\\bdark\\b/i.test(cls)) {
        theme = 'light';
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
      if (!iframeEl || !iframeEl.contentWindow) return;
      try {
        iframeEl.contentWindow.postMessage({ type: 'theme-change', payload: detectThemePayload() }, '*');
      } catch {}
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

    function pushLangToIframe(langOverride) {
      const lang = langOverride || detectHostLanguage();
      lastHostLang = lang;
      if (navBtn) {
        navBtn.title = isZhLang(lang) ? 'AGY Computer Use 设置与诊断' : 'AGY Computer Use Settings & Diagnostics';
      }
      const msg = { type: 'agy-cu-host-lang', lang };
      const targets = new Set();
      if (iframeEl && iframeEl.contentWindow) targets.add(iframeEl.contentWindow);
      document.querySelectorAll('iframe').forEach((f) => {
        const src = String(f.getAttribute('src') || '');
        if (src.includes(CFG.pluginId + '--' + CFG.sidecarId) && f.contentWindow) {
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

    function resolveSettingsIframeUrl() {
      const hasPluginIframes = [...document.querySelectorAll('iframe')].some((f) =>
        String(f.getAttribute('src') || '').startsWith('plugin://'),
      );
      const hostLang = detectHostLanguage();
      const qs =
        'token=' +
        encodeURIComponent(CFG.token) +
        '&embed=host' +
        (hostLang ? '&lang=' + encodeURIComponent(hostLang) : '');
      if (hasPluginIframes || location.protocol === 'https:') {
        return 'plugin://' + CFG.pluginId + '--' + CFG.sidecarId + '-' + CFG.port + '/settings?' + qs;
      }
      return 'http://127.0.0.1:' + CFG.port + '/settings?' + qs;
    }

    function findSidebarAnchor() {
      const customLink = document.querySelector('a[href="/customizations"]');
      if (!customLink || !customLink.parentElement) return null;
      const container = customLink.parentElement;
      const ptRunning = container.querySelector('[data-agy-powertools-root="sidebar-running-group"]');
      const ptNode = container.querySelector('[data-agy-powertools-root="management"]');
      const ptLink = container.querySelector('a[href="/powertools"]');
      // Anchor after Powertools' running group (if mounted) or Powertools management so we never fight Powertools' insertBefore order.
      const afterNode = ptRunning || ptNode || (ptLink ? (ptLink.closest('span') || ptLink) : customLink);
      return { container, afterNode };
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

    function updateNavButtonState() {
      if (!navBtn) return;
      const active = isOverlayActuallyVisible();
      navBtn.setAttribute('aria-current', active ? 'page' : 'false');
      navBtn.style.background = active ? 'var(--sidebar-muted, rgba(148,163,184,0.16))' : '';
      navBtn.style.color = active ? 'var(--foreground)' : '';
      const rect = navBtn.getBoundingClientRect();
      const labelEl = navBtn.querySelector('[data-agy-cu-label]');
      if (labelEl) {
        const collapsed = rect.width > 0 && rect.width < 96;
        labelEl.style.display = collapsed ? 'none' : '';
        navBtn.style.justifyContent = collapsed ? 'center' : 'flex-start';
      }
    }

    function ensureSidebarOrderStyle() {
      if (document.querySelector('style[data-agy-cu-root="' + STYLE_ATTR + '"]')) return;
      const style = document.createElement('style');
      style.dataset.agyCuRoot = STYLE_ATTR;
      // Place Computer Use visually right below Powertools and above Powertools' running-group without mutating DOM order.
      style.textContent =
        'div:has(> [data-agy-cu-root="' +
        NAV_ATTR +
        '"]) > [data-agy-powertools-root="sidebar-running-group"] { order: 10 !important; }';
      (document.head || document.documentElement).appendChild(style);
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
        'flex w-full items-center justify-start h-8 min-w-0 gap-1.5 px-2 py-1 rounded-lg text-secondary-foreground hover:bg-sidebar-muted hover:text-foreground transition-colors duration-150 cursor-pointer border-0 bg-transparent';
      navBtn.innerHTML = CFG.iconSvg + '<span data-agy-cu-label="1" class="truncate">Computer Use</span>';
      navBtn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (isOverlayActuallyVisible()) closeSettings();
        else openSettings();
      });

      navWrap.appendChild(navBtn);
      if (anchor.afterNode && anchor.afterNode.parentElement === anchor.container) {
        anchor.afterNode.insertAdjacentElement('afterend', navWrap);
      } else {
        anchor.container.appendChild(navWrap);
      }
      updateNavButtonState();
      return true;
    }

    function openSettings() {
      if (disposed) return false;
      lastPath = location.pathname + location.search;
      ensureNavMounted();
      const host = findMainContentHost();
      if (!host) return false;

      if (overlayEl && overlayEl.isConnected && mainHostEl === host) {
        overlayEl.style.display = 'flex';
        overlayEl.style.visibility = 'visible';
        overlayEl.style.opacity = '1';
        overlayOpen = true;
        updateNavButtonState();
        pushThemeToIframe();
        pushLangToIframe();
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

      iframeEl = document.createElement('iframe');
      iframeEl.dataset.agyCuFrame = 'settings';
      iframeEl.src = resolveSettingsIframeUrl();
      iframeEl.style.cssText = 'width:100%;height:100%;border:0;display:block;background:var(--background,#111319);';
      iframeEl.addEventListener('load', () => {
        pushThemeToIframe();
        pushLangToIframe();
        setTimeout(() => {
          pushThemeToIframe();
          pushLangToIframe();
        }, 120);
      });

      overlayEl.appendChild(iframeEl);
      host.appendChild(overlayEl);
      overlayOpen = true;
      updateNavButtonState();
      return true;
    }

    function closeSettings({ destroy = false } = {}) {
      overlayOpen = false;
      if (overlayEl) {
        if (destroy) {
          overlayEl.remove();
          overlayEl = null;
          iframeEl = null;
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
      const sidebarRoot = anchor?.container?.closest('aside, nav, [data-testid*="sidebar"]') || anchor?.container?.parentElement;
      if (sidebarRoot && sidebarRoot.contains(target) && target.closest('a, button, [role="button"]')) {
        closeSettings();
      }
    }

    function onKeyDown(ev) {
      if (ev.key === 'Escape' && overlayOpen) {
        closeSettings();
      }
    }

    function onWindowMessage(ev) {
      if (!ev.data || typeof ev.data !== 'object') return;
      if (ev.data.type === 'agy-cu-close-settings') {
        closeSettings();
      } else if (ev.data.type === 'agy-cu-open-aux-pane') {
        closeSettings();
        const toggleBtn = document.querySelector('[data-testid="toggle-aux-sidebar"]');
        if (toggleBtn && toggleBtn.getAttribute('aria-pressed') === 'false') {
          toggleBtn.click();
        }
      }
    }

    function scheduleSync() {
      if (disposed || mutationRaf) return;
      mutationRaf = requestAnimationFrame(() => {
        mutationRaf = 0;
        ensureNavMounted();
        syncHostLanguageIfChanged();
      });
    }

    document.addEventListener('click', onDocumentClickCapture, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('message', onWindowMessage);

    domObserver = new MutationObserver(scheduleSync);
    if (document.body) {
      domObserver.observe(document.body, { childList: true, subtree: true });
    }

    themeObserver = new MutationObserver(() => {
      if (overlayOpen) pushThemeToIframe();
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
      }
      syncHostLanguageIfChanged();
    }, 350);

    const mountedNow = ensureNavMounted();
    pushLangToIframe();

    globalThis.__agyComputerUseHost = {
      rev: CFG.rev,
      version: CFG.version,
      port: CFG.port,
      token: CFG.token,
      isAlive: () => !disposed,
      isMounted: () => Boolean(navWrap && navWrap.isConnected),
      isOpen: () => isOverlayActuallyVisible(),
      ensureMounted: ensureNavMounted,
      openSettings,
      closeSettings,
      dispose() {
        if (disposed) return;
        disposed = true;
        if (mutationRaf) cancelAnimationFrame(mutationRaf);
        if (pathTimer) clearInterval(pathTimer);
        domObserver?.disconnect();
        themeObserver?.disconnect();
        document.removeEventListener('click', onDocumentClickCapture, true);
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('message', onWindowMessage);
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
