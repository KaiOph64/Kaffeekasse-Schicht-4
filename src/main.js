import { ADMIN_USERS, CASH_CATEGORIES, COFFEE_MODES } from './defaults.js';
import {
  buildQuarterCsv,
  getActiveDrinks,
  getActiveMembers,
  getAllMembersSorted,
  getCashSummary,
  getLowStockDrinks,
  getMemberOpenAmountMap,
  getMemberQuarterReport,
  verifyAdminAuth,
} from './domain.js';
import {
  escapeHtml,
  formatDate,
  formatDateTime,
  formatEuro,
  getNextQuarterLabel,
  todayIsoDate,
} from './format.js';
import { createStore } from './store.js';

const store = createStore();

const ui = {
  view: 'public', // 'public' | 'admin'
  adminTab: 'members', // 'members' | 'drinks' | 'cashbook' | 'quarter' | 'settings'
  selectedQuarterView: null, // null = current quarter, or archived quarter name
  modal: null, // { type: ... }
  undoState: null, // { bookingId, message, sub, expiresAt, remainingSec }
  toast: null, // { message, kind }
  deferredInstallPrompt: null,
  installDismissed: localStorage.getItem('kaffeekasse_install_dismissed') === '1',
};

let undoTimerId = null;
let undoIntervalId = null;
let toastTimerId = null;
let adminInactivityTimerId = null;

const ADMIN_IDLE_TIMEOUT_MS = 10 * 60 * 1000;

function resetAdminIdleTimer() {
  if (adminInactivityTimerId) clearTimeout(adminInactivityTimerId);
  const { adminSession } = store.getSnapshot();
  if (!adminSession) return;
  adminInactivityTimerId = setTimeout(() => {
    store.logoutAdmin();
    if (ui.view === 'admin') {
      ui.view = 'public';
      ui.modal = null;
      showToast('Admin-Sitzung nach Inaktivität automatisch gesperrt.', 'info');
      render();
    }
  }, ADMIN_IDLE_TIMEOUT_MS);
}

function showToast(message, kind = 'info') {
  if (toastTimerId) clearTimeout(toastTimerId);
  ui.toast = { message, kind };
  renderToastLayer();
  toastTimerId = setTimeout(() => {
    ui.toast = null;
    renderToastLayer();
  }, 3400);
}

function showUndoBanner({ bookingId, message, sub }) {
  if (undoTimerId) clearTimeout(undoTimerId);
  if (undoIntervalId) clearInterval(undoIntervalId);

  const durationMs = 8000;
  const expiresAt = Date.now() + durationMs;
  ui.undoState = {
    bookingId,
    message,
    sub,
    expiresAt,
    remainingSec: 8,
  };
  renderUndoLayer();

  undoIntervalId = setInterval(() => {
    if (!ui.undoState) return;
    const left = Math.max(1, Math.ceil((ui.undoState.expiresAt - Date.now()) / 1000));
    ui.undoState.remainingSec = left;
    const btn = document.getElementById('undo-action-btn');
    if (btn) {
      btn.textContent = `Rückgängig (${left}s)`;
    }
  }, 250);

  undoTimerId = setTimeout(() => {
    clearUndoBanner();
  }, durationMs);
}

function clearUndoBanner() {
  if (undoTimerId) clearTimeout(undoTimerId);
  if (undoIntervalId) clearInterval(undoIntervalId);
  undoTimerId = null;
  undoIntervalId = null;
  ui.undoState = null;
  renderUndoLayer();
}

function getInitials(name) {
  const parts = String(name || '').trim().split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return String(name || '?').slice(0, 2).toUpperCase();
}

function isStandalonePwa() {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true
  );
}

function isIosDevice() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent || '');
}

function renderSyncPill(syncStatus) {
  let cls = 'sync-pill';
  let label = 'Lokal';
  if (syncStatus.mode === 'google') {
    if (syncStatus.state === 'syncing') {
      cls += ' is-syncing';
      label = 'Synchronisiere…';
    } else if (syncStatus.state === 'offline') {
      cls += ' is-offline';
      label = `Offline (${syncStatus.pendingCount})`;
    } else if (syncStatus.state === 'error') {
      cls += ' is-error';
      label = 'Sync-Fehler';
    } else if (syncStatus.state === 'ok') {
      cls += ' is-ok';
      label = 'Google Sync OK';
    } else {
      cls += ' is-ok';
      label = 'Google Sync';
    }
  }
  return `
    <button type="button" class="${cls}" data-action="sync-now" title="Synchronisation prüfen / aktualisieren">
      <span class="sync-dot"></span>
      <span>${escapeHtml(label)}</span>
    </button>
  `;
}

function renderHeader(snapshot) {
  const { state, syncStatus, adminSession } = snapshot;
  const isAdminView = ui.view === 'admin' && adminSession;

  return `
    <header class="topbar">
      <div class="topbar-inner">
        <div class="brand">
          <img src="./icons/icon.svg" alt="" class="brand-icon" />
          <div class="brand-title">
            <span>Team-Kaffeekasse</span>
            <span class="quarter-pill">${escapeHtml(state.settings.currentQuarterName)}</span>
          </div>
        </div>
        <div class="topbar-actions">
          ${renderSyncPill(syncStatus)}
          ${
            isAdminView
              ? `
                <button type="button" class="btn-header" data-action="go-public">← Zur Kasse</button>
                <button type="button" class="btn-header is-admin" data-action="admin-logout" title="Admin sperren">
                  🔒 ${escapeHtml(adminSession.adminName)} (Sperren)
                </button>
              `
              : `
                <button type="button" class="btn-header ${adminSession ? 'is-admin' : ''}" data-action="open-admin">
                  ${adminSession ? `⚙️ Admin (${escapeHtml(adminSession.adminName)})` : '🔐 Admin'}
                </button>
              `
          }
        </div>
      </div>
    </header>
  `;
}

function renderInstallBanner() {
  if (ui.installDismissed || isStandalonePwa()) return '';

  if (ui.deferredInstallPrompt) {
    return `
      <div class="install-banner">
        <div class="install-banner-text">
          <strong>Als App installieren:</strong> Für schnellen Zugriff direkt zum Startbildschirm hinzufügen.
        </div>
        <div class="row-wrap">
          <button type="button" class="btn btn-accent btn-sm" data-action="trigger-install">Zum Startbildschirm</button>
          <button type="button" class="btn btn-sm" data-action="dismiss-install">Später</button>
        </div>
      </div>
    `;
  }

  if (isIosDevice()) {
    return `
      <div class="install-banner">
        <div class="install-banner-text">
          <strong>iPhone / iPad App-Tipp:</strong> Tippe unten auf <em>Teilen</em> und wähle <strong>„Zum Home-Bildschirm“</strong>.
        </div>
        <button type="button" class="btn btn-sm" data-action="dismiss-install">OK</button>
      </div>
    `;
  }

  return '';
}

function renderPublicView(snapshot) {
  const { state } = snapshot;
  const activeMembers = getActiveMembers(state);
  const activeDrinks = getActiveDrinks(state);
  const openMap = getMemberOpenAmountMap(state);
  const cash = getCashSummary(state);
  const lowDrinks = getLowStockDrinks(state);

  const recentBookings = state.bookings
    .filter((b) => b.status === 'active')
    .slice(-5)
    .reverse();

  return `
    <main class="container">
      ${renderInstallBanner()}

      <section class="status-grid" aria-label="Kassen- und Bestandsübersicht">
        <div class="card cash-hero-card">
          <div class="kpi-label">Aktueller Gesamtkassenstand</div>
          <div class="kpi-value ${cash.realCashBalance >= 0 ? 'is-positive' : 'is-negative'}">
            ${escapeHtml(formatEuro(cash.realCashBalance))}
          </div>
          <div class="kpi-sub">
            Offene Quartalsbeträge: <strong>${escapeHtml(formatEuro(cash.totalOpenQuarterAmount))}</strong>
          </div>
        </div>

        <div class="card">
          <div class="stock-card-header">
            <span class="kpi-label">Restbestände Getränke (pfandfrei)</span>
            ${
              lowDrinks.length > 0
                ? `<span class="badge badge-warning">⚠ ${lowDrinks.length} niedrig</span>`
                : `<span class="badge badge-success">Bestand OK</span>`
            }
          </div>
          <div class="stock-chips">
            ${
              activeDrinks.length === 0
                ? '<span class="kpi-sub">Keine Getränke angelegt.</span>'
                : activeDrinks
                    .map((d) => {
                      const isEmpty = d.stock <= 0;
                      const isLow = !isEmpty && d.stock <= d.minStock;
                      const cls = isEmpty ? 'is-empty' : isLow ? 'is-low' : '';
                      return `
                        <div class="stock-chip ${cls}">
                          <span>${escapeHtml(d.name)}</span>
                          <span style="color: var(--text-subtle); font-weight:500;">${escapeHtml(formatEuro(d.vk))}</span>
                          <span class="stock-badge">${d.stock} Stk</span>
                        </div>
                      `;
                    })
                    .join('')
            }
          </div>
        </div>
      </section>

      ${
        state.settings.coffeeMode === COFFEE_MODES.PER_CUP
          ? `
            <section class="coffee-quick-bar">
              <div class="coffee-quick-info">
                <span class="coffee-emoji">☕</span>
                <div>
                  <div style="font-weight: 800; font-size: 1.05rem;">Kaffee-Einzelbuchung aktiv</div>
                  <div style="font-size: 0.86rem; opacity: 0.9;">
                    1 Tasse = ${escapeHtml(formatEuro(state.settings.coffeeCupPrice))} · Direkt über Kollegen-Kachel oder hier buchen
                  </div>
                </div>
              </div>
              <button type="button" class="btn btn-accent" data-action="open-coffee-picker">
                ☕ Kaffee buchen (${escapeHtml(formatEuro(state.settings.coffeeCupPrice))})
              </button>
            </section>
          `
          : ''
      }

      <section class="quick-booking-bar" aria-label="Schnellbuchung Dosen">
        <div class="quick-bar-header">
          <div class="quick-bar-title">
            <span>⚡ Schnellbuchung pfandfreie Dosen</span>
          </div>
          <div class="stepper-group" aria-label="Mengenauswahl">
            <span class="badge badge-status-active">1 Dose / Tipp</span>
          </div>
        </div>
        <div class="drink-selector-row">
          ${activeDrinks
            .map(
              (d) => `
                <div class="quick-drink-btn ${d.stock <= 0 ? 'is-empty' : ''}">
                  <span>${escapeHtml(d.name)}</span>
                  <small>${escapeHtml(formatEuro(d.vk))} (${d.stock} Dosen)</small>
                </div>
              `
            )
            .join('')}
        </div>
      </section>

      <section class="stack-md">
        <div class="section-header">
          <div>
            <h1 class="section-title">Schnellbuchung – Wer bist du?</h1>
            <p class="section-subtitle">Tippe auf deinen Namen, um eine Getränkedose direkt zu buchen.</p>
          </div>
        </div>

        <div class="member-grid">
          ${
            activeMembers.length === 0
              ? `<div class="card" style="grid-column: 1 / -1;">Keine aktiven Mitglieder vorhanden. Bitte im Admin-Bereich aktivieren.</div>`
              : activeMembers
                  .map((m) => {
                    const open = openMap.get(m.id) || 0;
                    const hasOpen = open > 0;
                    const showAbo =
                      state.settings.coffeeMode === COFFEE_MODES.FLAT_RATE && m.coffeeAbo;
                    return `
                      <button
                        type="button"
                        class="member-tile ${hasOpen ? 'has-open' : ''}"
                        data-action="select-member"
                        data-id="${escapeHtml(m.id)}"
                      >
                        <div class="member-tile-top">
                          <span class="avatar">${escapeHtml(getInitials(m.name))}</span>
                          ${showAbo ? '<span class="abo-badge">☕ Abo</span>' : ''}
                        </div>
                        <div style="width:100%;">
                          <div class="member-name">${escapeHtml(m.name)}</div>
                          <div class="member-open-amount">
                            Offen: ${escapeHtml(formatEuro(open))}
                          </div>
                        </div>
                      </button>
                    `;
                  })
                  .join('')
          }
        </div>
      </section>

      ${
        recentBookings.length > 0
          ? `
            <section class="card stack-sm">
              <div class="row-between">
                <span class="kpi-label">Letzte Buchungen</span>
                <span class="recent-item-meta">${escapeHtml(state.settings.currentQuarterName)}</span>
              </div>
              <div class="recent-list">
                ${recentBookings
                  .map(
                    (b) => `
                      <div class="recent-item">
                        <div>
                          <strong>${escapeHtml(b.memberName)}</strong> · ${b.quantity}× ${escapeHtml(b.itemName)}
                        </div>
                        <div class="row-wrap">
                          <strong>${escapeHtml(formatEuro(b.unitVk * b.quantity))}</strong>
                          <span class="recent-item-meta">${escapeHtml(formatDateTime(b.timestamp))}</span>
                        </div>
                      </div>
                    `
                  )
                  .join('')}
              </div>
            </section>
          `
          : ''
      }
    </main>
  `;
}

function renderAdminMembersTab(state) {
  const members = getAllMembersSorted(state);

  return `
    <div class="stack-md">
      <section class="card stack-md">
        <div class="row-between">
          <div>
            <h2 class="section-title">Neues Mitglied anlegen</h2>
            <p class="section-subtitle">Neue Kollegen erscheinen bei Status „Aktiv“ sofort auf der Startseite.</p>
          </div>
        </div>
        <form id="form-add-member" class="form-grid">
          <div class="field">
            <label for="new-member-name">Name</label>
            <input id="new-member-name" name="name" class="input" type="text" placeholder="z. B. Müller" required />
          </div>
          <div class="field">
            <label for="new-member-status">Schicht-Status</label>
            <select id="new-member-status" name="status" class="select">
              <option value="active">Aktiv (auf Startseite sichtbar)</option>
              <option value="paused">Pausiert / Schichtwechsel</option>
            </select>
          </div>
          <div class="field">
            <label for="new-member-abo">Kaffee-Abo</label>
            <select id="new-member-abo" name="coffeeAbo" class="select">
              <option value="false">Nein</option>
              <option value="true">Ja (für Kaffeepauschale)</option>
            </select>
          </div>
          <div>
            <button type="submit" class="btn btn-primary" style="width:100%;">+ Anlegen</button>
          </div>
        </form>
      </section>

      <section class="card stack-sm">
        <div class="row-between">
          <h2 class="section-title">Mitglieder- &amp; Schichtwechsel-Verwaltung (${members.length})</h2>
          <span class="section-subtitle">Pausierte Kollegen behalten alle historischen Buchungen.</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Status</th>
                <th>Kaffee-Abo</th>
                <th class="num">Aktionen</th>
              </tr>
            </thead>
            <tbody>
              ${members
                .map(
                  (m) => `
                    <tr>
                      <td><strong>${escapeHtml(m.name)}</strong></td>
                      <td>
                        <button
                          type="button"
                          class="btn btn-sm ${m.status === 'active' ? 'btn-success' : ''}"
                          data-action="toggle-member-status"
                          data-id="${escapeHtml(m.id)}"
                        >
                          ${m.status === 'active' ? '✓ Aktiv' : '⏸ Pausiert / Schichtwechsel'}
                        </button>
                      </td>
                      <td>
                        <button
                          type="button"
                          class="btn btn-sm ${m.coffeeAbo ? 'btn-accent' : ''}"
                          data-action="toggle-member-abo"
                          data-id="${escapeHtml(m.id)}"
                        >
                          ${m.coffeeAbo ? '☕ Ja' : 'Nein'}
                        </button>
                      </td>
                      <td class="num">
                        <button
                          type="button"
                          class="btn btn-sm"
                          data-action="edit-member"
                          data-id="${escapeHtml(m.id)}"
                        >
                          Namen bearbeiten
                        </button>
                      </td>
                    </tr>
                  `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `;
}

function renderAdminDrinksTab(state) {
  const lowDrinks = getLowStockDrinks(state);

  return `
    <div class="stack-md">
      ${
        lowDrinks.length > 0
          ? `
            <div class="alert alert-warning">
              <strong>Niedriger Bestand:</strong> ${lowDrinks
                .map((d) => `${escapeHtml(d.name)} (${d.stock} / Min. ${d.minStock})`)
                .join(', ')} – bitte Nachschub einbuchen!
            </div>
          `
          : ''
      }

      <section class="card stack-md">
        <div>
          <h2 class="section-title">Neue Getränkesorte anlegen (pfandfrei Luxemburg/Dänemark)</h2>
          <p class="section-subtitle">Standard-Warnschwelle ist 6 Dosen.</p>
        </div>
        <form id="form-add-drink" class="form-grid">
          <div class="field">
            <label for="drink-name">Sorte</label>
            <input id="drink-name" name="name" class="input" type="text" placeholder="z. B. Fanta" required />
          </div>
          <div class="field">
            <label for="drink-ek">Einkaufspreis EK (€)</label>
            <input id="drink-ek" name="ek" class="input" type="number" step="0.01" min="0" value="0.55" required />
          </div>
          <div class="field">
            <label for="drink-vk">Verkaufspreis VK (€)</label>
            <input id="drink-vk" name="vk" class="input" type="number" step="0.01" min="0" value="1.00" required />
          </div>
          <div class="field">
            <label for="drink-stock">Anfangsbestand</label>
            <input id="drink-stock" name="stock" class="input" type="number" step="1" min="0" value="24" required />
          </div>
          <div class="field">
            <label for="drink-min">Warnschwelle</label>
            <input id="drink-min" name="minStock" class="input" type="number" step="1" min="0" value="6" required />
          </div>
          <div>
            <button type="submit" class="btn btn-primary" style="width:100%;">+ Sorte anlegen</button>
          </div>
        </form>
      </section>

      <section class="card stack-sm">
        <div class="row-between">
          <h2 class="section-title">Getränke- &amp; Bestandsverwaltung</h2>
          <span class="section-subtitle">„+ Wareneingang einbuchen“ erhöht Bestand und bucht EK automatisch als Ausgabe im Kassenbuch.</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Sorte</th>
                <th class="num">EK</th>
                <th class="num">VK</th>
                <th class="num">Marge</th>
                <th class="num">Bestand</th>
                <th class="num">Warnschwelle</th>
                <th>Status</th>
                <th class="num">Aktionen</th>
              </tr>
            </thead>
            <tbody>
              ${state.drinks
                .map((d) => {
                  const isLow = d.active !== false && d.stock <= d.minStock;
                  const margin = d.vk - d.ek;
                  return `
                    <tr>
                      <td><strong>${escapeHtml(d.name)}</strong></td>
                      <td class="num">${escapeHtml(formatEuro(d.ek))}</td>
                      <td class="num">${escapeHtml(formatEuro(d.vk))}</td>
                      <td class="num">${escapeHtml(formatEuro(margin))}</td>
                      <td class="num">
                        <span class="badge ${d.stock === 0 ? 'badge-danger' : isLow ? 'badge-warning' : 'badge-success'}">
                          ${d.stock} Dosen
                        </span>
                      </td>
                      <td class="num">${d.minStock}</td>
                      <td>
                        <span class="badge ${d.active !== false ? 'badge-success' : 'badge-muted'}">
                          ${d.active !== false ? 'Aktiv' : 'Ausgeblendet'}
                        </span>
                      </td>
                      <td class="num">
                        <div class="row-wrap" style="justify-content:flex-end;">
                          <button
                            type="button"
                            class="btn btn-accent btn-sm"
                            data-action="open-restock"
                            data-id="${escapeHtml(d.id)}"
                          >
                            + Wareneingang einbuchen
                          </button>
                          <button
                            type="button"
                            class="btn btn-sm"
                            data-action="edit-drink"
                            data-id="${escapeHtml(d.id)}"
                          >
                            Bearbeiten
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
      </section>
    </div>
  `;
}

function renderAdminCashbookTab(state) {
  const cash = getCashSummary(state);
  const entries = state.cashEntries.slice().reverse();

  return `
    <div class="stack-md">
      <section class="kpi-row">
        <div class="card">
          <div class="kpi-label">Realer Gesamtsaldo der Kasse</div>
          <div class="kpi-value ${cash.realCashBalance >= 0 ? 'is-positive' : 'is-negative'}">
            ${escapeHtml(formatEuro(cash.realCashBalance))}
          </div>
          <div class="kpi-sub">
            Startsaldo ${escapeHtml(formatEuro(cash.startBalance))} + Einnahmen ${escapeHtml(formatEuro(cash.totalIncome))} − Ausgaben ${escapeHtml(formatEuro(cash.totalExpense))}
          </div>
        </div>

        <div class="card">
          <div class="kpi-label">Erwirtschafteter Gewinn Getränkedosen (VK − EK)</div>
          <div class="kpi-value is-positive">${escapeHtml(formatEuro(cash.totalDrinkProfit))}</div>
          <div class="kpi-sub">
            Aktuelles Quartal (${escapeHtml(state.settings.currentQuarterName)}): <strong>${escapeHtml(formatEuro(cash.quarterDrinkProfit))}</strong> · Umsatz VK: ${escapeHtml(formatEuro(cash.totalDrinkRevenue))}
          </div>
        </div>

        <div class="card">
          <div class="kpi-label">Offene Quartalsforderungen</div>
          <div class="kpi-value">${escapeHtml(formatEuro(cash.totalOpenQuarterAmount))}</div>
          <div class="kpi-sub">Fließen bei „Als bezahlt markieren“ in den realen Kassensaldo ein.</div>
        </div>
      </section>

      <section class="card stack-md">
        <div class="row-between">
          <div>
            <h2 class="section-title">Startsaldo festlegen</h2>
            <p class="section-subtitle">Standardmäßig auf 729,07 € gesetzt.</p>
          </div>
          <form id="form-start-balance" class="row-wrap">
            <input
              name="startBalance"
              class="input"
              style="width:150px;"
              type="number"
              step="0.01"
              value="${state.settings.startBalance.toFixed(2)}"
              required
            />
            <button type="submit" class="btn btn-sm">Startsaldo speichern</button>
          </form>
        </div>
      </section>

      <section class="card stack-md">
        <div>
          <h2 class="section-title">Kassenbewegung erfassen</h2>
          <p class="section-subtitle">Ausgaben &amp; Einnahmen (z. B. Küchenutensilien, Getränkeeinkauf oder Sonstiges).</p>
        </div>
        <form id="form-cash-entry" class="form-grid">
          <div class="field">
            <label for="cash-date">Datum</label>
            <input id="cash-date" name="date" class="input" type="date" value="${todayIsoDate()}" required />
          </div>
          <div class="field">
            <label for="cash-type">Typ</label>
            <select id="cash-type" name="type" class="select">
              <option value="expense">Ausgabe (−)</option>
              <option value="income">Einnahme (+)</option>
            </select>
          </div>
          <div class="field">
            <label for="cash-category">Kategorie</label>
            <select id="cash-category" name="category" class="select">
              ${CASH_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="cash-amount">Betrag (€)</label>
            <input id="cash-amount" name="amount" class="input" type="number" step="0.01" min="0.01" placeholder="0.00" required />
          </div>
          <div class="field" style="grid-column: span 2;">
            <label for="cash-note">Notiz</label>
            <input id="cash-note" name="note" class="input" type="text" placeholder="z. B. Backpapier &amp; Schwämme" />
          </div>
          <div>
            <button type="submit" class="btn btn-primary" style="width:100%;">Buchung speichern</button>
          </div>
        </form>
      </section>

      <section class="card stack-sm">
        <h2 class="section-title">Kassenbuch-Verlauf (${entries.length})</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Datum</th>
                <th>Typ</th>
                <th>Kategorie</th>
                <th>Notiz</th>
                <th>Admin</th>
                <th class="num">Betrag</th>
                <th class="num">Aktion</th>
              </tr>
            </thead>
            <tbody>
              ${
                entries.length === 0
                  ? '<tr><td colspan="7" style="color:var(--text-muted);">Noch keine Kassenbewegungen erfasst.</td></tr>'
                  : entries
                      .map(
                        (e) => `
                          <tr>
                            <td>${escapeHtml(formatDate(e.date))}</td>
                            <td>
                              <span class="badge ${e.type === 'income' ? 'badge-success' : 'badge-danger'}">
                                ${e.type === 'income' ? 'Einnahme' : 'Ausgabe'}
                              </span>
                            </td>
                            <td>${escapeHtml(e.category)}</td>
                            <td>${escapeHtml(e.note || '–')}</td>
                            <td>${escapeHtml(e.createdBy || '–')}</td>
                            <td class="num" style="font-weight:700; color:${e.type === 'income' ? 'var(--success)' : 'var(--danger)'};">
                              ${e.type === 'income' ? '+' : '−'}${escapeHtml(formatEuro(e.amount))}
                            </td>
                            <td class="num">
                              <button
                                type="button"
                                class="btn btn-danger-outline btn-sm"
                                data-action="delete-cash-entry"
                                data-id="${escapeHtml(e.id)}"
                              >
                                Löschen
                              </button>
                            </td>
                          </tr>
                        `
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `;
}

function renderAdminQuarterTab(state) {
  const availableQuarters = [
    state.settings.currentQuarterName,
    ...state.quarterArchives
      .map((a) => a.quarter)
      .filter((q) => q !== state.settings.currentQuarterName)
      .reverse(),
  ];

  const activeQuarter =
    ui.selectedQuarterView && availableQuarters.includes(ui.selectedQuarterView)
      ? ui.selectedQuarterView
      : state.settings.currentQuarterName;
  const isCurrentQuarter = activeQuarter === state.settings.currentQuarterName;

  const report = getMemberQuarterReport(state, activeQuarter);
  const drinkCols = state.drinks.map((d) => ({ id: d.id, name: d.name }));

  const totalSum = report.reduce((s, r) => s + r.totalAmount, 0);
  const totalOpen = report.reduce((s, r) => s + r.openAmount, 0);
  const totalPaid = report.reduce((s, r) => s + r.paidAmount, 0);

  return `
    <div class="stack-md">
      <section class="card row-between">
        <div class="row-wrap">
          <div class="field">
            <label for="quarter-select">Abrechnungszeitraum</label>
            <select id="quarter-select" class="select" style="min-width: 170px;" data-action="select-quarter-view">
              ${availableQuarters
                .map(
                  (q) =>
                    `<option value="${escapeHtml(q)}" ${q === activeQuarter ? 'selected' : ''}>${escapeHtml(q)}${
                      q === state.settings.currentQuarterName ? ' (Aktuell)' : ' (Archiv)'
                    }</option>`
                )
                .join('')}
            </select>
          </div>
        </div>

        <div class="row-wrap">
          <button type="button" class="btn" data-action="export-csv" data-quarter="${escapeHtml(activeQuarter)}">
            ⬇ CSV-Export (${escapeHtml(activeQuarter)})
          </button>
          ${
            isCurrentQuarter
              ? `
                <button type="button" class="btn btn-accent" data-action="open-new-quarter">
                  ↻ Neues Quartal starten
                </button>
              `
              : ''
          }
        </div>
      </section>

      <section class="kpi-row">
        <div class="card">
          <div class="kpi-label">Gesamtverbrauch (${escapeHtml(activeQuarter)})</div>
          <div class="kpi-value">${escapeHtml(formatEuro(totalSum))}</div>
        </div>
        <div class="card">
          <div class="kpi-label">Bereits bezahlt</div>
          <div class="kpi-value is-positive">${escapeHtml(formatEuro(totalPaid))}</div>
        </div>
        <div class="card">
          <div class="kpi-label">Noch offen</div>
          <div class="kpi-value ${totalOpen > 0 ? 'is-negative' : ''}">${escapeHtml(formatEuro(totalOpen))}</div>
        </div>
      </section>

      <section class="card stack-sm">
        <div class="row-between">
          <h2 class="section-title">Quartalsabrechnung ${escapeHtml(activeQuarter)}</h2>
          <span class="section-subtitle">„Als bezahlt markieren“ bucht den Zahlungseingang automatisch im Kassenbuch.</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Mitglied</th>
                ${drinkCols.map((d) => `<th class="num">${escapeHtml(d.name)}</th>`).join('')}
                <th class="num">Kaffee</th>
                <th class="num">Gesamt</th>
                <th class="num">Bezahlt</th>
                <th class="num">Offen</th>
                <th>Status</th>
                <th class="num">Aktion</th>
              </tr>
            </thead>
            <tbody>
              ${report
                .map((r) => {
                  const coffeeEuro = r.coffeeCupAmount + r.coffeeFlatRateAmount;
                  let statusBadge = '<span class="badge badge-muted">Keine Buchung</span>';
                  if (r.paymentStatus === 'paid') {
                    statusBadge = '<span class="badge badge-success">Bezahlt</span>';
                  } else if (r.paymentStatus === 'open') {
                    statusBadge = '<span class="badge badge-warning">Offen</span>';
                  }

                  return `
                    <tr>
                      <td>
                        <strong>${escapeHtml(r.name)}</strong>
                        ${
                          r.status === 'paused'
                            ? ' <span class="badge badge-muted">Pausiert</span>'
                            : ''
                        }
                      </td>
                      ${drinkCols
                        .map((d) => `<td class="num">${r.drinkCounts[d.id] || 0}</td>`)
                        .join('')}
                      <td class="num">
                        ${
                          coffeeEuro > 0
                            ? `${escapeHtml(formatEuro(coffeeEuro))}${
                                r.coffeeCupCount > 0 ? ` (${r.coffeeCupCount}×)` : ' (Abo)'
                              }`
                            : '0,00 €'
                        }
                      </td>
                      <td class="num"><strong>${escapeHtml(formatEuro(r.totalAmount))}</strong></td>
                      <td class="num">${escapeHtml(formatEuro(r.paidAmount))}</td>
                      <td class="num"><strong>${escapeHtml(formatEuro(r.openAmount))}</strong></td>
                      <td>${statusBadge}</td>
                      <td class="num">
                        ${
                          isCurrentQuarter && r.openAmount > 0
                            ? `
                              <button
                                type="button"
                                class="btn btn-success btn-sm"
                                data-action="mark-quarter-paid"
                                data-id="${escapeHtml(r.memberId)}"
                              >
                                ✓ Als bezahlt markieren
                              </button>
                            `
                            : '–'
                        }
                      </td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `;
}

function renderAdminSettingsTab(snapshot) {
  const { state, syncUrl, syncStatus } = snapshot;
  const s = state.settings;
  const teamShareLink = syncUrl
    ? `${window.location.origin}${window.location.pathname}?syncUrl=${encodeURIComponent(syncUrl)}`
    : '';

  return `
    <div class="stack-md">
      <section class="card stack-md">
        <div>
          <h2 class="section-title">Optionales Kaffeegeld-Modul</h2>
          <p class="section-subtitle">Lege fest, wie Kaffee im Team abgerechnet wird.</p>
        </div>

        <form id="form-coffee-settings" class="stack-md">
          <div class="radio-cards">
            <label class="radio-card ${s.coffeeMode === COFFEE_MODES.SPONSORED ? 'is-selected' : ''}">
              <input type="radio" name="coffeeMode" value="${COFFEE_MODES.SPONSORED}" ${
                s.coffeeMode === COFFEE_MODES.SPONSORED ? 'checked' : ''
              } />
              <div>
                <strong>Vom Chef gesponsert (0,00 €)</strong>
                <div class="section-subtitle">Standard: Kaffee wird nicht berechnet.</div>
              </div>
            </label>

            <label class="radio-card ${s.coffeeMode === COFFEE_MODES.FLAT_RATE ? 'is-selected' : ''}">
              <input type="radio" name="coffeeMode" value="${COFFEE_MODES.FLAT_RATE}" ${
                s.coffeeMode === COFFEE_MODES.FLAT_RATE ? 'checked' : ''
              } />
              <div style="width:100%;">
                <strong>Feste Pauschale pro Abrechnungszeitraum</strong>
                <div class="section-subtitle">Gilt nur für Mitglieder mit „Kaffee-Abo = Ja“.</div>
                <div class="row-wrap" style="margin-top:8px;">
                  <label for="coffee-flat-rate" style="font-size:0.84rem; font-weight:700;">Pauschale (€):</label>
                  <input
                    id="coffee-flat-rate"
                    name="coffeeFlatRate"
                    class="input"
                    style="width:130px;"
                    type="number"
                    step="0.01"
                    min="0"
                    value="${s.coffeeFlatRate.toFixed(2)}"
                  />
                </div>
              </div>
            </label>

            <label class="radio-card ${s.coffeeMode === COFFEE_MODES.PER_CUP ? 'is-selected' : ''}">
              <input type="radio" name="coffeeMode" value="${COFFEE_MODES.PER_CUP}" ${
                s.coffeeMode === COFFEE_MODES.PER_CUP ? 'checked' : ''
              } />
              <div style="width:100%;">
                <strong>Einzelbuchung pro Tasse</strong>
                <div class="section-subtitle">Zeigt einen optionalen Kaffee-Button direkt auf der Startseite.</div>
                <div class="row-wrap" style="margin-top:8px;">
                  <label for="coffee-cup-price" style="font-size:0.84rem; font-weight:700;">Preis pro Tasse (€):</label>
                  <input
                    id="coffee-cup-price"
                    name="coffeeCupPrice"
                    class="input"
                    style="width:130px;"
                    type="number"
                    step="0.01"
                    min="0"
                    value="${s.coffeeCupPrice.toFixed(2)}"
                  />
                </div>
              </div>
            </label>
          </div>

          <div>
            <button type="submit" class="btn btn-primary">Kaffeegeld-Einstellung speichern</button>
          </div>
        </form>
      </section>

      <section class="card stack-md">
        <div>
          <h2 class="section-title">Zentrale Google-Synchronisation (Google Sheets via Apps Script)</h2>
          <p class="section-subtitle">
            Status: <strong>${escapeHtml(syncStatus.mode === 'google' ? syncStatus.state : 'Nur lokal (Demo/Offline)')}</strong>
            ${syncStatus.lastSyncedAt ? ` · Letzter Sync: ${escapeHtml(formatDateTime(syncStatus.lastSyncedAt))}` : ''}
            ${syncStatus.lastError ? ` · Fehler: ${escapeHtml(syncStatus.lastError)}` : ''}
          </p>
        </div>

        <form id="form-google-sync" class="stack-sm">
          <div class="field">
            <label for="gas-url">Google Apps Script Web-App URL</label>
            <input
              id="gas-url"
              name="syncUrl"
              class="input"
              type="url"
              value="${escapeHtml(syncUrl)}"
              placeholder="https://script.google.com/macros/s/.../exec"
            />
          </div>
          <div class="row-wrap">
            <button type="submit" class="btn btn-primary">URL speichern &amp; synchronisieren</button>
            ${
              syncUrl
                ? `
                  <button type="button" class="btn" data-action="push-to-google">Lokale Daten zu Google hochladen</button>
                  <button type="button" class="btn" data-action="copy-team-link">Team-Link kopieren</button>
                  <button type="button" class="btn btn-danger-outline" data-action="clear-sync-url">Trennen</button>
                `
                : ''
            }
          </div>
        </form>

        ${
          teamShareLink
            ? `
              <div class="alert alert-info">
                <strong>Team-Link (einmal öffnen auf Handy/Kiosk-Tablet):</strong>
                <div class="code-block" style="margin-top:6px;">${escapeHtml(teamShareLink)}</div>
              </div>
            `
            : ''
        }

        <details>
          <summary style="cursor:pointer; font-weight:700;">Kurzanleitung: Google Sheets Sync in 3 Minuten einrichten</summary>
          <ol style="margin-top:8px; padding-left:20px; font-size:0.9rem; color:var(--text-muted);" class="stack-sm">
            <li>Neues Google Sheet in Google Drive erstellen.</li>
            <li>Im Menü auf <strong>Erweiterungen → Apps Script</strong> klicken.</li>
            <li>Den kompletten Code aus <code>google-apps-script/Code.gs</code> einfügen und speichern.</li>
            <li>Oben rechts auf <strong>Bereitstellen → Neue Bereitstellung → Web-App</strong> klicken (Ausführen als: <em>Ich</em>, Zugriff: <em>Jeder</em>).</li>
            <li>Die erzeugte <code>https://script.google.com/macros/s/.../exec</code> URL hier einfügen und auf „Lokale Daten zu Google hochladen“ oder „URL speichern“ klicken.</li>
          </ol>
        </details>
      </section>

      <section class="card stack-md">
        <div>
          <h2 class="section-title">Admin-Sicherheit (Opheys &amp; Heidkamp)</h2>
          <p class="section-subtitle">PIN-Schutz für den Admin-Bereich (Standard-PIN: <code>2026</code>).</p>
        </div>
        <form id="form-admin-pin" class="row-wrap">
          <div class="field">
            <label for="new-admin-pin">Neue Admin-PIN (min. 4 Zeichen)</label>
            <input id="new-admin-pin" name="adminPin" class="input" type="password" minlength="4" placeholder="Neue PIN" required />
          </div>
          <div style="align-self:flex-end;">
            <button type="submit" class="btn btn-primary">PIN ändern</button>
          </div>
        </form>
      </section>
    </div>
  `;
}

function renderAdminView(snapshot) {
  const { state } = snapshot;
  const tabs = [
    { id: 'members', label: '👥 Mitglieder & Schicht' },
    { id: 'drinks', label: '🥤 Getränke & Bestand' },
    { id: 'cashbook', label: '💶 Kassenbuch & Gewinn' },
    { id: 'quarter', label: '📊 Quartalsabrechnung' },
    { id: 'settings', label: '⚙️ Kaffeegeld & Google Sync' },
  ];

  let body = '';
  if (ui.adminTab === 'members') body = renderAdminMembersTab(state);
  else if (ui.adminTab === 'drinks') body = renderAdminDrinksTab(state);
  else if (ui.adminTab === 'cashbook') body = renderAdminCashbookTab(state);
  else if (ui.adminTab === 'quarter') body = renderAdminQuarterTab(state);
  else body = renderAdminSettingsTab(snapshot);

  return `
    <main class="container">
      <nav class="admin-tabs" aria-label="Admin-Navigation">
        ${tabs
          .map(
            (t) => `
              <button
                type="button"
                class="admin-tab ${ui.adminTab === t.id ? 'is-active' : ''}"
                data-action="switch-admin-tab"
                data-tab="${t.id}"
              >
                ${escapeHtml(t.label)}
              </button>
            `
          )
          .join('')}
      </nav>
      ${body}
    </main>
  `;
}

function renderModal(snapshot) {
  if (!ui.modal) return '';
  const { state } = snapshot;

  if (ui.modal.type === 'book-drink') {
    const member = state.members.find((m) => m.id === ui.modal.memberId);
    if (!member) return '';
    const openMap = getMemberOpenAmountMap(state);
    const open = openMap.get(member.id) || 0;
    const drinks = getActiveDrinks(state);

    return `
      <div class="modal-backdrop" data-action="close-modal-backdrop">
        <div class="modal-panel" role="dialog" aria-modal="true" aria-label="Getränk buchen">
          <div class="modal-header">
            <div>
              <h2 class="modal-title">${escapeHtml(member.name)}</h2>
              <p class="modal-subtitle">Aktuell offen: <strong>${escapeHtml(formatEuro(open))}</strong> · 1 Tipp bucht 1 Dose sofort</p>
            </div>
            <button type="button" class="btn-close" data-action="close-modal" aria-label="Schließen">×</button>
          </div>

          <div class="drink-picker-grid">
            ${drinks
              .map((d) => {
                const isEmpty = d.stock <= 0;
                const isLow = !isEmpty && d.stock <= d.minStock;
                const stockClass = isEmpty ? 'is-empty' : isLow ? 'is-low' : '';
                const stockLabel = isEmpty ? 'Ausverkauft (0)' : `Bestand: ${d.stock} Dosen`;
                return `
                  <button
                    type="button"
                    class="drink-tile"
                    data-action="book-drink"
                    data-member-id="${escapeHtml(member.id)}"
                    data-drink-id="${escapeHtml(d.id)}"
                    ${isEmpty ? 'disabled' : ''}
                  >
                    <div class="drink-name">${escapeHtml(d.name)}</div>
                    <div class="drink-price">${escapeHtml(formatEuro(d.vk))}</div>
                    <div class="drink-stock ${stockClass}">${escapeHtml(stockLabel)}</div>
                  </button>
                `;
              })
              .join('')}

            ${
              state.settings.coffeeMode === COFFEE_MODES.PER_CUP
                ? `
                  <button
                    type="button"
                    class="drink-tile is-coffee"
                    data-action="book-coffee"
                    data-member-id="${escapeHtml(member.id)}"
                  >
                    <div class="drink-name">☕ Kaffee (1 Tasse)</div>
                    <div class="drink-price">${escapeHtml(formatEuro(state.settings.coffeeCupPrice))}</div>
                    <div class="drink-stock">Einzelbuchung</div>
                  </button>
                `
                : ''
            }
          </div>
        </div>
      </div>
    `;
  }

  if (ui.modal.type === 'coffee-member-picker') {
    const members = getActiveMembers(state);
    return `
      <div class="modal-backdrop" data-action="close-modal-backdrop">
        <div class="modal-panel" role="dialog" aria-modal="true" aria-label="Kaffee buchen">
          <div class="modal-header">
            <div>
              <h2 class="modal-title">☕ Kaffee buchen (${escapeHtml(formatEuro(state.settings.coffeeCupPrice))})</h2>
              <p class="modal-subtitle">Für welches Mitglied soll 1 Tasse gebucht werden?</p>
            </div>
            <button type="button" class="btn-close" data-action="close-modal" aria-label="Schließen">×</button>
          </div>
          <div class="drink-picker-grid">
            ${members
              .map(
                (m) => `
                  <button
                    type="button"
                    class="drink-tile is-coffee"
                    style="min-height: 82px;"
                    data-action="book-coffee"
                    data-member-id="${escapeHtml(m.id)}"
                  >
                    <div class="drink-name">${escapeHtml(m.name)}</div>
                    <div class="drink-stock">1 Tasse · ${escapeHtml(formatEuro(state.settings.coffeeCupPrice))}</div>
                  </button>
                `
              )
              .join('')}
          </div>
        </div>
      </div>
    `;
  }

  if (ui.modal.type === 'admin-login') {
    return `
      <div class="modal-backdrop" data-action="close-modal-backdrop">
        <div class="modal-panel" role="dialog" aria-modal="true" aria-label="Admin-Anmeldung">
          <div class="modal-header">
            <div>
              <h2 class="modal-title">Admin-Freischaltung</h2>
              <p class="modal-subtitle">Ausschließlich für Opheys &amp; Heidkamp.</p>
            </div>
            <button type="button" class="btn-close" data-action="close-modal" aria-label="Schließen">×</button>
          </div>
          <form id="form-admin-login" class="stack-md">
            <div class="field">
              <label for="login-admin-name">Admin auswählen</label>
              <select id="login-admin-name" name="adminName" class="select">
                ${ADMIN_USERS.map((u) => `<option value="${escapeHtml(u)}">${escapeHtml(u)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label for="login-admin-pin">Admin-PIN</label>
              <input
                id="login-admin-pin"
                name="pin"
                class="input"
                type="password"
                inputmode="numeric"
                placeholder="PIN eingeben (Standard: 2026)"
                autofocus
                required
              />
            </div>
            <div class="row-wrap" style="justify-content:flex-end;">
              <button type="button" class="btn" data-action="close-modal">Abbrechen</button>
              <button type="submit" class="btn btn-primary">Freischalten</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  if (ui.modal.type === 'edit-member') {
    const member = state.members.find((m) => m.id === ui.modal.memberId);
    if (!member) return '';
    return `
      <div class="modal-backdrop" data-action="close-modal-backdrop">
        <div class="modal-panel" role="dialog" aria-modal="true" aria-label="Mitglied bearbeiten">
          <div class="modal-header">
            <h2 class="modal-title">Mitglied bearbeiten</h2>
            <button type="button" class="btn-close" data-action="close-modal" aria-label="Schließen">×</button>
          </div>
          <form id="form-edit-member" data-id="${escapeHtml(member.id)}" class="stack-md">
            <div class="field">
              <label for="edit-member-name">Name</label>
              <input id="edit-member-name" name="name" class="input" type="text" value="${escapeHtml(member.name)}" required />
            </div>
            <div class="field">
              <label for="edit-member-status">Status</label>
              <select id="edit-member-status" name="status" class="select">
                <option value="active" ${member.status === 'active' ? 'selected' : ''}>Aktiv (auf Startseite sichtbar)</option>
                <option value="paused" ${member.status === 'paused' ? 'selected' : ''}>Pausiert / Schichtwechsel</option>
              </select>
            </div>
            <div class="field">
              <label for="edit-member-abo">Kaffee-Abo</label>
              <select id="edit-member-abo" name="coffeeAbo" class="select">
                <option value="false" ${!member.coffeeAbo ? 'selected' : ''}>Nein</option>
                <option value="true" ${member.coffeeAbo ? 'selected' : ''}>Ja</option>
              </select>
            </div>
            <div class="row-wrap" style="justify-content:flex-end;">
              <button type="button" class="btn" data-action="close-modal">Abbrechen</button>
              <button type="submit" class="btn btn-primary">Speichern</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  if (ui.modal.type === 'edit-drink') {
    const drink = state.drinks.find((d) => d.id === ui.modal.drinkId);
    if (!drink) return '';
    return `
      <div class="modal-backdrop" data-action="close-modal-backdrop">
        <div class="modal-panel" role="dialog" aria-modal="true" aria-label="Getränk bearbeiten">
          <div class="modal-header">
            <h2 class="modal-title">${escapeHtml(drink.name)} bearbeiten</h2>
            <button type="button" class="btn-close" data-action="close-modal" aria-label="Schließen">×</button>
          </div>
          <form id="form-edit-drink" data-id="${escapeHtml(drink.id)}" class="stack-md">
            <div class="field">
              <label for="edit-drink-name">Name</label>
              <input id="edit-drink-name" name="name" class="input" type="text" value="${escapeHtml(drink.name)}" required />
            </div>
            <div class="form-grid">
              <div class="field">
                <label for="edit-drink-ek">EK (€)</label>
                <input id="edit-drink-ek" name="ek" class="input" type="number" step="0.01" min="0" value="${drink.ek.toFixed(2)}" required />
              </div>
              <div class="field">
                <label for="edit-drink-vk">VK (€)</label>
                <input id="edit-drink-vk" name="vk" class="input" type="number" step="0.01" min="0" value="${drink.vk.toFixed(2)}" required />
              </div>
              <div class="field">
                <label for="edit-drink-stock">Bestand (Dosen)</label>
                <input id="edit-drink-stock" name="stock" class="input" type="number" step="1" min="0" value="${drink.stock}" required />
              </div>
              <div class="field">
                <label for="edit-drink-min">Warnschwelle</label>
                <input id="edit-drink-min" name="minStock" class="input" type="number" step="1" min="0" value="${drink.minStock}" required />
              </div>
            </div>
            <div class="field">
              <label for="edit-drink-active">Auf Startseite anzeigen</label>
              <select id="edit-drink-active" name="active" class="select">
                <option value="true" ${drink.active !== false ? 'selected' : ''}>Ja (Aktiv)</option>
                <option value="false" ${drink.active === false ? 'selected' : ''}>Nein (Ausgeblendet)</option>
              </select>
            </div>
            <div class="row-wrap" style="justify-content:flex-end;">
              <button type="button" class="btn" data-action="close-modal">Abbrechen</button>
              <button type="submit" class="btn btn-primary">Speichern</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  if (ui.modal.type === 'restock-drink') {
    const drink = state.drinks.find((d) => d.id === ui.modal.drinkId);
    if (!drink) return '';
    const defaultQty = 24;
    const defaultCost = (drink.ek * defaultQty).toFixed(2);
    return `
      <div class="modal-backdrop" data-action="close-modal-backdrop">
        <div class="modal-panel" role="dialog" aria-modal="true" aria-label="Wareneingang einbuchen">
          <div class="modal-header">
            <div>
              <h2 class="modal-title">+ Wareneingang: ${escapeHtml(drink.name)}</h2>
              <p class="modal-subtitle">Aktueller Bestand: ${drink.stock} Dosen · EK: ${escapeHtml(formatEuro(drink.ek))} / Dose</p>
            </div>
            <button type="button" class="btn-close" data-action="close-modal" aria-label="Schließen">×</button>
          </div>

          <form id="form-restock-drink" data-id="${escapeHtml(drink.id)}" data-ek="${drink.ek}" class="stack-md">
            <div class="row-wrap">
              <button type="button" class="btn btn-sm" data-action="set-restock-qty" data-qty="24">+24 Dosen (Palette)</button>
              <button type="button" class="btn btn-sm" data-action="set-restock-qty" data-qty="30">+30 Dosen</button>
              <button type="button" class="btn btn-sm" data-action="set-restock-qty" data-qty="48">+48 Dosen</button>
            </div>

            <div class="form-grid">
              <div class="field">
                <label for="restock-qty">Menge (Dosen)</label>
                <input id="restock-qty" name="quantity" class="input" type="number" min="1" step="1" value="${defaultQty}" required />
              </div>
              <div class="field">
                <label for="restock-cost">Gesamt-Einkaufspreis (€)</label>
                <input id="restock-cost" name="totalCost" class="input" type="number" min="0" step="0.01" value="${defaultCost}" required />
              </div>
            </div>

            <div class="form-grid">
              <div class="field">
                <label for="restock-date">Datum</label>
                <input id="restock-date" name="date" class="input" type="date" value="${todayIsoDate()}" required />
              </div>
              <div class="field">
                <label for="restock-note">Notiz (optional)</label>
                <input id="restock-note" name="note" class="input" type="text" placeholder="z. B. Einkauf Luxemburg" />
              </div>
            </div>

            <div class="alert alert-info">
              Der Einkaufspreis wird automatisch als <strong>Ausgabe (Getränkeeinkauf)</strong> im Kassenbuch verbucht.
            </div>

            <div class="row-wrap" style="justify-content:flex-end;">
              <button type="button" class="btn" data-action="close-modal">Abbrechen</button>
              <button type="submit" class="btn btn-accent">Wareneingang buchen</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  if (ui.modal.type === 'new-quarter') {
    const current = state.settings.currentQuarterName;
    const suggested = getNextQuarterLabel(current);
    return `
      <div class="modal-backdrop" data-action="close-modal-backdrop">
        <div class="modal-panel" role="dialog" aria-modal="true" aria-label="Neues Quartal starten">
          <div class="modal-header">
            <div>
              <h2 class="modal-title">Neues Quartal starten</h2>
              <p class="modal-subtitle">Aktuelles Quartal: <strong>${escapeHtml(current)}</strong></p>
            </div>
            <button type="button" class="btn-close" data-action="close-modal" aria-label="Schließen">×</button>
          </div>
          <form id="form-new-quarter" class="stack-md">
            <div class="alert alert-warning">
              Dadurch werden <strong>nur die offenen Quartalsbeträge der Mitglieder</strong> für das neue Quartal zurückgesetzt und <strong>${escapeHtml(current)}</strong> im Archiv gespeichert. Kassenbestand und Dosenbestand laufen nahtlos weiter!
            </div>
            <div class="field">
              <label for="next-quarter-name">Bezeichnung für das neue Quartal</label>
              <input id="next-quarter-name" name="nextQuarterName" class="input" type="text" value="${escapeHtml(suggested)}" required />
            </div>
            <div class="row-wrap" style="justify-content:flex-end;">
              <button type="button" class="btn" data-action="close-modal">Abbrechen</button>
              <button type="submit" class="btn btn-accent">Jetzt neues Quartal starten</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  return '';
}

function renderUndoLayer() {
  let layer = document.getElementById('undo-layer');
  if (!layer) return;
  if (!ui.undoState) {
    layer.innerHTML = '';
    return;
  }
  layer.innerHTML = `
    <div class="undo-banner" role="status" aria-live="polite">
      <div class="undo-banner-body">
        <div>
          <div class="undo-message">${escapeHtml(ui.undoState.message)}</div>
          <div class="undo-sub">${escapeHtml(ui.undoState.sub)}</div>
        </div>
        <button id="undo-action-btn" type="button" class="undo-btn" data-action="undo-booking" data-id="${escapeHtml(ui.undoState.bookingId)}">
          Rückgängig (${ui.undoState.remainingSec}s)
        </button>
      </div>
      <div class="undo-progress">
        <div class="undo-progress-bar"></div>
      </div>
    </div>
  `;
}

function renderToastLayer() {
  let layer = document.getElementById('toast-layer');
  if (!layer) return;
  if (!ui.toast) {
    layer.innerHTML = '';
    return;
  }
  const cls =
    ui.toast.kind === 'error'
      ? 'is-error'
      : ui.toast.kind === 'success'
      ? 'is-success'
      : '';
  layer.innerHTML = `<div class="toast-banner ${cls}" role="alert">${escapeHtml(ui.toast.message)}</div>`;
}

function render() {
  const app = document.getElementById('app');
  if (!app) return;
  const snapshot = store.getSnapshot();
  const showAdmin = ui.view === 'admin' && snapshot.adminSession;

  app.innerHTML = `
    ${renderHeader(snapshot)}
    ${showAdmin ? renderAdminView(snapshot) : renderPublicView(snapshot)}
    ${renderModal(snapshot)}
  `;
}

function downloadCsv(filename, content) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// Event delegation for clicks
document.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-action]');
  if (!target) return;

  resetAdminIdleTimer();
  const action = target.dataset.action;
  const snapshot = store.getSnapshot();
  const adminName = snapshot.adminSession?.adminName || 'Admin';

  try {
    if (action === 'select-member') {
      ui.modal = { type: 'book-drink', memberId: target.dataset.id };
      render();
      return;
    }

    if (action === 'open-coffee-picker') {
      ui.modal = { type: 'coffee-member-picker' };
      render();
      return;
    }

    if (action === 'close-modal') {
      ui.modal = null;
      render();
      return;
    }

    if (action === 'close-modal-backdrop') {
      if (event.target === target) {
        ui.modal = null;
        render();
      }
      return;
    }

    if (action === 'book-drink') {
      const memberId = target.dataset.memberId;
      const drinkId = target.dataset.drinkId;
      const { booking } = store.dispatch('bookDrink', { memberId, drinkId });
      ui.modal = null;
      render();
      showUndoBanner({
        bookingId: booking.id,
        message: `✓ 1× ${booking.itemName} (${formatEuro(booking.unitVk)}) für ${booking.memberName} gebucht`,
        sub: 'Bestand um 1 reduziert · Fehl-Tipp? 8 Sekunden lang korrigierbar.',
      });
      return;
    }

    if (action === 'book-coffee') {
      const memberId = target.dataset.memberId;
      const { booking } = store.dispatch('bookCoffeeCup', { memberId });
      ui.modal = null;
      render();
      showUndoBanner({
        bookingId: booking.id,
        message: `✓ ☕ 1× Kaffee (${formatEuro(booking.unitVk)}) für ${booking.memberName} gebucht`,
        sub: 'Fehl-Tipp? 8 Sekunden lang korrigierbar.',
      });
      return;
    }

    if (action === 'undo-booking') {
      const bookingId = target.dataset.id;
      store.dispatch('undoBooking', bookingId);
      clearUndoBanner();
      showToast('Buchung wurde rückgängig gemacht.', 'success');
      return;
    }

    if (action === 'open-admin') {
      if (snapshot.adminSession) {
        ui.view = 'admin';
        resetAdminIdleTimer();
      } else {
        ui.modal = { type: 'admin-login' };
      }
      render();
      return;
    }

    if (action === 'go-public') {
      ui.view = 'public';
      ui.modal = null;
      render();
      return;
    }

    if (action === 'admin-logout') {
      store.logoutAdmin();
      ui.view = 'public';
      ui.modal = null;
      showToast('Admin-Bereich gesperrt.', 'info');
      render();
      return;
    }

    if (action === 'switch-admin-tab') {
      ui.adminTab = target.dataset.tab;
      render();
      return;
    }

    if (action === 'toggle-member-status') {
      const member = snapshot.state.members.find((m) => m.id === target.dataset.id);
      if (!member) return;
      const nextStatus = member.status === 'active' ? 'paused' : 'active';
      store.dispatch('saveMember', {
        id: member.id,
        name: member.name,
        status: nextStatus,
        coffeeAbo: member.coffeeAbo,
      });
      showToast(
        `${member.name}: ${nextStatus === 'active' ? 'Aktiv' : 'Pausiert / Schichtwechsel'}`,
        'success'
      );
      return;
    }

    if (action === 'toggle-member-abo') {
      const member = snapshot.state.members.find((m) => m.id === target.dataset.id);
      if (!member) return;
      store.dispatch('saveMember', {
        id: member.id,
        name: member.name,
        status: member.status,
        coffeeAbo: !member.coffeeAbo,
      });
      showToast(`${member.name}: Kaffee-Abo ${!member.coffeeAbo ? 'Ja' : 'Nein'}`, 'success');
      return;
    }

    if (action === 'edit-member') {
      ui.modal = { type: 'edit-member', memberId: target.dataset.id };
      render();
      return;
    }

    if (action === 'edit-drink') {
      ui.modal = { type: 'edit-drink', drinkId: target.dataset.id };
      render();
      return;
    }

    if (action === 'open-restock') {
      ui.modal = { type: 'restock-drink', drinkId: target.dataset.id };
      render();
      return;
    }

    if (action === 'set-restock-qty') {
      const qty = Number(target.dataset.qty);
      const form = document.getElementById('form-restock-drink');
      const qtyInput = document.getElementById('restock-qty');
      const costInput = document.getElementById('restock-cost');
      if (form && qtyInput && costInput) {
        const ek = Number(form.dataset.ek || 0);
        qtyInput.value = String(qty);
        costInput.value = (ek * qty).toFixed(2);
      }
      return;
    }

    if (action === 'delete-cash-entry') {
      if (!window.confirm('Diesen Kassenbuch-Eintrag wirklich löschen?')) return;
      store.dispatch('deleteCashEntry', target.dataset.id);
      showToast('Kassenbuch-Eintrag gelöscht.', 'info');
      return;
    }

    if (action === 'mark-quarter-paid') {
      const memberId = target.dataset.id;
      store.dispatch('markQuarterPaid', { memberId, adminName });
      showToast('Als bezahlt markiert & im Kassenbuch verbucht.', 'success');
      return;
    }

    if (action === 'open-new-quarter') {
      ui.modal = { type: 'new-quarter' };
      render();
      return;
    }

    if (action === 'export-csv') {
      const quarter = target.dataset.quarter || snapshot.state.settings.currentQuarterName;
      const csv = buildQuarterCsv(snapshot.state, quarter);
      const safeQ = quarter.replace(/[^a-zA-Z0-9_-]/g, '_');
      downloadCsv(`kaffeekasse_${safeQ}.csv`, csv);
      showToast(`CSV für ${quarter} exportiert.`, 'success');
      return;
    }

    if (action === 'sync-now') {
      await store.syncFromServer();
      const after = store.getSnapshot().syncStatus;
      if (after.mode === 'local') {
        showToast('Läuft aktuell lokal. Google Sync kann im Admin-Bereich eingerichtet werden.', 'info');
      } else if (after.state === 'ok') {
        showToast('Mit Google Sheets synchronisiert.', 'success');
      } else if (after.state === 'error') {
        showToast(`Sync-Fehler: ${after.lastError}`, 'error');
      }
      return;
    }

    if (action === 'push-to-google') {
      await store.pushFullStateToGoogle();
      showToast('Alle lokalen Daten erfolgreich zu Google Sheets hochgeladen.', 'success');
      return;
    }

    if (action === 'copy-team-link') {
      const teamLink = `${window.location.origin}${window.location.pathname}?syncUrl=${encodeURIComponent(snapshot.syncUrl)}`;
      await navigator.clipboard.writeText(teamLink);
      showToast('Team-Link in die Zwischenablage kopiert!', 'success');
      return;
    }

    if (action === 'clear-sync-url') {
      if (!window.confirm('Google Sync auf diesem Gerät trennen?')) return;
      store.setSyncUrl('');
      showToast('Google Sync getrennt.', 'info');
      return;
    }

    if (action === 'trigger-install') {
      if (ui.deferredInstallPrompt) {
        ui.deferredInstallPrompt.prompt();
        await ui.deferredInstallPrompt.userChoice;
        ui.deferredInstallPrompt = null;
        render();
      }
      return;
    }

    if (action === 'dismiss-install') {
      ui.installDismissed = true;
      localStorage.setItem('kaffeekasse_install_dismissed', '1');
      render();
      return;
    }
  } catch (err) {
    showToast(err.message || 'Fehler bei der Aktion.', 'error');
  }
});

// Change events (selects / restock quantity auto-calculation)
document.addEventListener('change', (event) => {
  const target = event.target;
  if (target.dataset?.action === 'select-quarter-view') {
    ui.selectedQuarterView = target.value;
    render();
  }
  if (target.name === 'coffeeMode') {
    document.querySelectorAll('.radio-card').forEach((el) => el.classList.remove('is-selected'));
    target.closest('.radio-card')?.classList.add('is-selected');
  }
});

document.addEventListener('input', (event) => {
  const target = event.target;
  if (target.id === 'restock-qty') {
    const form = document.getElementById('form-restock-drink');
    const costInput = document.getElementById('restock-cost');
    if (form && costInput) {
      const ek = Number(form.dataset.ek || 0);
      const qty = Math.max(0, Number(target.value || 0));
      costInput.value = (ek * qty).toFixed(2);
    }
  }
});

// Form submissions
document.addEventListener('submit', async (event) => {
  const form = event.target;
  if (!form || !form.id) return;
  event.preventDefault();

  resetAdminIdleTimer();
  const data = new FormData(form);
  const snapshot = store.getSnapshot();
  const adminName = snapshot.adminSession?.adminName || 'Admin';

  try {
    if (form.id === 'form-admin-login') {
      const selectedAdmin = String(data.get('adminName') || '');
      const pin = String(data.get('pin') || '');
      if (!verifyAdminAuth(snapshot.state, selectedAdmin, pin)) {
        showToast('Zugriff verweigert: Ungültige Admin-PIN.', 'error');
        return;
      }
      store.loginAdmin(selectedAdmin);
      ui.modal = null;
      ui.view = 'admin';
      resetAdminIdleTimer();
      render();
      showToast(`Admin-Bereich für ${selectedAdmin} freigeschaltet.`, 'success');
      return;
    }

    if (form.id === 'form-add-member') {
      store.dispatch('saveMember', {
        name: data.get('name'),
        status: data.get('status'),
        coffeeAbo: data.get('coffeeAbo') === 'true',
      });
      form.reset();
      showToast('Mitglied angelegt.', 'success');
      return;
    }

    if (form.id === 'form-edit-member') {
      store.dispatch('saveMember', {
        id: form.dataset.id,
        name: data.get('name'),
        status: data.get('status'),
        coffeeAbo: data.get('coffeeAbo') === 'true',
      });
      ui.modal = null;
      render();
      showToast('Mitglied aktualisiert.', 'success');
      return;
    }

    if (form.id === 'form-add-drink') {
      store.dispatch('saveDrink', {
        name: data.get('name'),
        ek: data.get('ek'),
        vk: data.get('vk'),
        stock: data.get('stock'),
        minStock: data.get('minStock'),
      });
      form.reset();
      showToast('Getränkesorte angelegt.', 'success');
      return;
    }

    if (form.id === 'form-edit-drink') {
      store.dispatch('saveDrink', {
        id: form.dataset.id,
        name: data.get('name'),
        ek: data.get('ek'),
        vk: data.get('vk'),
        stock: data.get('stock'),
        minStock: data.get('minStock'),
        active: data.get('active') === 'true',
      });
      ui.modal = null;
      render();
      showToast('Getränkesorte aktualisiert.', 'success');
      return;
    }

    if (form.id === 'form-restock-drink') {
      store.dispatch('restockDrink', {
        drinkId: form.dataset.id,
        quantity: data.get('quantity'),
        totalCost: data.get('totalCost'),
        date: data.get('date'),
        note: data.get('note'),
        adminName,
      });
      ui.modal = null;
      render();
      showToast('Wareneingang & Ausgabe im Kassenbuch verbucht.', 'success');
      return;
    }

    if (form.id === 'form-start-balance') {
      store.dispatch('updateSettings', { startBalance: data.get('startBalance') });
      showToast('Startsaldo aktualisiert.', 'success');
      return;
    }

    if (form.id === 'form-cash-entry') {
      store.dispatch('addCashEntry', {
        date: data.get('date'),
        type: data.get('type'),
        category: data.get('category'),
        amount: data.get('amount'),
        note: data.get('note'),
        adminName,
      });
      form.reset();
      showToast('Kassenbewegung erfasst.', 'success');
      return;
    }

    if (form.id === 'form-new-quarter') {
      const res = store.dispatch('startNewQuarter', {
        nextQuarterName: data.get('nextQuarterName'),
        adminName,
      });
      ui.modal = null;
      ui.selectedQuarterView = res.newQuarter;
      render();
      showToast(`Neues Quartal ${res.newQuarter} gestartet!`, 'success');
      return;
    }

    if (form.id === 'form-coffee-settings') {
      store.dispatch('updateSettings', {
        coffeeMode: data.get('coffeeMode'),
        coffeeFlatRate: data.get('coffeeFlatRate'),
        coffeeCupPrice: data.get('coffeeCupPrice'),
      });
      showToast('Kaffeegeld-Einstellung gespeichert.', 'success');
      return;
    }

    if (form.id === 'form-google-sync') {
      const nextUrl = String(data.get('syncUrl') || '').trim();
      store.setSyncUrl(nextUrl);
      if (nextUrl) {
        await store.syncFromServer();
        const after = store.getSnapshot().syncStatus;
        if (after.state === 'ok') {
          showToast('Mit Google Sheets verbunden & synchronisiert!', 'success');
        } else {
          showToast(`URL gespeichert, Sync-Hinweis: ${after.lastError}`, 'error');
        }
      } else {
        showToast('Lokaler Modus aktiv.', 'info');
      }
      return;
    }

    if (form.id === 'form-admin-pin') {
      store.dispatch('updateSettings', { adminPin: data.get('adminPin') });
      form.reset();
      showToast('Admin-PIN aktualisiert.', 'success');
      return;
    }
  } catch (err) {
    showToast(err.message || 'Fehler beim Speichern.', 'error');
  }
});

// Close modals on Escape key
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && ui.modal) {
    ui.modal = null;
    render();
  }
});

// PWA install prompt capture (Android / Desktop Chrome / Edge)
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  ui.deferredInstallPrompt = event;
  render();
});

// Online / Focus / Periodic sync
window.addEventListener('online', () => {
  store.syncFromServer();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    store.syncFromServer();
  }
});

setInterval(() => {
  if (document.visibilityState === 'visible') {
    store.syncFromServer();
  }
}, 25000);

// Register Service Worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // ignore SW registration failure in unsupported contexts
    });
  });
}

// Subscribe & Initial Render
store.subscribe(() => render());
render();
store.syncFromServer();
