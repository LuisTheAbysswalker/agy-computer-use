// Mission Control, Activity Filmstrip, Timeline & Export (`src/sidecar/ui/app-activity.js`).
// Admin-only Aux Pane controller. Classic IIFE (zero ES module syntax) for Antigravity `plugin://`, WKWebView, and Chromium.
(function (globalScope) {
  'use strict';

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
    selectWindowForInlinePreview,
  }) {
    let activityFocusTimer = null;
    let onDocClick = null;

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
      if (item.tool === 'browser') {
        const rawProfile = String(item.browserProfile || '').trim().toLowerCase();
        if (rawProfile === 'isolated' || rawProfile.startsWith('isolated:')) {
          const b = document.createElement('span');
          b.className = 'activity-badge badge-browser-isolated';
          b.textContent = t('aux.act_browser_isolated');
          badgesEl.append(b);
        }
        const stepCount = Number(item.stepCount);
        if (Number.isFinite(stepCount) && stepCount > 0) {
          const b = document.createElement('span');
          b.className = 'activity-badge badge-browser-steps';
          b.textContent = t('aux.act_browser_steps', { n: Math.round(stepCount) });
          badgesEl.append(b);
        }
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
        const badgeSig = `${langKey}|${item.isError ? 1 : 0}|${item.errorCode || ''}|${item.foreground ? 1 : 0}|${item.tool || ''}|${item.browserProfile || ''}|${Number(item.stepCount) || 0}|${item.guardrailAudit?.decision || ''}`;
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

    function wireEvents() {
      if (!isViewer) {
        el.btnMissionControl?.addEventListener('click', (ev) => {
          ev.stopPropagation();
          state.missionOpen = !state.missionOpen;
          state.lastMissionSignature = '';
          renderMissionControl();
        });
        onDocClick = (ev) => {
          if (state.missionOpen && el.missionWrap && !el.missionWrap.contains?.(ev.target)) {
            state.missionOpen = false;
            renderMissionControl();
          }
        };
        document.addEventListener('click', onDocClick);

        el.btnExportSteps?.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void exportActivity('run_steps');
        });
        el.btnExportScript?.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void exportActivity('cua_script');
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
    }

    function destroy() {
      clearTimeout(activityFocusTimer);
      activityFocusTimer = null;
      if (onDocClick) {
        document.removeEventListener?.('click', onDocClick);
        onDocClick = null;
      }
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
      wireEvents,
      destroy,
    };
  }

  globalScope.AgyCuAppActivity = { createActivityController };
})(typeof window !== 'undefined' ? window : globalThis);
