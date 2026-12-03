// Self-contained, namespaced DOM script injected into Antigravity's Hub renderer via CDP (`src/cdp/client-script.mjs`).
// Zero React/router private-symbol monkey-patching — coexists cleanly with agy-powertools and host upgrades.

const COMPACT_ICON_SVG = `<svg viewBox="0 0 128 128" fill="none" style="width:16px;height:16px;flex-shrink:0;border-radius:4px;display:block">
  <defs>
    <linearGradient id="cu-nav-bg" x1="12" y1="12" x2="116" y2="116" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#E4ECFC"/>
      <stop offset="55%" stop-color="#F8FAFD"/>
      <stop offset="100%" stop-color="#F1DCE9"/>
    </linearGradient>
    <linearGradient id="cu-nav-cur" x1="34" y1="30" x2="94" y2="92" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FBBC04"/>
      <stop offset="32%" stop-color="#EA4335"/>
      <stop offset="68%" stop-color="#2979FF"/>
      <stop offset="100%" stop-color="#34A853"/>
    </linearGradient>
  </defs>
  <rect x="6" y="6" width="116" height="116" rx="28" fill="url(#cu-nav-bg)" stroke="#CBD5E1" stroke-width="5"/>
  <path d="M46 31 C39 28 32 34 34 42 L48 92 C50 99 61 99 62 91 L63 79 C64 69 72 63 81 66 L87 68 C95 70 100 61 94 56 L46 31 Z" fill="url(#cu-nav-cur)"/>
</svg>`;

export function buildHostClientScript({ port, token, version, pluginId = 'agy-computer-use', sidecarId = 'live_pane' }) {
  const cfg = JSON.stringify({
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
    if (prev && prev.version === CFG.version && prev.port === CFG.port && prev.token === CFG.token && prev.isAlive?.()) {
      prev.ensureMounted?.();
      return { status: 'already_mounted', version: CFG.version };
    }
    try { prev?.dispose?.(); } catch {}

    const NAV_ATTR = 'sidebar-nav';
    const OVERLAY_ATTR = 'settings-overlay';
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

    function resolveSettingsIframeUrl() {
      const hasPluginIframes = [...document.querySelectorAll('iframe')].some((f) =>
        String(f.getAttribute('src') || '').startsWith('plugin://'),
      );
      const qs = 'token=' + encodeURIComponent(CFG.token) + '&embed=host';
      if (hasPluginIframes || location.protocol === 'https:') {
        return 'plugin://' + CFG.pluginId + '--' + CFG.sidecarId + '-' + CFG.port + '/settings?' + qs;
      }
      return 'http://127.0.0.1:' + CFG.port + '/settings?' + qs;
    }

    function findSidebarAnchor() {
      const customLink = document.querySelector('a[href="/customizations"]');
      if (!customLink || !customLink.parentElement) return null;
      const container = customLink.parentElement;
      const ptNode = container.querySelector('[data-agy-powertools-root="management"]');
      const ptLink = container.querySelector('a[href="/powertools"]');
      const afterNode = ptNode || (ptLink ? (ptLink.closest('span') || ptLink) : customLink);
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

    function updateNavButtonState() {
      if (!navBtn) return;
      navBtn.setAttribute('aria-current', overlayOpen ? 'page' : 'false');
      navBtn.style.background = overlayOpen ? 'var(--sidebar-accent, rgba(148,163,184,0.16))' : '';
      navBtn.style.color = overlayOpen ? 'var(--sidebar-accent-foreground, var(--foreground))' : '';
      const rect = navBtn.getBoundingClientRect();
      const labelEl = navBtn.querySelector('[data-agy-cu-label]');
      if (labelEl) {
        const collapsed = rect.width > 0 && rect.width < 96;
        labelEl.style.display = collapsed ? 'none' : '';
        navBtn.style.justifyContent = collapsed ? 'center' : 'flex-start';
      }
    }

    function ensureNavMounted() {
      if (disposed) return false;
      const anchor = findSidebarAnchor();
      if (!anchor) return false;

      if (navWrap && navWrap.isConnected && navWrap.parentElement === anchor.container) {
        if (anchor.afterNode && anchor.afterNode.nextElementSibling !== navWrap) {
          anchor.afterNode.insertAdjacentElement('afterend', navWrap);
        }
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
      navBtn.title = 'AGY Computer Use 设置与诊断';
      navBtn.className =
        'flex w-full items-center justify-start h-8 min-w-0 gap-1.5 px-2 py-1 rounded-lg text-secondary-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground transition-colors cursor-pointer text-[13px] font-medium border-0 bg-transparent';
      navBtn.innerHTML = CFG.iconSvg + '<span data-agy-cu-label="1" class="truncate">Computer Use</span>';
      navBtn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (overlayOpen) closeSettings();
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
      ensureNavMounted();
      const host = findMainContentHost();
      if (!host) return false;

      if (overlayEl && overlayEl.isConnected && mainHostEl === host) {
        overlayEl.style.display = 'flex';
        overlayOpen = true;
        updateNavButtonState();
        pushThemeToIframe();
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
        'position:absolute;left:0;right:0;bottom:0;top:' + topInset + 'px;z-index:35;background:var(--background,#111319);display:flex;flex-direction:column;overflow:hidden;';

      iframeEl = document.createElement('iframe');
      iframeEl.dataset.agyCuFrame = 'settings';
      iframeEl.src = resolveSettingsIframeUrl();
      iframeEl.style.cssText = 'width:100%;height:100%;border:0;display:block;background:var(--background,#111319);';
      iframeEl.addEventListener('load', () => {
        pushThemeToIframe();
        setTimeout(pushThemeToIframe, 120);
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
    }, 350);

    const mountedNow = ensureNavMounted();

    globalThis.__agyComputerUseHost = {
      version: CFG.version,
      port: CFG.port,
      token: CFG.token,
      isAlive: () => !disposed,
      isMounted: () => Boolean(navWrap && navWrap.isConnected),
      isOpen: () => overlayOpen,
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
        if (globalThis.__agyComputerUseHost?.version === CFG.version) {
          delete globalThis.__agyComputerUseHost;
        }
      },
    };

    return { status: mountedNow ? 'mounted' : 'waiting_sidebar', version: CFG.version };
  })();`;
}
