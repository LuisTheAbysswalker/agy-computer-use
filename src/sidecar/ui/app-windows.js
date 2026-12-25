// Onboarding Panel, Window Options/List/Actions & Active Sessions Panel (`src/sidecar/ui/app-windows.js`).
// Admin-only Aux Pane controller. Classic IIFE (zero ES module syntax) for Antigravity `plugin://`, WKWebView, and Chromium.
(function (globalScope) {
  'use strict';

  const SESSION_REVOKE_ARM_MS = 3500;

  function createWindowsController({
    state,
    el,
    isViewer = false,
    platform = '',
    apiFetch,
    shared,
    i18n,
    icons,
    viewport,
    t,
    showToast,
    getSelectedWindow,
    hideAllVirtualCursors,
    setTakeoverMode,
    clearXrayOverlay,
    syncControlsUI,
    syncVirtualCursors,
    scheduleNextFrame,
    openWindowInPip,
    triggerPopout,
    pollState,
  }) {
    function renderOnboardingPanel(kind, message) {
      let title = t('aux.onboard.err_title');
      let desc = message || '';
      let cmd = '';
      const isWin = platform === 'win32';

      if (kind === 'binary_missing') {
        title = t('aux.onboard.missing_title');
        desc = isWin ? t('aux.onboard.missing_desc_win') : t('aux.onboard.missing_desc');
        cmd = isWin
          ? 'irm https://cua.ai/driver/install.ps1 | iex'
          : '/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)" -- --no-connect';
      } else if (kind === 'permissions_needed') {
        title = t('aux.onboard.perm_title');
        desc = t('aux.onboard.perm_desc');
        cmd = '~/.local/bin/cua-driver permissions grant';
      } else {
        title = t('aux.onboard.err_title');
        desc = message || t('aux.onboard.err_desc');
        cmd = isWin ? 'cua-driver doctor' : '~/.local/bin/cua-driver doctor';
      }

      if (!el.statePanel) {
        if (el.stageEmptyText) el.stageEmptyText.textContent = `${title}: ${desc}`;
        if (el.stageEmpty && (!viewport.hasFrame || kind === 'binary_missing' || kind === 'permissions_needed')) {
          el.stageEmpty.classList.remove('hidden');
        }
        if (el.captionMeta) el.captionMeta.textContent = title;
        return;
      }

      el.statePanel.classList.remove('hidden');
      el.statePanel.classList.toggle('state-error', kind === 'error' || kind === 'binary_missing');

      el.statePanel.innerHTML = '';
      const h = document.createElement('div');
      h.className = 'state-title';
      h.textContent = title;
      const p = document.createElement('p');
      p.className = 'state-desc';
      p.textContent = desc;
      el.statePanel.append(h, p);

      if (cmd) {
        const box = document.createElement('div');
        box.className = 'cmd-box';
        const code = document.createElement('code');
        code.textContent = cmd;
        const copyBtn = document.createElement('button');
        copyBtn.className = 'action-btn';
        copyBtn.textContent = t('common.copy');
        copyBtn.addEventListener('click', async () => {
          const ok = await shared.copyTextToClipboard(cmd);
          showToast(ok ? t('aux.toast.cmd_copied') : t('aux.toast.cmd_manual'));
        });
        box.append(code, copyBtn);
        el.statePanel.append(box);
      }
    }

    function hideOnboardingPanel() {
      if (el.statePanel) el.statePanel.classList.add('hidden');
    }

    function computeWindowOptionsSignature(windows) {
      return windows
        .map((w) => `${w.pid}:${w.windowId}:${w.inVirtualDisplay ? 1 : 0}:${w.appName}:${w.title}`)
        .join('|');
    }

    function renderWindowOptions() {
      if (!el.windowSelect) return;
      const selectedKey = state.selected ? `${state.selected.pid}:${state.selected.windowId}` : '';
      const currentKey = state.autoFollow ? '__auto__' : selectedKey;
      const langKey = i18n?.lang || 'zh-CN';
      const signature = `${langKey}|${state.autoFollow ? 'A' : 'M'}|${selectedKey}|${computeWindowOptionsSignature(state.windows)}`;

      if (signature === state.lastOptionsSignature) {
        state.pendingOptionsRefresh = false;
        if (currentKey && el.windowSelect.value !== currentKey) {
          el.windowSelect.value = currentKey;
        }
        return;
      }
      if (document.activeElement === el.windowSelect) {
        state.pendingOptionsRefresh = true;
        return;
      }

      state.pendingOptionsRefresh = false;
      state.lastOptionsSignature = signature;
      el.windowSelect.innerHTML = '';

      if (!isViewer) {
        const autoOpt = document.createElement('option');
        autoOpt.value = '__auto__';
        const win = getSelectedWindow();
        autoOpt.textContent = win
          ? t('aux.auto_follow_app', { app: win.appName })
          : t('aux.auto_follow_opt');
        el.windowSelect.append(autoOpt);
      }

      if (state.windows.length === 0) {
        if (isViewer) {
          const opt = document.createElement('option');
          opt.value = '';
          opt.textContent = t('aux.no_windows_opt');
          el.windowSelect.append(opt);
        }
        return;
      }

      const vdispWins = state.windows.filter((w) => w.inVirtualDisplay);
      const normalWins = state.windows.filter((w) => !w.inVirtualDisplay);

      const appendGroup = (label, list) => {
        if (list.length === 0) return;
        const grp = document.createElement('optgroup');
        grp.label = label;
        for (const w of list) {
          const opt = document.createElement('option');
          opt.value = `${w.pid}:${w.windowId}`;
          const shortTitle = w.title && w.title !== w.appName ? ` — ${w.title}` : '';
          const prefix = w.inVirtualDisplay ? `[${t('aux.vdisp_tag', { id: w.displayId })}] ` : '';
          opt.textContent = `${prefix}${w.appName}${shortTitle}`.slice(0, 60);
          grp.append(opt);
        }
        el.windowSelect.append(grp);
      };

      appendGroup(t('aux.group_vdisp'), vdispWins);
      appendGroup(t('aux.group_normal'), normalWins);
      if (currentKey) {
        el.windowSelect.value = currentKey;
      }
    }

    function selectWindowForInlinePreview(win) {
      if (!win?.pid || !win?.windowId) return;
      const targetChanged =
        !state.selected || state.selected.pid !== win.pid || state.selected.windowId !== win.windowId;
      state.selected = { pid: win.pid, windowId: win.windowId };
      state.autoFollow = false;
      state.previewOpen = true;
      state.userCollapsedPreview = false;
      state.lastEtag = '';
      if (targetChanged) {
        state.frameSize = null;
        hideAllVirtualCursors({ resetSeq: true });
        setTakeoverMode(false, { silent: true, restoreXray: false });
        clearXrayOverlay({ disable: true });
      }
      renderWindowList();
      syncControlsUI();
      syncVirtualCursors();
      scheduleNextFrame(10);
    }

    async function focusWindow(win) {
      try {
        const res = await apiFetch('/api/window/bring-to-front', {
          method: 'POST',
          body: JSON.stringify({ pid: win.pid, windowId: win.windowId }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        showToast(t('aux.toast.focus_ok', { app: win.appName || 'App' }));
      } catch (err) {
        showToast(err?.message || 'failed', { isError: true });
      }
    }

    async function moveWindowToVirtualDisplay(win) {
      if (!win || !state.displays[0]) return;
      try {
        const res = await apiFetch('/api/window/move-to-display', {
          method: 'POST',
          body: JSON.stringify({
            pid: win.pid,
            windowId: win.windowId,
            displayId: state.displays[0].displayId,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || t('aux.toast.move_vdisp_fail'));
        showToast(t('aux.toast.move_vdisp_ok'));
        state.lastEtag = '';
        await pollState({ force: true });
        if (state.previewOpen) scheduleNextFrame(80);
      } catch (err) {
        showToast(err?.message || t('aux.toast.move_vdisp_fail'), { isError: true });
      }
    }

    async function moveWindowToMainDisplay(win) {
      if (!win) return;
      try {
        const res = await apiFetch('/api/window/move-to-main', {
          method: 'POST',
          body: JSON.stringify({
            pid: win.pid,
            windowId: win.windowId,
            focus: true,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || t('aux.toast.move_main_fail'));
        showToast(t('aux.toast.move_main_ok'));
        state.lastEtag = '';
        await pollState({ force: true });
        if (state.previewOpen) scheduleNextFrame(80);
      } catch (err) {
        showToast(err?.message || t('aux.toast.move_main_fail'), { isError: true });
      }
    }

    function isImplicitSession(sessionObj) {
      if (!sessionObj || typeof sessionObj !== 'object') return true;
      if (sessionObj.implicit === true) return true;
      const raw = typeof sessionObj.session === 'string' ? sessionObj.session.trim() : '';
      if (!raw || raw === '(implicit)' || raw === 'implicit') return true;
      return false;
    }

    function disarmSessionRevoke({ rerender = true } = {}) {
      clearTimeout(state.sessionRevokeTimer);
      state.sessionRevokeTimer = null;
      if (!state.sessionRevokeArmed) return;
      state.sessionRevokeArmed = '';
      if (rerender) renderSessionsPanel();
    }

    async function handleSessionRevokeClick(sessionId) {
      if (isViewer || !sessionId || state.sessionRevokeBusy.has(sessionId)) return;

      if (state.sessionRevokeArmed !== sessionId) {
        clearTimeout(state.sessionRevokeTimer);
        state.sessionRevokeArmed = sessionId;
        state.lastSessionsSignature = '';
        renderSessionsPanel();
        state.sessionRevokeTimer = setTimeout(() => {
          state.sessionRevokeTimer = null;
          if (state.sessionRevokeArmed === sessionId) {
            state.sessionRevokeArmed = '';
            state.lastSessionsSignature = '';
            renderSessionsPanel();
          }
        }, SESSION_REVOKE_ARM_MS);
        return;
      }

      clearTimeout(state.sessionRevokeTimer);
      state.sessionRevokeTimer = null;
      state.sessionRevokeArmed = '';
      state.sessionRevokeBusy.add(sessionId);
      state.lastSessionsSignature = '';
      renderSessionsPanel();

      try {
        const res = await apiFetch('/api/session/revoke', {
          method: 'POST',
          body: JSON.stringify({ session: sessionId }),
        });
        let data = null;
        try {
          data = await res.json();
        } catch {
          data = null;
        }
        if (!res.ok || !data || data.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        showToast(t('aux.sessions.revoke_ok', { session: data.revokedSession || sessionId }));
        await pollState({ force: true });
      } catch (err) {
        showToast(t('aux.sessions.revoke_fail', { err: err?.message || 'failed' }), { isError: true });
      } finally {
        state.sessionRevokeBusy.delete(sessionId);
        state.lastSessionsSignature = '';
        renderSessionsPanel();
      }
    }

    function renderSessionsPanel() {
      if (isViewer || !el.sessionsPanel || !el.sessionsList) return;
      const items = Array.isArray(state.sessions) ? state.sessions : [];

      if (
        state.sessionRevokeArmed &&
        !items.some((s) => !isImplicitSession(s) && String(s.session || '').trim() === state.sessionRevokeArmed)
      ) {
        disarmSessionRevoke({ rerender: false });
      }

      if (el.sessionsCountBadge) {
        el.sessionsCountBadge.textContent = String(items.length);
        el.sessionsCountBadge.classList.toggle('active', items.length > 0);
      }
      if (el.sessionsChevron) {
        el.sessionsChevron.classList.toggle('open', state.sessionsOpen);
      }
      if (el.sessionsHead) {
        el.sessionsHead.setAttribute('aria-expanded', state.sessionsOpen ? 'true' : 'false');
      }
      el.sessionsList.classList.toggle('hidden', !state.sessionsOpen);
      if (!state.sessionsOpen) return;

      const langKey = i18n?.lang || 'zh-CN';
      const busySig = [...state.sessionRevokeBusy].sort().join(',');
      const itemSig = items
        .map((s) => {
          const implicit = isImplicitSession(s) ? 1 : 0;
          const name = implicit ? '' : String(s.session || '').trim();
          const disp = shared.extractSessionDisplayIds(s).join('.');
          const owner = String(s.ownerShortId || s.owner_short_id || '');
          return `${name}:${implicit}:${owner}:${disp}:${s.clientKind || ''}:${s.recordingActive ? 1 : 0}`;
        })
        .join('|');
      const sig = `${langKey}|${state.sessionsLoaded ? 1 : 0}|${state.sessionsError}|${state.sessionRevokeArmed}|${busySig}|${itemSig}`;
      if (sig === state.lastSessionsSignature) {
        // Update ticking idleSeconds and active dot in-place without destroying revoke button DOM nodes.
        const rows = el.sessionsList.querySelectorAll('.session-row');
        for (let i = 0; i < rows.length && i < items.length; i += 1) {
          const s = items[i];
          const idleSec = Math.max(0, Math.round(Number(s.idleSeconds ?? 0)));
          const dotEl = rows[i].querySelector('.session-dot');
          if (dotEl) dotEl.classList.toggle('active', idleSec < 15);
          const metaEl = rows[i].querySelector('.session-meta');
          if (metaEl) {
            const ownerShortId = String(s.ownerShortId || s.owner_short_id || '').trim();
            const metaParts = [
              String(s.clientKind || 'mcp'),
              ownerShortId ? `#${ownerShortId}` : '',
              t('aux.sessions.idle', { sec: idleSec }),
            ].filter(Boolean);
            metaEl.textContent = metaParts.join(' · ');
          }
        }
        return;
      }
      state.lastSessionsSignature = sig;

      el.sessionsList.innerHTML = '';

      if (!state.sessionsLoaded && !state.sessionsError) {
        const loading = document.createElement('div');
        loading.className = 'sessions-list-empty';
        loading.textContent = t('aux.sessions.loading');
        el.sessionsList.append(loading);
        return;
      }

      if (state.sessionsError) {
        const errNode = document.createElement('div');
        errNode.className = 'sessions-list-error';
        errNode.textContent = t('aux.sessions.load_error', { err: state.sessionsError });
        el.sessionsList.append(errNode);
        return;
      }

      if (items.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'sessions-list-empty';
        empty.textContent = t('aux.sessions.empty');
        el.sessionsList.append(empty);
        return;
      }

      for (const s of items) {
        const implicit = isImplicitSession(s);
        const sessionId = implicit ? '' : String(s.session || '').trim();
        const displayIds = shared.extractSessionDisplayIds(s);
        const ownerShortId = String(s.ownerShortId || s.owner_short_id || '').trim();
        const idleSec = Math.max(0, Math.round(Number(s.idleSeconds ?? 0)));

        const row = document.createElement('div');
        row.className = `session-row${implicit ? ' is-implicit' : ' is-named'}`;
        row.setAttribute('role', 'listitem');

        const left = document.createElement('div');
        left.className = 'session-row-left';

        const dot = document.createElement('span');
        dot.className = `session-dot${idleSec < 15 ? ' active' : ''}`;

        const info = document.createElement('div');
        info.className = 'session-info';

        const top = document.createElement('div');
        top.className = 'session-top';

        const nameEl = document.createElement('span');
        nameEl.className = `session-name${implicit ? ' implicit' : ''}`;
        nameEl.textContent = implicit ? t('aux.sessions.implicit_name') : sessionId;
        top.append(nameEl);

        const typeBadge = document.createElement('span');
        typeBadge.className = `window-row-badge ${implicit ? 'badge-implicit' : 'badge-named'}`;
        typeBadge.textContent = implicit ? t('aux.sessions.implicit_tag') : t('aux.sessions.named_tag');
        top.append(typeBadge);

        if (displayIds.length > 0) {
          const vdispBadge = document.createElement('span');
          vdispBadge.className = 'window-row-badge badge-vdisp';
          vdispBadge.textContent = t('aux.sessions.vdisp_owner', { ids: displayIds.join(', ') });
          top.append(vdispBadge);
        }

        if (s.recordingActive) {
          const recBadge = document.createElement('span');
          recBadge.className = 'window-row-badge badge-rec';
          recBadge.textContent = t('aux.sessions.recording');
          top.append(recBadge);
        }

        info.append(top);

        const metaParts = [
          String(s.clientKind || 'mcp'),
          ownerShortId ? `#${ownerShortId}` : '',
          t('aux.sessions.idle', { sec: idleSec }),
        ].filter(Boolean);
        const metaEl = document.createElement('div');
        metaEl.className = 'session-meta';
        metaEl.textContent = metaParts.join(' · ');
        info.append(metaEl);

        if (implicit) {
          const hintEl = document.createElement('div');
          hintEl.className = 'session-hint';
          hintEl.textContent = t('aux.sessions.implicit_hint');
          info.append(hintEl);
        }

        left.append(dot, info);

        const revokeBtn = document.createElement('button');
        revokeBtn.type = 'button';
        revokeBtn.className = 'session-revoke-btn';
        if (implicit) {
          revokeBtn.disabled = true;
          revokeBtn.classList.add('is-disabled');
          revokeBtn.setAttribute('aria-disabled', 'true');
          revokeBtn.title = t('aux.sessions.implicit_hint');
          revokeBtn.textContent = t('aux.sessions.revoke');
        } else {
          const isBusy = state.sessionRevokeBusy.has(sessionId);
          const isArmed = !isBusy && state.sessionRevokeArmed === sessionId;
          revokeBtn.disabled = isBusy;
          revokeBtn.classList.toggle('is-busy', isBusy);
          revokeBtn.classList.toggle('armed', isArmed);
          revokeBtn.setAttribute('aria-disabled', isBusy ? 'true' : 'false');
          revokeBtn.dataset.session = sessionId;
          revokeBtn.textContent = isBusy
            ? t('aux.sessions.revoking')
            : isArmed
              ? t('aux.sessions.revoke_confirm')
              : t('aux.sessions.revoke');
          revokeBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            void handleSessionRevokeClick(sessionId);
          });
        }

        row.append(left, revokeBtn);
        el.sessionsList.append(row);
      }
    }

    function renderWindowList() {
      if (!el.windowList) return;
      const query = state.windowFilter.trim().toLowerCase();
      const showFilter = state.windows.length > 4 || query.length > 0;
      if (el.windowFilter) {
        el.windowFilter.classList.toggle('hidden', !showFilter);
      }

      const filtered = query
        ? state.windows.filter(
            (w) =>
              String(w.appName || '').toLowerCase().includes(query) ||
              String(w.title || '').toLowerCase().includes(query),
          )
        : state.windows;

      if (el.windowCountBadge) {
        el.windowCountBadge.textContent =
          query && filtered.length !== state.windows.length
            ? `${filtered.length}/${state.windows.length}`
            : String(state.windows.length);
      }

      const activeKey =
        state.agentActive && state.agentTarget
          ? `${state.agentTarget.pid}:${state.agentTarget.windowId || ''}`
          : '';
      const selectedKey =
        state.previewOpen && state.selected ? `${state.selected.pid}:${state.selected.windowId}` : '';
      const hasVdisp = state.displays.length > 0;
      const langKey = i18n?.lang || 'zh-CN';
      const sig = `${langKey}|${query}|${hasVdisp ? 1 : 0}|${activeKey}|${selectedKey}|${computeWindowOptionsSignature(filtered)}`;
      if (sig === state.lastListSignature) return;
      state.lastListSignature = sig;

      el.windowList.innerHTML = '';
      if (filtered.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'window-list-empty';
        empty.textContent = query ? t('aux.windows.empty_filter') : t('aux.windows.empty');
        el.windowList.append(empty);
        return;
      }

      for (const w of filtered) {
        const isAgent = Boolean(
          state.agentActive &&
            state.agentTarget &&
            w.pid === state.agentTarget.pid &&
            (!state.agentTarget.windowId || w.windowId === state.agentTarget.windowId),
        );
        const isSelected = Boolean(
          state.previewOpen &&
            state.selected &&
            w.pid === state.selected.pid &&
            w.windowId === state.selected.windowId,
        );

        const row = document.createElement('div');
        row.className = `window-row${isSelected ? ' selected' : ''}${isAgent ? ' agent-active' : ''}`;
        row.setAttribute('role', 'listitem');
        row.tabIndex = 0;

        const dot = document.createElement('span');
        dot.className = 'window-row-dot';

        const info = document.createElement('div');
        info.className = 'window-row-info';

        const top = document.createElement('div');
        top.className = 'window-row-top';
        const appEl = document.createElement('span');
        appEl.className = 'window-row-app';
        appEl.textContent = w.appName;
        top.append(appEl);

        if (isAgent) {
          const badge = document.createElement('span');
          badge.className = 'window-row-badge badge-agent';
          badge.textContent = t('aux.windows.agent_tag');
          top.append(badge);
        } else if (w.inVirtualDisplay) {
          const badge = document.createElement('span');
          badge.className = 'window-row-badge badge-vdisp';
          badge.textContent = t('aux.vdisp_tag', { id: w.displayId });
          top.append(badge);
        }

        info.append(top);
        if (w.title && w.title !== w.appName) {
          const sub = document.createElement('span');
          sub.className = 'window-row-sub';
          sub.textContent = w.title;
          info.append(sub);
        }

        const dims = document.createElement('span');
        dims.className = 'window-row-dims';
        dims.textContent = `${w.bounds.width}×${w.bounds.height}`;

        const actions = document.createElement('div');
        actions.className = 'window-row-actions';

        // Quick Move to/from Virtual Display when applicable
        if (w.inVirtualDisplay) {
          const toMainBtn = document.createElement('button');
          toMainBtn.type = 'button';
          toMainBtn.className = 'window-row-act';
          toMainBtn.title = t('aux.windows.to_main_title');
          toMainBtn.setAttribute('aria-label', t('aux.windows.to_main_title'));
          toMainBtn.innerHTML = icons.toMain;
          toMainBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            void moveWindowToMainDisplay(w);
          });
          actions.append(toMainBtn);
        } else if (hasVdisp && !w.isHostApp) {
          const toVdispBtn = document.createElement('button');
          toVdispBtn.type = 'button';
          toVdispBtn.className = 'window-row-act';
          toVdispBtn.title = t('aux.windows.to_vdisp_title');
          toVdispBtn.setAttribute('aria-label', t('aux.windows.to_vdisp_title'));
          toVdispBtn.innerHTML = icons.toDisplay;
          toVdispBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            void moveWindowToVirtualDisplay(w);
          });
          actions.append(toVdispBtn);
        }

        const focusBtn = document.createElement('button');
        focusBtn.type = 'button';
        focusBtn.className = 'window-row-act';
        focusBtn.title = t('aux.windows.focus_title');
        focusBtn.setAttribute('aria-label', t('aux.windows.focus_title'));
        focusBtn.innerHTML = icons.focus;
        focusBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void focusWindow(w);
        });
        actions.append(focusBtn);

        const pipBtn = document.createElement('button');
        pipBtn.type = 'button';
        pipBtn.className = 'window-row-pip';
        pipBtn.textContent = state.pipSupported ? 'PiP' : t('aux.popout_btn_short');
        pipBtn.title = state.pipSupported ? t('aux.windows.pip_title') : t('aux.windows.popout_title');
        pipBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (state.pipSupported) {
            void openWindowInPip(w);
          } else {
            void triggerPopout({ pid: w.pid, windowId: w.windowId });
          }
        });
        actions.append(pipBtn);

        row.addEventListener('click', () => selectWindowForInlinePreview(w));
        row.addEventListener('keydown', (ev) => {
          if (ev.target !== row) return;
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            selectWindowForInlinePreview(w);
          }
        });

        row.append(dot, info, dims, actions);
        el.windowList.append(row);
      }
    }

    function wireEvents() {
      if (!isViewer) {
        const toggleSessions = () => {
          state.sessionsOpen = !state.sessionsOpen;
          if (!state.sessionsOpen) disarmSessionRevoke({ rerender: false });
          state.lastSessionsSignature = '';
          renderSessionsPanel();
        };
        el.sessionsHead?.addEventListener('click', (ev) => {
          if (ev.target.closest('button')) return;
          toggleSessions();
        });
        el.sessionsHead?.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            toggleSessions();
          }
        });

        el.btnMoveVdisp?.addEventListener('click', async () => {
          const win = getSelectedWindow();
          if (!win) return;
          el.btnMoveVdisp.disabled = true;
          try {
            if (win.inVirtualDisplay) {
              await moveWindowToMainDisplay(win);
            } else {
              await moveWindowToVirtualDisplay(win);
            }
          } finally {
            el.btnMoveVdisp.disabled = false;
          }
        });
      }

      const debouncedFilter = shared.debounce((val) => {
        state.windowFilter = val;
        renderWindowList();
      }, 60);
      el.windowFilter?.addEventListener('input', (ev) => {
        debouncedFilter(ev.target.value || '');
      });
    }

    function destroy() {
      clearTimeout(state.sessionRevokeTimer);
      state.sessionRevokeTimer = null;
    }

    return {
      renderOnboardingPanel,
      hideOnboardingPanel,
      computeWindowOptionsSignature,
      renderWindowOptions,
      selectWindowForInlinePreview,
      focusWindow,
      moveWindowToVirtualDisplay,
      moveWindowToMainDisplay,
      isImplicitSession,
      disarmSessionRevoke,
      handleSessionRevokeClick,
      renderSessionsPanel,
      renderWindowList,
      wireEvents,
      destroy,
    };
  }

  globalScope.AgyCuAppWindows = { createWindowsController };
})(typeof window !== 'undefined' ? window : globalThis);
