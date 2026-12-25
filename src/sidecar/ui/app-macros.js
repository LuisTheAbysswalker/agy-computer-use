// Timeline Replay & Parameterized Desktop Macro Library (`src/sidecar/ui/app-macros.js`).
// Classic IIFE (zero ES module syntax) for Antigravity `plugin://`, WKWebView, and Chromium.
(function (globalScope) {
  'use strict';

  function createMacrosController({
    state,
    el,
    isViewer = false,
    isUnloaded = () => false,
    apiFetch,
    getConversationId = () => '',
    getLang = () => 'zh-CN',
    t,
    showToast,
    getSelectedWindow,
    syncExportButtonsUI,
    scheduleNextFrame,
  }) {
    async function replayTimeline() {
      if (isViewer || state.replayBusy) return;
      state.replayBusy = true;
      syncExportButtonsUI();
      try {
        const payload = {};
        const convId = getConversationId();
        if (convId) payload.conversationId = convId;
        if (state.selected?.pid) payload.pid = state.selected.pid;
        if (state.selected?.windowId) payload.windowId = state.selected.windowId;
        const res = await apiFetch('/api/timeline/replay', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (data?.blockedByGuardrail) {
          showToast(t('aux.timeline.replay_blocked', { err: data.error || data.code || 'blocked' }), {
            isError: true,
          });
          return;
        }
        if (!res.ok || data?.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        showToast(
          t('aux.timeline.replay_ok', {
            count: Number(data.completedSteps || 0),
            ms: Number(data.durationMs || 0),
          }),
        );
        state.lastEtag = '';
        if (!state.paused && (state.previewOpen || state.expanded)) scheduleNextFrame(40);
      } catch (err) {
        showToast(t('aux.timeline.replay_fail', { err: err?.message || 'failed' }), { isError: true });
      } finally {
        state.replayBusy = false;
        syncExportButtonsUI();
      }
    }

    function openSaveMacroBar() {
      if (isViewer) return;
      state.saveMacroOpen = !state.saveMacroOpen;
      syncExportButtonsUI();
      if (state.saveMacroOpen && el.saveMacroName) {
        if (!el.saveMacroName.value.trim()) {
          const win = getSelectedWindow();
          el.saveMacroName.value = win?.appName ? `${win.appName} Macro` : '';
        }
        el.saveMacroName.focus?.();
        el.saveMacroName.select?.();
      }
    }

    function closeSaveMacroBar() {
      state.saveMacroOpen = false;
      syncExportButtonsUI();
    }

    async function confirmSaveMacro() {
      if (isViewer || state.saveMacroBusy) return;
      const name = String(el.saveMacroName?.value || '').trim();
      if (!name) {
        el.saveMacroName?.focus?.();
        return;
      }
      state.saveMacroBusy = true;
      syncExportButtonsUI();
      try {
        const res = await apiFetch('/api/macros/save', {
          method: 'POST',
          body: JSON.stringify({
            name,
            fromTimeline: true,
            conversationId: getConversationId() || '',
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        if (Array.isArray(data.macros)) {
          state.macros = data.macros;
          state.macrosLoaded = true;
        }
        if (el.saveMacroName) el.saveMacroName.value = '';
        state.saveMacroOpen = false;
        state.macrosOpen = true;
        state.lastMacrosSignature = '';
        renderMacrosPanel();
        showToast(
          t('aux.macros.saved', {
            name: data.macro?.name || name,
            count: Array.isArray(data.macro?.steps) ? data.macro.steps.length : 0,
          }),
        );
      } catch (err) {
        showToast(t('aux.macros.run_fail', { err: err?.message || 'failed' }), { isError: true });
      } finally {
        state.saveMacroBusy = false;
        syncExportButtonsUI();
      }
    }

    async function loadMacros() {
      if (isViewer || isUnloaded()) return;
      try {
        const res = await apiFetch('/api/macros');
        if (!res?.ok) return;
        const data = await res.json().catch(() => null);
        if (isUnloaded() || !data || data.ok === false) return;
        state.macros = Array.isArray(data.macros) ? data.macros : [];
        state.macrosLoaded = true;
        state.lastMacrosSignature = '';
        renderMacrosPanel();
      } catch {
        // Non-fatal: keep existing macro list.
      }
    }

    function disarmMacroDelete({ rerender = true } = {}) {
      clearTimeout(state.macroDeleteTimer);
      state.macroDeleteTimer = null;
      if (!state.macroDeleteArmed) return;
      state.macroDeleteArmed = '';
      if (rerender) {
        state.lastMacrosSignature = '';
        renderMacrosPanel();
      }
    }

    async function runSavedMacro(macro, paramValues = {}) {
      if (isViewer || !macro?.id || state.macroBusyIds.has(macro.id)) return;
      state.macroBusyIds.add(macro.id);
      state.macroPromptId = '';
      state.lastMacrosSignature = '';
      renderMacrosPanel();
      try {
        const payload = {
          id: macro.id,
          paramValues,
          conversationId: getConversationId() || '',
        };
        if (state.selected?.pid) payload.pid = state.selected.pid;
        if (state.selected?.windowId) payload.windowId = state.selected.windowId;
        const res = await apiFetch('/api/macros/run', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (data?.blockedByGuardrail) {
          showToast(t('aux.timeline.replay_blocked', { err: data.error || data.code || 'blocked' }), {
            isError: true,
          });
          return;
        }
        if (!res.ok || data?.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        showToast(
          t('aux.macros.run_ok', {
            name: macro.name,
            count: Number(data.completedSteps || 0),
          }),
        );
        state.lastEtag = '';
        if (!state.paused && (state.previewOpen || state.expanded)) scheduleNextFrame(40);
        void loadMacros();
      } catch (err) {
        showToast(t('aux.macros.run_fail', { err: err?.message || 'failed' }), { isError: true });
      } finally {
        state.macroBusyIds.delete(macro.id);
        state.lastMacrosSignature = '';
        renderMacrosPanel();
      }
    }

    async function handleMacroDeleteClick(macroId) {
      if (isViewer || !macroId || state.macroBusyIds.has(macroId)) return;
      if (state.macroDeleteArmed !== macroId) {
        clearTimeout(state.macroDeleteTimer);
        state.macroDeleteArmed = macroId;
        state.lastMacrosSignature = '';
        renderMacrosPanel();
        state.macroDeleteTimer = setTimeout(() => {
          state.macroDeleteTimer = null;
          if (state.macroDeleteArmed === macroId) {
            state.macroDeleteArmed = '';
            state.lastMacrosSignature = '';
            renderMacrosPanel();
          }
        }, 3500);
        return;
      }
      disarmMacroDelete({ rerender: false });
      state.macroBusyIds.add(macroId);
      state.lastMacrosSignature = '';
      renderMacrosPanel();
      try {
        const res = await apiFetch('/api/macros/delete', {
          method: 'POST',
          body: JSON.stringify({ id: macroId }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        state.macros = Array.isArray(data.macros)
          ? data.macros
          : state.macros.filter((m) => m.id !== macroId);
        if (state.macroPromptId === macroId) state.macroPromptId = '';
        showToast(t('aux.macros.deleted'));
      } catch (err) {
        showToast(t('aux.macros.run_fail', { err: err?.message || 'failed' }), { isError: true });
      } finally {
        state.macroBusyIds.delete(macroId);
        state.lastMacrosSignature = '';
        renderMacrosPanel();
      }
    }

    function renderMacrosPanel() {
      if (isViewer || !el.macrosPanel || !el.macrosList) return;
      const list = Array.isArray(state.macros) ? state.macros : [];
      if (el.macrosCountBadge) {
        el.macrosCountBadge.textContent = String(list.length);
        el.macrosCountBadge.classList.toggle('active', list.length > 0);
      }
      if (el.macrosChevron) {
        el.macrosChevron.classList.toggle('open', state.macrosOpen);
      }
      if (el.macrosHead) {
        el.macrosHead.setAttribute('aria-expanded', state.macrosOpen ? 'true' : 'false');
      }
      el.macrosList.classList.toggle('hidden', !state.macrosOpen);
      if (!state.macrosOpen) return;

      const langKey = getLang();
      const busySig = [...state.macroBusyIds].sort().join(',');
      const sig = `${langKey}|${state.macroDeleteArmed}|${state.macroPromptId}|${busySig}|${list
        .map((m) => `${m.id}:${m.name}:${m.steps?.length || 0}:${m.runCount || 0}:${m.params?.length || 0}`)
        .join('|')}`;
      if (sig === state.lastMacrosSignature) return;
      state.lastMacrosSignature = sig;

      el.macrosList.innerHTML = '';
      if (list.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'sessions-list-empty';
        empty.textContent = t('aux.macros.empty');
        el.macrosList.append(empty);
        return;
      }

      for (const macro of list) {
        const isBusy = state.macroBusyIds.has(macro.id);
        const isArmed = !isBusy && state.macroDeleteArmed === macro.id;
        const params = Array.isArray(macro.params) ? macro.params : [];
        const rowWrap = document.createElement('div');
        rowWrap.className = 'macro-item';
        rowWrap.setAttribute('role', 'listitem');

        const row = document.createElement('div');
        row.className = 'macro-row';

        const info = document.createElement('div');
        info.className = 'macro-info';
        const top = document.createElement('div');
        top.className = 'macro-top';
        const nameEl = document.createElement('span');
        nameEl.className = 'macro-name';
        nameEl.textContent = macro.name;
        top.append(nameEl);

        const stepBadge = document.createElement('span');
        stepBadge.className = 'window-row-badge badge-named';
        stepBadge.textContent = t('aux.macros.steps_count', {
          count: Array.isArray(macro.steps) ? macro.steps.length : 0,
        });
        top.append(stepBadge);

        if (macro.app) {
          const appBadge = document.createElement('span');
          appBadge.className = 'window-row-badge badge-implicit';
          appBadge.textContent = macro.app;
          top.append(appBadge);
        }
        info.append(top);

        const actions = document.createElement('div');
        actions.className = 'macro-actions';

        const runBtn = document.createElement('button');
        runBtn.type = 'button';
        runBtn.className = 'macro-run-btn';
        runBtn.disabled = isBusy;
        runBtn.textContent = isBusy ? t('aux.macros.running') : t('aux.macros.run');
        runBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (params.length > 0 && state.macroPromptId !== macro.id) {
            state.macroPromptId = macro.id;
            state.lastMacrosSignature = '';
            renderMacrosPanel();
            return;
          }
          if (params.length === 0) {
            void runSavedMacro(macro, {});
          }
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = `session-revoke-btn${isArmed ? ' armed' : ''}`;
        delBtn.disabled = isBusy;
        delBtn.textContent = isArmed ? t('aux.macros.delete_confirm') : t('aux.macros.delete');
        delBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void handleMacroDeleteClick(macro.id);
        });

        actions.append(runBtn, delBtn);
        row.append(info, actions);
        rowWrap.append(row);

        if (state.macroPromptId === macro.id && params.length > 0) {
          const box = document.createElement('div');
          box.className = 'macro-params-box';
          const title = document.createElement('div');
          title.className = 'macro-params-title';
          title.textContent = t('aux.macros.params_title');
          box.append(title);

          const inputs = new Map();
          for (const p of params) {
            const field = document.createElement('div');
            field.className = 'macro-param-field';
            const lbl = document.createElement('label');
            lbl.className = 'macro-param-label';
            lbl.textContent = p.label || p.name;
            const inp = document.createElement('input');
            inp.type = 'text';
            inp.className = 'agent-paused-note';
            inp.placeholder = p.placeholder || `{{${p.name}}}`;
            inp.value = p.defaultValue || '';
            inputs.set(p.name, inp);
            field.append(lbl, inp);
            box.append(field);
          }

          const foot = document.createElement('div');
          foot.className = 'macro-params-actions';
          const confirmBtn = document.createElement('button');
          confirmBtn.type = 'button';
          confirmBtn.className = 'console-btn console-btn-sm console-btn-primary';
          confirmBtn.textContent = t('aux.macros.params_run');
          confirmBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const vals = {};
            for (const [k, inp] of inputs.entries()) vals[k] = inp.value;
            void runSavedMacro(macro, vals);
          });
          const cancelBtn = document.createElement('button');
          cancelBtn.type = 'button';
          cancelBtn.className = 'console-btn console-btn-sm';
          cancelBtn.textContent = t('aux.macros.params_cancel');
          cancelBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.macroPromptId = '';
            state.lastMacrosSignature = '';
            renderMacrosPanel();
          });
          foot.append(confirmBtn, cancelBtn);
          box.append(foot);
          rowWrap.append(box);
        }

        el.macrosList.append(rowWrap);
      }
    }

    function wireEvents() {
      if (isViewer) return;

      el.btnReplayTimeline?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void replayTimeline();
      });
      el.btnSaveMacro?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openSaveMacroBar();
      });
      el.btnSaveMacroConfirm?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void confirmSaveMacro();
      });
      el.btnSaveMacroCancel?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeSaveMacroBar();
      });
      el.saveMacroName?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          void confirmSaveMacro();
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          closeSaveMacroBar();
        }
      });

      const toggleMacros = () => {
        state.macrosOpen = !state.macrosOpen;
        if (!state.macrosOpen) {
          disarmMacroDelete({ rerender: false });
          state.macroPromptId = '';
        } else if (!state.macrosLoaded) {
          void loadMacros();
        }
        state.lastMacrosSignature = '';
        renderMacrosPanel();
      };
      el.macrosHead?.addEventListener('click', (ev) => {
        if (ev.target.closest('button')) return;
        toggleMacros();
      });
      el.macrosHead?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          toggleMacros();
        }
      });
    }

    function destroy() {
      clearTimeout(state.macroDeleteTimer);
      state.macroDeleteTimer = null;
    }

    return {
      replayTimeline,
      openSaveMacroBar,
      closeSaveMacroBar,
      confirmSaveMacro,
      loadMacros,
      disarmMacroDelete,
      runSavedMacro,
      handleMacroDeleteClick,
      renderMacrosPanel,
      wireEvents,
      destroy,
    };
  }

  globalScope.AgyCuAppMacros = { createMacrosController };
})(typeof window !== 'undefined' ? window : globalThis);
