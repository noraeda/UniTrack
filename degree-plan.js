/* ==========================================================================
   UniTrack — degree-plan.js
   Adds "Next Sem" / "Degree Plan" tabs inside #degreePlanMount.
   Uses Firebase Compat SDK v10.12.2 (firebase.auth / firebase.firestore)
   with automatic localStorage caching & offline-safe sync.
   ========================================================================== */
(function () {
  'use strict';

  const MOUNT_ID = 'degreePlanMount';
  const NEXT_SEM_SIBLINGS = [
    'plannerUpgradesMount',
    'plannerList',
    'plannerEmptyState',
    'addPlanCourseBtn',
    'plannerTotalCredits'
  ];

  const STORAGE_PREFIX = 'unitrack_degree_plan_v1_';
  const MAX_ITEMS = 200;
  const MIN_TARGET = 1;
  const MAX_TARGET = 300;
  const SAVE_DEBOUNCE_MS = 600;

  const CATEGORIES = ['Core', 'Elective', 'University', 'Lab/Project', 'Industrial'];
  const STATUS_META = {
    remaining:   { label: 'Remaining',       short: 'Todo',       cls: 'dp-st--remaining' },
    planned:     { label: 'Planned',         short: 'Planned',    cls: 'dp-st--planned' },
    taking:      { label: 'Taking now',      short: 'Taking',     cls: 'dp-st--taking' },
    passed:      { label: 'Passed / Done',   short: 'Passed',     cls: 'dp-st--passed' },
    transferred: { label: 'Credit transfer', short: 'Transfer',   cls: 'dp-st--transferred' }
  };

  function defaultData() {
    return {
      targetCredits: 120,
      items: [],
      updatedAt: 0
    };
  }

  const state = {
    activeTab: 'nextsem', // 'nextsem' | 'degree'
    search: '',
    statusFilter: 'all',
    categoryFilter: 'all',
    formOpen: false,
    bulkOpen: false,
    editingId: null,
    editingTarget: false,
    uid: null,
    data: defaultData(),
    dirty: false,
    syncState: 'local', // 'local' | 'syncing' | 'synced' | 'offline' | 'error'
    syncMessage: '',
    saveTimer: null,
    eventsBound: false,
    authHooked: false,
    authPollTimer: null,
    authPollAttempts: 0,
    observersBound: false,
    observerTimer: null,
    bridge: null
  };

  /* -------------------- Utilities -------------------- */

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normCode(code) {
    return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  function clampNumber(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n * 2) / 2));
  }

  function makeId() {
    return 'dp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function fmtCredits(n) {
    const num = Number(n) || 0;
    return Number.isInteger(num) ? String(num) : num.toFixed(1);
  }

  function toast(msg, kind) {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' toast--' + kind : '');
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.classList.add('is-leaving');
      setTimeout(() => el.remove(), 260);
    }, 2600);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
    }
    return fallbackCopy(text);
  }

  function fallbackCopy(text) {
    return new Promise((resolve, reject) => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        ok ? resolve() : reject(new Error('copy failed'));
      } catch (err) {
        reject(err);
      }
    });
  }

  /* -------------------- Scoped Styles -------------------- */

  function injectStyles() {
    if (document.getElementById('degreePlanStyles')) return;
    const style = document.createElement('style');
    style.id = 'degreePlanStyles';
    style.textContent = `
      :root {
        --dp-surface: #ffffff;
        --dp-surface-2: #eef0f6;
        --dp-border: rgba(15, 23, 42, 0.12);
        --dp-text: #111827;
        --dp-muted: #5b6476;
        --dp-accent: #3b49df;
        --dp-accent-soft: rgba(59, 73, 223, 0.11);
        --dp-green: #0f9f6e;
        --dp-green-soft: rgba(15, 159, 110, 0.13);
        --dp-teal: #0e7490;
        --dp-teal-soft: rgba(14, 116, 144, 0.13);
        --dp-amber: #b45309;
        --dp-amber-soft: rgba(217, 119, 6, 0.14);
        --dp-blue: #2563eb;
        --dp-blue-soft: rgba(37, 99, 235, 0.12);
        --dp-danger: #dc2626;
        --dp-danger-soft: rgba(220, 38, 38, 0.11);
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --dp-surface: #181c2e;
          --dp-surface-2: #222740;
          --dp-border: rgba(255, 255, 255, 0.11);
          --dp-text: #f1f5f9;
          --dp-muted: #9aa5be;
          --dp-accent: #6c7bff;
          --dp-accent-soft: rgba(108, 123, 255, 0.18);
          --dp-green: #34d399;
          --dp-green-soft: rgba(52, 211, 153, 0.16);
          --dp-teal: #38bdf8;
          --dp-teal-soft: rgba(56, 189, 248, 0.16);
          --dp-amber: #fbbf24;
          --dp-amber-soft: rgba(251, 191, 36, 0.16);
          --dp-blue: #60a5fa;
          --dp-blue-soft: rgba(96, 165, 250, 0.16);
          --dp-danger: #f87171;
          --dp-danger-soft: rgba(248, 113, 113, 0.16);
        }
      }
      .dp-hidden-for-degree { display: none !important; }
      .dp-wrap { display: flex; flex-direction: column; gap: 12px; margin: 12px 0; color: var(--dp-text); }
      .dp-tabs {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 4px;
        background: var(--dp-surface-2);
        padding: 4px;
        border-radius: 12px;
      }
      .dp-tab {
        border: 0;
        background: transparent;
        color: var(--dp-muted);
        font: 600 0.88rem/1.2 Inter, system-ui, sans-serif;
        padding: 9px 10px;
        border-radius: 9px;
        cursor: pointer;
        transition: background 0.15s ease, color 0.15s ease;
      }
      .dp-tab.is-active {
        background: var(--dp-surface);
        color: var(--dp-text);
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
      }
      .dp-card {
        background: var(--dp-surface);
        border: 1px solid var(--dp-border);
        border-radius: 16px;
        padding: 14px;
      }
      .dp-summary-top {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
        margin-bottom: 10px;
      }
      .dp-big-credits {
        font-family: 'Bricolage Grotesque', Inter, system-ui, sans-serif;
        font-size: 1.55rem;
        font-weight: 700;
        line-height: 1.1;
      }
      .dp-big-credits span {
        font-size: 0.92rem;
        font-weight: 500;
        color: var(--dp-muted);
      }
      .dp-sub { font-size: 0.78rem; color: var(--dp-muted); margin-top: 2px; }
      .dp-sync {
        font-size: 0.72rem;
        font-weight: 600;
        padding: 4px 9px;
        border-radius: 999px;
        background: var(--dp-surface-2);
        color: var(--dp-muted);
        white-space: nowrap;
        border: 0;
      }
      .dp-sync--synced { background: var(--dp-green-soft); color: var(--dp-green); }
      .dp-sync--error  { background: var(--dp-danger-soft); color: var(--dp-danger); cursor: pointer; }
      .dp-sync--offline { background: var(--dp-amber-soft); color: var(--dp-amber); }
      .dp-bar {
        display: flex;
        height: 10px;
        width: 100%;
        border-radius: 999px;
        overflow: hidden;
        background: var(--dp-surface-2);
        margin-bottom: 10px;
      }
      .dp-bar__earned { background: var(--dp-green); height: 100%; transition: width 0.25s ease; }
      .dp-bar__taking { background: var(--dp-blue); height: 100%; transition: width 0.25s ease; }
      .dp-bar__planned { background: var(--dp-amber); height: 100%; opacity: 0.65; transition: width 0.25s ease; }
      .dp-stats {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 6px;
        text-align: center;
      }
      .dp-stat {
        background: var(--dp-surface-2);
        border-radius: 10px;
        padding: 7px 4px;
      }
      .dp-stat strong { display: block; font-size: 0.96rem; line-height: 1.2; }
      .dp-stat small { font-size: 0.68rem; color: var(--dp-muted); }
      .dp-target-row {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-top: 10px;
        padding-top: 10px;
        border-top: 1px solid var(--dp-border);
      }
      .dp-target-row input { width: 88px; }
      .dp-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      .dp-btn {
        border: 1px solid var(--dp-border);
        background: var(--dp-surface);
        color: var(--dp-text);
        font: 600 0.8rem/1 Inter, system-ui, sans-serif;
        padding: 8px 11px;
        border-radius: 10px;
        cursor: pointer;
      }
      .dp-btn--primary {
        background: var(--dp-accent);
        border-color: var(--dp-accent);
        color: #fff;
      }
      .dp-btn--soft {
        background: var(--dp-accent-soft);
        border-color: transparent;
        color: var(--dp-accent);
      }
      .dp-btn--danger {
        background: var(--dp-danger-soft);
        border-color: transparent;
        color: var(--dp-danger);
      }
      .dp-btn--xs { padding: 6px 9px; font-size: 0.74rem; border-radius: 8px; }
      .dp-panel {
        background: var(--dp-surface);
        border: 1px solid var(--dp-border);
        border-radius: 16px;
        padding: 14px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .dp-panel h3 {
        margin: 0;
        font-size: 0.96rem;
        font-weight: 700;
      }
      .dp-grid-2 { display: grid; grid-template-columns: 1fr 110px; gap: 8px; }
      .dp-grid-eq { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
      .dp-field { display: flex; flex-direction: column; gap: 4px; }
      .dp-field label { font-size: 0.75rem; font-weight: 600; color: var(--dp-muted); }
      .dp-input, .dp-select, .dp-textarea {
        width: 100%;
        box-sizing: border-box;
        border: 1px solid var(--dp-border);
        background: var(--dp-surface-2);
        color: var(--dp-text);
        border-radius: 10px;
        padding: 9px 10px;
        font: 400 0.88rem/1.3 Inter, system-ui, sans-serif;
      }
      .dp-textarea { min-height: 112px; resize: vertical; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.79rem; }
      .dp-chips {
        display: flex;
        gap: 6px;
        overflow-x: auto;
        padding-bottom: 2px;
        scrollbar-width: none;
      }
      .dp-chips::-webkit-scrollbar { display: none; }
      .dp-chip {
        border: 1px solid var(--dp-border);
        background: var(--dp-surface);
        color: var(--dp-muted);
        font: 600 0.74rem/1 Inter, system-ui, sans-serif;
        padding: 6px 10px;
        border-radius: 999px;
        white-space: nowrap;
        cursor: pointer;
      }
      .dp-chip.is-active {
        background: var(--dp-accent);
        border-color: var(--dp-accent);
        color: #fff;
      }
      .dp-list { display: flex; flex-direction: column; gap: 9px; }
      .dp-item {
        background: var(--dp-surface);
        border: 1px solid var(--dp-border);
        border-radius: 14px;
        padding: 12px;
        display: flex;
        flex-direction: column;
        gap: 7px;
      }
      .dp-item__head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 8px;
      }
      .dp-code {
        font-family: ui-monospace, SFMono-Regular, monospace;
        font-size: 0.78rem;
        font-weight: 700;
        color: var(--dp-accent);
        background: var(--dp-accent-soft);
        padding: 3px 7px;
        border-radius: 6px;
        display: inline-block;
      }
      .dp-title { font-size: 0.93rem; font-weight: 600; margin-top: 4px; line-height: 1.25; }
      .dp-cr { font-size: 0.78rem; font-weight: 700; color: var(--dp-muted); white-space: nowrap; }
      .dp-badges { display: flex; flex-wrap: wrap; gap: 5px; }
      .dp-badge {
        font-size: 0.69rem;
        font-weight: 600;
        padding: 3px 7px;
        border-radius: 999px;
        background: var(--dp-surface-2);
        color: var(--dp-muted);
      }
      .dp-badge--live { background: var(--dp-blue-soft); color: var(--dp-blue); }
      .dp-badge--queued { background: var(--dp-amber-soft); color: var(--dp-amber); }
      .dp-st--remaining   { background: var(--dp-surface-2); color: var(--dp-muted); }
      .dp-st--planned     { background: var(--dp-amber-soft); color: var(--dp-amber); }
      .dp-st--taking      { background: var(--dp-blue-soft); color: var(--dp-blue); }
      .dp-st--passed      { background: var(--dp-green-soft); color: var(--dp-green); }
      .dp-st--transferred { background: var(--dp-teal-soft); color: var(--dp-teal); }
      .dp-meta { font-size: 0.76rem; color: var(--dp-muted); line-height: 1.35; }
      .dp-item__foot {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding-top: 6px;
        border-top: 1px dashed var(--dp-border);
      }
      .dp-status-select {
        border: 1px solid var(--dp-border);
        border-radius: 8px;
        padding: 5px 8px;
        font: 600 0.74rem/1.2 Inter, system-ui, sans-serif;
        background: var(--dp-surface-2);
        color: var(--dp-text);
      }
      .dp-item__btns { display: flex; gap: 5px; }
      .dp-empty {
        text-align: center;
        padding: 24px 16px;
        border: 1px dashed var(--dp-border);
        border-radius: 14px;
        color: var(--dp-muted);
        font-size: 0.85rem;
      }
      .dp-empty strong { display: block; color: var(--dp-text); margin-bottom: 4px; font-size: 0.94rem; }
      .dp-hint { font-size: 0.73rem; color: var(--dp-muted); line-height: 1.35; margin: 0; }
      .dp-cat-row {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 8px;
      }
      .dp-cat-pill {
        font-size: 0.7rem;
        color: var(--dp-muted);
        background: var(--dp-surface-2);
        border-radius: 999px;
        padding: 3px 8px;
      }
      .dp-cat-pill b { color: var(--dp-text); }
    `;
    document.head.appendChild(style);
  }

  /* -------------------- Data Normalization & Storage -------------------- */

  function sanitizeItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const code = String(raw.code || '').trim().toUpperCase().slice(0, 24);
    const name = String(raw.name || '').trim().slice(0, 100);
    if (!code || !name) return null;

    const category = CATEGORIES.includes(raw.category) ? raw.category : 'Core';
    const status = STATUS_META[raw.status] ? raw.status : 'remaining';
    return {
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 64) : makeId(),
      code,
      name,
      credits: clampNumber(raw.credits, 0, 30, 3),
      category,
      status,
      semester: String(raw.semester || '').trim().slice(0, 24),
      prereq: String(raw.prereq || '').trim().slice(0, 80),
      notes: String(raw.notes || '').trim().slice(0, 240),
      updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : Date.now()
    };
  }

  function sanitizePayload(raw) {
    const items = Array.isArray(raw && raw.items)
      ? raw.items.map(sanitizeItem).filter(Boolean).slice(0, MAX_ITEMS)
      : [];
    return {
      targetCredits: clampNumber(raw && raw.targetCredits, MIN_TARGET, MAX_TARGET, 120),
      items,
      updatedAt: Number.isFinite(Number(raw && raw.updatedAt)) ? Number(raw.updatedAt) : 0
    };
  }

  function storageKey(uid) {
    return STORAGE_PREFIX + (uid || 'local');
  }

  function readLocal(uid) {
    try {
      const txt = localStorage.getItem(storageKey(uid));
      if (!txt) return { data: defaultData(), dirty: false };
      const parsed = JSON.parse(txt);
      return {
        data: sanitizePayload(parsed),
        dirty: Boolean(parsed && parsed._dirty)
      };
    } catch (_) {
      return { data: defaultData(), dirty: false };
    }
  }

  function writeLocal(uid, data, dirty) {
    try {
      localStorage.setItem(storageKey(uid), JSON.stringify({
        targetCredits: data.targetCredits,
        items: data.items,
        updatedAt: data.updatedAt,
        _dirty: Boolean(dirty)
      }));
    } catch (_) {
      // Ignore quota / private mode failures
    }
  }

  function buildRemotePayload(uid) {
    return {
      ownerUid: uid,
      targetCredits: clampNumber(state.data.targetCredits, MIN_TARGET, MAX_TARGET, 120),
      items: state.data.items.slice(0, MAX_ITEMS).map((it) => ({
        id: it.id,
        code: it.code,
        name: it.name,
        credits: it.credits,
        category: it.category,
        status: it.status,
        semester: it.semester,
        prereq: it.prereq,
        notes: it.notes,
        updatedAt: it.updatedAt
      })),
      updatedAt: Number(state.data.updatedAt) || Date.now()
    };
  }

  /* -------------------- Firebase Compat Sync -------------------- */

  function hasCompatFirebase() {
    return Boolean(
      window.firebase &&
      typeof window.firebase.auth === 'function' &&
      typeof window.firebase.firestore === 'function' &&
      Array.isArray(window.firebase.apps) &&
      window.firebase.apps.length > 0
    );
  }

  function setSyncStatus(mode, msg) {
    state.syncState = mode;
    state.syncMessage = msg || '';
    const badge = document.getElementById('dpSyncBadge');
    if (!badge) return;
    badge.className = 'dp-sync';
    if (mode === 'synced') {
      badge.classList.add('dp-sync--synced');
      badge.textContent = 'Synced';
    } else if (mode === 'syncing') {
      badge.textContent = 'Syncing…';
    } else if (mode === 'offline') {
      badge.classList.add('dp-sync--offline');
      badge.textContent = 'Offline · Saved';
    } else if (mode === 'error') {
      badge.classList.add('dp-sync--error');
      badge.textContent = 'Sync retry';
      badge.title = state.syncMessage || 'Click to retry sync';
    } else {
      badge.textContent = 'Local only';
    }
  }

  async function pullRemote(uid) {
    if (!uid) return;
    if (!navigator.onLine) {
      setSyncStatus('offline');
      return;
    }

    setSyncStatus('syncing');
    try {
      let remoteRaw = null;
      if (state.bridge && typeof state.bridge.loadRemote === 'function') {
        remoteRaw = await state.bridge.loadRemote(uid);
      } else if (hasCompatFirebase()) {
        const snap = await window.firebase
          .firestore()
          .collection('degreePlans')
          .doc(uid)
          .get();
        remoteRaw = snap.exists ? snap.data() : null;
      } else {
        setSyncStatus('local');
        return;
      }

      if (state.uid !== uid) return; // Account switched during fetch

      const local = readLocal(uid);
      if (remoteRaw) {
        const remote = sanitizePayload(remoteRaw);
        if (local.dirty && local.data.updatedAt > remote.updatedAt) {
          state.data = local.data;
          state.dirty = true;
          await pushRemote(uid);
        } else {
          state.data = remote;
          state.dirty = false;
          writeLocal(uid, state.data, false);
          setSyncStatus('synced');
        }
      } else if (local.data.items.length > 0 || local.dirty) {
        state.data = local.data;
        state.dirty = true;
        await pushRemote(uid);
      } else {
        state.data = defaultData();
        state.dirty = false;
        setSyncStatus('synced');
      }
      render();
    } catch (err) {
      if (state.uid !== uid) return;
      console.warn('[DegreePlan] Firestore read failed:', err);
      setSyncStatus(navigator.onLine ? 'error' : 'offline', err && err.message);
    }
  }

  async function pushRemote(uid) {
    if (!uid) {
      setSyncStatus('local');
      return;
    }
    if (!navigator.onLine) {
      setSyncStatus('offline');
      return;
    }

    setSyncStatus('syncing');
    try {
      const payload = buildRemotePayload(uid);
      if (state.bridge && typeof state.bridge.saveRemote === 'function') {
        await state.bridge.saveRemote(uid, payload);
      } else if (hasCompatFirebase()) {
        await window.firebase
          .firestore()
          .collection('degreePlans')
          .doc(uid)
          .set(payload);
      } else {
        setSyncStatus('local');
        return;
      }
      if (state.uid !== uid) return;
      state.dirty = false;
      writeLocal(uid, state.data, false);
      setSyncStatus('synced');
    } catch (err) {
      if (state.uid !== uid) return;
      console.warn('[DegreePlan] Firestore write failed:', err);
      setSyncStatus(navigator.onLine ? 'error' : 'offline', err && err.message);
    }
  }

  function scheduleSave() {
    state.data.updatedAt = Date.now();
    state.dirty = true;
    writeLocal(state.uid, state.data, true);

    if (state.saveTimer) {
      clearTimeout(state.saveTimer);
      state.saveTimer = null;
    }

    if (!state.uid) {
      setSyncStatus('local');
      return;
    }
    if (!navigator.onLine) {
      setSyncStatus('offline');
      return;
    }
    setSyncStatus('syncing');
    const targetUid = state.uid;
    state.saveTimer = setTimeout(() => {
      state.saveTimer = null;
      pushRemote(targetUid);
    }, SAVE_DEBOUNCE_MS);
  }

  function handleUserChange(uid) {
    if (uid === state.uid && state.syncState !== 'local') return;
    if (state.saveTimer) {
      clearTimeout(state.saveTimer);
      state.saveTimer = null;
    }
    state.uid = uid || null;
    state.formOpen = false;
    state.bulkOpen = false;
    state.editingId = null;

    if (!state.uid) {
      const guest = readLocal(null);
      state.data = guest.data;
      state.dirty = guest.dirty;
      setSyncStatus('local');
      render();
      return;
    }

    const cached = readLocal(state.uid);
    state.data = cached.data;
    state.dirty = cached.dirty;
    render();
    pullRemote(state.uid);
  }

  function hookFirebaseAuth() {
    if (state.authHooked) return;
    if (!hasCompatFirebase()) {
      if (state.authPollAttempts < 35) {
        state.authPollAttempts += 1;
        state.authPollTimer = setTimeout(hookFirebaseAuth, 300);
      }
      return;
    }
    state.authHooked = true;
    if (state.authPollTimer) {
      clearTimeout(state.authPollTimer);
      state.authPollTimer = null;
    }

    window.firebase.auth().onAuthStateChanged((user) => {
      handleUserChange(user ? user.uid : null);
    });
  }

  /* -------------------- Cross-Checks with Existing DOM -------------------- */

  function getActiveSubjectCodes() {
    const set = new Set();
    const root = document.getElementById('subjectsList');
    if (!root) return set;
    root.querySelectorAll('.subject-code-tag, [data-subject-code], .subject-card__code').forEach((el) => {
      const txt = el.getAttribute('data-subject-code') || el.textContent;
      const key = normCode(txt);
      if (key) set.add(key);
    });
    return set;
  }

  function getNextSemCodes() {
    const set = new Set();
    const root = document.getElementById('plannerList');
    if (!root) return set;
    root.querySelectorAll('.planner-card__code, [data-plan-code]').forEach((el) => {
      const txt = el.getAttribute('data-plan-code') || el.textContent;
      const key = normCode(txt);
      if (key) set.add(key);
    });
    return set;
  }

  function observeExternalLists() {
    if (state.observersBound || typeof MutationObserver !== 'function') return;
    state.observersBound = true;
    const obs = new MutationObserver(() => {
      if (state.activeTab !== 'degree') return;
      if (state.observerTimer) clearTimeout(state.observerTimer);
      state.observerTimer = setTimeout(refreshListOnly, 120);
    });
    ['plannerList', 'subjectsList'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) obs.observe(el, { childList: true, subtree: true });
    });
  }

  /* -------------------- Bulk Paste Parser -------------------- */

  function mapCategory(raw) {
    const s = String(raw || '').toLowerCase().trim();
    if (!s) return 'Core';
    if (/elec|pilihan|opt/.test(s)) return 'Elective';
    if (/uni|mpu|mpw|umum|general|co-?curr|koku/.test(s)) return 'University';
    if (/lab|proj|fyp|psm|thesis/.test(s)) return 'Lab/Project';
    if (/ind|intern|li|latihan/.test(s)) return 'Industrial';
    return 'Core';
  }

  function parseBulkLines(text) {
    const lines = String(text || '')
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*(?:\d+[\.\)]\s*|[-*•]\s*)/, '').trim())
      .filter(Boolean);

    const parsed = [];
    for (const line of lines) {
      if (/^code\b/i.test(line) && /name|title|subject|course/i.test(line)) continue;

      let code = '';
      let name = '';
      let credits = 3;
      let category = 'Core';
      let prereq = '';

      if (line.includes('|') || line.includes('\t')) {
        const parts = line.split(line.includes('|') ? '|' : '\t').map((p) => p.trim());
        if (parts.length < 2) continue;
        code = parts[0];
        name = parts[1];
        if (parts[2] && !isNaN(Number(parts[2]))) credits = Number(parts[2]);
        if (parts[3]) category = mapCategory(parts[3]);
        if (parts[4] && parts[4] !== '-') prereq = parts[4];
      } else {
        // Flexible: "BITP 1113 - Programming Technique (3 cr)" or "BITP1113 Programming Technique 3"
        const m = line.match(/^([A-Za-z]{2,6}\s?\d{3,5}[A-Za-z]?)\s*(?:[-–:|]\s*|\s+)(.+)$/);
        if (!m) continue;
        code = m[1];
        let rest = m[2].trim();

        const crParen = rest.match(/\((\d+(?:\.\d+)?)\s*(?:cr|credits?|jam|kredit)?\)\s*$/i);
        const crEnd = rest.match(/(?:[-–:|]\s*|\s+)(\d+(?:\.\d+)?)\s*(?:cr|credits?|kredit)?\s*$/i);
        if (crParen) {
          credits = Number(crParen[1]);
          rest = rest.slice(0, crParen.index).trim();
        } else if (crEnd && Number(crEnd[1]) <= 20) {
          credits = Number(crEnd[1]);
          rest = rest.slice(0, crEnd.index).trim();
        }
        name = rest.replace(/[-–:|]+\s*$/, '').trim();
      }

      const clean = sanitizeItem({ code, name, credits, category, status: 'remaining', prereq });
      if (clean) parsed.push(clean);
    }
    return parsed;
  }

  /* -------------------- Calculations & Filtering -------------------- */

  function computeTotals() {
    const totals = {
      earned: 0,
      taking: 0,
      planned: 0,
      remaining: 0,
      passedCount: 0,
      totalCount: state.data.items.length,
      byCategory: {}
    };
    CATEGORIES.forEach((c) => { totals.byCategory[c] = { done: 0, total: 0 }; });

    state.data.items.forEach((it) => {
      const cr = Number(it.credits) || 0;
      if (!totals.byCategory[it.category]) totals.byCategory[it.category] = { done: 0, total: 0 };
      totals.byCategory[it.category].total += cr;

      if (it.status === 'passed' || it.status === 'transferred') {
        totals.earned += cr;
        totals.passedCount += 1;
        totals.byCategory[it.category].done += cr;
      } else if (it.status === 'taking') {
        totals.taking += cr;
      } else if (it.status === 'planned') {
        totals.planned += cr;
      } else {
        totals.remaining += cr;
      }
    });
    return totals;
  }

  function getFilteredItems() {
    const q = state.search.trim().toLowerCase();
    return state.data.items.filter((it) => {
      if (state.statusFilter !== 'all' && it.status !== state.statusFilter) return false;
      if (state.categoryFilter !== 'all' && it.category !== state.categoryFilter) return false;
      if (!q) return true;
      return (
        it.code.toLowerCase().includes(q) ||
        it.name.toLowerCase().includes(q) ||
        it.prereq.toLowerCase().includes(q) ||
        it.semester.toLowerCase().includes(q)
      );
    });
  }

  /* -------------------- Rendering -------------------- */

  function toggleNextSemSiblings() {
    const showNext = state.activeTab === 'nextsem';
    NEXT_SEM_SIBLINGS.forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('dp-hidden-for-degree', !showNext);
    });
  }

  function renderTabsHtml() {
    return `
      <div class="dp-tabs" role="tablist" aria-label="Course planner mode">
        <button type="button" class="dp-tab ${state.activeTab === 'nextsem' ? 'is-active' : ''}"
          role="tab" aria-selected="${state.activeTab === 'nextsem'}" data-dp-action="tab" data-tab="nextsem">
          Next Sem
        </button>
        <button type="button" class="dp-tab ${state.activeTab === 'degree' ? 'is-active' : ''}"
          role="tab" aria-selected="${state.activeTab === 'degree'}" data-dp-action="tab" data-tab="degree">
          Degree Plan
        </button>
      </div>
    `;
  }

  function renderSummaryHtml() {
    const target = clampNumber(state.data.targetCredits, MIN_TARGET, MAX_TARGET, 120);
    const t = computeTotals();
    const earnedPct = Math.min(100, (t.earned / target) * 100);
    const takingPct = Math.min(100 - earnedPct, (t.taking / target) * 100);
    const plannedPct = Math.min(100 - earnedPct - takingPct, (t.planned / target) * 100);
    const left = Math.max(0, target - t.earned);

    const catPills = CATEGORIES
      .filter((c) => t.byCategory[c] && t.byCategory[c].total > 0)
      .map((c) => `<span class="dp-cat-pill">${esc(c)}: <b>${fmtCredits(t.byCategory[c].done)}/${fmtCredits(t.byCategory[c].total)}</b></span>`)
      .join('');

    return `
      <div class="dp-card">
        <div class="dp-summary-top">
          <div>
            <div class="dp-big-credits">${fmtCredits(t.earned)} <span>/ ${fmtCredits(target)} cr earned</span></div>
            <div class="dp-sub">${fmtCredits(left)} cr left to graduate · ${t.passedCount}/${t.totalCount} courses cleared</div>
          </div>
          <button type="button" id="dpSyncBadge" class="dp-sync" data-dp-action="retry-sync">Local only</button>
        </div>

        <div class="dp-bar" role="progressbar" aria-valuenow="${Math.round(earnedPct)}" aria-valuemin="0" aria-valuemax="100">
          <div class="dp-bar__earned" style="width:${earnedPct.toFixed(1)}%"></div>
          <div class="dp-bar__taking" style="width:${takingPct.toFixed(1)}%"></div>
          <div class="dp-bar__planned" style="width:${plannedPct.toFixed(1)}%"></div>
        </div>

        <div class="dp-stats">
          <div class="dp-stat"><strong>${fmtCredits(t.earned)}</strong><small>Earned</small></div>
          <div class="dp-stat"><strong>${fmtCredits(t.taking)}</strong><small>Taking</small></div>
          <div class="dp-stat"><strong>${fmtCredits(t.planned)}</strong><small>Planned</small></div>
          <div class="dp-stat"><strong>${fmtCredits(t.remaining)}</strong><small>Todo</small></div>
        </div>

        ${catPills ? `<div class="dp-cat-row">${catPills}</div>` : ''}

        ${state.editingTarget ? `
          <form class="dp-target-row" data-dp-form="target">
            <label for="dpTargetInput" class="dp-sub" style="margin:0;">Target total credits:</label>
            <input id="dpTargetInput" class="dp-input" type="number" min="${MIN_TARGET}" max="${MAX_TARGET}" step="0.5" value="${esc(target)}" required />
            <button type="submit" class="dp-btn dp-btn--primary dp-btn--xs">Save</button>
            <button type="button" class="dp-btn dp-btn--xs" data-dp-action="cancel-target">Cancel</button>
          </form>
        ` : ''}
      </div>
    `;
  }

  function renderFormHtml() {
    if (!state.formOpen) return '';
    const existing = state.editingId
      ? state.data.items.find((i) => i.id === state.editingId)
      : null;

    const val = existing || {
      code: '', name: '', credits: 3, category: 'Core',
      status: 'remaining', semester: '', prereq: '', notes: ''
    };

    return `
      <form class="dp-panel" data-dp-form="item">
        <h3>${existing ? 'Edit course' : 'Add degree course'}</h3>
        <div class="dp-grid-2">
          <div class="dp-field">
            <label for="dpCode">Course code</label>
            <input id="dpCode" name="code" class="dp-input" placeholder="e.g. BITP1113" maxlength="24" value="${esc(val.code)}" required />
          </div>
          <div class="dp-field">
            <label for="dpCredits">Credits</label>
            <input id="dpCredits" name="credits" class="dp-input" type="number" min="0" max="30" step="0.5" value="${esc(val.credits)}" required />
          </div>
        </div>
        <div class="dp-field">
          <label for="dpName">Course name</label>
          <input id="dpName" name="name" class="dp-input" placeholder="e.g. Programming Technique" maxlength="100" value="${esc(val.name)}" required />
        </div>
        <div class="dp-grid-eq">
          <div class="dp-field">
            <label for="dpCategory">Category</label>
            <select id="dpCategory" name="category" class="dp-select">
              ${CATEGORIES.map((c) => `<option value="${esc(c)}" ${val.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
            </select>
          </div>
          <div class="dp-field">
            <label for="dpStatus">Status</label>
            <select id="dpStatus" name="status" class="dp-select">
              ${Object.keys(STATUS_META).map((k) => `<option value="${k}" ${val.status === k ? 'selected' : ''}>${esc(STATUS_META[k].label)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="dp-grid-eq">
          <div class="dp-field">
            <label for="dpSemester">Target sem (opt.)</label>
            <input id="dpSemester" name="semester" class="dp-input" placeholder="e.g. Sem 2 / Y2S1" maxlength="24" value="${esc(val.semester)}" />
          </div>
          <div class="dp-field">
            <label for="dpPrereq">Prereq (opt.)</label>
            <input id="dpPrereq" name="prereq" class="dp-input" placeholder="e.g. BITP1113" maxlength="80" value="${esc(val.prereq)}" />
          </div>
        </div>
        <div class="dp-field">
          <label for="dpNotes">Notes (opt.)</label>
          <input id="dpNotes" name="notes" class="dp-input" placeholder="e.g. Credit transfer approved" maxlength="240" value="${esc(val.notes)}" />
        </div>
        <div class="dp-actions">
          <button type="submit" class="dp-btn dp-btn--primary">${existing ? 'Save changes' : 'Add course'}</button>
          <button type="button" class="dp-btn" data-dp-action="close-form">Cancel</button>
          ${existing ? `<button type="button" class="dp-btn dp-btn--danger" data-dp-action="delete" data-id="${esc(existing.id)}">Delete</button>` : ''}
        </div>
      </form>
    `;
  }

  function renderBulkHtml() {
    if (!state.bulkOpen) return '';
    return `
      <form class="dp-panel" data-dp-form="bulk">
        <h3>Bulk paste courses</h3>
        <p class="dp-hint">One course per line. Supports pipe (<code>CODE | Name | Credits | Category | Prereq</code>), tab-copied rows from Sheets/Excel, or simple lines like <code>BITP1113 Programming Technique 3</code>.</p>
        <div class="dp-field">
          <textarea id="dpBulkText" class="dp-textarea" placeholder="BITP1113 | Programming Technique | 3 | Core&#10;BITM1213 | Database | 3 | Core&#10;BITP2213 | Software Engineering | 3 | Core | BITP1113"></textarea>
        </div>
        <div class="dp-actions">
          <button type="submit" class="dp-btn dp-btn--primary">Import courses</button>
          <button type="button" class="dp-btn" data-dp-action="close-bulk">Cancel</button>
        </div>
      </form>
    `;
  }

  function renderItemCard(it, activeCodes, nextCodes) {
    const key = normCode(it.code);
    const meta = STATUS_META[it.status] || STATUS_META.remaining;
    const inSubjects = activeCodes.has(key);
    const inNextSem = nextCodes.has(key);

    const extraMeta = [
      it.semester ? 'Sem: ' + esc(it.semester) : '',
      it.prereq ? 'Prereq: ' + esc(it.prereq) : '',
      it.notes ? esc(it.notes) : ''
    ].filter(Boolean).join(' · ');

    return `
      <article class="dp-item">
        <div class="dp-item__head">
          <div>
            <span class="dp-code">${esc(it.code)}</span>
            <div class="dp-title">${esc(it.name)}</div>
          </div>
          <span class="dp-cr">${fmtCredits(it.credits)} cr</span>
        </div>

        <div class="dp-badges">
          <span class="dp-badge ${meta.cls}">${esc(meta.label)}</span>
          <span class="dp-badge">${esc(it.category)}</span>
          ${inSubjects ? '<span class="dp-badge dp-badge--live">In Subjects</span>' : ''}
          ${inNextSem ? '<span class="dp-badge dp-badge--queued">In Next Sem</span>' : ''}
        </div>

        ${extraMeta ? `<div class="dp-meta">${extraMeta}</div>` : ''}

        <div class="dp-item__foot">
          <select class="dp-status-select" aria-label="Status for ${esc(it.code)}" data-dp-status="${esc(it.id)}">
            ${Object.keys(STATUS_META).map((k) => `<option value="${k}" ${it.status === k ? 'selected' : ''}>${esc(STATUS_META[k].label)}</option>`).join('')}
          </select>
          <div class="dp-item__btns">
            ${it.status !== 'passed' && it.status !== 'transferred'
              ? `<button type="button" class="dp-btn dp-btn--soft dp-btn--xs" data-dp-action="queue-next" data-id="${esc(it.id)}">+ Next Sem</button>`
              : ''}
            <button type="button" class="dp-btn dp-btn--xs" data-dp-action="edit" data-id="${esc(it.id)}">Edit</button>
          </div>
        </div>
      </article>
    `;
  }

  function renderListHtml() {
    const items = getFilteredItems();
    const activeCodes = getActiveSubjectCodes();
    const nextCodes = getNextSemCodes();

    if (state.data.items.length === 0) {
      return `
        <div class="dp-empty">
          <strong>No degree courses yet</strong>
          Tap <b>+ Add</b> or <b>Bulk paste</b> to load your programme structure and track credits left to graduate.
        </div>
      `;
    }
    if (items.length === 0) {
      return `
        <div class="dp-empty">
          <strong>No matches</strong>
          Try clearing the search box or switching status/category filters.
        </div>
      `;
    }
    return items.map((it) => renderItemCard(it, activeCodes, nextCodes)).join('');
  }

  function refreshListOnly() {
    const listEl = document.getElementById('dpList');
    if (!listEl) return;
    listEl.innerHTML = renderListHtml();
  }

  function render() {
    const mount = document.getElementById(MOUNT_ID);
    if (!mount) return;

    toggleNextSemSiblings();

    if (state.activeTab === 'nextsem') {
      mount.innerHTML = `<div class="dp-wrap">${renderTabsHtml()}</div>`;
      return;
    }

    const statusChips = [
      { id: 'all', label: 'All' },
      { id: 'remaining', label: 'Todo' },
      { id: 'planned', label: 'Planned' },
      { id: 'taking', label: 'Taking' },
      { id: 'passed', label: 'Passed' },
      { id: 'transferred', label: 'Transfer' }
    ];

    mount.innerHTML = `
      <div class="dp-wrap">
        ${renderTabsHtml()}
        ${renderSummaryHtml()}

        <div class="dp-actions">
          <button type="button" class="dp-btn dp-btn--primary" data-dp-action="open-add">+ Add course</button>
          <button type="button" class="dp-btn" data-dp-action="open-bulk">Bulk paste</button>
          <button type="button" class="dp-btn" data-dp-action="edit-target">Target cr</button>
        </div>

        ${renderFormHtml()}
        ${renderBulkHtml()}

        <input id="dpSearchInput" class="dp-input" type="search" placeholder="Search code, subject, sem, or prereq…" value="${esc(state.search)}" aria-label="Search degree courses" />

        <div class="dp-chips" role="group" aria-label="Filter by status">
          ${statusChips.map((c) => `
            <button type="button" class="dp-chip ${state.statusFilter === c.id ? 'is-active' : ''}" data-dp-action="status-filter" data-val="${c.id}">
              ${esc(c.label)}
            </button>
          `).join('')}
        </div>

        <div class="dp-chips" role="group" aria-label="Filter by category">
          <button type="button" class="dp-chip ${state.categoryFilter === 'all' ? 'is-active' : ''}" data-dp-action="cat-filter" data-val="all">All categories</button>
          ${CATEGORIES.map((c) => `
            <button type="button" class="dp-chip ${state.categoryFilter === c ? 'is-active' : ''}" data-dp-action="cat-filter" data-val="${esc(c)}">
              ${esc(c)}
            </button>
          `).join('')}
        </div>

        <div id="dpList" class="dp-list">${renderListHtml()}</div>
      </div>
    `;

    setSyncStatus(state.syncState, state.syncMessage);
  }

  /* -------------------- Actions -------------------- */

  function queueForNextSem(id) {
    const item = state.data.items.find((i) => i.id === id);
    if (!item) return;

    item.status = 'planned';
    item.updatedAt = Date.now();
    scheduleSave();

    if (state.bridge && typeof state.bridge.addToNextSem === 'function') {
      Promise.resolve(state.bridge.addToNextSem({ ...item }))
        .then(() => {
          toast(`Added ${item.code} to Next Sem`);
          render();
        })
        .catch(() => {
          toast(`Marked ${item.code} as Planned`);
          render();
        });
      return;
    }

    const line = `${item.code} ${item.name} (${fmtCredits(item.credits)} cr)`;
    copyText(line)
      .then(() => toast(`Marked Planned & copied: ${item.code}`))
      .catch(() => toast(`Marked ${item.code} as Planned`));
    render();
  }

  function bindMountEvents(mount) {
    if (state.eventsBound) return;
    state.eventsBound = true;

    mount.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-dp-action]');
      if (!btn || !mount.contains(btn)) return;
      const action = btn.getAttribute('data-dp-action');

      if (action === 'tab') {
        const nextTab = btn.getAttribute('data-tab');
        if (nextTab === 'nextsem' || nextTab === 'degree') {
          state.activeTab = nextTab;
          render();
        }
      } else if (action === 'open-add') {
        state.formOpen = true;
        state.bulkOpen = false;
        state.editingId = null;
        render();
        const codeInput = document.getElementById('dpCode');
        if (codeInput) codeInput.focus();
      } else if (action === 'close-form') {
        state.formOpen = false;
        state.editingId = null;
        render();
      } else if (action === 'open-bulk') {
        state.bulkOpen = true;
        state.formOpen = false;
        state.editingId = null;
        render();
        const ta = document.getElementById('dpBulkText');
        if (ta) ta.focus();
      } else if (action === 'close-bulk') {
        state.bulkOpen = false;
        render();
      } else if (action === 'edit-target') {
        state.editingTarget = !state.editingTarget;
        render();
        const inp = document.getElementById('dpTargetInput');
        if (inp) inp.focus();
      } else if (action === 'cancel-target') {
        state.editingTarget = false;
        render();
      } else if (action === 'status-filter') {
        state.statusFilter = btn.getAttribute('data-val') || 'all';
        render();
      } else if (action === 'cat-filter') {
        state.categoryFilter = btn.getAttribute('data-val') || 'all';
        render();
      } else if (action === 'edit') {
        state.editingId = btn.getAttribute('data-id');
        state.formOpen = true;
        state.bulkOpen = false;
        render();
        const codeInput = document.getElementById('dpCode');
        if (codeInput) codeInput.focus();
      } else if (action === 'delete') {
        const delId = btn.getAttribute('data-id');
        const target = state.data.items.find((i) => i.id === delId);
        if (!target) return;
        if (!window.confirm(`Remove ${target.code} (${target.name}) from your degree plan?`)) return;
        state.data.items = state.data.items.filter((i) => i.id !== delId);
        state.formOpen = false;
        state.editingId = null;
        scheduleSave();
        toast(`Removed ${target.code}`);
        render();
      } else if (action === 'queue-next') {
        queueForNextSem(btn.getAttribute('data-id'));
      } else if (action === 'retry-sync') {
        if (state.syncState === 'error' && state.uid) {
          if (state.dirty) pushRemote(state.uid);
          else pullRemote(state.uid);
        }
      }
    });

    mount.addEventListener('change', (e) => {
      const sel = e.target.closest('[data-dp-status]');
      if (!sel) return;
      const id = sel.getAttribute('data-dp-status');
      const nextStatus = sel.value;
      if (!STATUS_META[nextStatus]) return;
      const item = state.data.items.find((i) => i.id === id);
      if (!item || item.status === nextStatus) return;
      item.status = nextStatus;
      item.updatedAt = Date.now();
      scheduleSave();
      render();
    });

    mount.addEventListener('input', (e) => {
      if (e.target && e.target.id === 'dpSearchInput') {
        state.search = e.target.value;
        refreshListOnly();
      }
    });

    mount.addEventListener('submit', (e) => {
      const form = e.target.closest('[data-dp-form]');
      if (!form) return;
      e.preventDefault();
      const kind = form.getAttribute('data-dp-form');

      if (kind === 'target') {
        const inp = document.getElementById('dpTargetInput');
        state.data.targetCredits = clampNumber(inp ? inp.value : 120, MIN_TARGET, MAX_TARGET, 120);
        state.editingTarget = false;
        scheduleSave();
        toast(`Target updated to ${fmtCredits(state.data.targetCredits)} credits`);
        render();
      } else if (kind === 'item') {
        const fd = new FormData(form);
        const item = sanitizeItem({
          id: state.editingId || makeId(),
          code: fd.get('code'),
          name: fd.get('name'),
          credits: fd.get('credits'),
          category: fd.get('category'),
          status: fd.get('status'),
          semester: fd.get('semester'),
          prereq: fd.get('prereq'),
          notes: fd.get('notes'),
          updatedAt: Date.now()
        });
        if (!item) {
          toast('Enter both course code and name', 'error');
          return;
        }
        const dup = state.data.items.find(
          (x) => normCode(x.code) === normCode(item.code) && x.id !== state.editingId
        );
        if (dup) {
          toast(`${item.code} is already in your degree plan`, 'error');
          return;
        }
        if (state.editingId) {
          const idx = state.data.items.findIndex((x) => x.id === state.editingId);
          if (idx >= 0) state.data.items[idx] = item;
          toast(`Updated ${item.code}`);
        } else {
          if (state.data.items.length >= MAX_ITEMS) {
            toast(`Limit of ${MAX_ITEMS} courses reached`, 'error');
            return;
          }
          state.data.items.push(item);
          toast(`Added ${item.code}`);
        }
        state.formOpen = false;
        state.editingId = null;
        scheduleSave();
        render();
      } else if (kind === 'bulk') {
        const ta = document.getElementById('dpBulkText');
        const parsed = parseBulkLines(ta ? ta.value : '');
        if (parsed.length === 0) {
          toast('No valid course lines found', 'error');
          return;
        }
        const existingKeys = new Set(state.data.items.map((x) => normCode(x.code)));
        let added = 0;
        let skipped = 0;
        for (const item of parsed) {
          if (state.data.items.length >= MAX_ITEMS) break;
          const key = normCode(item.code);
          if (existingKeys.has(key)) {
            skipped += 1;
            continue;
          }
          existingKeys.add(key);
          state.data.items.push(item);
          added += 1;
        }
        if (added > 0) {
          scheduleSave();
          toast(`Imported ${added} course${added === 1 ? '' : 's'}${skipped ? ` (${skipped} skipped)` : ''}`);
        } else {
          toast(`All ${skipped} courses already exist`);
        }
        state.bulkOpen = false;
        render();
      }
    });
  }

  /* -------------------- Init & Public Bridge -------------------- */

  function init() {
    const mount = document.getElementById(MOUNT_ID);
    if (!mount) return;
    injectStyles();
    const guest = readLocal(null);
    state.data = guest.data;
    state.dirty = guest.dirty;
    bindMountEvents(mount);
    observeExternalLists();
    render();
    hookFirebaseAuth();

    window.addEventListener('online', () => {
      if (!state.uid) return;
      if (state.dirty) pushRemote(state.uid);
      else pullRemote(state.uid);
    });
    window.addEventListener('offline', () => setSyncStatus('offline'));
  }

  window.UniTrackDegreePlan = {
    refresh: render,
    setTab(tab) {
      if (tab === 'nextsem' || tab === 'degree') {
        state.activeTab = tab;
        render();
      }
    },
    getData() {
      return JSON.parse(JSON.stringify(state.data));
    },
    setSyncBridge(bridge) {
      state.bridge = bridge || null;
      if (state.bridge && typeof state.bridge.getUid === 'function') {
        const uid = state.bridge.getUid();
        if (uid) handleUserChange(uid);
      }
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
