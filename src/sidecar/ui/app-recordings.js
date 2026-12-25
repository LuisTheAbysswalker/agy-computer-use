// Recording Gallery & clickable `.events.json` bookmarks modal (`src/sidecar/ui/app-recordings.js`).
// Classic IIFE (zero ES module syntax) for Antigravity `plugin://`, WKWebView, and Chromium.
(function (globalScope) {
  'use strict';

  function createRecordingsController({
    state,
    el,
    isViewer = false,
    isUnloaded = () => false,
    platform = '',
    token = '',
    apiFetch,
    shared,
    getLang = () => 'zh-CN',
    t,
    showToast,
    revealRecordingInFinder,
  }) {
    function buildRecordingStreamUrl(filePath) {
      const qs = new URLSearchParams();
      qs.set('path', String(filePath || ''));
      if (token) qs.set('token', token);
      return `/api/recordings/stream?${qs.toString()}`;
    }

    function formatFileSizeKb(bytes) {
      const b = Number(bytes || 0);
      if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
      return `${Math.max(1, Math.round(b / 1024))} KB`;
    }

    function disarmRecordingDelete() {
      clearTimeout(state.recordingDeleteTimer);
      state.recordingDeleteTimer = null;
      state.recordingDeleteArmed = '';
      if (el.btnGalleryDelete) {
        el.btnGalleryDelete.classList.remove('armed');
        el.btnGalleryDelete.textContent = t('aux.gallery.delete');
      }
    }

    function selectRecording(rec) {
      if (isViewer) return;
      disarmRecordingDelete();
      if (!rec || !rec.path) {
        state.selectedRecordingPath = '';
        if (el.galleryPlayerWrap) el.galleryPlayerWrap.classList.add('hidden');
        if (el.galleryVideo) {
          el.galleryVideo.pause?.();
          el.galleryVideo.removeAttribute('src');
          el.galleryVideo.load?.();
        }
        return;
      }
      state.selectedRecordingPath = rec.path;
      if (el.galleryPlayerWrap) el.galleryPlayerWrap.classList.remove('hidden');
      if (el.galleryActiveName) {
        const codecTag = rec.codec === 'hevc' ? t('aux.gallery.codec_hevc') : t('aux.gallery.codec_h264');
        el.galleryActiveName.textContent = `${rec.appName || rec.filename} · ${codecTag} · ${formatFileSizeKb(rec.sizeBytes)}`;
      }
      if (el.btnGalleryReveal) {
        el.btnGalleryReveal.classList.toggle('hidden', platform !== 'darwin');
      }
      if (el.galleryVideo) {
        const nextSrc = buildRecordingStreamUrl(rec.path);
        if (el.galleryVideo.getAttribute('src') !== nextSrc) {
          el.galleryVideo.setAttribute('src', nextSrc);
          el.galleryVideo.load?.();
        }
      }
      if (el.galleryBookmarks) {
        el.galleryBookmarks.innerHTML = '';
        const bms = Array.isArray(rec.bookmarks) ? rec.bookmarks : [];
        if (bms.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'gallery-bookmarks-empty';
          empty.textContent = t('aux.gallery.no_bookmarks');
          el.galleryBookmarks.append(empty);
        } else {
          for (const bm of bms) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = `gallery-bookmark-chip${bm.isError ? ' is-error' : ''}`;
            const timeStr = shared.formatDurationMMSS(bm.tMs || 0);
            chip.textContent = `${timeStr} · ${bm.tool || 'action'}`;
            chip.addEventListener('click', () => {
              if (!el.galleryVideo) return;
              try {
                el.galleryVideo.currentTime = Math.max(0, Number(bm.tMs || 0) / 1000);
                const playRes = el.galleryVideo.play?.();
                if (playRes && typeof playRes.catch === 'function') playRes.catch(() => {});
              } catch {
                // Ignore seek errors before metadata loads.
              }
            });
            el.galleryBookmarks.append(chip);
          }
        }
      }
      renderRecordingGalleryList();
    }

    function renderRecordingGalleryList() {
      if (isViewer || !el.galleryList) return;
      el.galleryList.innerHTML = '';
      const list = Array.isArray(state.recordings) ? state.recordings : [];
      if (list.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'sessions-list-empty';
        empty.textContent = t('aux.gallery.empty');
        el.galleryList.append(empty);
        if (el.galleryPlayerWrap) el.galleryPlayerWrap.classList.add('hidden');
        return;
      }
      const langKey = getLang();
      for (const rec of list) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = `gallery-row${rec.path === state.selectedRecordingPath ? ' selected' : ''}`;
        row.setAttribute('role', 'listitem');

        const left = document.createElement('div');
        left.className = 'gallery-row-left';
        const title = document.createElement('span');
        title.className = 'gallery-row-title';
        title.textContent = rec.appName ? `${rec.appName} — ${rec.filename}` : rec.filename;
        const meta = document.createElement('span');
        meta.className = 'gallery-row-meta';
        const durPart = rec.durationMs > 0 ? `${shared.formatDurationMMSS(rec.durationMs)} · ` : '';
        const bmPart =
          Array.isArray(rec.bookmarks) && rec.bookmarks.length > 0 ? ` · ${rec.bookmarks.length} 🔖` : '';
        meta.textContent = `${durPart}${formatFileSizeKb(rec.sizeBytes)} · ${shared.formatRelativeTime(rec.mtimeMs, langKey)}${bmPart}`;
        left.append(title, meta);

        const badge = document.createElement('span');
        badge.className = 'window-row-badge badge-named';
        badge.textContent = rec.codec === 'hevc' ? t('aux.gallery.codec_hevc') : t('aux.gallery.codec_h264');

        row.append(left, badge);
        row.addEventListener('click', () => selectRecording(rec));
        el.galleryList.append(row);
      }
    }

    async function loadRecordings() {
      if (isViewer || isUnloaded()) return;
      state.recordingsLoading = true;
      try {
        const res = await apiFetch('/api/recordings');
        const data = await res.json().catch(() => ({}));
        if (isUnloaded() || !res.ok || data?.ok === false) return;
        state.recordings = Array.isArray(data.recordings) ? data.recordings : [];
        const current =
          state.recordings.find((r) => r.path === state.selectedRecordingPath) || state.recordings[0] || null;
        selectRecording(current);
        renderRecordingGalleryList();
      } catch {
        renderRecordingGalleryList();
      } finally {
        state.recordingsLoading = false;
      }
    }

    function openRecordingGallery() {
      if (isViewer || !el.galleryModal) return;
      state.galleryOpen = true;
      el.galleryModal.classList.remove('hidden');
      void loadRecordings();
    }

    function closeRecordingGallery() {
      if (isViewer || !el.galleryModal) return;
      state.galleryOpen = false;
      disarmRecordingDelete();
      if (el.galleryVideo) {
        el.galleryVideo.pause?.();
        el.galleryVideo.removeAttribute('src');
        el.galleryVideo.load?.();
      }
      el.galleryModal.classList.add('hidden');
    }

    async function handleGalleryDeleteClick() {
      if (isViewer || !state.selectedRecordingPath) return;
      const targetPath = state.selectedRecordingPath;
      if (state.recordingDeleteArmed !== targetPath) {
        clearTimeout(state.recordingDeleteTimer);
        state.recordingDeleteArmed = targetPath;
        if (el.btnGalleryDelete) {
          el.btnGalleryDelete.classList.add('armed');
          el.btnGalleryDelete.textContent = t('aux.gallery.delete_confirm');
        }
        state.recordingDeleteTimer = setTimeout(() => {
          disarmRecordingDelete();
        }, 3500);
        return;
      }
      disarmRecordingDelete();
      try {
        const res = await apiFetch('/api/recordings/delete', {
          method: 'POST',
          body: JSON.stringify({ path: targetPath }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.ok === false) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        showToast(t('aux.gallery.deleted'));
        state.selectedRecordingPath = '';
        await loadRecordings();
      } catch (err) {
        showToast(t('aux.rec_fail', { err: err?.message || 'failed' }), { isError: true });
      }
    }

    function wireEvents() {
      if (isViewer) return;
      el.btnOpenGallery?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openRecordingGallery();
      });
      el.btnGalleryClose?.addEventListener('click', closeRecordingGallery);
      el.galleryModal?.addEventListener('click', (ev) => {
        if (ev.target === el.galleryModal) closeRecordingGallery();
      });
      el.btnGalleryReveal?.addEventListener('click', () => {
        if (state.selectedRecordingPath) void revealRecordingInFinder(state.selectedRecordingPath);
      });
      el.btnGalleryDelete?.addEventListener('click', () => void handleGalleryDeleteClick());
    }

    function destroy() {
      clearTimeout(state.recordingDeleteTimer);
      state.recordingDeleteTimer = null;
    }

    return {
      buildRecordingStreamUrl,
      formatFileSizeKb,
      disarmRecordingDelete,
      selectRecording,
      renderRecordingGalleryList,
      loadRecordings,
      openRecordingGallery,
      closeRecordingGallery,
      handleGalleryDeleteClick,
      wireEvents,
      destroy,
    };
  }

  globalScope.AgyCuAppRecordings = { createRecordingsController };
})(typeof window !== 'undefined' ? window : globalThis);
