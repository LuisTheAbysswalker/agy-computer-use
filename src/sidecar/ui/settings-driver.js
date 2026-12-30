// cua-driver Runtime Cockpit controller (`src/sidecar/ui/settings-driver.js`).
// Classic non-module IIFE (zero ES module imports) so it runs identically in Electron plugin://, WKWebView, and Chromium.
(function (globalScope) {
  const DRIVER_CHECK_KEYS = ['permissions', 'screen', 'pointer', 'typing'];
  const CHECK_STATUS_RANK = Object.freeze({ idle: 0, pass: 1, skip: 2, fail: 3 });
  const GRANT_CMD_DEFAULT = 'cua-driver grant existing-profile --browser chrome --ttl 30m';

  function formatVersionLabel(ver) {
    const clean = String(ver || '').trim().replace(/^v/i, '');
    return clean ? `v${clean}` : '--';
  }

  function normalizeAccessibilityScope(raw) {
    if (typeof raw !== 'string') return null;
    const clean = raw.trim().toLowerCase();
    return clean === 'all_apps' || clean === 'per_app' ? clean : null;
  }

  function normalizeDriverGrants(raw, fallbackDaemonRunning = false) {
    const src = raw && typeof raw === 'object' ? raw : null;
    const activeGrants = Array.isArray(src?.activeGrants)
      ? src.activeGrants
      : Array.isArray(src?.active_grants)
        ? src.active_grants
        : [];
    const launchGrants = Array.isArray(src?.launchGrants)
      ? src.launchGrants
      : Array.isArray(src?.launch_grants)
        ? src.launch_grants
        : [];
    const rawMode = src?.permissionMode ?? src?.permission_mode;
    return {
      ok: Boolean(src?.ok),
      daemonRunning: Boolean(src?.daemonRunning ?? src?.daemon_running ?? fallbackDaemonRunning),
      activeGrants,
      launchGrants,
      permissionMode: typeof rawMode === 'string' && rawMode.trim() ? rawMode.trim() : null,
    };
  }

  function normalizeDoctorProbes(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const label = String(item.label || item.name || item.id || '').trim();
      if (!label) continue;
      out.push({
        label,
        status: String(item.status || 'unknown').trim().toLowerCase(),
        message: String(item.message || '').trim(),
        detail: String(item.detail || '').trim(),
      });
    }
    return out;
  }

  function classifyProbeTone(status) {
    const s = String(status || '').toLowerCase();
    if (s === 'pass' || s === 'passed' || s === 'ok') return 'ok';
    if (s === 'fail' || s === 'failed' || s === 'error') return 'fail';
    if (s === 'warn' || s === 'warning' || s === 'skip' || s === 'skipped') return 'warn';
    return 'neutral';
  }

  function formatGrantEntry(entry) {
    if (typeof entry === 'string') return entry.trim();
    if (!entry || typeof entry !== 'object') return '';
    const scope = String(entry.scope || entry.kind || entry.name || 'grant').trim();
    const browsers = Array.isArray(entry.browsers)
      ? entry.browsers.filter(Boolean).join(', ')
      : String(entry.browser || '').trim();
    const ttlSec = Number(entry.ttl_remaining_sec ?? entry.remaining_sec ?? entry.ttlSec);
    const ttlPart =
      Number.isFinite(ttlSec) && ttlSec > 0
        ? `${Math.max(1, Math.ceil(ttlSec / 60))}m`
        : typeof entry.expires_at === 'string' && entry.expires_at.trim()
          ? entry.expires_at.trim()
          : '';
    return [scope, browsers, ttlPart].filter(Boolean).join(' · ');
  }

  function normalizeExtensions(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id || item.name || '').trim();
      if (!id) continue;
      out.push({
        id,
        displayName: String(item.displayName || item.display_name || id).trim(),
        description: String(item.description || '').trim(),
        installed: Boolean(item.installed),
        activeVersion: String(item.activeVersion || item.active_version || item.version || '').trim(),
        healthy: typeof item.healthy === 'boolean' ? item.healthy : null,
        detail: String(item.detail || '').trim(),
      });
    }
    return out;
  }

  function normalizeCheckEntryStatus(entry) {
    if (entry === true) return 'pass';
    if (entry === false) return 'fail';
    if (typeof entry === 'string') {
      const s = entry.toLowerCase();
      if (s === 'pass' || s === 'passed' || s === 'ok' || s === 'true') return 'pass';
      if (s === 'skip' || s === 'skipped' || s === 'n/a') return 'skip';
      if (s === 'fail' || s === 'failed' || s === 'error' || s === 'false') return 'fail';
      return 'idle';
    }
    if (!entry || typeof entry !== 'object') return 'idle';
    if (
      entry.skipped === true ||
      String(entry.status || '').toLowerCase() === 'skipped' ||
      String(entry.status || '').toLowerCase() === 'skip'
    ) {
      return 'skip';
    }
    if (typeof entry.passed === 'boolean') return entry.passed ? 'pass' : 'fail';
    if (typeof entry.ok === 'boolean') return entry.ok ? 'pass' : 'fail';
    if (typeof entry.status === 'string') return normalizeCheckEntryStatus(entry.status);
    return 'idle';
  }

  function mergeCheckStatus(current, next) {
    const curRank = CHECK_STATUS_RANK[current] ?? 0;
    const nextRank = CHECK_STATUS_RANK[next] ?? 0;
    return nextRank > curRank ? next : current;
  }

  function classifySelfTestKey(rawKey) {
    const keyRaw = String(rawKey || '').trim().toLowerCase();
    if (!keyRaw) return '';
    // Classify screen_recording / screen_rec / screen_capture permission checks BEFORE screen_read.
    if (
      keyRaw.includes('perm') ||
      keyRaw.includes('tcc') ||
      keyRaw.includes('access') ||
      /screen[_\s-]*(recording|rec|capture)/.test(keyRaw)
    ) {
      return 'permissions';
    }
    if (
      keyRaw.includes('screen_read') ||
      keyRaw.includes('screen') ||
      keyRaw.includes('capture') ||
      keyRaw.includes('display')
    ) {
      return 'screen';
    }
    if (keyRaw.includes('point') || keyRaw.includes('cursor') || keyRaw.includes('mouse')) {
      return 'pointer';
    }
    if (
      (keyRaw.includes('typ') && keyRaw !== 'type') ||
      keyRaw.includes('text') ||
      (keyRaw.includes('key') && keyRaw !== 'key')
    ) {
      return 'typing';
    }
    return '';
  }

  function normalizeSelfTestResult(data) {
    const checks = { permissions: 'idle', screen: 'idle', pointer: 'idle', typing: 'idle' };
    const sourceChecks =
      data?.checks ??
      data?.result?.checks ??
      data?.result?.steps ??
      data?.probes ??
      data?.result?.probes ??
      data?.parsed?.checks ??
      (data?.result && typeof data.result === 'object' ? data.result : null);
    if (Array.isArray(sourceChecks)) {
      for (const item of sourceChecks) {
        const keyRaw = String(item?.id || item?.key || item?.name || item?.label || item?.check || '').toLowerCase();
        const st = normalizeCheckEntryStatus(item);
        const bucket = classifySelfTestKey(keyRaw);
        if (bucket) {
          checks[bucket] = mergeCheckStatus(checks[bucket], st);
        }
      }
    } else if (sourceChecks && typeof sourceChecks === 'object') {
      for (const [k, v] of Object.entries(sourceChecks)) {
        const bucket = DRIVER_CHECK_KEYS.includes(k) ? k : classifySelfTestKey(k);
        if (bucket) {
          checks[bucket] = mergeCheckStatus(checks[bucket], normalizeCheckEntryStatus(v));
        }
      }
    }

    const vals = Object.values(checks);
    const hasStructured = vals.some((v) => v !== 'idle');
    const explicitPassed =
      typeof data?.passed === 'boolean'
        ? data.passed
        : typeof data?.result?.passed === 'boolean'
          ? data.result.passed
          : typeof data?.healthy === 'boolean'
            ? data.healthy
            : Number.isInteger(data?.exitCode)
              ? data.exitCode === 0
              : null;
    const passed =
      explicitPassed !== null
        ? explicitPassed && !vals.includes('fail')
        : hasStructured && !vals.includes('fail');

    const rawText =
      [data?.stdout, data?.stderr]
        .filter((x) => typeof x === 'string' && x.trim())
        .join('\n')
        .trim() ||
      (typeof data?.output === 'string' && data.output.trim() ? data.output.trim() : '') ||
      JSON.stringify(data?.result || data?.checks || data || {}, null, 2);

    return { passed, checks, rawText };
  }

  function createSettingsDriverController({
    state,
    $,
    t,
    SHARED,
    apiFetch,
    showToast,
    flashSaved,
    syncCollapsibleCard,
    loadDiagnostics,
    renderDiagnostics,
    cursorCtrl,
    renderToolsSection,
    renderPackedGuideBanner,
  } = {}) {
    let driverLoadGen = 0;

    function isDriverAvailable() {
      return Boolean(state.driverStatus && state.driverStatus.available);
    }

    const ownsCursorCtrl = !cursorCtrl;
    const cursor =
      cursorCtrl ||
      globalScope.AgyCuSettingsCursor.createSettingsCursorController({
        state,
        $,
        t,
        SHARED,
        apiFetch,
        showToast,
        flashSaved,
        isDriverAvailable,
      });

    function normalizeDriverStatus(data) {
      if (!data || typeof data !== 'object') {
        return {
          available: false,
          version: '',
          minSupportedVersion: '0.88.0',
          versionSupported: null,
          update: {},
          channel: {},
          permissions: null,
          accessibilityScope: null,
          captureReady: null,
          captureWarmupMs: null,
          daemonRunning: false,
          grants: normalizeDriverGrants(null, false),
          doctorOk: null,
          doctorProbes: [],
          cursor: null,
          themes: [],
          extensions: [],
          capabilities: null,
        };
      }
      const upd = data.update && typeof data.update === 'object' ? data.update : {};
      const ch = data.channel && typeof data.channel === 'object' ? data.channel : {};
      const version = String(
        data.version || upd.current_version || upd.currentVersion || ch.current_version || ch.currentVersion || '',
      ).trim();
      const minSupportedVersion = String(data.minSupportedVersion || '0.88.0').trim() || '0.88.0';
      const versionSupported = typeof data.versionSupported === 'boolean' ? data.versionSupported : null;
      const available =
        data.available === false
          ? false
          : Boolean(data.available || version || data.config || data.channel || data.update);
      const currentChannel =
        String(
          ch.current_channel || ch.currentChannel || ch.channel || upd.current_channel || upd.currentChannel || 'stable',
        ).trim() || 'stable';
      const selectedChannel =
        String(
          ch.selected_channel ||
            ch.selectedChannel ||
            ch.channel ||
            upd.selected_channel ||
            upd.selectedChannel ||
            currentChannel,
        ).trim() || currentChannel;
      const latestVersion = String(upd.latest_version || upd.latestVersion || version || '').trim();
      const hasUpdate = Boolean(upd.update_available ?? upd.hasUpdate ?? upd.updateAvailable);
      const permsRaw = data.permissions && typeof data.permissions === 'object' ? data.permissions : null;
      const tccRaw = data.tcc && typeof data.tcc === 'object' ? data.tcc : null;
      const permSrc = permsRaw?.source && typeof permsRaw.source === 'object' ? permsRaw.source : {};
      const accessibilityScope = normalizeAccessibilityScope(
        data.accessibilityScope ??
          tccRaw?.accessibilityScope ??
          tccRaw?.accessibility_scope ??
          permsRaw?.accessibility_scope ??
          permsRaw?.accessibilityScope ??
          null,
      );
      const permissions =
        permsRaw || tccRaw
          ? {
              accessibility: typeof permsRaw?.accessibility === 'boolean' ? permsRaw.accessibility : null,
              screenRecording:
                typeof permsRaw?.screenRecording === 'boolean'
                  ? permsRaw.screenRecording
                  : typeof permsRaw?.screen_recording === 'boolean'
                    ? permsRaw.screen_recording
                    : null,
              daemonRunning:
                typeof tccRaw?.daemonRunning === 'boolean'
                  ? tccRaw.daemonRunning
                  : typeof permsRaw?.daemonRunning === 'boolean'
                    ? permsRaw.daemonRunning
                    : typeof permsRaw?.daemon_running === 'boolean'
                      ? permsRaw.daemon_running
                      : typeof data.daemonRunning === 'boolean'
                        ? data.daemonRunning
                        : null,
              inputMonitoring:
                typeof tccRaw?.inputMonitoring === 'boolean'
                  ? tccRaw.inputMonitoring
                  : typeof permsRaw?.inputMonitoring === 'boolean'
                    ? permsRaw.inputMonitoring
                    : typeof permsRaw?.input_monitoring === 'boolean'
                      ? permsRaw.input_monitoring
                      : null,
              secureEventInputEnabled:
                typeof tccRaw?.secureEventInputEnabled === 'boolean'
                  ? tccRaw.secureEventInputEnabled
                  : typeof permsRaw?.secureEventInputEnabled === 'boolean'
                    ? permsRaw.secureEventInputEnabled
                    : typeof permsRaw?.secure_event_input_enabled === 'boolean'
                      ? permsRaw.secure_event_input_enabled
                      : null,
              bundleId: String(
                tccRaw?.bundleId ||
                  tccRaw?.bundle_id ||
                  permSrc.bundle_id ||
                  permSrc.bundleId ||
                  permsRaw?.bundleId ||
                  permsRaw?.bundle_id ||
                  '',
              ).trim(),
              responsibleBundleId: String(
                tccRaw?.responsibleBundleId ||
                  tccRaw?.responsible_bundle_id ||
                  permSrc.responsible_bundle_id ||
                  permSrc.responsibleBundleId ||
                  permsRaw?.responsibleBundleId ||
                  permsRaw?.responsible_bundle_id ||
                  '',
              ).trim(),
              accessibilityScope,
            }
          : null;

      const rawCap = data.capabilities && typeof data.capabilities === 'object' ? data.capabilities : null;
      const capabilities = rawCap
        ? {
            packedMcp: Boolean(rawCap.packedMcp ?? rawCap.packed_mcp),
            legacyMcpFlag: Boolean(rawCap.legacyMcpFlag ?? rawCap.legacy_mcp_flag),
          }
        : null;

      const captureReady = typeof data.captureReady === 'boolean' ? data.captureReady : null;
      const rawWarmup = data.captureWarmupMs;
      const parsedWarmup =
        rawWarmup !== null && rawWarmup !== undefined && rawWarmup !== '' ? Number(rawWarmup) : Number.NaN;
      const captureWarmupMs =
        Number.isFinite(parsedWarmup) && parsedWarmup >= 0 ? Math.round(parsedWarmup) : null;
      const daemonRunning = Boolean(data.daemonRunning || permissions?.daemonRunning);
      const grants = normalizeDriverGrants(data.grants, daemonRunning);
      const doctorProbes = normalizeDoctorProbes(data.doctorProbes ?? data.doctor?.probes);
      const doctorOk =
        typeof data.doctorOk === 'boolean'
          ? data.doctorOk
          : typeof data.doctor?.ok === 'boolean'
            ? data.doctor.ok
            : null;

      return {
        available,
        version,
        minSupportedVersion,
        versionSupported,
        update: {
          hasUpdate,
          currentVersion: String(upd.current_version || upd.currentVersion || version || '').trim(),
          latestVersion,
          error: upd.error ? String(upd.error) : '',
        },
        channel: {
          current: currentChannel === 'nightly' ? 'nightly' : 'stable',
          selected: selectedChannel === 'nightly' ? 'nightly' : 'stable',
        },
        permissions,
        accessibilityScope,
        captureReady,
        captureWarmupMs,
        daemonRunning,
        grants,
        doctorOk,
        doctorProbes,
        cursor: available ? cursor.normalizeCursorConfig(data) : null,
        themes: cursor.normalizeThemes(data.themes),
        extensions: normalizeExtensions(data.extensions),
        capabilities,
      };
    }

    function disarmDriverUpdate() {
      clearTimeout(state.driverUpdateArmTimer);
      state.driverUpdateArmTimer = null;
      state.driverUpdateArmed = false;
    }

    function renderDriverCockpit() {
      const card = $('card-driver-cockpit');
      if (!card) return;

      const st = state.driverStatus;
      const loading = state.driverLoading;
      const available = isDriverAvailable();
      const versionEl = $('driver-cockpit-version');
      const pillEl = $('driver-update-pill');
      const packedCapPill = $('driver-packed-cap-pill');
      const minVerBanner = $('driver-min-ver-banner');
      const extPillEl = $('driver-ext-status-pill');
      const extDescEl = $('driver-ext-desc');
      const extListEl = $('driver-ext-list');
      const loadBanner = $('driver-cockpit-loading');
      const offBanner = $('driver-cockpit-offline');
      const detailEl = $('driver-version-detail');
      const checkBtn = $('btn-driver-check-update');
      const applyBtn = $('btn-driver-apply-update');
      const refreshBtn = $('btn-driver-refresh');
      const channelDesc = $('driver-channel-desc');
      const testBtn = $('btn-driver-selftest');
      const diagBtn = $('btn-driver-diagnose');
      const doctorFixBtn = $('btn-driver-doctor-fix');
      const diagCopyBtn = $('btn-driver-diagnose-copy');

      if (refreshBtn) {
        refreshBtn.disabled = loading;
        refreshBtn.classList.toggle('is-spinning', Boolean(loading));
      }
      loadBanner?.classList.toggle('hidden', !loading);
      offBanner?.classList.toggle('hidden', loading || available);
      card.classList.toggle('is-offline', !loading && !available);

      if (versionEl) {
        versionEl.textContent = available ? formatVersionLabel(st.version) : '--';
      }

      const unsupportedVersion = Boolean(available && !loading && st?.versionSupported === false);
      if (minVerBanner) {
        minVerBanner.classList.toggle('hidden', !unsupportedVersion);
        if (unsupportedVersion) {
          const cleanVer = String(st.version || '--').replace(/^v/i, '');
          const cleanMin = String(st.minSupportedVersion || '0.88.0').replace(/^v/i, '');
          minVerBanner.textContent = t('settings.driver.min_ver_warn', {
            ver: cleanVer,
            cur: cleanVer,
            current: cleanVer,
            version: cleanVer,
            min: cleanMin,
            minVersion: cleanMin,
            required: cleanMin,
          });
        }
      }

      if (packedCapPill) {
        const showModernCap = Boolean(
          available &&
            !loading &&
            !unsupportedVersion &&
            (st?.versionSupported === true || st?.capabilities?.packedMcp === true),
        );
        packedCapPill.classList.toggle('hidden', !showModernCap);
        if (showModernCap) {
          packedCapPill.textContent = t('settings.driver.cap_modern');
        }
      }

      if (pillEl) {
        if (loading) {
          pillEl.textContent = t('settings.driver.status_loading');
          pillEl.className = 'status-pill';
        } else if (!available) {
          pillEl.textContent = t('settings.driver.status_offline');
          pillEl.className = 'status-pill warn';
        } else if (st.update?.error) {
          pillEl.textContent = t('settings.driver.status_error');
          pillEl.className = 'status-pill warn';
        } else if (st.update?.hasUpdate) {
          pillEl.textContent = t('settings.driver.status_update_avail', {
            ver: String(st.update.latestVersion || '').replace(/^v/i, ''),
          });
          pillEl.className = 'status-pill ok';
        } else {
          pillEl.textContent = t('settings.driver.status_latest');
          pillEl.className = 'status-pill ok';
        }
      }

      const activeChannel = st?.channel?.selected || 'stable';
      const runningChannel = st?.channel?.current || activeChannel;
      const channelDiffers = available && activeChannel !== runningChannel;
      const showApply = available && (Boolean(st?.update?.hasUpdate) || channelDiffers);

      if (!state.driverUserToggled && !loading) {
        state.driverCollapsed = available && !showApply && !st?.update?.error && !unsupportedVersion;
      }
      syncCollapsibleCard('card-driver-cockpit', 'btn-driver-toggle', 'btn-driver-toggle-label', state.driverCollapsed);

      if (detailEl) {
        if (loading) {
          detailEl.textContent = t('settings.driver.loading');
        } else if (!available) {
          detailEl.textContent = state.driverError
            ? t('settings.driver.load_fail', { err: state.driverError })
            : t('settings.driver.offline_desc');
        } else if (st.update?.error) {
          detailEl.textContent = t('settings.driver.version_detail_err', { err: st.update.error });
        } else if (st.update?.hasUpdate) {
          detailEl.textContent = t('settings.driver.version_detail_update', {
            latest: String(st.update.latestVersion || '').replace(/^v/i, ''),
            cur: String(st.update.currentVersion || st.version || '').replace(/^v/i, ''),
            channel: activeChannel,
          });
        } else {
          detailEl.textContent = t('settings.driver.version_detail_latest', { channel: activeChannel });
        }
      }

      if (checkBtn) {
        checkBtn.disabled = !available || loading || state.driverUpdateBusy;
        checkBtn.textContent = loading ? t('settings.driver.checking') : t('settings.driver.check_update');
      }

      if (applyBtn) {
        applyBtn.classList.toggle('hidden', !showApply);
        applyBtn.disabled = !showApply || state.driverUpdateBusy || loading;
        applyBtn.classList.toggle('armed', state.driverUpdateArmed && !state.driverUpdateBusy);
        applyBtn.textContent = state.driverUpdateBusy
          ? t('settings.driver.applying')
          : state.driverUpdateArmed
            ? t('settings.driver.apply_confirm')
            : t('settings.driver.apply_update');
      }

      if (channelDesc) {
        channelDesc.textContent = channelDiffers
          ? t('settings.driver.channel_pending', { selected: activeChannel, current: runningChannel })
          : t('settings.driver.channel_desc');
      }

      document.querySelectorAll('#driver-channel-segmented .compact-seg-btn').forEach((btn) => {
        const chVal = btn.dataset.channel;
        btn.classList.toggle('active', available && chVal === activeChannel);
        btn.disabled = !available || loading || state.driverChannelBusy || state.driverUpdateBusy;
      });

      // Browser Live Grants row (0.88+)
      const grantsPillEl = $('driver-grants-pill');
      const grantsSummaryEl = $('driver-grants-summary');
      const grantsCopyBtn = $('btn-driver-grants-copy');
      const grantsRevokeBtn = $('btn-driver-grants-revoke');
      if (grantsPillEl || grantsSummaryEl || grantsCopyBtn || grantsRevokeBtn) {
        const grants = st?.grants || normalizeDriverGrants(null, false);
        const activeList = Array.isArray(grants.activeGrants) ? grants.activeGrants : [];
        const launchList = Array.isArray(grants.launchGrants) ? grants.launchGrants : [];
        const totalGrants = activeList.length + launchList.length;
        if (grantsPillEl) {
          if (loading) {
            grantsPillEl.textContent = t('settings.driver.status_loading');
            grantsPillEl.className = 'status-pill';
          } else if (!available) {
            grantsPillEl.textContent = t('settings.driver.status_offline');
            grantsPillEl.className = 'status-pill warn';
          } else if (totalGrants > 0) {
            grantsPillEl.textContent = t('settings.driver.grants_active', {
              count: totalGrants,
              n: totalGrants,
              active: activeList.length,
              launch: launchList.length,
            });
            grantsPillEl.className = 'status-pill ok';
          } else {
            grantsPillEl.textContent = t('settings.driver.grants_none');
            grantsPillEl.className = 'status-pill';
          }
        }
        if (grantsSummaryEl) {
          if (available && !loading && totalGrants > 0) {
            const parts = [...activeList, ...launchList].map(formatGrantEntry).filter(Boolean);
            grantsSummaryEl.textContent = parts.length > 0 ? parts.join(' / ') : t('settings.driver.grants_desc');
          } else {
            grantsSummaryEl.textContent = t('settings.driver.grants_desc');
          }
        }
        if (grantsCopyBtn) {
          grantsCopyBtn.disabled = loading;
        }
        if (grantsRevokeBtn) {
          grantsRevokeBtn.disabled = !available || loading || Boolean(state.driverGrantsBusy) || totalGrants === 0;
        }
      }

      // Optional Extensions (read-only cua-perception status)
      if (extPillEl || extDescEl || extListEl) {
        const extensions = Array.isArray(st?.extensions) ? st.extensions : [];
        if (extListEl) {
          extListEl.innerHTML = '';
          extListEl.classList.add('hidden');
        }
        if (loading) {
          if (extPillEl) {
            extPillEl.textContent = t('settings.driver.status_loading');
            extPillEl.className = 'status-pill';
          }
          if (extDescEl) extDescEl.textContent = t('settings.driver.ext_desc_default');
        } else if (!available) {
          if (extPillEl) {
            extPillEl.textContent = t('settings.driver.status_offline');
            extPillEl.className = 'status-pill warn';
          }
          if (extDescEl) extDescEl.textContent = t('settings.driver.ext_desc_default');
        } else if (extensions.length === 0) {
          const supportsExtensions = st?.capabilities?.packedMcp === true;
          if (extPillEl) {
            extPillEl.textContent = supportsExtensions
              ? t('settings.driver.ext_not_installed')
              : t('settings.driver.ext_unsupported');
            extPillEl.className = 'status-pill';
          }
          if (extDescEl) {
            extDescEl.textContent = supportsExtensions
              ? t('settings.driver.ext_desc_default')
              : t('settings.driver.ext_desc_unsupported');
          }
        } else {
          const primary = extensions.find((e) => e.id === 'cua-perception') || extensions[0];
          if (primary.installed) {
            if (primary.healthy === false) {
              if (extPillEl) {
                extPillEl.textContent = t('settings.driver.ext_installed_warn');
                extPillEl.className = 'status-pill warn';
              }
            } else {
              if (extPillEl) {
                extPillEl.textContent = primary.activeVersion
                  ? t('settings.driver.ext_installed_ver', { ver: formatVersionLabel(primary.activeVersion) })
                  : t('settings.driver.ext_installed');
                extPillEl.className = 'status-pill ok';
              }
            }
            if (extDescEl) {
              const baseDesc =
                primary.healthy === false
                  ? t('settings.driver.ext_desc_unhealthy')
                  : t('settings.driver.ext_desc_installed');
              extDescEl.textContent = primary.detail ? `${baseDesc} (${primary.detail})` : baseDesc;
            }
          } else {
            if (extPillEl) {
              extPillEl.textContent = t('settings.driver.ext_not_installed');
              extPillEl.className = 'status-pill';
            }
            if (extDescEl) {
              extDescEl.textContent = t('settings.driver.ext_desc_default');
            }
          }
          if (extListEl && extensions.length > 1) {
            extListEl.classList.remove('hidden');
            for (const ext of extensions) {
              const chip = document.createElement('span');
              chip.className = `driver-ext-chip${
                ext.installed ? (ext.healthy === false ? ' is-warn' : ' is-installed') : ''
              }`;
              const statusTxt = ext.installed
                ? ext.activeVersion
                  ? formatVersionLabel(ext.activeVersion)
                  : t('settings.driver.ext_installed')
                : t('settings.driver.ext_not_installed');
              chip.textContent = `${ext.displayName || ext.id} · ${statusTxt}`;
              extListEl.append(chip);
            }
          }
        }
      }

      if (testBtn) {
        testBtn.disabled = !available || loading || state.driverTestBusy;
        testBtn.textContent = state.driverTestBusy
          ? t('settings.driver.selftest_busy')
          : t('settings.driver.selftest_run');
      }

      const testChecks = state.driverTestResult?.checks || {};
      for (const key of DRIVER_CHECK_KEYS) {
        const pill = $(`driver-check-${key}`);
        if (!pill) continue;
        const status = testChecks[key] || 'idle';
        pill.classList.remove('pass', 'fail', 'skip');
        if (status === 'pass' || status === 'fail' || status === 'skip') {
          pill.classList.add(status);
        }
        const stateSpan = pill.querySelector('.check-state');
        if (stateSpan) {
          stateSpan.textContent = t(`settings.driver.check_status_${status}`);
        }
      }

      const testDetails = $('driver-selftest-details');
      const testRawEl = $('driver-selftest-raw');
      if (testDetails && testRawEl) {
        const hasRaw = Boolean(state.driverTestResult?.rawText);
        testDetails.classList.toggle('hidden', !hasRaw);
        if (hasRaw) {
          testRawEl.textContent = state.driverTestResult.rawText;
          testRawEl.classList.toggle('warn', state.driverTestResult.passed === false);
        }
      }

      // Permissions attribution block
      const p = st?.permissions || null;
      if ($('driver-tcc-bundle')) {
        $('driver-tcc-bundle').textContent = p?.bundleId || '--';
      }
      if ($('driver-tcc-responsible')) {
        $('driver-tcc-responsible').textContent = p?.responsibleBundleId || '--';
      }
      if ($('driver-tcc-daemon')) {
        $('driver-tcc-daemon').textContent =
          p && typeof p.daemonRunning === 'boolean'
            ? p.daemonRunning
              ? t('settings.driver.tcc_daemon_up')
              : t('settings.driver.tcc_daemon_down')
            : '--';
      }
      if ($('driver-tcc-status')) {
        if (p && (typeof p.accessibility === 'boolean' || typeof p.screenRecording === 'boolean')) {
          $('driver-tcc-status').textContent =
            p.accessibility && p.screenRecording
              ? t('settings.driver.tcc_ok')
              : t('settings.driver.tcc_partial', {
                  acc: p.accessibility ? '✓' : '✕',
                  scr: p.screenRecording ? '✓' : '✕',
                });
        } else {
          $('driver-tcc-status').textContent = '--';
        }
      }
      const inputMonEl = $('driver-tcc-input-monitoring');
      if (inputMonEl) {
        if (p && typeof p.inputMonitoring === 'boolean') {
          inputMonEl.textContent = p.inputMonitoring
            ? t('settings.driver.tcc_input_mon_granted')
            : t('settings.driver.tcc_input_mon_optional');
        } else {
          inputMonEl.textContent = '--';
        }
      }
      const secureInputEl = $('driver-tcc-secure-input');
      if (secureInputEl) {
        if (p && typeof p.secureEventInputEnabled === 'boolean') {
          secureInputEl.textContent = p.secureEventInputEnabled
            ? t('settings.driver.tcc_secure_input_active')
            : t('settings.driver.tcc_secure_input_inactive');
          secureInputEl.classList.toggle('is-warn', p.secureEventInputEnabled === true);
        } else {
          secureInputEl.textContent = '--';
          secureInputEl.classList.remove('is-warn');
        }
      }

      if (diagBtn) {
        diagBtn.disabled = !available || loading || state.driverDiagnoseBusy;
        diagBtn.textContent = state.driverDiagnoseBusy
          ? t('settings.driver.diagnose_busy')
          : t('settings.driver.diagnose_run');
      }

      if (doctorFixBtn) {
        const platform =
          state.diagnostics?.platform ||
          (typeof globalScope !== 'undefined' ? globalScope.__AGY_CU_BOOT__?.platform : '') ||
          '';
        const isNonDarwin = Boolean(platform && platform !== 'darwin');
        doctorFixBtn.classList.toggle('hidden', isNonDarwin);
        doctorFixBtn.disabled = isNonDarwin || !available || loading || Boolean(state.driverDoctorFixBusy);
      }

      // Structured doctorProbes[] chips (0.88+)
      const probesWrap = $('driver-probes-wrap');
      const probesSummaryEl = $('driver-probes-summary');
      const probesListEl = $('driver-probes-list');
      if (probesWrap || probesListEl) {
        const probes = available && !loading && Array.isArray(st?.doctorProbes) ? st.doctorProbes : [];
        if (probesWrap) probesWrap.classList.toggle('hidden', probes.length === 0);
        if (probesListEl) probesListEl.innerHTML = '';
        if (probes.length > 0) {
          let okCount = 0;
          let warnCount = 0;
          let failCount = 0;
          for (const probe of probes) {
            const tone = classifyProbeTone(probe.status);
            if (tone === 'ok') okCount += 1;
            else if (tone === 'fail') failCount += 1;
            else if (tone === 'warn') warnCount += 1;
            if (probesListEl) {
              const chip = document.createElement('span');
              chip.className = `driver-probe-chip is-${tone}`;
              const tip = [probe.message, probe.detail].filter(Boolean).join(' — ');
              if (tip) chip.title = tip;
              const dot = document.createElement('span');
              dot.className = 'probe-dot';
              const lbl = document.createElement('span');
              lbl.className = 'probe-label';
              lbl.textContent = probe.label;
              chip.append(dot, lbl);
              probesListEl.append(chip);
            }
          }
          if (probesSummaryEl) {
            probesSummaryEl.textContent = t('settings.driver.probes_summary', {
              ok: okCount,
              passed: okCount,
              pass: okCount,
              total: probes.length,
              count: probes.length,
              fail: failCount,
              warn: warnCount,
            });
          }
        }
      }

      const hasDiagText = Boolean(state.driverDiagnoseText);
      if (diagCopyBtn) {
        diagCopyBtn.classList.toggle('hidden', !hasDiagText);
        diagCopyBtn.disabled = !hasDiagText;
      }
      const diagDetails = $('driver-diagnose-details');
      const diagOut = $('driver-diagnose-output');
      if (diagDetails && diagOut) {
        diagDetails.classList.toggle('hidden', !hasDiagText);
        if (hasDiagText) {
          diagOut.textContent = state.driverDiagnoseText;
        }
      }
      renderPackedGuideBanner?.();
    }

    async function loadDriverStatus({ force = false, silent = true } = {}) {
      const gen = ++driverLoadGen;
      state.driverLoading = true;
      state.driverError = '';
      renderDriverCockpit();
      cursor.renderCursorWorkshop();
      try {
        const url = force ? '/api/driver/status?force=1' : '/api/driver/status';
        const res = await apiFetch(url);
        const data = await res.json().catch(() => ({}));
        if (gen !== driverLoadGen) return;
        if (!res.ok || data?.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        const normalized = normalizeDriverStatus(data);
        state.driverStatus = normalized;
        if (normalized.cursor) {
          state.cursorConfig = normalized.cursor;
        }
        state.cursorThemes = normalized.themes || [];
        if (!silent) {
          if (!normalized.available) {
            showToast(t('settings.driver.offline_title'), { error: true });
          } else if (normalized.update?.error) {
            showToast(t('settings.driver.version_detail_err', { err: normalized.update.error }), { error: true });
          } else if (normalized.update?.hasUpdate) {
            showToast(
              t('settings.driver.status_update_avail', {
                ver: String(normalized.update.latestVersion || '').replace(/^v/i, ''),
              }),
            );
          } else {
            showToast(t('settings.driver.status_latest'));
          }
        }
      } catch (err) {
        if (gen !== driverLoadGen) return;
        state.driverError = err.message || 'unavailable';
        state.driverStatus = normalizeDriverStatus({ available: false });
        state.cursorThemes = [];
        if (!silent) {
          showToast(t('settings.driver.load_fail', { err: state.driverError }), { error: true });
        }
      } finally {
        if (gen === driverLoadGen) {
          state.driverLoading = false;
          renderDriverCockpit();
          cursor.renderCursorWorkshop();
          if (state.settings) renderToolsSection?.();
          if (state.diagnostics) renderDiagnostics?.();
        }
      }
    }

    async function switchDriverChannel(nextChannel) {
      if (!isDriverAvailable() || state.driverChannelBusy || state.driverUpdateBusy) return;
      if (nextChannel !== 'stable' && nextChannel !== 'nightly') return;
      if (state.driverStatus?.channel?.selected === nextChannel) return;

      state.driverChannelBusy = true;
      renderDriverCockpit();
      try {
        const res = await apiFetch('/api/driver/channel', {
          method: 'POST',
          body: JSON.stringify({ channel: nextChannel }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        const chObj = data.channel && typeof data.channel === 'object' ? data.channel : {};
        const selected = String(
          chObj.selected_channel ||
            chObj.selectedChannel ||
            (typeof data.channel === 'string' ? data.channel : nextChannel),
        );
        const current = String(
          chObj.current_channel || chObj.currentChannel || state.driverStatus.channel.current || 'stable',
        );
        state.driverStatus.channel = {
          current: current === 'nightly' ? 'nightly' : 'stable',
          selected: selected === 'nightly' ? 'nightly' : 'stable',
        };
        disarmDriverUpdate();
        flashSaved();
        showToast(t('settings.driver.channel_switched', { channel: state.driverStatus.channel.selected }));
      } catch (err) {
        showToast(t('settings.driver.channel_fail', { err: err.message || 'failed' }), { error: true });
      } finally {
        state.driverChannelBusy = false;
        renderDriverCockpit();
      }
    }

    async function triggerDriverApplyUpdate() {
      if (!isDriverAvailable() || state.driverUpdateBusy) return;
      if (!state.driverUpdateArmed) {
        state.driverUpdateArmed = true;
        renderDriverCockpit();
        clearTimeout(state.driverUpdateArmTimer);
        state.driverUpdateArmTimer = setTimeout(() => {
          state.driverUpdateArmed = false;
          state.driverUpdateArmTimer = null;
          renderDriverCockpit();
        }, 4500);
        return;
      }

      disarmDriverUpdate();
      state.driverUpdateBusy = true;
      renderDriverCockpit();
      try {
        const res = await apiFetch('/api/driver/update', {
          method: 'POST',
          body: JSON.stringify({ apply: true }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        const newVer =
          data.newVersion ||
          data.version ||
          data.latestVersion ||
          data.result?.new_version ||
          data.result?.latest_version ||
          data.result?.version ||
          data.result?.current_version ||
          state.driverStatus?.update?.latestVersion ||
          '';
        if (data.alreadyLatest || data.updated === false || data.result?.updated === false) {
          showToast(t('settings.driver.update_latest'));
        } else {
          showToast(t('settings.driver.update_ok', { ver: formatVersionLabel(newVer) }));
        }
        await loadDriverStatus({ force: true, silent: true });
        void loadDiagnostics?.({ force: true });
      } catch (err) {
        showToast(t('settings.driver.update_fail', { err: err.message || 'failed' }), { error: true });
      } finally {
        state.driverUpdateBusy = false;
        renderDriverCockpit();
      }
    }

    async function runDriverSelfTest() {
      if (!isDriverAvailable() || state.driverTestBusy) return;
      state.driverTestBusy = true;
      renderDriverCockpit();
      try {
        const res = await apiFetch('/api/driver/test', {
          method: 'POST',
          body: '{}',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        state.driverTestResult = normalizeSelfTestResult(data);
        if (state.driverTestResult.passed) {
          showToast(t('settings.driver.selftest_pass'));
        } else {
          showToast(t('settings.driver.selftest_fail'), { error: true });
        }
      } catch (err) {
        state.driverTestResult = {
          passed: false,
          checks: { permissions: 'fail', screen: 'fail', pointer: 'fail', typing: 'fail' },
          rawText: t('settings.driver.selftest_err', { err: err.message || 'failed' }),
        };
        showToast(t('settings.driver.selftest_err', { err: err.message || 'failed' }), { error: true });
      } finally {
        state.driverTestBusy = false;
        renderDriverCockpit();
      }
    }

    async function runDriverDiagnose() {
      if (!isDriverAvailable() || state.driverDiagnoseBusy) return;
      state.driverDiagnoseBusy = true;
      renderDriverCockpit();
      try {
        const res = await apiFetch('/api/driver/diagnose', {
          method: 'POST',
          body: '{}',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        const text =
          (typeof data.report === 'string' && data.report.trim()) ||
          (typeof data.output === 'string' && data.output.trim()) ||
          (typeof data.text === 'string' && data.text.trim()) ||
          [data.stdout, data.stderr].filter((s) => typeof s === 'string' && s.trim()).join('\n').trim() ||
          'OK';
        if (state.driverStatus && Array.isArray(data.probes)) {
          state.driverStatus.doctorProbes = normalizeDoctorProbes(data.probes);
          if (typeof data.doctorOk === 'boolean') state.driverStatus.doctorOk = data.doctorOk;
        }
        state.driverDiagnoseText = text;
        renderDriverCockpit();
        const detailsEl = $('driver-diagnose-details');
        if (detailsEl) detailsEl.open = true;
      } catch (err) {
        showToast(t('settings.driver.diagnose_fail', { err: err.message || 'failed' }), { error: true });
      } finally {
        state.driverDiagnoseBusy = false;
        renderDriverCockpit();
      }
    }

    async function revokeBrowserGrants() {
      if (!isDriverAvailable() || state.driverGrantsBusy) return;
      state.driverGrantsBusy = true;
      renderDriverCockpit();
      try {
        const res = await apiFetch('/api/driver/grants/revoke', {
          method: 'POST',
          body: JSON.stringify({ scope: 'existing-profile' }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        if (state.driverStatus) {
          const nextGrants = data.grants && typeof data.grants === 'object' ? data.grants : data;
          state.driverStatus.grants = normalizeDriverGrants(nextGrants, state.driverStatus.daemonRunning);
        }
        flashSaved();
        showToast(t('settings.driver.grants_revoked'));
      } catch (err) {
        showToast(t('settings.driver.grants_revoke_fail', { err: err.message || 'failed' }), { error: true });
      } finally {
        state.driverGrantsBusy = false;
        renderDriverCockpit();
      }
    }

    async function runDriverDoctorFix() {
      if (!isDriverAvailable() || state.driverDoctorFixBusy) return;
      state.driverDoctorFixBusy = true;
      renderDriverCockpit();
      try {
        const res = await apiFetch('/api/driver/doctor-fix', {
          method: 'POST',
          body: '{}',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        const nextProbes = Array.isArray(data.probes)
          ? data.probes
          : Array.isArray(data.doctor?.probes)
            ? data.doctor.probes
            : Array.isArray(data.result?.probes)
              ? data.result.probes
              : null;
        if (state.driverStatus && nextProbes) {
          state.driverStatus.doctorProbes = normalizeDoctorProbes(nextProbes);
          if (typeof data.doctorOk === 'boolean') state.driverStatus.doctorOk = data.doctorOk;
          else if (typeof data.doctor?.ok === 'boolean') state.driverStatus.doctorOk = data.doctor.ok;
        }
        const outEl = $('doctor-output');
        const text = [data.stdout, data.stderr].filter((s) => typeof s === 'string' && s.trim()).join('\n').trim();
        if (outEl && text) {
          outEl.textContent = text;
          outEl.classList.toggle('warn', data.passed === false || data.doctorOk === false);
          outEl.classList.remove('hidden');
        }
        showToast(t('settings.driver.doctor_fix_ok'));
        void loadDriverStatus({ force: true, silent: true });
        void loadDiagnostics?.({ force: true });
      } catch (err) {
        showToast(t('settings.driver.doctor_fix_fail', { err: err.message || 'failed' }), { error: true });
      } finally {
        state.driverDoctorFixBusy = false;
        renderDriverCockpit();
      }
    }

    function wireEvents() {
      // Section III #11: cua-driver Runtime Cockpit events
      $('btn-driver-refresh')?.addEventListener('click', () => {
        void loadDriverStatus({ force: true, silent: false });
      });
      $('btn-driver-check-update')?.addEventListener('click', () => {
        void loadDriverStatus({ force: true, silent: false });
      });
      $('btn-driver-apply-update')?.addEventListener('click', () => {
        void triggerDriverApplyUpdate();
      });
      document.querySelectorAll('#driver-channel-segmented [data-channel]').forEach((btn) => {
        btn.addEventListener('click', () => {
          void switchDriverChannel(btn.dataset.channel);
        });
      });
      $('btn-driver-selftest')?.addEventListener('click', () => {
        void runDriverSelfTest();
      });
      $('btn-driver-diagnose')?.addEventListener('click', () => {
        void runDriverDiagnose();
      });
      $('btn-driver-doctor-fix')?.addEventListener('click', () => {
        void runDriverDoctorFix();
      });
      $('btn-driver-grants-copy')?.addEventListener('click', async () => {
        const copied = await SHARED.copyTextToClipboard(GRANT_CMD_DEFAULT);
        if (copied) {
          showToast(t('settings.driver.grants_copied'));
        } else {
          showToast(t('toast.copy_failed'), { error: true });
        }
      });
      $('btn-driver-grants-revoke')?.addEventListener('click', () => {
        void revokeBrowserGrants();
      });
      $('btn-driver-diagnose-copy')?.addEventListener('click', async () => {
        if (!state.driverDiagnoseText) return;
        const copied = await SHARED.copyTextToClipboard(state.driverDiagnoseText);
        if (copied) {
          showToast(t('settings.driver.diagnose_copied'));
        } else {
          showToast(t('toast.copy_failed'), { error: true });
        }
      });

      document.querySelectorAll('[data-copy-tcc]').forEach((cell) => {
        cell.addEventListener('click', async () => {
          const which = cell.dataset.copyTcc;
          const valEl = which === 'bundle' ? $('driver-tcc-bundle') : $('driver-tcc-responsible');
          const val = String(valEl?.textContent || '').trim();
          if (!val || val === '--') return;
          const label = which === 'bundle' ? t('settings.driver.tcc_bundle') : t('settings.driver.tcc_responsible');
          const copied = await SHARED.copyTextToClipboard(val);
          if (copied) {
            showToast(t('settings.driver.tcc_copied', { label, value: val }));
          } else {
            showToast(t('toast.copy_failed'), { error: true });
          }
        });
      });

      if (ownsCursorCtrl) {
        cursor.wireEvents();
      }

      // On-demand `cua-driver doctor` health check
      $('btn-run-doctor')?.addEventListener('click', async () => {
        const btn = $('btn-run-doctor');
        const outEl = $('doctor-output');
        if (!btn || btn.disabled) return;
        btn.disabled = true;
        btn.textContent = t('ops.doctor.busy');
        try {
          const res = await apiFetch('/api/diagnostics/doctor', { method: 'POST', body: '{}' });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
          const text = [data.stdout, data.stderr].filter(Boolean).join('\n').trim() || 'OK';
          const healthy = data.healthy !== false && (!Number.isInteger(data.exitCode) || data.exitCode === 0);
          if (outEl) {
            outEl.textContent = text;
            outEl.classList.toggle('warn', !healthy);
            outEl.classList.remove('hidden');
          }
          if (!healthy) {
            showToast(t('ops.doctor.warn_exit', { code: data.exitCode ?? 1 }), { error: true });
          }
        } catch (err) {
          if (outEl) {
            outEl.textContent = t('ops.doctor.failed', { err: err.message || 'failed' });
            outEl.classList.add('warn');
            outEl.classList.remove('hidden');
          }
          showToast(t('ops.doctor.failed', { err: err.message || 'failed' }), { error: true });
        } finally {
          btn.disabled = false;
          btn.textContent = t('settings.driver.doctor_btn');
        }
      });
    }

    return {
      formatVersionLabel,
      cloneCursorConfig: cursor.cloneCursorConfig,
      normalizeCursorConfig: cursor.normalizeCursorConfig,
      normalizeThemes: cursor.normalizeThemes,
      normalizeExtensions,
      normalizeDriverStatus,
      isDriverAvailable,
      normalizeCheckEntryStatus,
      mergeCheckStatus,
      classifySelfTestKey,
      normalizeSelfTestResult,
      disarmDriverUpdate,
      renderDriverCockpit,
      renderCursorWorkshop: cursor.renderCursorWorkshop,
      loadDriverStatus,
      switchDriverChannel,
      triggerDriverApplyUpdate,
      runDriverSelfTest,
      runDriverDiagnose,
      runDriverDoctorFix,
      revokeBrowserGrants,
      mutateCursorConfig: cursor.mutateCursorConfig,
      wireEvents,
    };
  }

  globalScope.AgyCuSettingsDriver = {
    createSettingsDriverController,
  };
})(typeof window !== 'undefined' ? window : globalThis);
