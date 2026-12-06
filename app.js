/**
 * ============================================================================
 * Kaffeekasse Schicht 4 – PWA App Controller
 * ============================================================================
 * Verwaltet Kiosk-Schnellbuchung (1-Klick-Dosenbuchung, 8s Undo),
 * Offline-Speicherung (localStorage) und Google Apps Script Backend-Synchronisation.
 */

import { CONFIG } from './config.js';
import {
  formatDate,
  formatDateTime,
  formatEuro,
  getNextQuarterLabel,
  getQuarterLabel,
  roundCents,
  escapeHtml,
  csvEscape,
} from './src/format.js';

// ============================================================================
// Konstanten & Initialzustand
// ============================================================================
const STORAGE_KEY = 'kaffeekasse_schicht_4_state_v1';
const ADMIN_SESSION_KEY = 'kaffeekasse_admin_session_v1';
const PENDING_SYNC_KEY = 'kaffeekasse_pending_sync_v1';
const DEFAULT_PIN = '2027';
const CORE_MEMBER_NAMES = [
  'Akalan',
  'Berisha',
  'Demir',
  'Hank',
  'Heidkamp',
  'Jedamski',
  'Lensen',
  'Lorenz',
  'Opheys',
];

const DEFAULT_STATE = {
  version: 1,
  settings: {
    startBalance: CONFIG.START_BALANCE || 729.07,
    adminPin: DEFAULT_PIN,
    adminPins: {},
    admins: CONFIG.ADMINS || ['Opheys', 'Heidkamp'],
    currentQuarterName: getQuarterLabel(new Date()),
    coffeeMode: 'Sponsor', // 'Sponsor' | 'Pauschale' | 'Einzel'
    coffeePrice: 0.50,
    coffeeFlatRate: 4.00,
  },
  members: [
    { id: 'm_akalan', name: 'Akalan', status: 'Aktiv', offenEuro: 0.00, coffeeAbo: false, isCoreMember: true },
    { id: 'm_berisha', name: 'Berisha', status: 'Aktiv', offenEuro: 0.00, coffeeAbo: false, isCoreMember: true },
    { id: 'm_demir', name: 'Demir', status: 'Aktiv', offenEuro: 0.00, coffeeAbo: false, isCoreMember: true },
    { id: 'm_hank', name: 'Hank', status: 'Aktiv', offenEuro: 0.00, coffeeAbo: false, isCoreMember: true },
    { id: 'm_heidkamp', name: 'Heidkamp', status: 'Aktiv', offenEuro: 0.00, coffeeAbo: false, isCoreMember: true },
    { id: 'm_jedamski', name: 'Jedamski', status: 'Aktiv', offenEuro: 0.00, coffeeAbo: false, isCoreMember: true },
    { id: 'm_lensen', name: 'Lensen', status: 'Aktiv', offenEuro: 0.00, coffeeAbo: false, isCoreMember: true },
    { id: 'm_lorenz', name: 'Lorenz', status: 'Aktiv', offenEuro: 0.00, coffeeAbo: false, isCoreMember: true },
    { id: 'm_opheys', name: 'Opheys', status: 'Aktiv', offenEuro: 0.00, coffeeAbo: false, isCoreMember: true },
  ],
  drinks: [
    { id: 'd_cola', name: 'Cola', ek: 0.55, vk: 1.00, stock: 24, minStock: 6, active: true },
    { id: 'd_spezi', name: 'Spezi', ek: 0.55, vk: 1.00, stock: 24, minStock: 6, active: true },
    { id: 'd_energy', name: 'Energy', ek: 0.70, vk: 1.20, stock: 24, minStock: 6, active: true },
  ],
  bookings: [],
  cashEntries: [
    {
      id: 'c_init',
      date: new Date().toISOString(),
      type: 'Einnahme',
      category: 'Startsaldo',
      note: 'Initialer Kassenbestand Schicht 4',
      amount: 729.07,
      balance: 729.07,
      createdBy: 'System',
    },
  ],
};

// Laufzeit-Status
let state = loadLocalState();
recalculateLocalCashBalances();
let currentView = 'kiosk'; // 'kiosk' | 'admin'
let selectedAdmin = 'Opheys';
let enteredPin = '';
let currentAdminTab = 'members'; // 'members' | 'drinks' | 'cashbook' | 'settings' | 'quarter'
let selectedDrinkName = 'Cola';
let selectedQuantity = 1;
let adminSession = loadAdminSession();
let editingDrinkId = null;
let editingCashEntryId = null;
let isFlushingQueue = false;
const lastBookingTapByMember = new Map();
let undoTimerId = null;
let undoIntervalId = null;
let toastTimerId = null;
let currentUndoBooking = null;

// ============================================================================
// Initialisierung & Start
// ============================================================================
document.addEventListener('DOMContentLoaded', () => {
  initUIEvents();
  renderApp();
  fetchInitialData();
  registerServiceWorker();
});

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        if (reg && typeof reg.update === 'function') {
          reg.update().catch(() => {});
        }
      })
      .catch((err) => {
        console.warn('Service Worker Registrierung fehlgeschlagen:', err);
      });
  }
}

// ============================================================================
// State-Persistenz & Sync
// ============================================================================
function isCoreMemberNameLocal(name) {
  const clean = String(name || '').trim().toLowerCase();
  return CORE_MEMBER_NAMES.some((n) => n.toLowerCase() === clean);
}

function getCoreMembers() {
  return state.members.filter((m) => m.isCoreMember === true);
}

function getMemberAdminPin(adminName) {
  const pins = state.settings.adminPins || {};
  const matchKey = Object.keys(pins).find(
    (k) => k.toLowerCase() === String(adminName || '').trim().toLowerCase()
  );
  if (matchKey && /^\d{4}$/.test(String(pins[matchKey]))) {
    return String(pins[matchKey]);
  }
  return DEFAULT_PIN;
}

function getActiveAdminAuth() {
  const adminName = adminSession?.adminName || selectedAdmin;
  const pin = adminSession?.pin || getMemberAdminPin(adminName);
  return { admin: adminName, pin };
}

function loadLocalState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return JSON.parse(JSON.stringify(DEFAULT_STATE));
    const parsed = JSON.parse(raw);
    const rawMembers = parsed.members && parsed.members.length ? parsed.members : DEFAULT_STATE.members;
    const normalizedMembers = rawMembers.map((m) => ({
      ...m,
      isCoreMember: m.isCoreMember !== undefined ? Boolean(m.isCoreMember) : isCoreMemberNameLocal(m.name),
    }));
    return {
      ...DEFAULT_STATE,
      ...parsed,
      settings: {
        ...DEFAULT_STATE.settings,
        ...(parsed.settings || {}),
        adminPins: { ...((parsed.settings && parsed.settings.adminPins) || {}) },
      },
      members: normalizedMembers,
      drinks: parsed.drinks && parsed.drinks.length ? parsed.drinks : DEFAULT_STATE.drinks,
      bookings: parsed.bookings || [],
      cashEntries: parsed.cashEntries && parsed.cashEntries.length ? parsed.cashEntries : DEFAULT_STATE.cashEntries,
    };
  } catch (_) {
    return JSON.parse(JSON.stringify(DEFAULT_STATE));
  }
}

function saveLocalState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.error('Fehler beim Speichern in localStorage:', err);
  }
}

function loadAdminSession() {
  try {
    const raw = sessionStorage.getItem(ADMIN_SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    // Timeout nach 15 Minuten
    if (Date.now() - session.unlockedAt > 15 * 60 * 1000) {
      sessionStorage.removeItem(ADMIN_SESSION_KEY);
      return null;
    }
    return session;
  } catch (_) {
    return null;
  }
}

function saveAdminSession(session) {
  adminSession = session;
  if (session) {
    sessionStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify(session));
  } else {
    sessionStorage.removeItem(ADMIN_SESSION_KEY);
  }
}

function isUrlConfigured() {
  return (
    Boolean(CONFIG.WEB_APP_URL) &&
    !CONFIG.WEB_APP_URL.includes('HIER_GOOGLE_APPS_SCRIPT_WEB_APP_URL_EINFUEGEN') &&
    CONFIG.WEB_APP_URL.startsWith('https://script.google.com')
  );
}

function loadPendingSyncQueue() {
  try {
    const raw = localStorage.getItem(PENDING_SYNC_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function savePendingSyncQueue(queue) {
  try {
    localStorage.setItem(PENDING_SYNC_KEY, JSON.stringify(queue || []));
  } catch (err) {
    console.error('Fehler beim Speichern der Sync-Queue:', err);
  }
}

function enqueuePendingAction(action, payload) {
  const queue = loadPendingSyncQueue();
  const entryId = payload && (payload.eintragsId || payload.buchungsId || payload.drinkId || payload.id);
  const exists = entryId && queue.some((item) => {
    const itemId = item.payload && (item.payload.eintragsId || item.payload.buchungsId || item.payload.drinkId || item.payload.id);
    return item.action === action && itemId === entryId;
  });
  if (!exists) {
    queue.push({ action, payload, queuedAt: Date.now() });
    savePendingSyncQueue(queue);
  }
}

async function flushPendingSyncQueue() {
  if (!isUrlConfigured()) return { flushed: 0, remaining: 0 };
  if (isFlushingQueue) {
    return { flushed: 0, remaining: loadPendingSyncQueue().length, skipped: true };
  }
  const queue = loadPendingSyncQueue();
  if (queue.length === 0) return { flushed: 0, remaining: 0 };

  isFlushingQueue = true;
  let flushed = 0;
  const remaining = [];
  try {
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      const res = await sendActionToAppsScript(item.action, item.payload, { silentErrorToast: true });
      if (res && res.ok) {
        flushed += 1;
      } else {
        const errMsg = String((res && res.error) || '').toLowerCase();
        // Bei dauerhaft ungültiger Autorisierung nicht endlos blockieren, sonst behalten für Retry
        if (!errMsg.includes('nicht autorisiert')) {
          remaining.push(item);
        }
      }
    }
    savePendingSyncQueue(remaining);
    return { flushed, remaining: remaining.length };
  } finally {
    isFlushingQueue = false;
  }
}

async function syncActionWithQueue(action, payload) {
  const res = await sendActionToAppsScript(action, payload);
  if (isUrlConfigured() && (!res || !res.ok)) {
    const errMsg = String((res && res.error) || '').toLowerCase();
    if (!errMsg.includes('nicht autorisiert')) {
      enqueuePendingAction(action, payload);
      showToast('Lokal gespeichert – wird bei nächster Verbindung nachsynchronisiert.', 'info');
    }
  }
  return res;
}

async function fetchInitialData() {
  if (!isUrlConfigured()) {
    setSyncStatus('offline', 'Lokal (Keine URL)');
    return;
  }

  setSyncStatus('syncing', 'Synchronisiere…');

  try {
    // Zuerst ausstehende lokale Aktionen (z.B. Kassenbucheinträge) hochladen
    await flushPendingSyncQueue();

    const sep = CONFIG.WEB_APP_URL.includes('?') ? '&' : '?';
    const res = await fetch(`${CONFIG.WEB_APP_URL}${sep}t=${Date.now()}`, {
      method: 'GET',
      redirect: 'follow',
    });

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    if (data && data.ok) {
      const remainingQueue = loadPendingSyncQueue();
      if (remainingQueue.length > 0) {
        setSyncStatus('error', `${remainingQueue.length} ausstehend`);
        showToast(`Lokal noch ${remainingQueue.length} ungesendete Aktion(en) – Server-Daten werden nach Sync übernommen.`, 'info');
      } else {
        mergeServerData(data);
        saveLocalState();
        setSyncStatus('ok', 'Synchronisiert');
        renderApp();
      }
    } else {
      throw new Error(data && data.error ? data.error : 'Ungültige Antwort');
    }
  } catch (err) {
    console.warn('Sync fehlgeschlagen, arbeite offline weiter:', err);
    setSyncStatus('offline', 'Offline (Lokal)');
  }
}

function mergeServerData(data) {
  // 1. Mitglieder abgleichen
  if (Array.isArray(data.mitglieder) && data.mitglieder.length > 0) {
    state.members = data.mitglieder.map((m) => {
      const name = m.Name;
      const existingLocal = state.members.find((localM) => String(localM.name).toLowerCase() === String(name).toLowerCase());
      const isCore = m.Stammbelegschaft !== undefined
        ? Boolean(m.Stammbelegschaft)
        : (existingLocal ? Boolean(existingLocal.isCoreMember) : isCoreMemberNameLocal(name));
      return {
        id: m.MitgliedID || m.ID || m.id || ('m_' + String(name).toLowerCase().replace(/[^a-z0-9]/g, '')),
        name,
        status: String(m.Status).toLowerCase() === 'pausiert' ? 'Pausiert' : 'Aktiv',
        offenEuro: roundCents(m.OffenEuro || 0),
        coffeeAbo: Boolean(m.KaffeeAbo),
        isCoreMember: isCore,
      };
    });
  }

  // 2. Getränke abgleichen
  if (Array.isArray(data.getraenke) && data.getraenke.length > 0) {
    state.drinks = data.getraenke.map((d) => ({
      id: d.GetraenkeID || d.ID || d.id || ('d_' + String(d.Sorte || d.Name).toLowerCase().replace(/[^a-z0-9]/g, '')),
      name: d.Sorte || d.Name,
      ek: roundCents(d.EK || 0),
      vk: roundCents(d.VK || 0),
      stock: parseInt(d.Bestand !== undefined ? d.Bestand : 0, 10),
      minStock: parseInt(d.MinBestand !== undefined ? d.MinBestand : 6, 10),
      active: d.Aktiv !== false,
    }));
  }

  // 3. Buchungen abgleichen
  if (Array.isArray(data.buchungen)) {
    state.bookings = data.buchungen.map((b) => ({
      buchungsId: b.BuchungsID,
      zeitstempel: b.Zeitstempel,
      mitgliedId: b.MitgliedID,
      mitgliedName: b.MitgliedName,
      sorte: b.Sorte,
      menge: parseInt(b.Menge || 1, 10),
      einzelpreisVK: roundCents(b.EinzelpreisVK || 0),
      gesamtVK: roundCents(b.GesamtVK || 0),
      quartal: b.Quartal,
      bezahltStatus: b.BezahltStatus || 'Offen',
    }));
  }

  // 4. Kassenbuch abgleichen
  if (Array.isArray(data.kassenbuch) && data.kassenbuch.length > 0) {
    state.cashEntries = data.kassenbuch.map((c) => {
      const cat = String(c.Kategorie || 'Sonstiges').trim() || 'Sonstiges';
      const isInit = String(c.EintragsID || '').trim().toLowerCase() === 'c_init' || cat.toLowerCase() === 'startsaldo';
      const typ = isInit || String(c.Typ || '').trim().toLowerCase() === 'einnahme' ? 'Einnahme' : 'Ausgabe';
      return {
        id: c.EintragsID,
        date: c.Zeitstempel,
        type: typ,
        category: cat,
        note: normalizeCashNote(c.Beschreibung, cat),
        amount: roundCents(Math.abs(Number(String(c.Betrag ?? 0).replace(',', '.')) || 0)),
        balance: roundCents(Number(String(c.Saldo ?? 0).replace(',', '.')) || 0),
        createdBy: c.ErstelltVon || 'Admin',
        memberId: c.MitgliedID || '',
        memberName: c.MitgliedName || '',
      };
    });
  }

  // 5. Einstellungen abgleichen
  if (data.einstellungen) {
    const e = data.einstellungen;
    if (e.Startsaldo !== undefined) {
      const parsedStart = Number(String(e.Startsaldo).replace(/[€\s]/g, '').replace(',', '.'));
      if (!isNaN(parsedStart) && parsedStart > 0) state.settings.startBalance = roundCents(parsedStart);
    }
    if (e.AktuellesQuartal) state.settings.currentQuarterName = e.AktuellesQuartal;
    if (e.KaffeeModus) state.settings.coffeeMode = e.KaffeeModus;
    if (e.KaffeePreis !== undefined) state.settings.coffeePrice = Number(e.KaffeePreis);
    if (e.KaffeePauschale !== undefined) state.settings.coffeeFlatRate = Number(e.KaffeePauschale);
    const pinFromSheet = e.AdminPIN ?? e.adminPin;
    if (pinFromSheet !== undefined && String(pinFromSheet).trim() !== '' && !String(pinFromSheet).includes('*')) {
      state.settings.adminPin = String(pinFromSheet).replace(/^[\`']+/, '').trim();
    }
  }

  // Salden aller Kassenbucheinträge konsistent ab Startsaldo neu berechnen
  recalculateLocalCashBalances();
}

async function sendActionToAppsScript(action, payload, options = {}) {
  if (!isUrlConfigured()) {
    console.log(`[Lokal] Aktion ausgeführt (${action}):`, payload);
    return { ok: true, offline: true };
  }

  setSyncStatus('syncing', 'Sende…');

  try {
    const res = await fetch(CONFIG.WEB_APP_URL, {
      method: 'POST',
      redirect: 'follow',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify({ action, payload }),
    });

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();

    if (json && json.ok) {
      setSyncStatus('ok', 'Synchronisiert');
      return json;
    } else {
      throw new Error(json && json.error ? json.error : 'Server meldete Fehler');
    }
  } catch (err) {
    console.error('Apps Script Fehler:', err);
    setSyncStatus('error', 'Sync-Fehler');
    if (!options.silentErrorToast) {
      showToast(`Sync-Hinweis: ${err.message}`, 'error');
    }
    return { ok: false, error: err.message };
  }
}

function setSyncStatus(stateType, label) {
  const btn = document.getElementById('sync-status-btn');
  const txt = document.getElementById('sync-status-text');
  if (!btn || !txt) return;

  btn.className = `sync-pill is-${stateType}`;
  txt.textContent = label;
}

// ============================================================================
// UI Rendering
// ============================================================================
function renderApp() {
  const kioskView = document.getElementById('kiosk-view');
  const adminView = document.getElementById('admin-view');
  const adminToggleBtn = document.getElementById('admin-toggle-btn');

  // Quartals-Anzeige im Header
  const quarterPills = document.querySelectorAll('.quarter-pill');
  quarterPills.forEach((p) => {
    p.textContent = state.settings.currentQuarterName || getQuarterLabel(new Date());
  });

  if (currentView === 'kiosk') {
    if (kioskView) kioskView.style.display = 'flex';
    if (adminView) adminView.style.display = 'none';

    if (adminToggleBtn) {
      if (adminSession) {
        adminToggleBtn.textContent = `⚙️ Admin (${adminSession.adminName})`;
        adminToggleBtn.classList.add('is-admin');
      } else {
        adminToggleBtn.textContent = '🔐 Admin';
        adminToggleBtn.classList.remove('is-admin');
      }
    }

    renderKioskView();
  } else {
    if (kioskView) kioskView.style.display = 'none';
    if (adminView) adminView.style.display = 'flex';

    if (adminToggleBtn) {
      adminToggleBtn.textContent = '← Zur Kasse';
      adminToggleBtn.classList.remove('is-admin');
    }

    renderAdminView();
  }
}

function renderKioskView() {
  // 1. Kassenstand und Offene Beträge berechnen
  const currentCash = calculateCurrentBalance();
  const heroCard = document.querySelector('.cash-hero-card');
  if (heroCard) {
    const totalOpen = state.members.reduce((sum, m) => sum + (Number(m.offenEuro) || 0), 0);
    heroCard.innerHTML = `
      <div class="kpi-label">Aktueller Kassenstand (Schicht 4)</div>
      <div class="kpi-value ${currentCash >= 0 ? 'is-positive' : 'is-negative'}">
        ${escapeHtml(formatEuro(currentCash))}
      </div>
      <div class="kpi-sub">
        Startsaldo <strong>${escapeHtml(formatEuro(state.settings.startBalance))}</strong> verankert · Ist / Haben: <strong>${escapeHtml(formatEuro(currentCash))}</strong> · Offene Beträge: <strong>${escapeHtml(formatEuro(totalOpen))}</strong>
      </div>
    `;
  }

  // 2. Dosenbestände aktualisieren
  const stockChipsContainer = document.querySelector('.stock-chips');
  if (stockChipsContainer) {
    stockChipsContainer.innerHTML = state.drinks
      .filter((d) => d.active !== false)
      .map((d) => {
        const isLow = d.stock <= d.minStock && d.stock > 0;
        const isEmpty = d.stock <= 0;
        const cls = isEmpty ? 'is-empty' : isLow ? 'is-low' : '';
        return `
          <div class="stock-chip ${cls}">
            <span>${escapeHtml(d.name)}</span>
            <span class="stock-badge">${d.stock} Stk · ${escapeHtml(formatEuro(d.vk))}</span>
          </div>
        `;
      })
      .join('');
  }

  // 3. Schnellbuchungsleiste aktualisieren
  const qtyDisplay = document.getElementById('quick-qty-display');
  if (qtyDisplay) {
    qtyDisplay.textContent = `${selectedQuantity} ${selectedQuantity === 1 ? 'Dose' : 'Dosen'}`;
  }

  const drinkRow = document.querySelector('.drink-selector-row');
  if (drinkRow) {
    drinkRow.innerHTML = state.drinks
      .filter((d) => d.active !== false)
      .map((d) => {
        const isSelected = d.name.toLowerCase() === selectedDrinkName.toLowerCase();
        const isEmpty = d.stock <= 0;
        return `
          <button
            type="button"
            class="quick-drink-btn ${isSelected ? 'is-selected' : ''}"
            data-action="select-quick-drink"
            data-drink="${escapeHtml(d.name)}"
            ${isEmpty ? 'disabled' : ''}
          >
            <span>🥤 ${escapeHtml(d.name)}</span>
            <small>${escapeHtml(formatEuro(d.vk))} · ${d.stock} da</small>
          </button>
        `;
      })
      .join('');
  }

  // 4. Mitglieder-Touch-Grid (Nur Mitglieder mit Status === "Aktiv")
  const memberGrid = document.querySelector('.member-grid');
  if (memberGrid) {
    const activeMembers = state.members.filter((m) => m.status === 'Aktiv');

    if (activeMembers.length === 0) {
      memberGrid.innerHTML = `
        <div class="card" style="grid-column: 1 / -1; text-align: center; padding: 24px;">
          Keine aktiven Mitglieder vorhanden. Bitte im Admin-Bereich unter "Schichtwechsel" aktivieren.
        </div>
      `;
    } else {
      memberGrid.innerHTML = activeMembers
        .map((m) => {
          const initials = getInitials(m.name);
          const hasOpen = m.offenEuro > 0;
          return `
            <button
              type="button"
              class="member-tile ${hasOpen ? 'has-open' : ''}"
              data-action="book-can-member"
              data-member-id="${escapeHtml(m.id)}"
            >
              <div class="member-tile-top">
                <span class="avatar">${escapeHtml(initials)}</span>
                <span class="badge badge-status-active">Aktiv</span>
              </div>
              <div style="width:100%;">
                <div class="member-name">${escapeHtml(m.name)}</div>
                <div class="member-open-amount">
                  Offen: ${escapeHtml(formatEuro(m.offenEuro))}
                </div>
              </div>
            </button>
          `;
        })
        .join('');
    }
  }
}

function renderAdminView() {
  const loginCard = document.getElementById('admin-login-card');
  const dashboard = document.getElementById('admin-dashboard');

  if (!adminSession) {
    if (loginCard) loginCard.style.display = 'block';
    if (dashboard) dashboard.style.display = 'none';

    const coreMembers = getCoreMembers();
    if (coreMembers.length > 0 && !coreMembers.some((m) => m.name.toLowerCase() === selectedAdmin.toLowerCase())) {
      selectedAdmin = coreMembers[0].name;
    }

    const pickerGrid = document.getElementById('admin-picker-grid') || document.querySelector('.admin-picker-grid');
    if (pickerGrid) {
      pickerGrid.innerHTML = coreMembers
        .map((m) => {
          const isSelected = m.name.toLowerCase() === selectedAdmin.toLowerCase();
          return `
            <button
              type="button"
              class="admin-select-btn ${isSelected ? 'is-selected' : ''}"
              data-admin-choice="${escapeHtml(m.name)}"
            >
              ${escapeHtml(m.name)}
            </button>
          `;
        })
        .join('');
    }

    const pinDisplay = document.getElementById('admin-pin-display');
    if (pinDisplay) {
      pinDisplay.textContent = enteredPin ? '•'.repeat(enteredPin.length) : '••••';
    }
  } else {
    if (loginCard) loginCard.style.display = 'none';
    if (dashboard) dashboard.style.display = 'block';

    // Tab-Buttons stylen
    const tabBtns = document.querySelectorAll('.tab-btn');
    tabBtns.forEach((b) => {
      if (b.dataset.tab === currentAdminTab) b.classList.add('is-active');
      else b.classList.remove('is-active');
    });

    renderAdminTabContent();
  }
}

function renderAdminTabContent() {
  const container = document.querySelector('#admin-dashboard .card');
  if (!container) return;

  switch (currentAdminTab) {
    case 'members':
      container.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px; flex-wrap:wrap; gap:8px;">
          <div>
            <h3 style="margin:0;">👥 Schichtwechsel &amp; Mitgliederstatus</h3>
            <p class="kpi-sub" style="margin:4px 0 0;">
              Nur "Aktiv" geschaltete Kollegen erscheinen in der Kiosk-Schnellbuchung.
            </p>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" data-action="admin-logout">🔒 Abmelden</button>
        </div>

        <form id="add-member-form" style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:14px; background:var(--surface-alt); padding:12px; border-radius:var(--radius-md); border:1px solid var(--border);">
          <input
            type="text"
            id="new-member-name"
            placeholder="Neuer Kollege (Nachname / Name)"
            required
            style="flex:1; min-width:200px; min-height:44px; border-radius:8px; border:1px solid var(--border); padding:8px 12px;"
          />
          <button type="submit" class="btn btn-primary btn-sm">＋ Kollege hinzufügen</button>
        </form>

        <div class="table-responsive">
          <table class="data-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Status</th>
                <th>Offener Saldo</th>
                <th>Aktion</th>
              </tr>
            </thead>
            <tbody>
              ${state.members
                .map((m) => {
                  const isActive = m.status === 'Aktiv';
                  return `
                    <tr>
                      <td>
                        <strong>${escapeHtml(m.name)}</strong>
                        ${m.isCoreMember ? '<span class="badge badge-status-paid" style="margin-left:6px; font-size:0.72rem;">Stamm</span>' : ''}
                      </td>
                      <td>
                        <span class="badge ${isActive ? 'badge-status-active' : 'badge-status-paused'}">
                          ${escapeHtml(m.status)}
                        </span>
                      </td>
                      <td>${escapeHtml(formatEuro(m.offenEuro))}</td>
                      <td>
                        <div style="display:inline-flex; gap:6px; flex-wrap:wrap;">
                          <button
                            type="button"
                            class="btn btn-secondary btn-sm"
                            data-action="rename-member"
                            data-member-id="${escapeHtml(m.id)}"
                          >
                            ✏️ Umbenennen
                          </button>
                          <button
                            type="button"
                            class="btn btn-sm ${isActive ? 'btn-secondary' : 'btn-primary'}"
                            data-action="toggle-member-status"
                            data-member-id="${escapeHtml(m.id)}"
                          >
                            ${isActive ? 'Auf Pausiert setzen' : 'Aktivieren'}
                          </button>
                          <button
                            type="button"
                            class="btn btn-danger btn-sm"
                            data-action="delete-member"
                            data-member-id="${escapeHtml(m.id)}"
                          >
                            🗑️ Löschen
                          </button>
                        </div>
                      </td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      `;
      break;

    case 'drinks': {
      const editDrink = editingDrinkId
        ? state.drinks.find((d) => String(d.id) === String(editingDrinkId))
        : null;
      container.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px; flex-wrap:wrap; gap:8px;">
          <div>
            <h3 style="margin:0;">📦 Getränke &amp; Wareneingang</h3>
            <p class="kpi-sub" style="margin:4px 0 0;">Pfandfreie Dosen nachfüllen, Preise (EK/VK) bearbeiten und leere Sorten (Bestand 0) löschen.</p>
          </div>
          <button type="button" class="btn btn-primary btn-sm" data-action="open-add-drink">＋ Neues Getränk</button>
        </div>

        ${editDrink ? `
          <div id="drink-edit-container" style="background:var(--surface-alt); padding:16px; border-radius:var(--radius-md); margin-bottom:16px; border:2px solid var(--primary);">
            <h4 style="margin:0 0 10px;">✏️ Getränk bearbeiten: ${escapeHtml(editDrink.name)}</h4>
            <form id="drink-edit-form" style="display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:10px;">
              <input type="hidden" id="edit-drink-id" value="${escapeHtml(editDrink.id)}" />
              <div>
                <label style="font-size:0.85rem; font-weight:700;">Sorte / Name</label>
                <input type="text" id="edit-drink-name" value="${escapeHtml(editDrink.name)}" required style="width:100%; min-height:44px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
              </div>
              <div>
                <label style="font-size:0.85rem; font-weight:700;">Einkaufspreis (EK €)</label>
                <input type="number" id="edit-drink-ek" step="0.01" min="0" value="${Number(editDrink.ek).toFixed(2)}" required style="width:100%; min-height:44px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
              </div>
              <div>
                <label style="font-size:0.85rem; font-weight:700;">Verkaufspreis (VK €)</label>
                <input type="number" id="edit-drink-vk" step="0.01" min="0" value="${Number(editDrink.vk).toFixed(2)}" required style="width:100%; min-height:44px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
              </div>
              <div>
                <label style="font-size:0.85rem; font-weight:700;">Bestand (Dosen)</label>
                <input type="number" id="edit-drink-stock" step="1" min="0" value="${parseInt(editDrink.stock, 10) || 0}" required style="width:100%; min-height:44px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
              </div>
              <div style="grid-column: 1 / -1; display:flex; gap:8px; flex-wrap:wrap;">
                <button type="submit" class="btn btn-primary btn-sm">💾 Änderungen speichern</button>
                <button type="button" class="btn btn-secondary btn-sm" data-action="cancel-edit-drink">Abbrechen</button>
              </div>
            </form>
          </div>
        ` : ''}

        <div class="table-responsive">
          <table class="data-table">
            <thead>
              <tr>
                <th>Sorte</th>
                <th>Bestand</th>
                <th>EK / VK</th>
                <th>Gewinn / Dose</th>
                <th>Aktionen &amp; Wareneingang</th>
              </tr>
            </thead>
            <tbody>
              ${state.drinks
                .map((d) => {
                  const profit = roundCents(d.vk - d.ek);
                  const canDelete = (parseInt(d.stock, 10) || 0) === 0;
                  return `
                    <tr>
                      <td><strong>${escapeHtml(d.name)}</strong></td>
                      <td>
                        <span class="badge ${d.stock <= d.minStock ? 'badge-warning' : 'badge-status-active'}">
                          ${d.stock} Dosen
                        </span>
                      </td>
                      <td>${escapeHtml(formatEuro(d.ek))} / ${escapeHtml(formatEuro(d.vk))}</td>
                      <td style="color:${profit >= 0 ? '#15803d' : '#991b1b'}; font-weight:700;">${profit >= 0 ? '+' : ''}${escapeHtml(formatEuro(profit))}</td>
                      <td>
                        <div style="display:inline-flex; gap:6px; flex-wrap:wrap;">
                          <button type="button" class="btn btn-secondary btn-sm" data-action="edit-drink" data-drink-id="${escapeHtml(d.id)}">✏️ Bearbeiten</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-action="restock-qty" data-drink-id="${escapeHtml(d.id)}" data-qty="6">+6</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-action="restock-qty" data-drink-id="${escapeHtml(d.id)}" data-qty="12">+12</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-action="restock-qty" data-drink-id="${escapeHtml(d.id)}" data-qty="24">+24</button>
                          <button
                            type="button"
                            class="btn btn-danger btn-sm"
                            data-action="delete-drink"
                            data-drink-id="${escapeHtml(d.id)}"
                            ${canDelete ? '' : 'disabled'}
                            title="${canDelete ? 'Getränk endgültig löschen' : 'Löschen nur möglich bei Bestand 0'}"
                          >
                            🗑️ Löschen
                          </button>
                        </div>
                      </td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      `;
      break;
    }

    case 'cashbook': {
      const currentCash = calculateCurrentBalance();
      const todayIso = new Date().toISOString().slice(0, 10);
      const defaultPerson1 = adminSession?.adminName || '';
      const memberOptionsHtml = state.members
        .map((m) => `<option value="${escapeHtml(m.name)}"></option>`)
        .join('');
      const editEntry = editingCashEntryId
        ? state.cashEntries.find((c) => String(c.id) === String(editingCashEntryId))
        : null;
      const editDateValue = editEntry && editEntry.date
        ? (String(editEntry.date).match(/^\d{4}-\d{2}-\d{2}/) ? String(editEntry.date).slice(0, 10) : todayIso)
        : todayIso;

      container.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px; flex-wrap:wrap; gap:8px;">
          <div>
            <h3 style="margin:0;">💶 Kassenbuch (Kassenbestand: ${escapeHtml(formatEuro(currentCash))})</h3>
            <p class="kpi-sub" style="margin:4px 0 0;">
              Startsaldo <strong>${escapeHtml(formatEuro(state.settings.startBalance))}</strong> verankert.
            </p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="btn btn-secondary btn-sm" data-action="rebuild-cashbook" title="Kassenbuch-Blatt im Google Sheet sauber neu aufbauen">🧹 Sheet neu aufbauen</button>
            <button type="button" class="btn btn-primary btn-sm" data-action="toggle-cash-count-form">🧮 Kassensturz (4-Augen)</button>
            <button type="button" class="btn btn-accent btn-sm" data-action="toggle-cash-form">＋ Ausgabe / Einnahme</button>
          </div>
        </div>

        ${editEntry ? `
          <div id="cash-edit-form-container" style="background:var(--surface-alt); padding:16px; border-radius:var(--radius-md); margin-bottom:16px; border:2px solid var(--primary);">
            <h4 style="margin:0 0 10px;">✏️ Kassenbucheintrag bearbeiten</h4>
            <form id="cash-edit-form" style="display:grid; grid-template-columns:repeat(auto-fit, minmax(165px, 1fr)); gap:10px;">
              <input type="hidden" id="edit-cash-id" value="${escapeHtml(editEntry.id)}" />
              <div>
                <label style="font-size:0.85rem; font-weight:700;">Datum</label>
                <input type="date" id="edit-cash-date" value="${escapeHtml(editDateValue)}" required style="width:100%; min-height:44px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
              </div>
              <div>
                <label style="font-size:0.85rem; font-weight:700;">Typ</label>
                <select id="edit-cash-typ" style="width:100%; min-height:44px; border-radius:8px; border:1px solid var(--border); padding:8px;">
                  <option value="Ausgabe" ${String(editEntry.type).toLowerCase() !== 'einnahme' ? 'selected' : ''}>Ausgabe</option>
                  <option value="Einnahme" ${String(editEntry.type).toLowerCase() === 'einnahme' ? 'selected' : ''}>Einnahme</option>
                </select>
              </div>
              <div>
                <label style="font-size:0.85rem; font-weight:700;">Kategorie</label>
                <input type="text" id="edit-cash-kategorie" list="edit-cash-cat-list" value="${escapeHtml(editEntry.category)}" required style="width:100%; min-height:44px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
                <datalist id="edit-cash-cat-list">
                  <option value="Küchenutensilien, Backpapier, Töpfe"></option>
                  <option value="Getränkeeinkauf"></option>
                  <option value="Getränkegewinn"></option>
                  <option value="Kassensturz (4-Augen)"></option>
                  <option value="Sonstiges"></option>
                </datalist>
              </div>
              <div>
                <label style="font-size:0.85rem; font-weight:700;">Betrag in €</label>
                <input type="number" id="edit-cash-betrag" step="0.01" min="0" value="${Number(editEntry.amount || 0).toFixed(2)}" required style="width:100%; min-height:44px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
              </div>
              <div style="grid-column: 1 / -1;">
                <label style="font-size:0.85rem; font-weight:700;">Beschreibung / Verwendungszweck</label>
                <input type="text" id="edit-cash-beschreibung" value="${escapeHtml(editEntry.note)}" required style="width:100%; min-height:44px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
              </div>
              <div style="grid-column: 1 / -1; display:flex; gap:8px; flex-wrap:wrap;">
                <button type="submit" class="btn btn-primary btn-sm">💾 Änderungen speichern</button>
                <button type="button" class="btn btn-secondary btn-sm" data-action="cancel-edit-cash">Abbrechen</button>
              </div>
            </form>
          </div>
        ` : ''}

        <!-- Dialog/Formular: Bargeld-Kassensturz im Vier-Augen-Prinzip -->
        <div id="cash-count-form-container" style="display:none; background:var(--surface-alt); padding:16px; border-radius:var(--radius-md); margin-bottom:16px; border:2px solid var(--primary);">
          <h4 style="margin:0 0 6px;">🧮 Bargeld-Kassensturz (4-Augen-Prinzip)</h4>
          <p class="kpi-sub" style="margin:0 0 12px;">
            Gezählten Bargeldbetrag der Geldkassette erfassen. Aktueller Soll-Bestand: <strong>${escapeHtml(formatEuro(currentCash))}</strong>
          </p>
          <form id="cash-count-form" style="display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:10px;">
            <datalist id="cash-count-members-list">${memberOptionsHtml}</datalist>
            <div>
              <label style="font-size:0.85rem; font-weight:700;">Gezählter Bargeldbetrag (€)</label>
              <input type="number" id="cash-count-amount" step="0.01" min="0" value="${currentCash.toFixed(2)}" required style="width:100%; min-height:48px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
            </div>
            <div>
              <label style="font-size:0.85rem; font-weight:700;">Datum</label>
              <input type="date" id="cash-count-date" value="${todayIso}" required style="width:100%; min-height:48px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
            </div>
            <div>
              <label style="font-size:0.85rem; font-weight:700;">Prüfer 1 (Person 1) *</label>
              <input type="text" id="cash-count-person1" list="cash-count-members-list" value="${escapeHtml(defaultPerson1)}" placeholder="Name Prüfer 1" required style="width:100%; min-height:48px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
            </div>
            <div>
              <label style="font-size:0.85rem; font-weight:700;">Prüfer 2 (Person 2) *</label>
              <input type="text" id="cash-count-person2" list="cash-count-members-list" placeholder="Name Prüfer 2" required style="width:100%; min-height:48px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
            </div>
            <div style="grid-column: 1 / -1;">
              <label style="font-size:0.85rem; font-weight:700;">Bemerkung (optional)</label>
              <input type="text" id="cash-count-note" placeholder="z. B. Monatsabschluss Geldkassette" style="width:100%; min-height:44px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
            </div>
            <div id="cash-count-preview" style="grid-column: 1 / -1; font-size:0.9rem; font-weight:700; padding:8px 12px; border-radius:8px; background:var(--surface); border:1px solid var(--border);">
              Differenz zum Soll-Bestand: 0,00 €
            </div>
            <div style="grid-column: 1 / -1; display:flex; gap:8px; flex-wrap:wrap;">
              <button type="submit" class="btn btn-primary">✓ Kassensturz übernehmen &amp; protokollieren</button>
              <button type="button" class="btn btn-secondary" data-action="toggle-cash-count-form">Abbrechen</button>
            </div>
          </form>
        </div>

        <!-- Formular zum Hinzufügen von Ausgaben / Einnahmen -->
        <div id="cash-entry-form-container" style="display:none; background:var(--surface-alt); padding:16px; border-radius:var(--radius-md); margin-bottom:16px; border:1px solid var(--border);">
          <h4 style="margin:0 0 10px;">Neuer Kassenbucheintrag</h4>
          <form id="cash-entry-form" style="display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:10px;">
            <div>
              <label style="font-size:0.85rem; font-weight:700;">Typ</label>
              <select id="cash-typ" style="width:100%; min-height:48px; border-radius:8px; border:1px solid var(--border); padding:8px;">
                <option value="Ausgabe">Ausgabe</option>
                <option value="Einnahme">Einnahme</option>
              </select>
            </div>
            <div>
              <label style="font-size:0.85rem; font-weight:700;">Kategorie</label>
              <select id="cash-kategorie" style="width:100%; min-height:48px; border-radius:8px; border:1px solid var(--border); padding:8px;">
                <option value="Küchenutensilien, Backpapier, Töpfe">Küchenutensilien, Backpapier, Töpfe</option>
                <option value="Auslage / Leihgabe an Mitglied">Auslage / Leihgabe an Mitglied</option>
                <option value="Getränkeeinkauf">Getränkeeinkauf</option>
                <option value="Getränkegewinn">Getränkegewinn</option>
                <option value="Sonstiges">Sonstiges</option>
              </select>
            </div>
            <div>
              <label style="font-size:0.85rem; font-weight:700;">Betrag in €</label>
              <input type="number" id="cash-betrag" step="0.01" min="0.01" placeholder="z. B. 14.99" required style="width:100%; min-height:48px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
            </div>
            <div>
              <label style="font-size:0.85rem; font-weight:700;">Betroffenes Mitglied (optional, z. B. Leihgabe/Entnahme)</label>
              <select id="cash-mitglied" style="width:100%; min-height:48px; border-radius:8px; border:1px solid var(--border); padding:8px;">
                <option value="">— Kein Mitglied —</option>
                ${state.members
                  .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)} (Offen: ${escapeHtml(formatEuro(m.offenEuro))})</option>`)
                  .join('')}
              </select>
            </div>
            <div style="grid-column: 1 / -1;">
              <label style="font-size:0.85rem; font-weight:700;">Beschreibung / Zweck</label>
              <input type="text" id="cash-beschreibung" placeholder="z. B. 3er Pack Backpapier &amp; Bratpfanne" required style="width:100%; min-height:48px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
            </div>
            <div style="grid-column: 1 / -1; display:flex; gap:8px;">
              <button type="submit" class="btn btn-primary">Eintrag speichern</button>
              <button type="button" class="btn btn-secondary" data-action="toggle-cash-form">Abbrechen</button>
            </div>
          </form>
        </div>

        <div class="table-responsive">
          <table class="data-table">
            <thead>
              <tr>
                <th>Datum</th>
                <th>Typ</th>
                <th>Kategorie</th>
                <th>Beschreibung</th>
                <th>Betrag</th>
                <th>Saldo</th>
                <th>Erstellt von</th>
                <th>Aktionen</th>
              </tr>
            </thead>
            <tbody>
              ${state.cashEntries
                .slice()
                .reverse()
                .map((c) => {
                  const isEinnahme = String(c.type).toLowerCase() === 'einnahme';
                  const amountRounded = roundCents(Math.abs(Number(c.amount) || 0));
                  const isZero = amountRounded === 0;
                  const amountColor = isZero ? 'var(--text-muted)' : (isEinnahme ? '#15803d' : '#991b1b');
                  const displayNote = normalizeCashNote(c.note, c.category);
                  const isProtected = isProtectedCashEntry(c);
                  return `
                    <tr>
                      <td>${escapeHtml(formatDate(c.date))}</td>
                      <td>
                        <span class="badge ${isEinnahme ? 'badge-status-active' : 'badge-danger'}">
                          ${escapeHtml(c.type)}
                        </span>
                      </td>
                      <td>${escapeHtml(c.category)}</td>
                      <td>${escapeHtml(displayNote)}</td>
                      <td style="font-weight:700; color:${amountColor};">
                        ${escapeHtml(formatSignedCashEuro(c.type, amountRounded))}
                      </td>
                      <td><strong>${escapeHtml(formatEuro(c.balance))}</strong></td>
                      <td><small>${escapeHtml(c.createdBy || 'Admin')}</small></td>
                      <td>
                        ${isProtected ? '<span class="badge badge-muted">System</span>' : `
                          <div style="display:inline-flex; gap:6px; flex-wrap:nowrap;">
                            <button type="button" class="btn btn-secondary btn-sm" data-action="edit-cash-entry" data-cash-id="${escapeHtml(c.id)}" title="Eintrag bearbeiten">✏️</button>
                            <button type="button" class="btn btn-danger btn-sm" data-action="delete-cash-entry" data-cash-id="${escapeHtml(c.id)}" title="Eintrag löschen">🗑️</button>
                          </div>
                        `}
                      </td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      `;
      break;
    }

    case 'settings':
      container.innerHTML = `
        <h3>☕ Kaffee-Modus &amp; Einstellungen</h3>
        <p class="kpi-sub">Definiere, wie der Kaffee in Schicht 4 abgerechnet wird.</p>

        <form id="coffee-settings-form" style="display:flex; flex-direction:column; gap:16px; max-width:480px; margin-top:16px;">
          <div>
            <label style="display:block; font-weight:700; margin-bottom:6px;">Kaffee-Abrechnungsmodus</label>
            <select id="setting-coffee-mode" style="width:100%; min-height:48px; border-radius:8px; border:1px solid var(--border); padding:8px;">
              <option value="Sponsor" ${state.settings.coffeeMode === 'Sponsor' ? 'selected' : ''}>Sponsor (Kostenlos gesponsert für alle)</option>
              <option value="Pauschale" ${state.settings.coffeeMode === 'Pauschale' ? 'selected' : ''}>Pauschale (Monats-/Quartalsabo)</option>
              <option value="Einzel" ${state.settings.coffeeMode === 'Einzel' ? 'selected' : ''}>Einzel (Pro Tasse abgerechnet)</option>
            </select>
          </div>

          <div>
            <label style="display:block; font-weight:700; margin-bottom:6px;">Kaffeepreis pro Tasse (bei Einzelabrechnung)</label>
            <input type="number" id="setting-coffee-price" step="0.05" min="0.10" value="${state.settings.coffeePrice}" style="width:100%; min-height:48px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
          </div>

          <div>
            <label style="display:block; font-weight:700; margin-bottom:6px;">Kaffeepauschale (bei Pauschal-Abo)</label>
            <input type="number" id="setting-coffee-flatrate" step="0.50" min="1.00" value="${state.settings.coffeeFlatRate}" style="width:100%; min-height:48px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
          </div>

          <button type="submit" class="btn btn-primary">Einstellungen speichern</button>
        </form>

        <hr style="margin:28px 0; border:none; border-top:1px solid var(--border);" />

        <h3>🔐 Eigene Admin-PIN ändern (${escapeHtml(adminSession?.adminName || '')})</h3>
        <p class="kpi-sub">Jedes Stammmitglied besitzt eine eigene 4-stellige PIN (Start-PIN: 2027).</p>

        <form id="admin-pin-change-form" style="display:flex; flex-direction:column; gap:14px; max-width:480px; margin-top:14px;">
          <div>
            <label style="display:block; font-weight:700; margin-bottom:6px;">Aktuelle PIN</label>
            <input type="password" id="pin-current" inputmode="numeric" maxlength="4" pattern="\\d{4}" placeholder="••••" required style="width:100%; min-height:48px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
          </div>
          <div>
            <label style="display:block; font-weight:700; margin-bottom:6px;">Neue PIN (genau 4 Ziffern)</label>
            <input type="password" id="pin-new" inputmode="numeric" maxlength="4" pattern="\\d{4}" placeholder="z. B. 1234" required style="width:100%; min-height:48px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
          </div>
          <div>
            <label style="display:block; font-weight:700; margin-bottom:6px;">Neue PIN bestätigen</label>
            <input type="password" id="pin-confirm" inputmode="numeric" maxlength="4" pattern="\\d{4}" placeholder="z. B. 1234" required style="width:100%; min-height:48px; border-radius:8px; border:1px solid var(--border); padding:8px;" />
          </div>
          <button type="submit" class="btn btn-accent">🔑 Eigene PIN speichern</button>
        </form>
      `;
      break;

    case 'quarter':
      const qName = state.settings.currentQuarterName || getQuarterLabel(new Date());
      const qBookings = state.bookings.filter((b) => String(b.quartal).trim() === qName.trim());
      const qTotalAmount = qBookings.reduce((sum, b) => sum + (Number(b.gesamtVK) || 0), 0);

      container.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px; flex-wrap:wrap; gap:8px;">
          <div>
            <h3 style="margin:0;">📊 Quartalsabrechnung (${escapeHtml(qName)})</h3>
            <p class="kpi-sub" style="margin:4px 0 0;">
              Gesamter Dosenumsatz dieses Quartal: <strong>${escapeHtml(formatEuro(qTotalAmount))}</strong> (${qBookings.length} Buchungen).
            </p>
          </div>
          <div style="display:flex; gap:8px;">
            <button type="button" class="btn btn-secondary btn-sm" data-action="export-csv">📥 CSV herunterladen</button>
            <button type="button" class="btn btn-accent btn-sm" data-action="settle-quarter-now">✓ Quartal abschließen</button>
          </div>
        </div>

        <div class="table-responsive">
          <table class="data-table">
            <thead>
              <tr>
                <th>Mitglied</th>
                <th>Offener Saldo</th>
                <th>Dosen gebucht (${escapeHtml(qName)})</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              ${state.members
                .map((m) => {
                  const memberBookings = qBookings.filter((b) => b.mitgliedId === m.id || b.mitgliedName === m.name);
                  const isSettled = m.offenEuro <= 0;
                  return `
                    <tr>
                      <td>
                        <strong>${escapeHtml(m.name)}</strong>
                        ${m.isCoreMember ? '<span class="badge badge-status-paid" style="margin-left:6px; font-size:0.72rem;">Stamm</span>' : ''}
                      </td>
                      <td>${escapeHtml(formatEuro(m.offenEuro))}</td>
                      <td>${memberBookings.length} Dosen</td>
                      <td>
                        <span class="badge ${isSettled ? 'badge-status-paid' : 'badge-status-open'}">
                          ${isSettled ? 'Bezahlt' : 'Offen'}
                        </span>
                      </td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      `;
      break;
  }
}

// ============================================================================
// Event-Handling & Interaktionen
// ============================================================================
function initUIEvents() {
  document.addEventListener('submit', (e) => {
    if (e.target && e.target.id === 'add-member-form') {
      e.preventDefault();
      const input = document.getElementById('new-member-name');
      const name = input ? input.value.trim() : '';
      if (!name) return;
      const newId = 'm_' + Date.now();
      const newMember = {
        id: newId,
        name,
        status: 'Aktiv',
        offenEuro: 0,
        coffeeAbo: false,
        isCoreMember: false,
      };
      state.members.push(newMember);
      saveLocalState();
      renderAdminTabContent();
      renderKioskView();
      showToast(`Kollege "${name}" hinzugefügt.`, 'success');
      if (typeof syncActionWithQueue === 'function') {
        const auth = getActiveAdminAuth();
        syncActionWithQueue('addMember', {
          ...auth,
          mitgliedId: newId,
          name,
          status: 'Aktiv',
          isCoreMember: false,
        }).then((res) => {
          if (res && res.ok && res.result && res.result.mitgliedId && res.result.mitgliedId !== newMember.id) {
            newMember.id = res.result.mitgliedId;
            if (res.result.status) newMember.status = res.result.status;
            saveLocalState();
            renderAdminTabContent();
            renderKioskView();
          }
        });
      }
    }
  });

  document.addEventListener('click', (e) => {
    const target = e.target.closest('[data-action], [data-admin-choice], [data-pin]');
    if (!target) return;

    // 1. Admin PIN-Login & Ziffernblock
    if (target.dataset.adminChoice) {
      selectedAdmin = target.dataset.adminChoice;
      renderAdminView();
      return;
    }

    if (target.dataset.pin) {
      handlePinInput(target.dataset.pin);
      return;
    }

    const action = target.dataset.action;

    // 2. View Wechsel (Kiosk / Admin)
    if (action === 'open-admin') {
      currentView = 'admin';
      renderApp();
      return;
    }

    if (action === 'go-kiosk') {
      currentView = 'kiosk';
      renderApp();
      return;
    }

    if (action === 'admin-logout') {
      saveAdminSession(null);
      enteredPin = '';
      currentView = 'kiosk';
      showToast('Admin abgemeldet.', 'info');
      renderApp();
      return;
    }

    // 3. Tab-Umschaltung im Adminbereich
    if (action === 'switch-admin-tab') {
      currentAdminTab = target.dataset.tab;
      renderAdminView();
      return;
    }

    // 4. Kiosk Schnellbuchung Mengenauswahl (+ / -)
    if (action === 'increment-qty') {
      selectedQuantity = Math.min(10, selectedQuantity + 1);
      renderKioskView();
      return;
    }

    if (action === 'decrement-qty') {
      selectedQuantity = Math.max(1, selectedQuantity - 1);
      renderKioskView();
      return;
    }

    if (action === 'select-quick-drink') {
      selectedDrinkName = target.dataset.drink;
      renderKioskView();
      return;
    }

    // 5. 1-Klick-Buchung einer Dose auf Mitglieder-Kachel
    if (action === 'book-can-member') {
      const memberId = target.dataset.memberId;
      handle1ClickBooking(memberId);
      return;
    }

    // 6. 8-Sekunden-Undo Storno
    if (action === 'undo-booking') {
      const bId = target.dataset.bookingId;
      handleUndoBooking(bId);
      return;
    }

    // 7. Manuelle Synchronisation
    if (action === 'sync-now') {
      fetchInitialData();
      return;
    }

    // 8. Admin: Mitglied Status togglen (Aktiv / Pausiert)
    if (action === 'toggle-member-status') {
      const mId = target.dataset.memberId;
      handleToggleMemberStatus(mId);
      return;
    }

    // 9. Admin: Wareneingang Schnellbuchung (+6 / +12 / +24)
    if (action === 'restock-qty') {
      const dId = target.dataset.drinkId;
      const qty = parseInt(target.dataset.qty, 10);
      handleRestockDrink(dId, qty);
      return;
    }

    // 9a. Admin: Kollege umbenennen
    if (action === 'rename-member') {
      const mId = target.dataset.memberId;
      const member = state.members.find((item) => String(item.id) === String(mId));
      if (!member) return;
      const nextName = prompt('Neuer Name für Kollege/Kollegin:', member.name);
      if (nextName === null) return;
      const trimmed = nextName.trim();
      if (!trimmed || trimmed === member.name) return;
      const oldName = member.name;
      member.name = trimmed;
      saveLocalState();
      renderAdminTabContent();
      renderKioskView();
      showToast(`Name geändert: ${oldName} → ${trimmed}`, 'success');
      if (typeof syncActionWithQueue === 'function') {
        syncActionWithQueue('renameMember', {
          ...getActiveAdminAuth(),
          mitgliedId: member.id,
          oldName,
          name: trimmed,
        });
      }
      return;
    }

    // 9a-2. Admin: Kollege komplett löschen
    if (action === 'delete-member') {
      const mId = target.dataset.memberId;
      const memberIndex = state.members.findIndex((item) => String(item.id) === String(mId));
      if (memberIndex === -1) return;
      const member = state.members[memberIndex];
      const openAmount = roundCents(member.offenEuro || 0);

      let confirmMsg = `Möchtest du "${member.name}" wirklich komplett löschen?\n\nBestehende Buchungen und Kassenbucheinträge bleiben erhalten.`;
      if (openAmount > 0) {
        confirmMsg = `⚠️ ACHTUNG: "${member.name}" hat noch einen offenen Betrag von ${formatEuro(openAmount)}!\n\nMöchtest du dieses Mitglied trotzdem endgültig löschen?\n(Bestehende Buchungen und Kassenbucheinträge bleiben erhalten.)`;
      }

      if (!confirm(confirmMsg)) return;

      state.members.splice(memberIndex, 1);
      saveLocalState();
      renderAdminTabContent();
      renderKioskView();
      showToast(`Mitglied "${member.name}" gelöscht.`, 'info');

      syncActionWithQueue('deleteMember', {
        ...getActiveAdminAuth(),
        mitgliedId: member.id,
        name: member.name,
      });
      return;
    }

    // 9b. Admin: Getränk bearbeiten (EK, VK, Name, Bestand)
    if (action === 'edit-drink') {
      editingDrinkId = target.dataset.drinkId;
      renderAdminTabContent();
      return;
    }

    if (action === 'cancel-edit-drink') {
      editingDrinkId = null;
      renderAdminTabContent();
      return;
    }

    // 9b-2. Admin: Getränk löschen (nur bei Bestand 0)
    if (action === 'delete-drink') {
      handleDeleteDrink(target.dataset.drinkId);
      return;
    }

    // 9b-3. Admin: Getränkenamen ändern (Legacy-Button)
    if (action === 'rename-drink') {
      const dId = target.dataset.drinkId;
      const drink = state.drinks.find((item) => String(item.id) === String(dId));
      if (!drink) return;
      const nextName = prompt('Neuer Getränkename:', drink.name);
      if (nextName === null) return;
      const trimmed = nextName.trim();
      if (!trimmed || trimmed === drink.name) return;
      const oldName = drink.name;
      drink.name = trimmed;
      if (selectedDrinkName === oldName) {
        selectedDrinkName = trimmed;
      }
      saveLocalState();
      renderAdminTabContent();
      renderKioskView();
      showToast(`Getränk umbenannt: ${oldName} → ${trimmed}`, 'success');
      if (typeof sendActionToAppsScript === 'function') {
        sendActionToAppsScript('renameDrink', {
          ...getActiveAdminAuth(),
          drinkId: drink.id,
          oldName,
          name: trimmed,
        });
      }
      return;
    }

    // 9c. Admin: Neues Getränk hinzufügen
    if (action === 'open-add-drink') {
      const nameInput = prompt('Name der neuen Getränkesorte (z. B. Fanta):');
      if (nameInput === null) return;
      const name = nameInput.trim();
      if (!name) return;
      const existing = state.drinks.find((d) => d.name.toLowerCase() === name.toLowerCase());
      if (existing) {
        showToast(`Getränk "${existing.name}" existiert bereits.`, 'error');
        return;
      }
      const ekInput = prompt(`Einkaufspreis (EK) für "${name}" in €:`, '0.55');
      if (ekInput === null) return;
      const vkInput = prompt(`Verkaufspreis (VK) für "${name}" in €:`, '1.00');
      if (vkInput === null) return;
      const stockInput = prompt(`Startbestand für "${name}" (Dosen):`, '24');
      if (stockInput === null) return;

      const ek = roundCents(parseFloat(ekInput.replace(',', '.')) || 0.55);
      const vk = roundCents(parseFloat(vkInput.replace(',', '.')) || 1.00);
      const stock = Math.max(0, parseInt(stockInput, 10) || 0);
      const newDrinkId = 'd_' + name.toLowerCase().replace(/[^a-z0-9]/g, '');

      const newDrink = {
        id: newDrinkId,
        name,
        ek,
        vk,
        stock,
        minStock: 6,
        active: true,
      };
      state.drinks.push(newDrink);
      saveLocalState();
      renderAdminTabContent();
      renderKioskView();
      showToast(`Getränk "${name}" hinzugefügt.`, 'success');

      syncActionWithQueue('addOrUpdateDrink', {
        ...getActiveAdminAuth(),
        id: newDrinkId,
        getraenkeId: newDrinkId,
        sorte: name,
        name,
        ek,
        vk,
        bestand: stock,
        minBestand: 6,
        aktiv: true,
      });
      return;
    }

    // 10. Admin: Kassenbuch Formular aufklappen
    if (action === 'toggle-cash-form') {
      const formBox = document.getElementById('cash-entry-form-container');
      const countBox = document.getElementById('cash-count-form-container');
      if (countBox) countBox.style.display = 'none';
      if (formBox) {
        formBox.style.display = formBox.style.display === 'none' ? 'block' : 'none';
      }
      return;
    }

    // 10b. Admin: Kassensturz (4-Augen-Prinzip) Formular aufklappen
    if (action === 'toggle-cash-count-form') {
      const countBox = document.getElementById('cash-count-form-container');
      const formBox = document.getElementById('cash-entry-form-container');
      if (formBox) formBox.style.display = 'none';
      if (countBox) {
        countBox.style.display = countBox.style.display === 'none' ? 'block' : 'none';
      }
      return;
    }

    // 10c. Admin: Kassenbuch-Eintrag bearbeiten / abbrechen / löschen / Sheet neu aufbauen
    if (action === 'edit-cash-entry') {
      const cashId = target.dataset.cashId;
      const entry = state.cashEntries.find((c) => String(c.id) === String(cashId));
      if (!entry || isProtectedCashEntry(entry)) {
        showToast('System-Startsaldo kann nicht bearbeitet werden.', 'error');
        return;
      }
      editingCashEntryId = entry.id;
      renderAdminTabContent();
      return;
    }

    if (action === 'cancel-edit-cash') {
      editingCashEntryId = null;
      renderAdminTabContent();
      return;
    }

    if (action === 'delete-cash-entry') {
      handleDeleteCashEntry(target.dataset.cashId);
      return;
    }

    if (action === 'rebuild-cashbook') {
      handleRebuildCashbook();
      return;
    }

    // 11. Admin: Quartalsabrechnung abschließen
    if (action === 'settle-quarter-now') {
      handleSettleQuarter();
      return;
    }

    // 12. Admin: CSV Export
    if (action === 'export-csv') {
      handleExportCsv();
      return;
    }
  });

  // Live-Vorschau beim Kassensturz
  document.addEventListener('input', (e) => {
    if (e.target && e.target.id === 'cash-count-amount') {
      const preview = document.getElementById('cash-count-preview');
      if (!preview) return;
      const currentCash = calculateCurrentBalance();
      const counted = parseFloat(String(e.target.value).replace(',', '.'));
      if (isNaN(counted) || counted < 0) {
        preview.textContent = 'Bitte einen gültigen Bargeldbetrag eingeben.';
        return;
      }
      const diff = roundCents(counted - currentCash);
      const sign = diff > 0 ? '+' : '';
      preview.textContent = `Soll: ${formatEuro(currentCash)} → Gezählt: ${formatEuro(counted)} | Differenz: ${sign}${formatEuro(diff)}`;
    }
  });

  // Formular-Submits delegieren
  document.addEventListener('submit', (e) => {
    if (e.target.id === 'cash-entry-form') {
      e.preventDefault();
      handleCashEntrySubmit();
    } else if (e.target.id === 'cash-edit-form') {
      e.preventDefault();
      handleCashEditSubmit();
    } else if (e.target.id === 'cash-count-form') {
      e.preventDefault();
      handleCashCountSubmit();
    } else if (e.target.id === 'drink-edit-form') {
      e.preventDefault();
      handleDrinkEditSubmit();
    } else if (e.target.id === 'coffee-settings-form') {
      e.preventDefault();
      handleCoffeeSettingsSubmit();
    } else if (e.target.id === 'admin-pin-change-form') {
      e.preventDefault();
      handleChangeAdminPinSubmit();
    }
  });
}

// ============================================================================
// Geschäftslogik: 1-Klick-Buchung & 8-Sekunden-Rückgängig
// ============================================================================
function handle1ClickBooking(memberId) {
  const nowMs = Date.now();
  const lastTapMs = lastBookingTapByMember.get(String(memberId)) || 0;
  if (nowMs - lastTapMs < 600) {
    return;
  }
  lastBookingTapByMember.set(String(memberId), nowMs);

  const member = state.members.find((m) => m.id === memberId);
  if (!member) {
    showToast('Mitglied nicht gefunden.', 'error');
    return;
  }

  const drink = state.drinks.find(
    (d) => d.name.toLowerCase() === selectedDrinkName.toLowerCase() && d.active !== false
  );

  if (!drink) {
    showToast('Getränkesorte nicht gefunden.', 'error');
    return;
  }

  const qty = selectedQuantity || 1;

  if (drink.stock < qty) {
    showToast(`${drink.name} ist leider ausverkauft (Bestand: ${drink.stock})!`, 'error');
    return;
  }

  // 1. Lokalen Zustand sofort aktualisieren (Optimistic UI)
  drink.stock -= qty;
  const gesamtVK = roundCents(drink.vk * qty);
  member.offenEuro = roundCents(member.offenEuro + gesamtVK);

  const bookingId = 'b_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  const nowIso = new Date().toISOString();
  const currentQuarter = state.settings.currentQuarterName || getQuarterLabel(new Date());

  const booking = {
    buchungsId: bookingId,
    zeitstempel: nowIso,
    mitgliedId: member.id,
    mitgliedName: member.name,
    sorte: drink.name,
    menge: qty,
    einzelpreisVK: drink.vk,
    gesamtVK: gesamtVK,
    quartal: currentQuarter,
    bezahltStatus: 'Offen',
  };

  state.bookings.unshift(booking);
  saveLocalState();
  renderKioskView();

  // 2. An Google Apps Script senden (inkl. Offline-Queue)
  syncActionWithQueue('bookDrink', {
    buchungsId: bookingId,
    mitgliedId: member.id,
    drinkId: drink.id,
    sorte: drink.name,
    menge: qty,
    zeitstempel: nowIso,
    quartal: currentQuarter,
  });

  // 3. 8-Sekunden-Rückgängig-Banner einblenden
  showUndoBanner({
    bookingId: bookingId,
    message: `✓ ${qty}× ${drink.name} (${formatEuro(gesamtVK)}) für ${member.name} gebucht`,
    sub: `Bestand um ${qty} reduziert · Fehl-Tipp? 8 Sekunden Zeit zum Rückgängigmachen.`,
  });
}

function handleUndoBooking(bookingId) {
  if (undoTimerId) clearTimeout(undoTimerId);
  if (undoIntervalId) clearInterval(undoIntervalId);
  hideUndoBanner();

  const bookingIndex = state.bookings.findIndex((b) => b.buchungsId === bookingId);
  if (bookingIndex === -1) {
    showToast('Buchung nicht gefunden.', 'error');
    return;
  }

  const booking = state.bookings[bookingIndex];

  // 1. Bestand und Saldo lokal zurücksetzen
  const drink = state.drinks.find((d) => d.name.toLowerCase() === booking.sorte.toLowerCase());
  if (drink) {
    drink.stock += booking.menge;
  }

  const member = state.members.find(
    (m) => m.id === booking.mitgliedId || m.name === booking.mitgliedName
  );
  if (member) {
    member.offenEuro = Math.max(0, roundCents(member.offenEuro - booking.gesamtVK));
  }

  booking.bezahltStatus = 'Storniert';
  saveLocalState();
  renderKioskView();

  // 2. An Google Apps Script senden (inkl. Offline-Queue)
  syncActionWithQueue('undoBooking', { buchungsId: bookingId });

  showToast(`✓ Buchung von ${booking.mitgliedName} (${booking.sorte}) storniert.`, 'success');
}

function showUndoBanner({ bookingId, message, sub }) {
  if (undoTimerId) clearTimeout(undoTimerId);
  if (undoIntervalId) clearInterval(undoIntervalId);

  const undoLayer = document.getElementById('undo-layer');
  if (!undoLayer) return;

  let remainingSec = 8;

  undoLayer.innerHTML = `
    <div class="undo-banner" role="status" aria-live="polite">
      <div class="undo-banner-body">
        <div>
          <div class="undo-message">${escapeHtml(message)}</div>
          <div class="undo-sub">${escapeHtml(sub)}</div>
        </div>
        <button
          id="undo-action-btn"
          type="button"
          class="undo-btn"
          data-action="undo-booking"
          data-booking-id="${escapeHtml(bookingId)}"
        >
          Rückgängig (8s)
        </button>
      </div>
      <div class="undo-progress">
        <div class="undo-progress-bar"></div>
      </div>
    </div>
  `;

  undoIntervalId = setInterval(() => {
    remainingSec -= 1;
    const btn = document.getElementById('undo-action-btn');
    if (btn && remainingSec > 0) {
      btn.textContent = `Rückgängig (${remainingSec}s)`;
    }
  }, 1000);

  undoTimerId = setTimeout(() => {
    hideUndoBanner();
  }, 8000);
}

function hideUndoBanner() {
  if (undoTimerId) clearTimeout(undoTimerId);
  if (undoIntervalId) clearInterval(undoIntervalId);
  undoTimerId = null;
  undoIntervalId = null;

  const undoLayer = document.getElementById('undo-layer');
  if (undoLayer) undoLayer.innerHTML = '';
}

// ============================================================================
// Admin-Logik & Berechtigungsprüfung
// ============================================================================
function handlePinInput(val) {
  if (val === 'clear') {
    enteredPin = '';
  } else if (val === 'enter') {
    verifyAndLoginAdmin();
    return;
  } else {
    if (enteredPin.length < 4) {
      enteredPin += val;
    }
    if (enteredPin.length === 4) {
      verifyAndLoginAdmin();
      return;
    }
  }
  renderAdminView();
}

async function verifyAndLoginAdmin() {
  const coreMembers = getCoreMembers();
  const matchedMember = coreMembers.find(
    (m) => m.name.toLowerCase() === selectedAdmin.toLowerCase()
  );

  if (!matchedMember) {
    showToast(`"${selectedAdmin}" gehört nicht zur Stammbelegschaft und darf sich nicht als Admin anmelden.`, 'error');
    enteredPin = '';
    renderAdminView();
    return;
  }

  const canonicalName = matchedMember.name;
  const candidatePin = enteredPin.trim();
  if (!/^\d{4}$/.test(candidatePin)) {
    showToast('Die PIN muss genau 4 Ziffern enthalten.', 'error');
    enteredPin = '';
    renderAdminView();
    return;
  }

  const expectedPin = getMemberAdminPin(canonicalName);

  if (isUrlConfigured()) {
    const res = await sendActionToAppsScript('verifyAdmin', {
      admin: canonicalName,
      pin: candidatePin,
    });
    if (res && res.ok) {
      state.settings.adminPins = state.settings.adminPins || {};
      state.settings.adminPins[canonicalName] = candidatePin;
      saveLocalState();
    } else if (res && res.error && String(res.error).toLowerCase().includes('nicht autorisiert')) {
      showToast('Falsche Admin-PIN oder keine Stammbelegschaft! Zugriff verweigert.', 'error');
      enteredPin = '';
      renderAdminView();
      return;
    } else if (candidatePin !== expectedPin) {
      showToast('Falsche Admin-PIN! Zugriff verweigert.', 'error');
      enteredPin = '';
      renderAdminView();
      return;
    }
  } else if (candidatePin !== expectedPin) {
    showToast('Falsche Admin-PIN! Zugriff verweigert.', 'error');
    enteredPin = '';
    renderAdminView();
    return;
  }

  // Erfolgreicher Login
  selectedAdmin = canonicalName;
  saveAdminSession({
    adminName: canonicalName,
    pin: candidatePin,
    unlockedAt: Date.now(),
  });

  enteredPin = '';
  showToast(`Willkommen, ${canonicalName}! Admin-Bereich freigeschaltet.`, 'success');
  renderApp();
}

async function handleChangeAdminPinSubmit() {
  if (!adminSession || !adminSession.adminName) return;
  const currentInput = document.getElementById('pin-current')?.value.trim() || '';
  const newInput = document.getElementById('pin-new')?.value.trim() || '';
  const confirmInput = document.getElementById('pin-confirm')?.value.trim() || '';

  const expectedCurrent = adminSession.pin || getMemberAdminPin(adminSession.adminName);
  if (currentInput !== expectedCurrent) {
    showToast('Die aktuelle PIN ist nicht korrekt.', 'error');
    return;
  }

  if (!/^\d{4}$/.test(newInput)) {
    showToast('Die neue PIN muss genau 4 Ziffern enthalten.', 'error');
    return;
  }

  if (newInput !== confirmInput) {
    showToast('Die neue PIN und die Bestätigung stimmen nicht überein.', 'error');
    return;
  }

  const res = await syncActionWithQueue('changeAdminPin', {
    admin: adminSession.adminName,
    pin: currentInput,
    newPin: newInput,
  });

  if (isUrlConfigured() && res && !res.ok && String(res.error || '').toLowerCase().includes('nicht autorisiert')) {
    showToast('Server hat die aktuelle PIN abgelehnt.', 'error');
    return;
  }

  state.settings.adminPins = state.settings.adminPins || {};
  state.settings.adminPins[adminSession.adminName] = newInput;
  saveLocalState();

  saveAdminSession({
    ...adminSession,
    pin: newInput,
    unlockedAt: Date.now(),
  });

  const form = document.getElementById('admin-pin-change-form');
  if (form) form.reset();
  showToast(`Admin-PIN für ${adminSession.adminName} erfolgreich geändert.`, 'success');
}

function handleDrinkEditSubmit() {
  const drinkId = document.getElementById('edit-drink-id')?.value || '';
  const name = (document.getElementById('edit-drink-name')?.value || '').trim();
  const ekRaw = parseFloat(String(document.getElementById('edit-drink-ek')?.value || '').replace(',', '.'));
  const vkRaw = parseFloat(String(document.getElementById('edit-drink-vk')?.value || '').replace(',', '.'));
  const stockRaw = parseInt(document.getElementById('edit-drink-stock')?.value || '', 10);

  if (!name) {
    showToast('Bitte einen Getränkenamen eingeben.', 'error');
    return;
  }
  if (isNaN(ekRaw) || ekRaw < 0 || isNaN(vkRaw) || vkRaw < 0) {
    showToast('Bitte gültige Preise für EK und VK (>= 0) eingeben.', 'error');
    return;
  }
  if (isNaN(stockRaw) || stockRaw < 0) {
    showToast('Bestand muss >= 0 sein.', 'error');
    return;
  }

  const drink = state.drinks.find((d) => String(d.id) === String(drinkId));
  if (!drink) {
    showToast('Getränk nicht gefunden.', 'error');
    return;
  }

  const oldName = drink.name;
  drink.name = name;
  drink.ek = roundCents(ekRaw);
  drink.vk = roundCents(vkRaw);
  drink.stock = stockRaw;

  if (selectedDrinkName.toLowerCase() === oldName.toLowerCase()) {
    selectedDrinkName = name;
  }

  editingDrinkId = null;
  saveLocalState();
  renderAdminTabContent();
  renderKioskView();

  syncActionWithQueue('addOrUpdateDrink', {
    ...getActiveAdminAuth(),
    id: drink.id,
    getraenkeId: drink.id,
    sorte: drink.name,
    name: drink.name,
    ek: drink.ek,
    vk: drink.vk,
    bestand: drink.stock,
    minBestand: drink.minStock ?? 6,
    aktiv: drink.active !== false,
  });

  showToast(`Getränk "${drink.name}" aktualisiert (EK: ${formatEuro(drink.ek)}, VK: ${formatEuro(drink.vk)}).`, 'success');
}

function handleDeleteDrink(drinkId) {
  const idx = state.drinks.findIndex((d) => String(d.id) === String(drinkId));
  if (idx === -1) return;
  const drink = state.drinks[idx];
  const currentStock = parseInt(drink.stock, 10) || 0;

  if (currentStock > 0) {
    showToast(`"${drink.name}" kann nur bei Bestand 0 gelöscht werden (aktuell: ${currentStock} Dosen).`, 'error');
    return;
  }

  if (!confirm(`Möchtest du das Getränk "${drink.name}" (Bestand: 0) endgültig löschen?`)) {
    return;
  }

  state.drinks.splice(idx, 1);
  if (editingDrinkId && String(editingDrinkId) === String(drink.id)) {
    editingDrinkId = null;
  }
  if (selectedDrinkName.toLowerCase() === drink.name.toLowerCase()) {
    const fallbackDrink = state.drinks.find((d) => d.active !== false && d.stock > 0) || state.drinks[0];
    selectedDrinkName = fallbackDrink ? fallbackDrink.name : '';
  }

  saveLocalState();
  renderAdminTabContent();
  renderKioskView();

  syncActionWithQueue('deleteDrink', {
    ...getActiveAdminAuth(),
    drinkId: drink.id,
    getraenkeId: drink.id,
    sorte: drink.name,
    name: drink.name,
  });

  showToast(`Getränk "${drink.name}" gelöscht.`, 'info');
}

function handleToggleMemberStatus(memberId) {
  const member = state.members.find((m) => m.id === memberId);
  if (!member) return;

  const nextStatus = member.status === 'Aktiv' ? 'Pausiert' : 'Aktiv';
  member.status = nextStatus;
  saveLocalState();
  renderAdminTabContent();

  syncActionWithQueue('setMemberStatus', {
    ...getActiveAdminAuth(),
    mitgliedId: member.id,
    name: member.name,
    status: nextStatus,
  });

  showToast(`Mitglied ${member.name} auf "${nextStatus}" gesetzt.`, 'info');
}

function handleRestockDrink(drinkId, qty) {
  const drink = state.drinks.find((d) => d.id === drinkId);
  if (!drink) return;

  drink.stock += qty;
  const cost = roundCents(drink.ek * qty);

  // Automatische Ausgabenbuchung im Kassenbuch für Getränkeeinkauf
  const entryId = 'c_' + Date.now().toString(36);
  const nowIso = new Date().toISOString();
  const currentBalance = calculateCurrentBalance();
  const newBalance = roundCents(currentBalance - cost);

  const cashEntry = {
    id: entryId,
    date: nowIso,
    type: 'Ausgabe',
    category: 'Getränkeeinkauf',
    note: `Nachfüllung ${drink.name} (+${qty} Dosen)`,
    amount: cost,
    balance: newBalance,
    createdBy: adminSession.adminName,
  };

  state.cashEntries.push(cashEntry);
  saveLocalState();
  renderAdminTabContent();

  syncActionWithQueue('restockDrink', {
    ...getActiveAdminAuth(),
    drinkId: drink.id,
    sorte: drink.name,
    menge: qty,
    totalCost: cost,
    eintragsId: entryId,
    zeitstempel: nowIso,
  });

  showToast(`✓ ${qty}× ${drink.name} nachgefüllt (${formatEuro(cost)} Ausgabe gebucht).`, 'success');
}

async function handleCashEntrySubmit() {
  const typ = document.getElementById('cash-typ').value;
  const kategorie = document.getElementById('cash-kategorie').value;
  const betrag = parseFloat(String(document.getElementById('cash-betrag').value).replace(',', '.'));
  const beschreibungRaw = document.getElementById('cash-beschreibung').value.trim();
  const selectedMemberId = (document.getElementById('cash-mitglied')?.value || '').trim();

  if (isNaN(betrag) || betrag <= 0) {
    showToast('Bitte einen gültigen Betrag eingeben.', 'error');
    return;
  }

  const linkedMember = selectedMemberId
    ? state.members.find((m) => String(m.id) === selectedMemberId || String(m.name).toLowerCase() === selectedMemberId.toLowerCase())
    : null;

  let beschreibung = normalizeCashNote(beschreibungRaw, kategorie);
  if (linkedMember && !beschreibung.toLowerCase().includes(linkedMember.name.toLowerCase())) {
    beschreibung = `${beschreibung} [Mitglied: ${linkedMember.name}]`;
  }

  const currentBalance = calculateCurrentBalance();
  const roundedBetrag = roundCents(betrag);
  const newBalance = typ === 'Einnahme' ? roundCents(currentBalance + roundedBetrag) : roundCents(currentBalance - roundedBetrag);

  if (linkedMember) {
    const delta = typ === 'Ausgabe' ? roundedBetrag : -roundedBetrag;
    applyMemberCashDelta(linkedMember.id, delta);
  }

  const entryId = 'c_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
  const nowIso = new Date().toISOString();
  const auth = getActiveAdminAuth();

  const newEntry = {
    id: entryId,
    date: nowIso,
    type: typ,
    category: kategorie,
    note: beschreibung,
    amount: roundedBetrag,
    balance: newBalance,
    createdBy: auth.admin,
    memberId: linkedMember ? linkedMember.id : '',
    memberName: linkedMember ? linkedMember.name : '',
  };

  state.cashEntries.push(newEntry);
  saveLocalState();

  const cashForm = document.getElementById('cash-entry-form');
  if (cashForm) cashForm.reset();
  const cashFormBox = document.getElementById('cash-entry-form-container');
  if (cashFormBox) cashFormBox.style.display = 'none';

  renderAdminTabContent();
  renderKioskView();

  const res = await syncActionWithQueue('addCashEntry', {
    ...auth,
    eintragsId: entryId,
    zeitstempel: nowIso,
    typ: typ,
    kategorie: kategorie,
    betrag: roundedBetrag,
    beschreibung: beschreibung,
    mitgliedId: linkedMember ? linkedMember.id : '',
    mitgliedName: linkedMember ? linkedMember.name : '',
  });

  if (res && res.ok && res.result && res.result.saldo !== undefined) {
    newEntry.balance = roundCents(res.result.saldo);
    if (linkedMember && res.result.neuesOffenEuro !== undefined) {
      linkedMember.offenEuro = roundCents(res.result.neuesOffenEuro);
    }
    saveLocalState();
    renderAdminTabContent();
    renderKioskView();
  }

  const memberMsg = linkedMember
    ? ` (${linkedMember.name} offen: ${formatEuro(linkedMember.offenEuro)})`
    : '';
  showToast(`Kassenbucheintrag (${typ}: ${formatEuro(roundedBetrag)}) gespeichert${memberMsg}.`, 'success');
}

async function handleCashCountSubmit() {
  const rawCounted = document.getElementById('cash-count-amount')?.value || '';
  const countedAmount = roundCents(parseFloat(String(rawCounted).replace(',', '.')));
  const datum = (document.getElementById('cash-count-date')?.value || '').trim();
  const person1 = (document.getElementById('cash-count-person1')?.value || '').trim();
  const person2 = (document.getElementById('cash-count-person2')?.value || '').trim();
  const notiz = (document.getElementById('cash-count-note')?.value || '').trim();

  if (isNaN(countedAmount) || countedAmount < 0) {
    showToast('Bitte einen gültigen gezählten Bargeldbetrag (>= 0) eingeben.', 'error');
    return;
  }
  if (!datum) {
    showToast('Bitte ein Datum für den Kassensturz wählen.', 'error');
    return;
  }
  if (!person1 || !person2) {
    showToast('4-Augen-Prinzip: Bitte beide Prüfer (Person 1 und Person 2) angeben.', 'error');
    return;
  }
  if (person1.toLowerCase() === person2.toLowerCase()) {
    showToast('4-Augen-Prinzip: Prüfer 1 und Prüfer 2 müssen zwei verschiedene Personen sein.', 'error');
    return;
  }

  const previousBalance = calculateCurrentBalance();
  const diff = roundCents(countedAmount - previousBalance);
  const typ = diff >= 0 ? 'Einnahme' : 'Ausgabe';
  const betrag = Math.abs(diff);
  const diffPrefix = diff >= 0 ? '+' : '';
  const beschreibung = `Kassensturz am ${datum} | Soll: ${formatEuro(previousBalance)} -> Ist: ${formatEuro(countedAmount)} (Diff: ${diffPrefix}${formatEuro(diff)}) | Prüfer: ${person1} & ${person2}${notiz ? ' | ' + notiz : ''}`;

  const entryId = 'cs_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
  const zeitstempel = `${datum}T12:00:00.000Z`;
  const erstelltVon = `${person1} & ${person2}`;

  const newEntry = {
    id: entryId,
    date: zeitstempel,
    type: typ,
    category: 'Kassensturz (4-Augen)',
    note: beschreibung,
    amount: betrag,
    balance: countedAmount,
    createdBy: erstelltVon,
  };

  state.cashEntries.push(newEntry);
  saveLocalState();

  const countForm = document.getElementById('cash-count-form');
  if (countForm) countForm.reset();
  const countFormBox = document.getElementById('cash-count-form-container');
  if (countFormBox) countFormBox.style.display = 'none';

  renderAdminTabContent();
  renderKioskView();

  const res = await syncActionWithQueue('cashCount', {
    ...getActiveAdminAuth(),
    eintragsId: entryId,
    zeitstempel,
    datum,
    countedAmount,
    person1,
    person2,
    notiz,
  });

  if (res && res.ok && res.result && res.result.saldo !== undefined) {
    newEntry.balance = roundCents(res.result.saldo);
    saveLocalState();
    renderAdminTabContent();
    renderKioskView();
  }

  showToast(`Kassensturz (${formatEuro(countedAmount)}) im 4-Augen-Prinzip protokolliert.`, 'success');
}

function handleCoffeeSettingsSubmit() {
  const mode = document.getElementById('setting-coffee-mode').value;
  const price = parseFloat(document.getElementById('setting-coffee-price').value);
  const flat = parseFloat(document.getElementById('setting-coffee-flatrate').value);

  state.settings.coffeeMode = mode;
  state.settings.coffeePrice = roundCents(price || 0.50);
  state.settings.coffeeFlatRate = roundCents(flat || 4.00);

  saveLocalState();
  renderAdminTabContent();

  syncActionWithQueue('setCoffeeMode', {
    ...getActiveAdminAuth(),
    modus: mode,
    preis: state.settings.coffeePrice,
    pauschale: state.settings.coffeeFlatRate,
  });

  showToast('Kaffee-Einstellungen erfolgreich aktualisiert.', 'success');
}

function handleSettleQuarter() {
  const qName = state.settings.currentQuarterName || getQuarterLabel(new Date());
  if (!confirm(`Möchtest du das Quartal ${qName} wirklich abrechnen und alle offenen Beträge als Bezahlt markieren?`)) {
    return;
  }

  // 1. Offene Buchungen des Quartals auf "Bezahlt" setzen
  state.bookings.forEach((b) => {
    if (String(b.quartal).trim() === qName.trim() && b.bezahltStatus === 'Offen') {
      b.bezahltStatus = 'Bezahlt';
    }
  });

  // 2. OffenEuro der Mitglieder auf 0 zurücksetzen
  state.members.forEach((m) => {
    m.offenEuro = 0.00;
  });

  // 3. Quartal weiterschalten
  const nextQ = getNextQuarterLabel(qName);
  state.settings.currentQuarterName = nextQ;

  saveLocalState();
  renderApp();

  syncActionWithQueue('settleQuarter', {
    ...getActiveAdminAuth(),
    quartal: qName,
    nextQuartal: nextQ,
  });

  showToast(`Quartal ${qName} erfolgreich abgerechnet! Neues Quartal: ${nextQ}.`, 'success');
}

function handleExportCsv() {
  const qName = state.settings.currentQuarterName || getQuarterLabel(new Date());
  const rows = [
    ['Quartal', 'BuchungsID', 'Zeitstempel', 'Mitglied', 'Sorte', 'Menge', 'EinzelpreisVK', 'GesamtVK', 'Status'],
  ];

  state.bookings
    .filter((b) => String(b.quartal).trim() === qName.trim())
    .forEach((b) => {
      rows.push([
        b.quartal,
        b.buchungsId,
        formatDateTime(b.zeitstempel),
        b.mitgliedName,
        b.sorte,
        b.menge,
        formatEuro(b.einzelpreisVK),
        formatEuro(b.gesamtVK),
        b.bezahltStatus,
      ]);
    });

  const csvContent = '\uFEFF' + rows.map((r) => r.map(csvEscape).join(';')).join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `Kaffeekasse_Schicht_4_${qName.replace('/', '_')}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);

  showToast(`CSV für ${qName} exportiert.`, 'info');
}

// ============================================================================
// Hilfsberechnungen
// ============================================================================
function isProtectedCashEntry(entry) {
  if (!entry) return false;
  const id = String(entry.id || '').trim().toLowerCase();
  const cat = String(entry.category || '').trim().toLowerCase();
  const note = String(entry.note || '').trim().toLowerCase();
  const hasCarryOver = (text) => text.includes('übertrag') || text.includes('uebertrag');
  const hasStartContext = (text) =>
    text.includes('startsaldo') ||
    text.includes('schicht 4') ||
    text.includes('initial') ||
    hasCarryOver(text);

  return (
    id === 'c_init' ||
    cat.includes('startsaldo') ||
    hasCarryOver(cat) ||
    (cat.includes('kassenbestand') && (hasStartContext(cat) || hasStartContext(note))) ||
    (note.includes('startsaldo') &&
      (note.includes('schicht 4') || hasCarryOver(note) || note.includes('kassenbestand') || note.includes('initial'))) ||
    (hasCarryOver(note) &&
      (note.includes('startsaldo') || note.includes('kassenbestand') || note.includes('schicht 4') || note.includes('kasse'))) ||
    (note.includes('kassenbestand') &&
      (note.includes('startsaldo') || note.includes('initial') || note.includes('schicht 4') || hasCarryOver(note)))
  );
}

function normalizeCashNote(rawNote, category) {
  const note = String(rawNote === undefined || rawNote === null ? '' : rawNote).trim();
  const cat = String(category || 'Sonstiges').trim() || 'Sonstiges';
  if (!note) return cat;
  if (/^\d+$/.test(note)) {
    return `${cat} (${note})`;
  }
  return note;
}

function formatSignedCashEuro(type, amount) {
  const val = roundCents(Math.abs(Number(amount) || 0));
  if (val === 0) return formatEuro(0);
  const isEinnahme = String(type || '').trim().toLowerCase() === 'einnahme';
  return `${isEinnahme ? '+' : '-'}${formatEuro(val)}`;
}

function recalculateLocalCashBalances() {
  const startBalance = roundCents(Number(String(state.settings.startBalance ?? 729.07).replace(',', '.')) || 729.07);
  let runningBalance = startBalance;

  for (let i = 0; i < state.cashEntries.length; i++) {
    const c = state.cashEntries[i];
    const amt = roundCents(Math.abs(Number(String(c.amount ?? 0).replace(',', '.')) || 0));
    c.category = String(c.category || 'Sonstiges').trim() || 'Sonstiges';
    c.note = normalizeCashNote(c.note, c.category);

    if (isProtectedCashEntry(c)) {
      c.type = 'Einnahme';
      c.amount = amt > 0 ? amt : startBalance;
      c.balance = startBalance;
    } else {
      c.amount = amt;
      c.type = String(c.type || '').trim().toLowerCase() === 'einnahme' ? 'Einnahme' : 'Ausgabe';
      runningBalance = c.type === 'Einnahme'
        ? roundCents(runningBalance + amt)
        : roundCents(runningBalance - amt);
      c.balance = runningBalance;
    }
  }
  return runningBalance;
}

function findLinkedMemberForCashEntry(entry) {
  if (!entry) return null;
  if (entry.memberId || entry.memberName) {
    const byId = state.members.find((m) => entry.memberId && String(m.id) === String(entry.memberId));
    if (byId) return byId;
    const byName = state.members.find((m) => entry.memberName && String(m.name).toLowerCase() === String(entry.memberName).toLowerCase());
    if (byName) return byName;
  }
  const match = /\[Mitglied:\s*([^\]]+)\]/i.exec(String(entry.note || ''));
  if (match && match[1]) {
    const parsedName = match[1].trim().toLowerCase();
    return state.members.find((m) => String(m.name).trim().toLowerCase() === parsedName) || null;
  }
  return null;
}

function applyMemberCashDelta(memberIdent, deltaEuro) {
  const member = state.members.find(
    (m) => String(m.id) === String(memberIdent) || String(m.name).toLowerCase() === String(memberIdent).toLowerCase()
  );
  if (!member) return null;
  member.offenEuro = Math.max(0, roundCents((Number(member.offenEuro) || 0) + Number(deltaEuro || 0)));
  return member;
}

async function handleCashEditSubmit() {
  const cashId = document.getElementById('edit-cash-id')?.value || '';
  const dateInput = (document.getElementById('edit-cash-date')?.value || '').trim();
  const typ = document.getElementById('edit-cash-typ')?.value || 'Ausgabe';
  const kategorie = (document.getElementById('edit-cash-kategorie')?.value || '').trim() || 'Sonstiges';
  const betragRaw = parseFloat(String(document.getElementById('edit-cash-betrag')?.value || '').replace(',', '.'));
  const beschreibungRaw = (document.getElementById('edit-cash-beschreibung')?.value || '').trim();

  const entry = state.cashEntries.find((c) => String(c.id) === String(cashId));
  if (!entry || isProtectedCashEntry(entry)) {
    showToast('Dieser Eintrag kann nicht bearbeitet werden.', 'error');
    return;
  }

  const isKassensturz = kategorie.toLowerCase().includes('kassensturz');
  if (isNaN(betragRaw) || betragRaw < 0 || (!isKassensturz && betragRaw <= 0)) {
    showToast('Bitte einen gültigen Betrag eingeben.', 'error');
    return;
  }

  const oldType = entry.type;
  const oldAmount = roundCents(entry.amount || 0);
  const roundedBetrag = roundCents(betragRaw);
  const beschreibung = normalizeCashNote(beschreibungRaw, kategorie);
  const zeitstempel = dateInput ? `${dateInput}T12:00:00.000Z` : entry.date;
  const newType = typ === 'Einnahme' ? 'Einnahme' : 'Ausgabe';

  const linkedMember = findLinkedMemberForCashEntry(entry);
  if (linkedMember) {
    const revertDelta = String(oldType).toLowerCase() === 'einnahme' ? oldAmount : -oldAmount;
    const applyDelta = newType === 'Ausgabe' ? roundedBetrag : -roundedBetrag;
    applyMemberCashDelta(linkedMember.id, revertDelta + applyDelta);
  }

  entry.date = zeitstempel;
  entry.type = newType;
  entry.category = kategorie;
  entry.note = beschreibung;
  entry.amount = roundedBetrag;

  editingCashEntryId = null;
  recalculateLocalCashBalances();
  saveLocalState();
  renderAdminTabContent();
  renderKioskView();

  const res = await syncActionWithQueue('updateCashEntry', {
    ...getActiveAdminAuth(),
    eintragsId: entry.id,
    zeitstempel,
    typ: entry.type,
    kategorie,
    beschreibung,
    betrag: roundedBetrag,
    mitgliedId: linkedMember ? linkedMember.id : '',
    mitgliedName: linkedMember ? linkedMember.name : '',
    oldTyp: oldType,
    oldBetrag: oldAmount,
  });

  if (res && res.ok && res.result && Array.isArray(res.result.kassenbuch)) {
    mergeServerData({ kassenbuch: res.result.kassenbuch });
    saveLocalState();
    renderAdminTabContent();
    renderKioskView();
  }

  showToast('Kassenbucheintrag aktualisiert und Salden neu berechnet.', 'success');
}

async function handleDeleteCashEntry(cashId) {
  const idx = state.cashEntries.findIndex((c) => String(c.id) === String(cashId));
  if (idx === -1) return;
  const entry = state.cashEntries[idx];

  if (isProtectedCashEntry(entry)) {
    showToast('Der System-Startsaldo kann nicht gelöscht werden.', 'error');
    return;
  }

  const confirmText = `Möchtest du diesen Kassenbucheintrag wirklich endgültig löschen?\n\n` +
    `${entry.type}: ${formatSignedCashEuro(entry.type, entry.amount)}\n` +
    `Kategorie: ${entry.category}\n` +
    `Beschreibung: ${normalizeCashNote(entry.note, entry.category)}`;

  if (!confirm(confirmText)) return;

  const linkedMember = findLinkedMemberForCashEntry(entry);
  if (linkedMember) {
    const revertDelta = String(entry.type).toLowerCase() === 'einnahme' ? roundCents(entry.amount) : -roundCents(entry.amount);
    applyMemberCashDelta(linkedMember.id, revertDelta);
  }

  state.cashEntries.splice(idx, 1);
  if (editingCashEntryId && String(editingCashEntryId) === String(entry.id)) {
    editingCashEntryId = null;
  }

  recalculateLocalCashBalances();
  saveLocalState();
  renderAdminTabContent();
  renderKioskView();

  const res = await syncActionWithQueue('deleteCashEntry', {
    ...getActiveAdminAuth(),
    eintragsId: entry.id,
    mitgliedId: linkedMember ? linkedMember.id : '',
    mitgliedName: linkedMember ? linkedMember.name : '',
    typ: entry.type,
    betrag: roundCents(entry.amount),
  });

  if (res && res.ok && res.result && Array.isArray(res.result.kassenbuch)) {
    mergeServerData({ kassenbuch: res.result.kassenbuch });
    saveLocalState();
    renderAdminTabContent();
    renderKioskView();
  }

  showToast('Kassenbucheintrag gelöscht und Kassenbestand neu berechnet.', 'info');
}

async function handleRebuildCashbook() {
  if (!confirm('Möchtest du das Kassenbuch-Blatt im Google Sheet sauber neu aufbauen (einheitliche Kopfzeilen, bereinigte Beschreibungen und neu berechnete Salden)?')) {
    return;
  }

  recalculateLocalCashBalances();
  saveLocalState();
  renderAdminTabContent();
  renderKioskView();

  if (!isUrlConfigured()) {
    showToast('Lokales Kassenbuch neu berechnet (keine Google-Sheet-URL konfiguriert).', 'info');
    return;
  }

  const res = await sendActionToAppsScript('rebuildCashbook', {
    ...getActiveAdminAuth(),
  });

  if (res && res.ok && res.result && Array.isArray(res.result.kassenbuch)) {
    mergeServerData({ kassenbuch: res.result.kassenbuch });
    saveLocalState();
    renderAdminTabContent();
    renderKioskView();
    showToast(`Kassenbuch-Sheet sauber neu aufgebaut (${res.result.count} Einträge).`, 'success');
  }
}

function calculateCurrentBalance() {
  const startBalance = roundCents(Number(String(state.settings.startBalance ?? 729.07).replace(',', '.')) || 729.07);
  if (!state.cashEntries || state.cashEntries.length === 0) return startBalance;

  let bal = startBalance;
  for (let i = 0; i < state.cashEntries.length; i++) {
    const c = state.cashEntries[i];
    if (isProtectedCashEntry(c)) {
      continue;
    }
    const amt = roundCents(Math.abs(Number(String(c.amount ?? 0).replace(',', '.')) || 0));
    const isEin = String(c.type || '').trim().toLowerCase() === 'einnahme';
    bal = isEin ? roundCents(bal + amt) : roundCents(bal - amt);
  }
  return roundCents(bal);
}

function getInitials(name) {
  const clean = String(name || '').trim();
  if (!clean) return '??';
  const parts = clean.split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

function showToast(message, kind = 'info') {
  if (toastTimerId) clearTimeout(toastTimerId);
  const layer = document.getElementById('toast-layer');
  if (!layer) return;

  layer.innerHTML = `<div class="toast-banner is-${kind}" role="alert">${escapeHtml(message)}</div>`;
  toastTimerId = setTimeout(() => {
    layer.innerHTML = '';
  }, 3500);
}
