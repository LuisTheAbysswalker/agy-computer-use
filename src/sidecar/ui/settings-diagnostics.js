// Diagnostics, macOS Permissions, Ops & Auto-Update controller (`src/sidecar/ui/settings-diagnostics.js`).
// Classic non-module IIFE (zero ES module imports) so it runs identically in Electron plugin://, WKWebView, and Chromium.
(function (globalScope) {
  function createSettingsDiagnosticsController({
    state,
    BOOT,
    IS_EMBEDDED_HOST,
    fallbackVersion,
    $,
    t,
    SHARED,
    apiFetch,
    showToast,
    flashSaved,
    savePatch,
    switchTab,
    renderPermissionsCollapse,
    isPackedProfile,
    renderPerfSparkline,
    loadAll,
  } = {}) {
    function renderDoubleEscMonitorHint() {
      const d = state.diagnostics;
      const s = state.settings;
      const globalMon =
        d?.pip?.globalMonitorAvailable !== undefined
          ? d.pip.globalMonitorAvailable
          : d?.coop?.globalMonitorAvailable;
      const shouldWarn = Boolean(
        d?.platform === 'darwin' &&
          globalMon === false &&
          s?.doubleEscPause !== false,
      );

      let hintEl = $('double-esc-monitor-hint');
      if (!hintEl && shouldWarn) {
        const toggle = $('set-double-esc-pause');
        const row = toggle?.closest?.('.row-item') || null;
        const rowInfo = row?.querySelector?.('.row-info') || null;
        const host = rowInfo || $('coop-guardrails-body') || $('card-coop-guardrails') || toggle?.parentNode || null;
        if (host && typeof document.createElement === 'function') {
          hintEl = document.createElement('div');
          hintEl.id = 'double-esc-monitor-hint';
          hintEl.className = 'driver-banner driver-banner-warn';
          hintEl.setAttribute('role', 'status');
          if (hintEl.style) {
            hintEl.style.margin = rowInfo ? '8px 0 0 0' : '8px 20px 4px';
            hintEl.style.padding = '8px 10px';
            hintEl.style.fontSize = '12px';
          }
          host.append(hintEl);
        }
      }
      if (!hintEl) return;
      hintEl.classList.toggle('hidden', !shouldWarn);
      if (shouldWarn) {
        hintEl.textContent = t('settings.coop.double_esc_monitor_warn');
      }
    }

    function renderDiagnostics() {
      const d = state.diagnostics;
      if (!d) return;

      const verText = `v${d.version || BOOT.version || fallbackVersion || ''}`;
      if ($('nav-version')) $('nav-version').textContent = verText;
      if ($('about-version')) $('about-version').textContent = verText;

      // Driver KPI
      const drv = d.bridge || {};
      $('kpi-driver').textContent = drv.binaryFound
        ? drv.serverInfo?.version
          ? `v${drv.serverInfo.version}`
          : d.cliVersion || t('kpi.driver_installed')
        : t('kpi.driver_missing');
      $('kpi-driver-sub').textContent = drv.binaryPath || t('kpi.driver_not_found');
      if ($('kpi-driver-dot')) {
        $('kpi-driver-dot').className = `status-dot ${drv.binaryFound ? 'dot-ok' : 'dot-warn'}`;
      }

      // Permissions KPI + Quick-Jump Card
      const perms = d.permissions;
      const pip = d.pip || {};
      const permDot = $('kpi-perms-dot');
      const permCard = $('card-permissions');
      const setPermPill = (elId, stateKind, text) => {
        const el = $(elId);
        if (!el) return;
        el.textContent = text;
        el.className = `status-pill${stateKind ? ` ${stateKind}` : ''}`;
      };

      if (d.platform !== 'darwin') {
        $('kpi-perms').textContent = t('kpi.perms_not_needed');
        $('kpi-perms-sub').textContent = d.platform;
        if ($('btn-grant-perms')) $('btn-grant-perms').disabled = true;
        if (permCard) permCard.classList.add('hidden');
        if (permDot) permDot.className = 'status-dot dot-ok';
      } else {
        if (permCard) permCard.classList.remove('hidden');
        if (perms) {
          const bothOk = perms.accessibility && perms.screenRecording;
          $('kpi-perms').textContent = bothOk ? t('kpi.perms_ready') : t('kpi.perms_missing');
          $('kpi-perms-sub').textContent = t('kpi.perms_sub', {
            acc: perms.accessibility ? t('kpi.perms_on') : t('kpi.perms_off'),
            scr: perms.screenRecording ? t('kpi.perms_on') : t('kpi.perms_off'),
          });
          if (permDot) permDot.className = `status-dot ${bothOk ? 'dot-ok' : 'dot-warn'}`;
          setPermPill(
            'perm-acc-pill',
            perms.accessibility ? 'ok' : 'warn',
            perms.accessibility ? t('perm.status.granted') : t('perm.status.missing'),
          );
          setPermPill(
            'perm-scr-pill',
            perms.screenRecording ? 'ok' : 'warn',
            perms.screenRecording ? t('perm.status.granted') : t('perm.status.missing'),
          );
        } else {
          $('kpi-perms').textContent = t('common.unknown');
          $('kpi-perms-sub').textContent = t('kpi.perms_unconnected');
          if (permDot) permDot.className = 'status-dot';
          setPermPill('perm-acc-pill', '', t('perm.status.unknown'));
          setPermPill('perm-scr-pill', '', t('perm.status.unknown'));
        }
        if (pip.nativeScreenCaptureAccess === true) {
          setPermPill('perm-agy-pill', 'ok', t('perm.status.gpu_ready'));
        } else if (pip.nativeScreenCaptureAccess === false) {
          setPermPill('perm-agy-pill', 'warn', t('perm.status.missing'));
        } else {
          setPermPill('perm-agy-pill', '', t('perm.status.unknown'));
        }
        const btnPermAgy = $('btn-perm-agy');
        if (btnPermAgy) {
          btnPermAgy.className = pip.nativeScreenCaptureAccess === true ? 'btn-secondary' : 'btn-primary';
        }
        const rawScope =
          d.accessibilityScope ??
          state.driverStatus?.accessibilityScope ??
          perms?.accessibilityScope ??
          perms?.raw?.accessibility_scope ??
          null;
        const accScope = rawScope === 'per_app' || rawScope === 'all_apps' ? rawScope : null;
        const scopePill = $('perm-acc-scope-pill');
        const scopeHint = $('perm-acc-scope-hint');
        if (scopePill) {
          if (accScope === 'per_app') {
            scopePill.textContent = t('settings.perm.scope_per_app');
            scopePill.className = 'status-pill warn';
          } else if (accScope === 'all_apps') {
            scopePill.textContent = t('settings.perm.scope_all');
            scopePill.className = 'status-pill ok';
          } else {
            scopePill.textContent = '';
            scopePill.className = 'status-pill hidden';
          }
        }
        if (scopeHint) {
          const showScopeHint = accScope === 'per_app';
          scopeHint.classList.toggle('hidden', !showScopeHint);
          if (showScopeHint) {
            scopeHint.textContent = t('settings.perm.scope_per_app_hint');
          }
        }
        const allThreeReady = Boolean(
          perms?.accessibility &&
            perms?.screenRecording &&
            pip.nativeScreenCaptureAccess === true &&
            accScope !== 'per_app',
        );
        const permSummaryPill = $('perm-summary-pill');
        if (permSummaryPill) {
          if (allThreeReady) {
            permSummaryPill.textContent = t('perm.summary.all_ready');
            permSummaryPill.className = 'status-pill ok';
          } else if (perms || typeof pip.nativeScreenCaptureAccess === 'boolean') {
            permSummaryPill.textContent = t('perm.summary.needs_attention');
            permSummaryPill.className = 'status-pill warn';
          } else {
            permSummaryPill.className = 'status-pill hidden';
          }
        }
        if (!state.permsUserToggled) {
          state.permsCollapsed = allThreeReady;
        } else if (!allThreeReady) {
          state.permsCollapsed = false;
        }
        renderPermissionsCollapse();
      }

      // Profile KPI (preserve packed surface counts once settings are loaded)
      if (!isPackedProfile?.(state.settings?.toolProfile)) {
        const enabledTools = d.policySummary?.enabledCount ?? '--';
        const totalTools = d.policySummary?.totalCount ?? '--';
        $('kpi-profile-sub').textContent = t('kpi.profile_sub', { enabled: enabledTools, total: totalTools });
      }

      // Perf KPI
      const cs = d.captureStats || {};
      const savedKb = Math.round((cs.bytesSaved || 0) / 1024);
      $('kpi-perf').textContent = cs.avgLatencyMs ? `${cs.avgLatencyMs} ms` : t('kpi.perf_idle');
      $('kpi-perf-sub').textContent = t('kpi.perf_sub', { kb: savedKb, hits: cs.coalescedHits || 0 });
      if ($('kpi-perf-dot')) {
        $('kpi-perf-dot').className = `status-dot ${cs.avgLatencyMs ? 'dot-ok' : 'dot-accent'}`;
      }
      renderPerfSparkline?.(cs, {
        captureReady: d.captureReady,
        captureWarmupMs: d.captureWarmupMs,
      });

      // Telemetry toggle
      if (typeof d.telemetryEnabled === 'boolean') {
        $('toggle-telemetry').checked = d.telemetryEnabled;
        $('telemetry-detail').textContent = d.telemetryEnabled ? t('ops.tele.on') : t('ops.tele.off');
      }

      // CDP status
      const cdp = d.cdp || {};
      const pill = $('cdp-pill');
      if (!cdp.enabled) {
        pill.textContent = t('ops.cdp.disabled');
        pill.className = 'status-pill';
        $('cdp-detail').textContent = t('ops.cdp.disabled_desc');
      } else if (cdp.mounted) {
        pill.textContent = t('ops.cdp.mounted', { port: cdp.cdpPort });
        pill.className = 'status-pill ok';
        $('cdp-detail').textContent = t('ops.cdp.mounted_desc', { port: cdp.cdpPort });
      } else {
        pill.textContent = t('ops.cdp.no_port');
        pill.className = 'status-pill warn';
        $('cdp-detail').textContent = cdp.lastError || t('ops.cdp.no_port_desc');
      }

      if (d.settingsPath) {
        $('settings-path-hint').textContent = t('host.reset.path', { path: d.settingsPath });
      }

      const isFloating = Boolean(pip.supported && pip.visible);
      if ($('btn-overview-pip-hide')) $('btn-overview-pip-hide').disabled = !isFloating;
      if ($('btn-pip-hide')) $('btn-pip-hide').disabled = !isFloating;

      const pipDetail = $('pip-status-detail');
      if (pipDetail) {
        if (!pip.supported) {
          pipDetail.textContent = t('pip.status.unsupported');
        } else if (pip.error) {
          pipDetail.textContent = t('pip.status.error', { err: pip.error });
        } else {
          const cornerKey = `pip.corner.${pip.corner || 'top-left'}`;
          pipDetail.textContent = t('pip.status.detail', {
            state: pip.visible ? t('pip.status.visible') : t('pip.status.standby'),
            corner: t(cornerKey),
            autohide: pip.autoHideSec
              ? t('pip.status.autohide_sec', { sec: pip.autoHideSec })
              : t('pip.status.autohide_manual'),
          });
        }
      }
      const nativeDetail = $('native-stream-detail');
      const screenRecBtn = $('btn-open-screen-rec');
      if (nativeDetail) {
        if (d.platform !== 'darwin') {
          nativeDetail.textContent = t('stream.native_gpu.unsupported');
          if (screenRecBtn) screenRecBtn.classList.add('hidden');
        } else if (pip.nativeScreenCaptureAccess === true) {
          nativeDetail.textContent = t('stream.native_gpu.ready');
          if (screenRecBtn) screenRecBtn.classList.add('hidden');
        } else if (pip.nativeScreenCaptureAccess === false) {
          nativeDetail.textContent = t('stream.native_gpu.fallback');
          if (screenRecBtn) screenRecBtn.classList.remove('hidden');
        } else {
          nativeDetail.textContent = t('stream.native_gpu.desc_checking');
          if (screenRecBtn) screenRecBtn.classList.remove('hidden');
        }
      }
      if (d.updateNotice && !state.updateInfo) {
        state.updateInfo = d.updateNotice;
      }
      renderDoubleEscMonitorHint();
      renderUpdateState();
    }

    function notifyHostUpdateNotice(info) {
      if (!IS_EMBEDDED_HOST) return;
      try {
        window.parent?.postMessage(
          {
            type: 'agy-cu-update-notice',
            notice: info
              ? {
                  hasUpdate: Boolean(info.hasUpdate),
                  latestVersion: String(info.latestVersion || ''),
                  currentVersion: String(info.currentVersion || ''),
                }
              : null,
          },
          '*',
        );
      } catch {
        // Ignore cross-frame messaging errors.
      }
    }

    function renderUpdateState() {
      const detailEl = $('update-detail');
      const checkBtn = $('btn-check-update');
      const applyBtn = $('btn-apply-update');
      const navBadge = $('nav-update-pill');
      if (!detailEl || !checkBtn || !applyBtn) return;

      const info = state.updateInfo;
      if (state.updateBusy) {
        checkBtn.disabled = true;
        applyBtn.disabled = true;
        return;
      }

      checkBtn.disabled = false;
      const checkLabel = $('btn-check-update-label');
      if (checkLabel) checkLabel.textContent = t('ops.update.check');
      else checkBtn.textContent = t('ops.update.check');
      applyBtn.textContent = t('ops.update.apply');

      if (state.updateNotice) {
        detailEl.textContent = state.updateNotice;
        applyBtn.classList.add('hidden');
        navBadge?.classList.add('hidden');
        return;
      }

      if (state.updateError) {
        detailEl.textContent = t('ops.update.failed', { err: state.updateError });
        applyBtn.classList.add('hidden');
        navBadge?.classList.add('hidden');
        return;
      }

      if (!info) {
        detailEl.textContent = t('ops.update.idle');
        applyBtn.classList.add('hidden');
        navBadge?.classList.add('hidden');
        return;
      }

      if (info.hasUpdate) {
        if (navBadge) {
          navBadge.textContent = t('ops.update.badge', { ver: info.latestVersion });
          navBadge.classList.remove('hidden');
        }
        if (info.dirtyWorkingTree || info.dirty) {
          detailEl.textContent = t('ops.update.available_dirty', {
            latest: info.latestVersion,
            cur: info.currentVersion,
          });
          applyBtn.classList.remove('hidden');
          applyBtn.disabled = true;
        } else {
          const msgPart = info.commitMessage ? ` · ${info.commitMessage}` : '';
          detailEl.textContent = t('ops.update.available', {
            latest: info.latestVersion,
            cur: info.currentVersion,
            msg: msgPart,
          });
          applyBtn.classList.remove('hidden');
          applyBtn.disabled = false;
        }
        return;
      }

      navBadge?.classList.add('hidden');
      applyBtn.classList.add('hidden');
      const shaPart = info.commitSha ? ` (${info.commitSha})` : '';
      detailEl.textContent = t('ops.update.latest', {
        cur: info.currentVersion,
        sha: shaPart,
      });
    }

    async function runUpdateCheck({ force = false, silent = false } = {}) {
      if (state.updateBusy) return;
      state.updateBusy = true;
      state.updateError = '';
      state.updateNotice = '';
      const detailEl = $('update-detail');
      if (detailEl && !silent) detailEl.textContent = t('ops.update.checking');
      renderUpdateState();
      try {
        const res = await apiFetch('/api/update/check', {
          method: 'POST',
          body: JSON.stringify({ force: Boolean(force) }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        state.updateInfo = data;
        notifyHostUpdateNotice(data);
        if (!silent) {
          if (data.hasUpdate) {
            showToast(t('ops.update.badge', { ver: data.latestVersion }));
          } else {
            showToast(t('ops.update.latest', { cur: data.currentVersion, sha: '' }));
          }
        }
      } catch (err) {
        if (!silent) {
          state.updateError = err.message || 'unknown';
          showToast(t('ops.update.failed', { err: state.updateError }), { error: true });
        }
      } finally {
        state.updateBusy = false;
        renderUpdateState();
      }
    }

    async function runApplyUpdate() {
      if (state.updateBusy) return;
      state.updateBusy = true;
      state.updateError = '';
      state.updateNotice = '';
      const applyBtn = $('btn-apply-update');
      const detailEl = $('update-detail');
      if (applyBtn) applyBtn.textContent = t('ops.update.updating');
      if (detailEl) detailEl.textContent = t('ops.update.updating');
      renderUpdateState();
      try {
        const res = await apiFetch('/api/update/apply', {
          method: 'POST',
          body: JSON.stringify({ autoRefresh: true }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        if (data.alreadyLatest) {
          state.updateInfo = { ...(state.updateInfo || {}), hasUpdate: false, currentVersion: data.newVersion };
          notifyHostUpdateNotice(state.updateInfo);
          showToast(t('ops.update.latest', { cur: data.newVersion, sha: '' }));
          return;
        }
        const msg = data.hostReloadCapable
          ? t('ops.update.applied_refresh', { ver: data.newVersion })
          : t('ops.update.applied_manual', { ver: data.newVersion });
        state.updateNotice = msg;
        showToast(msg);
        state.updateInfo = { ...(state.updateInfo || {}), hasUpdate: false, currentVersion: data.newVersion };
        notifyHostUpdateNotice(state.updateInfo);
        if ($('nav-version')) $('nav-version').textContent = `v${data.newVersion}`;
        if ($('about-version')) $('about-version').textContent = `v${data.newVersion}`;
        if (!data.hostReloadCapable) {
          setTimeout(() => window.location.reload(), 1600);
        }
      } catch (err) {
        state.updateError = err.message || 'update_failed';
        showToast(t('ops.update.failed', { err: state.updateError }), { error: true });
      } finally {
        state.updateBusy = false;
        renderUpdateState();
      }
    }

    async function openPermissionTarget(target, successToastKey) {
      try {
        const res = await apiFetch('/api/permissions/open', {
          method: 'POST',
          body: JSON.stringify({ target }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        showToast(t(successToastKey));
      } catch (err) {
        showToast(err.message, { error: true });
      }
    }

    function focusUpdateSection() {
      switchTab('overview');
      const row = $('row-update-section');
      if (row) {
        row.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        row.classList.add('row-highlight');
        setTimeout(() => row.classList.remove('row-highlight'), 1800);
      }
    }

    function wireEvents() {
      $('btn-open-repo')?.addEventListener('click', async () => {
        try {
          await apiFetch('/api/host/open-repo', { method: 'POST', body: '{}' });
        } catch {
          window.open('https://github.com/LuisTheAbysswalker/agy-computer-use', '_blank', 'noopener,noreferrer');
        }
      });
      $('set-auto-check-updates')?.addEventListener('change', (ev) => {
        savePatch({ autoCheckUpdates: ev.target.checked });
      });
      $('set-auto-install-updates')?.addEventListener('change', (ev) => {
        savePatch({ autoInstallUpdates: ev.target.checked });
      });
      $('btn-check-update')?.addEventListener('click', () => {
        void runUpdateCheck({ force: true, silent: false });
      });
      $('btn-apply-update')?.addEventListener('click', () => {
        void runApplyUpdate();
      });
      $('nav-update-pill')?.addEventListener('click', () => {
        switchTab('overview');
        $('btn-apply-update')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      });

      $('btn-reload-plugin')?.addEventListener('click', async () => {
        const btn = $('btn-reload-plugin');
        if (!btn || btn.disabled) return;
        btn.disabled = true;
        btn.textContent = t('ops.reload.busy');
        try {
          const res = await apiFetch('/api/plugin/reload', {
            method: 'POST',
            body: JSON.stringify({ reloadHost: true }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
          showToast(data.hostReloadCapable ? t('ops.reload.ok_refresh') : t('ops.reload.ok_manual'));
          if (!data.hostReloadCapable) {
            setTimeout(() => window.location.reload(), 1600);
          } else {
            setTimeout(() => {
              btn.disabled = false;
              btn.textContent = t('ops.reload.btn');
            }, 4500);
          }
        } catch (err) {
          btn.disabled = false;
          btn.textContent = t('ops.reload.btn');
          showToast(t('ops.reload.failed', { err: err.message || 'failed' }), { error: true });
        }
      });

      $('btn-open-screen-rec')?.addEventListener('click', () => {
        void openPermissionTarget('antigravity_screen_recording', 'perm.toast.opened_agy');
      });
      $('btn-perm-acc')?.addEventListener('click', () => {
        void openPermissionTarget('accessibility', 'perm.toast.opened_acc');
      });
      $('btn-perm-scr')?.addEventListener('click', () => {
        void openPermissionTarget('screen_recording', 'perm.toast.opened_scr');
      });
      $('btn-perm-agy')?.addEventListener('click', () => {
        void openPermissionTarget('antigravity_screen_recording', 'perm.toast.opened_agy');
      });
      $('btn-reveal-cua')?.addEventListener('click', () => {
        void openPermissionTarget('reveal_cua_app', 'perm.toast.revealed');
      });
      $('btn-reveal-agy')?.addEventListener('click', () => {
        void openPermissionTarget('reveal_antigravity_app', 'perm.toast.revealed');
      });

      $('btn-grant-perms')?.addEventListener('click', async () => {
        try {
          const res = await apiFetch('/api/permissions/grant', { method: 'POST', body: '{}' });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
          showToast(t('toast.perms_launched'));
        } catch (err) {
          showToast(err.message, { error: true });
        }
      });

      $('toggle-telemetry')?.addEventListener('change', async (ev) => {
        const enabled = ev.target.checked;
        try {
          const res = await apiFetch('/api/telemetry', {
            method: 'POST',
            body: JSON.stringify({ enabled }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
          flashSaved(enabled ? t('toast.tele_on') : t('toast.tele_off'));
          await loadAll();
        } catch (err) {
          ev.target.checked = !enabled;
          showToast(err.message, { error: true });
        }
      });

      $('btn-copy-diag')?.addEventListener('click', async () => {
        try {
          const text = JSON.stringify({ diagnostics: state.diagnostics, settings: state.settings }, null, 2);
          const copied = await SHARED.copyTextToClipboard(text);
          if (copied) {
            showToast(t('toast.diag_copied'));
          } else {
            showToast(t('toast.copy_failed'), { error: true });
          }
        } catch {
          showToast(t('toast.copy_failed'), { error: true });
        }
      });
    }

    return {
      renderDoubleEscMonitorHint,
      renderDiagnostics,
      notifyHostUpdateNotice,
      renderUpdateState,
      runUpdateCheck,
      runApplyUpdate,
      openPermissionTarget,
      focusUpdateSection,
      wireEvents,
    };
  }

  globalScope.AgyCuSettingsDiagnostics = {
    createSettingsDiagnosticsController,
  };
})(typeof window !== 'undefined' ? window : globalThis);
