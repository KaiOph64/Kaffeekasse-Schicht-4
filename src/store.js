import { createDefaultState } from './defaults.js';
import {
  addCashEntry,
  bookCoffeeCup,
  bookDrink,
  deleteCashEntry,
  generateId,
  markQuarterPaid,
  normalizeState,
  restockDrink,
  saveDrink,
  saveMember,
  startNewQuarter,
  undoBooking,
  updateSettings,
} from './domain.js';

const STORAGE_STATE_KEY = 'kaffeekasse_state_v1';
const STORAGE_SYNC_URL_KEY = 'kaffeekasse_gas_url_v1';
const STORAGE_QUEUE_KEY = 'kaffeekasse_sync_queue_v1';
const STORAGE_ADMIN_KEY = 'kaffeekasse_admin_session_v1';

const ACTION_MAP = {
  bookDrink,
  bookCoffeeCup,
  undoBooking,
  saveMember,
  saveDrink,
  restockDrink,
  addCashEntry,
  deleteCashEntry,
  updateSettings,
  markQuarterPaid,
  startNewQuarter,
};

export function createStore() {
  let state = loadLocalState();
  let syncUrl = loadSyncUrlFromLocationOrStorage();
  let pendingQueue = loadQueue();
  let syncStatus = {
    mode: syncUrl ? 'google' : 'local',
    state: syncUrl ? 'idle' : 'local', // 'local' | 'idle' | 'syncing' | 'ok' | 'error' | 'offline'
    lastSyncedAt: null,
    lastError: null,
    pendingCount: pendingQueue.length,
  };
  let adminSession = loadAdminSession();

  const listeners = new Set();

  function notify() {
    for (const fn of listeners) {
      fn(getSnapshot());
    }
  }

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(STORAGE_STATE_KEY);
      if (raw) {
        return normalizeState(JSON.parse(raw));
      }
    } catch {
      // ignore corrupted local storage
    }
    const seed = createDefaultState();
    saveLocalState(seed);
    return seed;
  }

  function saveLocalState(nextState) {
    try {
      localStorage.setItem(STORAGE_STATE_KEY, JSON.stringify(nextState));
    } catch {
      // ignore storage quota errors
    }
  }

  function loadSyncUrlFromLocationOrStorage() {
    try {
      const params = new URLSearchParams(window.location.search);
      const fromParam = params.get('syncUrl');
      if (fromParam && isValidSyncUrl(fromParam)) {
        localStorage.setItem(STORAGE_SYNC_URL_KEY, fromParam.trim());
        // Clean query param from URL bar without reloading
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('syncUrl');
        window.history.replaceState({}, '', cleanUrl.toString());
        return fromParam.trim();
      }
      return localStorage.getItem(STORAGE_SYNC_URL_KEY) || '';
    } catch {
      return '';
    }
  }

  function loadQueue() {
    try {
      const raw = localStorage.getItem(STORAGE_QUEUE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  function saveQueue(queue) {
    pendingQueue = queue;
    syncStatus = { ...syncStatus, pendingCount: queue.length };
    try {
      localStorage.setItem(STORAGE_QUEUE_KEY, JSON.stringify(queue));
    } catch {
      // ignore
    }
  }

  function loadAdminSession() {
    try {
      const raw = sessionStorage.getItem(STORAGE_ADMIN_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.adminName) return parsed;
    } catch {
      // ignore
    }
    return null;
  }

  function saveAdminSession(session) {
    adminSession = session;
    try {
      if (session) {
        sessionStorage.setItem(STORAGE_ADMIN_KEY, JSON.stringify(session));
      } else {
        sessionStorage.removeItem(STORAGE_ADMIN_KEY);
      }
    } catch {
      // ignore
    }
  }

  function getSnapshot() {
    return {
      state,
      syncUrl,
      syncStatus: { ...syncStatus },
      adminSession,
    };
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function isValidSyncUrl(url) {
    try {
      const parsed = new URL(url.trim());
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
      return false;
    }
  }

  async function callGasGet() {
    const sep = syncUrl.includes('?') ? '&' : '?';
    const res = await fetch(`${syncUrl}${sep}action=getState&t=${Date.now()}`, {
      method: 'GET',
      redirect: 'follow',
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const json = await res.json();
    if (!json || !json.ok || !json.state) {
      throw new Error(json?.error || 'Ungültige Antwort von Google Apps Script');
    }
    return normalizeState(json.state);
  }

  async function callGasPost(action, payload) {
    // Use text/plain to avoid CORS preflight (OPTIONS) against Google Apps Script
    const res = await fetch(syncUrl, {
      method: 'POST',
      redirect: 'follow',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify({ action, payload }),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const json = await res.json();
    if (!json || !json.ok) {
      throw new Error(json?.error || 'Synchronisationsfehler mit Google Sheets');
    }
    return json.state ? normalizeState(json.state) : null;
  }

  async function flushQueue() {
    if (!syncUrl || pendingQueue.length === 0) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      syncStatus = { ...syncStatus, state: 'offline' };
      notify();
      return;
    }

    const remaining = [...pendingQueue];
    let latestRemoteState = null;

    while (remaining.length > 0) {
      const item = remaining[0];
      try {
        const remote = await callGasPost(item.action, item.payload);
        if (remote) latestRemoteState = remote;
        remaining.shift();
        saveQueue(remaining);
      } catch (err) {
        syncStatus = {
          ...syncStatus,
          state: 'error',
          lastError: err.message,
        };
        notify();
        return;
      }
    }

    if (latestRemoteState) {
      state = latestRemoteState;
      saveLocalState(state);
    }
    syncStatus = {
      ...syncStatus,
      mode: 'google',
      state: 'ok',
      lastSyncedAt: new Date().toISOString(),
      lastError: null,
    };
    notify();
  }

  async function syncFromServer() {
    if (!syncUrl) {
      syncStatus = { ...syncStatus, mode: 'local', state: 'local', lastError: null };
      notify();
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      syncStatus = { ...syncStatus, mode: 'google', state: 'offline' };
      notify();
      return;
    }

    syncStatus = { ...syncStatus, mode: 'google', state: 'syncing', lastError: null };
    notify();

    try {
      if (pendingQueue.length > 0) {
        await flushQueue();
      }
      const remoteState = await callGasGet();
      state = remoteState;
      saveLocalState(state);
      syncStatus = {
        ...syncStatus,
        mode: 'google',
        state: 'ok',
        lastSyncedAt: new Date().toISOString(),
        lastError: null,
      };
      notify();
    } catch (err) {
      syncStatus = {
        ...syncStatus,
        mode: 'google',
        state: 'error',
        lastError: err.message,
      };
      notify();
    }
  }

  async function pushFullStateToGoogle() {
    if (!syncUrl) throw new Error('Keine Google Apps Script URL konfiguriert.');
    syncStatus = { ...syncStatus, mode: 'google', state: 'syncing', lastError: null };
    notify();
    try {
      const remoteState = await callGasPost('importState', { state });
      if (remoteState) {
        state = remoteState;
        saveLocalState(state);
      }
      saveQueue([]);
      syncStatus = {
        ...syncStatus,
        mode: 'google',
        state: 'ok',
        lastSyncedAt: new Date().toISOString(),
        lastError: null,
      };
      notify();
    } catch (err) {
      syncStatus = { ...syncStatus, mode: 'google', state: 'error', lastError: err.message };
      notify();
      throw err;
    }
  }

  function setSyncUrl(nextUrl) {
    const clean = String(nextUrl || '').trim();
    if (!clean) {
      syncUrl = '';
      localStorage.removeItem(STORAGE_SYNC_URL_KEY);
      saveQueue([]);
      syncStatus = {
        mode: 'local',
        state: 'local',
        lastSyncedAt: null,
        lastError: null,
        pendingCount: 0,
      };
      notify();
      return;
    }
    if (!isValidSyncUrl(clean)) {
      throw new Error('Bitte eine gültige https://-URL für Google Apps Script eingeben.');
    }
    syncUrl = clean;
    localStorage.setItem(STORAGE_SYNC_URL_KEY, clean);
    syncStatus = { ...syncStatus, mode: 'google', state: 'idle', lastError: null };
    notify();
  }

  function dispatch(action, rawPayload = {}) {
    const fn = ACTION_MAP[action];
    if (!fn) {
      throw new Error(`Unbekannte Aktion: ${action}`);
    }

    // Ensure deterministic IDs & timestamps are generated client-side once,
    // so both optimistic state and Google Sheets backend receive identical IDs.
    const payload = { ...rawPayload };
    const nowIso = new Date().toISOString();
    if (!payload.now) payload.now = nowIso;
    if ((action === 'bookDrink' || action === 'bookCoffeeCup') && !payload.bookingId) {
      payload.bookingId = generateId('b');
    }
    if (action === 'saveMember' && !payload.id && !payload.newId) {
      payload.newId = generateId('m');
    }
    if (action === 'saveDrink' && !payload.id && !payload.newId) {
      payload.newId = generateId('d');
    }
    if (action === 'restockDrink' && !payload.cashEntryId) {
      payload.cashEntryId = generateId('c');
    }
    if (action === 'addCashEntry' && !payload.id) {
      payload.id = generateId('c');
    }
    if (action === 'markQuarterPaid') {
      if (!payload.paymentId) payload.paymentId = generateId('p');
      if (!payload.cashEntryId) payload.cashEntryId = generateId('c');
    }

    const result = fn(state, payload);
    state = result.state;
    saveLocalState(state);
    notify();

    if (syncUrl) {
      enqueueAndSync(action, payload);
    }

    return result;
  }

  async function enqueueAndSync(action, payload) {
    const nextQueue = [...pendingQueue, { action, payload, queuedAt: new Date().toISOString() }];
    saveQueue(nextQueue);
    syncStatus = { ...syncStatus, mode: 'google', state: 'syncing' };
    notify();
    await flushQueue();
  }

  function loginAdmin(adminName) {
    saveAdminSession({ adminName, unlockedAt: Date.now() });
    notify();
  }

  function logoutAdmin() {
    saveAdminSession(null);
    notify();
  }

  return {
    getSnapshot,
    subscribe,
    dispatch,
    setSyncUrl,
    syncFromServer,
    flushQueue,
    pushFullStateToGoogle,
    loginAdmin,
    logoutAdmin,
  };
}
