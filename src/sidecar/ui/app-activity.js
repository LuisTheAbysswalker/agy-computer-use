// Mission Control, Activity Filmstrip, Timeline, Export, Sessions Panel & Window List (`src/sidecar/ui/app-activity.js`).
// Classic IIFE (zero ES module syntax) for Antigravity `plugin://`, WKWebView, and Chromium.
(function (globalScope) {
  'use strict';

  const SESSION_REVOKE_ARM_MS = 3500;

  function createActivityController({
    state,
    el,
    isViewer = false,
    isUnloaded = () => false,
    token = '',
    apiFetch,
    shared,
    i18n,
    icons,
    getConversationId = () => '',
    t,
    showToast,
    computeWindowOptionsSignature,
    selectWindowForInlinePreview,
    focusWindow,
    moveWindowToVirtualDisplay,
    moveWindowToMainDisplay,
    openWindowInPip,
    triggerPopout,
    pollState,
  }) {
    let activityFocusTimer = null;

    function buildThumbnailUrl(thumbnailId) {
      const qs = new URLSearchParams();
      qs.set('id', String(thumbnailId));
      if (token) qs.set('token', token);
      return `/api/activity/thumbnail?${qs.toString()}`;
    }

    function syncExportButtonsUI() {
      if (isViewer) return;
      const busy = Boolean(state.exportBusy);
      const replayBusy = Boolean(state.replayBusy);
      const saveBusy = Boolean(state.saveMacroBusy);
      const hasActivity = Array.isArray(state.recentActivity) && state.recentActivity.length > 0;
      if (el.replayTimelineLabel) {
        el.replayTimelineLabel.textContent = replayBusy ? t('aux.timeline.replaying') : t('aux.timeline.replay');
      }
      if (el.btnReplayTimeline) {
        el.btnReplayTimeline.disabled = replayBusy || !hasActivity;
        el.btnReplayTimeline.title = t('aux.timeline.replay');
        el.btnReplayTimeline.setAttribute('aria-busy', replayBusy ? 'true' : 'false');
      }
      if (el.saveMacroLabel) el.saveMacroLabel.textContent = t('aux.timeline.save_macro');
      if (el.btnSaveMacro) {
        el.btnSaveMacro.disabled = saveBusy || !hasActivity;
        el.btnSaveMacro.title = t('aux.timeline.save_macro');
        el.btnSaveMacro.classList.toggle('active', Boolean(state.saveMacroOpen));
      }
      if (el.saveMacroBar) {
        el.saveMacroBar.classList.toggle('hidden', !state.saveMacroOpen || !hasActivity);
      }
      if (el.btnSaveMacroConfirm) el.btnSaveMacroConfirm.disabled = saveBusy;
      if (el.exportStepsLabel) el.exportStepsLabel.textContent = t('aux.timeline.export_steps');
      if (el.exportScriptLabel) el.exportScriptLabel.textContent = t('aux.timeline.export_script');
      if (el.btnExportSteps) {
        el.btnExportSteps.disabled = busy;
        el.btnExportSteps.title = t('aux.timeline.export_steps');
        el.btnExportSteps.setAttribute('aria-busy', busy ? 'true' : 'false');
      }
      if (el.btnExportScript) {
        el.btnExportScript.disabled = busy;
        el.btnExportScript.title = t('aux.timeline.export_script');
        el.btnExportScript.setAttribute('aria-busy', busy ? 'true' : 'false');
      }
    }

    function renderMissionControl() {
      if (isViewer || !el.missionWrap) return;
      const runs = Array.isArray(state.activeRuns) ? state.activeRuns.filter((r) => r && !r.dismissed) : [];
      const needsAttention = Boolean(state.coop.pendingGuardrail || state.coop.watchdogAlert);
      const show = runs.length > 0 || needsAttention;
      el.missionWrap.classList.toggle('hidden', !show);
      if (!show) {
        state.missionOpen = false;
        el.missionDropdown?.classList.add('hidden');
        el.btnMissionControl?.setAttribute('aria-expanded', 'false');
        return;
      }
      const count = Math.max(runs.length, needsAttention ? 1 : 0);
      if (el.missionAlertDot) {
        el.missionAlertDot.classList.toggle('hidden', !needsAttention);
      }
      if (el.missionPillLabel) {
        el.missionPillLabel.textContent = t('aux.mission.btn', { count });
      }
      if (el.btnMissionControl) {
        el.btnMissionControl.classList.toggle('has-alert', needsAttention);
        el.btnMissionControl.setAttribute('aria-expanded', state.missionOpen ? 'true' : 'false');
      }
      if (el.missionDropdown) {
        el.missionDropdown.classList.toggle('hidden', !state.missionOpen);
      }
      if (!state.missionOpen || !el.missionList) return;

      const langKey = i18n?.lang || 'zh-CN';
      const sig = `${langKey}|${needsAttention ? 1 : 0}|${runs
        .map((r) => `${r.runKey}:${r.appName}:${r.pid}:${r.windowId}:${r.inflightCount}:${r.ended ? 1 : 0}`)
        .join('|')}`;
      if (sig === state.lastMissionSignature) return;
      state.lastMissionSignature = sig;

      el.missionList.innerHTML = '';
      if (runs.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'mission-empty';
        empty.textContent = t('aux.mission.empty');
        el.missionList.append(empty);
        return;
      }

      for (const run of runs) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mission-row';
        btn.setAttribute('role', 'menuitem');

        const isRunning = !run.ended && Number(run.inflightCount || 0) > 0;
        const dot = document.createElement('span');
        dot.className = `mission-row-dot${needsAttention ? ' alert' : isRunning ? ' running' : ''}`;

        const name = document.createElement('span');
        name.className = 'mission-row-name';
        name.textContent = run.appName || run.session || run.runKey || 'Agent';

        const status = document.createElement('span');
        status.className = `mission-row-status${needsAttention ? ' alert' : isRunning ? ' running' : ''}`;
        status.textContent = needsAttention
          ? t('aux.mission.attention')
          : isRunning
            ? t('aux.mission.running')
            : t('aux.mission.idle');

        btn.append(dot, name, status);
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          state.missionOpen = false;
          renderMissionControl();
          if (run.pid && run.windowId) {
            selectWindowForInlinePreview({ pid: run.pid, windowId: run.windowId });
          }
        });
        el.missionList.append(btn);
      }
    }

    async function exportActivity(format) {
      if (isViewer || state.exportBusy) return;
      const fmt = format === 'cua_script' || format === 'run_script' ? format : 'run_steps';
      state.exportBusy = true;
      syncExportButtonsUI();
      try {
        const qs = new URLSearchParams();
        qs.set('format', fmt);
        const convId = getConversationId();
        if (convId) qs.set('conversationId', convId);
        const res = await apiFetch(`/api/activity/export?${qs.toString()}`);
        let data = null;
        try {
          data = await res.json();
        } catch {
          data = null;
        }
        if (!res.ok || !data || data.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        const stepCount = Number(data.stepCount || 0);
        const content = typeof data.content === 'string' ? data.content : '';
        if (stepCount <= 0 || !content) {
          showToast(t('aux.timeline.export_empty'));
          return;
        }
        const copied = await shared.copyTextToClipboard(content);
        if (copied) {
          showToast(t('aux.timeline.export_copied', { count: stepCount }));
          return;
        }
        if (typeof Blob === 'function' && typeof URL?.createObjectURL === 'function') {
          const mime = fmt === 'run_steps' ? 'application/json' : 'text/javascript';
          const fallbackName = fmt === 'run_steps' ? 'agy-steps.json' : 'agy-cua-script.js';
          const filename = data.filename || fallbackName;
          shared.triggerBlobDownload(new Blob([content], { type: mime }), filename);
          const dlMsg =
            i18n?.lang === 'zh-CN'
              ? `已下载脱敏脚本 ${filename}（${stepCount} 步）`
              : `Downloaded ${filename} (${stepCount} steps)`;
          showToast(dlMsg);
          return;
        }
        showToast(t('aux.timeline.export_fail', { err: t('toast.copy_failed') }), { isError: true });
      } catch (err) {
        showToast(t('aux.timeline.export_fail', { err: err?.message || 'failed' }), { isError: true });
      } finally {
        state.exportBusy = false;
        syncExportButtonsUI();
      }
    }

    function focusActivityRow(activityId) {
      if (!activityId || !el.activityList) return;
      state.focusedActivityId = String(activityId);
      const rows = el.activityList.querySelectorAll('.activity-row');
      let matched = null;
      for (const row of rows) {
        const isMatch = row.dataset.activityId === state.focusedActivityId;
        row.classList.toggle('focused', isMatch);
        if (isMatch) matched = row;
      }
      matched?.scrollIntoView?.({ block: 'nearest' });
      clearTimeout(activityFocusTimer);
      activityFocusTimer = setTimeout(() => {
        activityFocusTimer = null;
        state.focusedActivityId = '';
        el.activityList?.querySelectorAll('.activity-row.focused').forEach((r) => r.classList.remove('focused'));
      }, 2400);
    }

    function renderFilmstripPreview() {
      if (!el.filmstripPreview) return;
      const previewId = state.previewFilmstripId;
      if (!state.activityOpen || !previewId) {
        el.filmstripPreview.classList.add('hidden');
        el.filmstripPreview.innerHTML = '';
        return;
      }
      const item = (state.recentActivity || []).find((x) => x.thumbnailId === previewId);
      if (!item) {
        state.previewFilmstripId = '';
        el.filmstripPreview.classList.add('hidden');
        el.filmstripPreview.innerHTML = '';
        return;
      }
      const langKey = i18n?.lang || 'zh-CN';
      el.filmstripPreview.classList.remove('hidden');
      el.filmstripPreview.innerHTML = '';

      const img = document.createElement('img');
      img.className = 'filmstrip-preview-img';
      img.src = buildThumbnailUrl(item.thumbnailId);
      img.alt = item.tool || 'Snapshot';

      const info = document.createElement('div');
      info.className = 'filmstrip-preview-info';
      const title = document.createElement('div');
      title.className = 'filmstrip-preview-title';
      title.textContent = i18n
        ? i18n.formatActionLabel(item.tool, item.app, item.ended)
        : `${item.tool || ''}${item.app ? ` · ${item.app}` : ''}`;
      const meta = document.createElement('div');
      meta.className = 'filmstrip-preview-meta';
      const dur = item.durationMs !== null && item.durationMs !== undefined ? `${item.durationMs}ms · ` : '';
      meta.textContent = `${dur}${shared.formatRelativeTime(item.ts, langKey)}`;
      info.append(title, meta);

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'filmstrip-preview-close';
      closeBtn.setAttribute('aria-label', t('common.close'));
      closeBtn.innerHTML = icons.close || '✕';
      closeBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        state.previewFilmstripId = '';
        state.lastFilmstripSignature = '';
        renderActivityFilmstrip();
      });

      el.filmstripPreview.append(img, info, closeBtn);
    }

    function renderActivityFilmstrip() {
      if (isViewer || !el.activityFilmstrip) return;
      const items = (state.recentActivity || []).filter((x) => Boolean(x?.thumbnailId)).slice(0, 16);
      const show = state.activityOpen && items.length > 0;
      el.activityFilmstrip.classList.toggle('hidden', !show);
      if (!show) {
        if (state.previewFilmstripId) {
          state.previewFilmstripId = '';
        }
        if (items.length === 0) {
          el.activityFilmstrip.innerHTML = '';
          state.lastFilmstripSignature = '';
        }
        renderFilmstripPreview();
        return;
      }
      const langKey = i18n?.lang || 'zh-CN';
      const sig = `${langKey}|${state.previewFilmstripId}|${items.map((x) => `${x.id}:${x.thumbnailId}`).join('|')}`;
      if (sig === state.lastFilmstripSignature) {
        return;
      }
      state.lastFilmstripSignature = sig;

      el.activityFilmstrip.innerHTML = '';
      el.activityFilmstrip.setAttribute('aria-label', t('aux.timeline.filmstrip_title'));
      for (const item of items) {
        const tile = document.createElement('button');
        tile.type = 'button';
        tile.className = `filmstrip-item${state.previewFilmstripId === item.thumbnailId ? ' active' : ''}`;
        tile.setAttribute('role', 'listitem');
        tile.dataset.thumbnailId = String(item.thumbnailId);
        tile.dataset.activityId = String(item.id || '');
        const labelText = item.app ? `${item.tool} · ${item.app}` : String(item.tool || '');
        tile.title = labelText;

        const img = document.createElement('img');
        img.className = 'filmstrip-thumb';
        img.setAttribute('loading', 'lazy');
        img.src = buildThumbnailUrl(item.thumbnailId);
        img.alt = labelText;

        const lbl = document.createElement('span');
        lbl.className = 'filmstrip-label';
        lbl.textContent = item.tool || '';

        tile.append(img, lbl);
        tile.addEventListener('click', (ev) => {
          ev.stopPropagation();
          focusActivityRow(item.id);
          state.previewFilmstripId = state.previewFilmstripId === item.thumbnailId ? '' : item.thumbnailId;
          state.lastFilmstripSignature = '';
          renderActivityFilmstrip();
          if (item.pid && item.windowId) {
            selectWindowForInlinePreview({ pid: item.pid, windowId: item.windowId });
          }
        });
        el.activityFilmstrip.append(tile);
      }
      renderFilmstripPreview();
    }

    function buildActivityBadges(badgesEl, item) {
      badgesEl.innerHTML = '';
      if (item.isError) {
        const b = document.createElement('span');
        b.className = 'activity-badge badge-err';
        const base = t('aux.timeline.badge_err');
        b.textContent = item.errorCode ? `${base} ${item.errorCode}` : base;
        badgesEl.append(b);
      }
      if (item.foreground || item.tool === 'bring_to_front') {
        const b = document.createElement('span');
        b.className = 'activity-badge badge-fg';
        b.textContent = t('aux.timeline.badge_fg');
        badgesEl.append(b);
      }
      if (item.tool === 'clipboard_read' || item.tool === 'clipboard_write') {
        const b = document.createElement('span');
        b.className = 'activity-badge badge-clip';
        b.textContent = t('aux.timeline.badge_clip');
        badgesEl.append(b);
      }
      if (item.tool === 'kill_app') {
        const b = document.createElement('span');
        b.className = 'activity-badge badge-kill';
        b.textContent = t('aux.timeline.badge_kill');
        badgesEl.append(b);
      }
      if (item.guardrailAudit && typeof item.guardrailAudit === 'object') {
        const b = document.createElement('span');
        const allowed = item.guardrailAudit.decision === 'allow';
        b.className = `activity-badge ${allowed ? 'badge-guard-allow' : 'badge-guard-deny'}`;
        b.textContent = allowed ? t('aux.timeline.badge_guard_allow') : t('aux.timeline.badge_guard_deny');
        if (item.guardrailAudit.reason) b.title = item.guardrailAudit.reason;
        badgesEl.append(b);
      }
    }

    function updateActivityRowInPlace(row, item, langKey) {
      const canJump = Boolean(item.pid && item.windowId);
      row.classList.toggle('clickable', canJump);
      row.classList.toggle('is-error', Boolean(item.isError));
      row.classList.toggle(
        'focused',
        Boolean(state.focusedActivityId && String(item.id || '') === state.focusedActivityId),
      );
      row._activityTarget = canJump ? { pid: item.pid, windowId: item.windowId } : null;

      const dot = row.querySelector('.activity-dot');
      if (dot) {
        dot.className = `activity-dot${item.isError ? ' error' : item.phase === 'start' ? ' running' : item.ended ? ' done' : ''}`;
      }
      const lbl = row.querySelector('.activity-label');
      if (lbl) {
        lbl.textContent = i18n
          ? i18n.formatActionLabel(item.tool, item.app, item.ended)
          : `${item.tool}${item.app ? ` · ${item.app}` : ''}`;
      }
      const badgesEl = row.querySelector('.activity-badges');
      if (badgesEl) {
        const badgeSig = `${langKey}|${item.isError ? 1 : 0}|${item.errorCode || ''}|${item.foreground ? 1 : 0}|${item.tool || ''}|${item.guardrailAudit?.decision || ''}`;
        if (badgesEl.dataset.badgeSig !== badgeSig) {
          badgesEl.dataset.badgeSig = badgeSig;
          buildActivityBadges(badgesEl, item);
        }
      }
      const meta = row.querySelector('.activity-meta');
      if (meta) {
        meta.dataset.ts = String(item.ts || Date.now());
        const hasDur = item.durationMs !== null && item.durationMs !== undefined;
        if (hasDur) meta.dataset.dur = String(item.durationMs);
        else delete meta.dataset.dur;
        const dur = hasDur ? `${item.durationMs}ms · ` : '';
        meta.textContent = `${dur}${shared.formatRelativeTime(item.ts, langKey)}`;
      }
    }

    function createActivityRow(item, langKey) {
      const row = document.createElement('div');
      row.className = 'activity-row';
      row.setAttribute('role', 'listitem');
      row.dataset.activityId = String(item.id || '');

      const left = document.createElement('div');
      left.className = 'activity-row-main';

      const dot = document.createElement('span');
      dot.className = 'activity-dot';

      const lbl = document.createElement('span');
      lbl.className = 'activity-label';

      const badgesEl = document.createElement('span');
      badgesEl.className = 'activity-badges';

      left.append(dot, lbl, badgesEl);

      const meta = document.createElement('span');
      meta.className = 'activity-meta';

      row.append(left, meta);
      row.addEventListener('click', () => {
        if (row._activityTarget) {
          selectWindowForInlinePreview(row._activityTarget);
        }
      });

      updateActivityRowInPlace(row, item, langKey);
      return row;
    }

    function renderActivityTimeline() {
      if (!el.activityPanel || !el.activityList) return;
      const items = state.recentActivity || [];
      el.activityPanel.classList.toggle('hidden', items.length === 0);
      if (el.activityCountBadge) {
        el.activityCountBadge.textContent = String(items.length);
      }
      if (el.activityChevron) {
        el.activityChevron.classList.toggle('open', state.activityOpen);
      }
      if (el.activityHead) {
        el.activityHead.setAttribute('aria-expanded', state.activityOpen ? 'true' : 'false');
      }
      syncExportButtonsUI();
      el.activityList.classList.toggle('hidden', !state.activityOpen);
      renderActivityFilmstrip();
      if (items.length === 0) {
        el.activityList.innerHTML = '';
        state.lastActivitySignature = '';
        return;
      }
      if (!state.activityOpen) return;

      const langKey = i18n?.lang || 'zh-CN';
      const existingRows = [...el.activityList.querySelectorAll('.activity-row')];
      const existingIds = existingRows.map((r) => r.dataset.activityId || '');
      const nextIds = items.map((x, idx) => String(x.id ?? `row-${idx}`));

      // Fast path: exact same row order -> update every row strictly in-place so DOM nodes & clicks never clobber!
      const sameOrder =
        existingRows.length === items.length && existingIds.every((id, idx) => id === nextIds[idx]);
      if (sameOrder) {
        for (let i = 0; i < items.length; i += 1) {
          updateActivityRowInPlace(existingRows[i], items[i], langKey);
        }
        return;
      }

      // Reconcile by ID so existing rows preserve their DOM identity across SSE/polling insertions.
      const rowById = new Map();
      for (const row of existingRows) {
        if (row.dataset.activityId) rowById.set(row.dataset.activityId, row);
      }
      const nextIdSet = new Set(nextIds);
      for (const row of existingRows) {
        if (!nextIdSet.has(row.dataset.activityId || '')) {
          row.remove();
        }
      }

      const orderedNodes = items.map((item, idx) => {
        const id = nextIds[idx];
        const existing = rowById.get(id);
        if (existing) {
          updateActivityRowInPlace(existing, item, langKey);
          return existing;
        }
        return createActivityRow({ ...item, id }, langKey);
      });

      if (typeof el.activityList.insertBefore === 'function') {
        for (let i = 0; i < orderedNodes.length; i += 1) {
          const node = orderedNodes[i];
          const currentAtIdx = el.activityList.children[i] || null;
          if (currentAtIdx !== node) {
            el.activityList.insertBefore(node, currentAtIdx);
          }
        }
      } else {
        // Fallback for minimal fake DOMs without insertBefore: rebuild child array reusing existing row instances.
        el.activityList.children.length = 0;
        for (const node of orderedNodes) {
          el.activityList.append(node);
        }
      }
      state.lastActivitySignature = `${langKey}|${nextIds.join('|')}`;
    }

    async function loadFullActivityTimeline() {
      if (isViewer || isUnloaded() || !state.activityOpen) return;
      const reqConv = getConversationId();
      try {
        const qs = new URLSearchParams({ limit: '40' });
        if (reqConv) qs.set('conversationId', reqConv);
        const res = await apiFetch(`/api/activity?${qs.toString()}`);
        if (!res?.ok || typeof res.json !== 'function') return;
        const data = await res.json().catch(() => null);
        if (isUnloaded() || !state.activityOpen || getConversationId() !== reqConv) return;
        if (data?.ok !== false && Array.isArray(data?.items)) {
          state.recentActivity = data.items.slice(0, 40);
          state.activityFullLoaded = true;
          renderActivityTimeline();
        }
      } catch {
        // Graceful fallback: keep existing state.recentActivity.
      }
    }

    function handleSseActivity(payload) {
      if (!payload || typeof payload !== 'object') return;
      if (payload.cleared === true) {
        state.recentActivity = [];
        state.activityFullLoaded = false;
        state.previewFilmstripId = '';
        renderActivityTimeline();
        return;
      }
      if (Array.isArray(payload.recentActivity)) {
        state.recentActivity = payload.recentActivity;
        renderActivityTimeline();
        return;
      }
      if (Array.isArray(payload.items)) {
        state.recentActivity = payload.items;
        renderActivityTimeline();
        return;
      }
      const entry = payload.entry || payload.activity || (payload.tool || payload.id ? payload : null);
      if (!entry) return;
      const list = Array.isArray(state.recentActivity) ? [...state.recentActivity] : [];
      const entryId = entry.id !== undefined && entry.id !== null ? String(entry.id) : '';
      const existingIdx = entryId ? list.findIndex((x) => String(x?.id || '') === entryId) : -1;
      if (existingIdx >= 0) {
        list[existingIdx] = { ...list[existingIdx], ...entry };
      } else {
        list.unshift(entry);
        const maxItems = state.activityOpen ? 40 : 16;
        if (list.length > maxItems) list.length = maxItems;
      }
      state.recentActivity = list;
      renderActivityTimeline();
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
        el.btnMissionControl?.addEventListener('click', (ev) => {
          ev.stopPropagation();
          state.missionOpen = !state.missionOpen;
          state.lastMissionSignature = '';
          renderMissionControl();
        });
        document.addEventListener('click', (ev) => {
          if (state.missionOpen && el.missionWrap && !el.missionWrap.contains?.(ev.target)) {
            state.missionOpen = false;
            renderMissionControl();
          }
        });

        el.btnExportSteps?.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void exportActivity('run_steps');
        });
        el.btnExportScript?.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void exportActivity('cua_script');
        });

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
      }

      const toggleActivity = () => {
        state.activityOpen = !state.activityOpen;
        state.lastActivitySignature = '';
        renderActivityTimeline();
        if (state.activityOpen && !isViewer) {
          void loadFullActivityTimeline();
        } else if (!state.activityOpen) {
          state.activityFullLoaded = false;
        }
      };
      el.activityHead?.addEventListener('click', (ev) => {
        if (ev.target.closest('button')) return;
        toggleActivity();
      });
      el.activityHead?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          toggleActivity();
        }
      });
      el.btnActivityClear?.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        try {
          const res = await apiFetch('/api/activity/clear', { method: 'POST', body: '{}' });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          state.recentActivity = [];
          state.activityOpen = false;
          state.activityFullLoaded = false;
          state.previewFilmstripId = '';
          state.lastFilmstripSignature = '';
          state.lastActivitySignature = '';
          renderActivityTimeline();
          showToast(t('aux.toast.activity_cleared'));
        } catch (err) {
          showToast(err?.message || 'failed', { isError: true });
        }
      });

      const debouncedFilter = shared.debounce((val) => {
        state.windowFilter = val;
        renderWindowList();
      }, 60);
      el.windowFilter?.addEventListener('input', (ev) => {
        debouncedFilter(ev.target.value || '');
      });
    }

    function destroy() {
      clearTimeout(activityFocusTimer);
      activityFocusTimer = null;
      clearTimeout(state.sessionRevokeTimer);
      state.sessionRevokeTimer = null;
    }

    return {
      buildThumbnailUrl,
      syncExportButtonsUI,
      renderMissionControl,
      exportActivity,
      focusActivityRow,
      renderFilmstripPreview,
      renderActivityFilmstrip,
      buildActivityBadges,
      updateActivityRowInPlace,
      createActivityRow,
      renderActivityTimeline,
      loadFullActivityTimeline,
      handleSseActivity,
      isImplicitSession,
      disarmSessionRevoke,
      handleSessionRevokeClick,
      renderSessionsPanel,
      renderWindowList,
      wireEvents,
      destroy,
    };
  }

  globalScope.AgyCuAppActivity = { createActivityController };
})(typeof window !== 'undefined' ? window : globalThis);
