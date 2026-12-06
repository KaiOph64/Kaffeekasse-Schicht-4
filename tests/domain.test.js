import test from 'node:test';
import assert from 'node:assert/strict';

import { COFFEE_MODES, INITIAL_MEMBER_NAMES, createDefaultState } from '../src/defaults.js';
import {
  addCashEntry,
  bookCoffeeCup,
  bookDrink,
  buildQuarterCsv,
  getActiveMembers,
  getCashSummary,
  getLowStockDrinks,
  getMemberOpenAmountMap,
  getMemberQuarterReport,
  markQuarterPaid,
  restockDrink,
  saveDrink,
  saveMember,
  startNewQuarter,
  undoBooking,
  updateSettings,
  verifyAdminAuth,
} from '../src/domain.js';

test('seed state contains all 9 starter members, 729.07 start balance, and starter drinks', () => {
  const state = createDefaultState(new Date('2026-12-01T10:00:00Z'));
  assert.deepEqual(
    state.members.map((m) => m.name),
    INITIAL_MEMBER_NAMES
  );
  assert.equal(state.settings.startBalance, 729.07);
  assert.equal(state.settings.coffeeMode, COFFEE_MODES.SPONSORED);
  assert.equal(state.settings.currentQuarterName, 'Q4/2026');
  assert.equal(state.drinks.length, 3);
  assert.equal(state.drinks[0].minStock, 6);
  assert.equal(getCashSummary(state).realCashBalance, 729.07);
});

test('admin authentication allows only Opheys and Heidkamp with valid PIN', () => {
  const state = createDefaultState();
  assert.equal(verifyAdminAuth(state, 'Opheys', '2026'), true);
  assert.equal(verifyAdminAuth(state, 'Heidkamp', '2026'), true);
  assert.equal(verifyAdminAuth(state, 'Akalan', '2026'), false);
  assert.equal(verifyAdminAuth(state, 'Opheys', '0000'), false);

  const { state: updated } = updateSettings(state, { adminPin: '4321' });
  assert.equal(verifyAdminAuth(updated, 'Opheys', '2026'), false);
  assert.equal(verifyAdminAuth(updated, 'Opheys', '4321'), true);
});

test('booking a drink reduces stock by 1, updates open balance & profit, and undo reverts it cleanly', () => {
  let state = createDefaultState();
  const initialColaStock = state.drinks.find((d) => d.id === 'd_cola').stock;

  const booked = bookDrink(state, { memberId: 'm_akalan', drinkId: 'd_cola' });
  state = booked.state;

  assert.equal(state.drinks.find((d) => d.id === 'd_cola').stock, initialColaStock - 1);
  assert.equal(getMemberOpenAmountMap(state).get('m_akalan'), 1.0);
  // Cola VK 1.00 - EK 0.55 = 0.45 profit; real cash balance unchanged until paid
  const summaryAfterBook = getCashSummary(state);
  assert.equal(summaryAfterBook.totalDrinkProfit, 0.45);
  assert.equal(summaryAfterBook.realCashBalance, 729.07);

  // Undo booking
  state = undoBooking(state, booked.booking.id).state;
  assert.equal(state.drinks.find((d) => d.id === 'd_cola').stock, initialColaStock);
  assert.equal(getMemberOpenAmountMap(state).get('m_akalan'), 0);
  assert.equal(getCashSummary(state).totalDrinkProfit, 0);

  // Cannot undo twice
  assert.throws(() => undoBooking(state, booked.booking.id));
});

test('cannot book an out-of-stock drink', () => {
  let state = createDefaultState();
  state = saveDrink(state, {
    id: 'd_cola',
    name: 'Cola',
    ek: 0.55,
    vk: 1.0,
    stock: 0,
    minStock: 6,
  }).state;

  assert.equal(getLowStockDrinks(state).length, 1);
  assert.throws(() => bookDrink(state, { memberId: 'm_akalan', drinkId: 'd_cola' }));
});

test('pausing a member hides them from active list but preserves historical bookings', () => {
  let state = createDefaultState();
  state = bookDrink(state, { memberId: 'm_demir', drinkId: 'd_energy' }).state;

  state = saveMember(state, {
    id: 'm_demir',
    name: 'Demir',
    status: 'paused',
    coffeeAbo: false,
  }).state;

  const activeNames = getActiveMembers(state).map((m) => m.name);
  assert.equal(activeNames.includes('Demir'), false);

  const reportRow = getMemberQuarterReport(state).find((r) => r.memberId === 'm_demir');
  assert.equal(reportRow.status, 'paused');
  assert.equal(reportRow.totalAmount, 1.2);
  assert.equal(reportRow.drinkCounts.d_energy, 1);
});

test('restock increases stock and automatically records Getränkeeinkauf expense in cashbook', () => {
  let state = createDefaultState();
  const res = restockDrink(state, {
    drinkId: 'd_cola',
    quantity: 24,
    adminName: 'Opheys',
    date: '2026-12-01',
  });
  state = res.state;

  assert.equal(state.drinks.find((d) => d.id === 'd_cola').stock, 48);
  assert.equal(state.cashEntries.length, 1);
  assert.equal(state.cashEntries[0].category, 'Getränkeeinkauf');
  assert.equal(state.cashEntries[0].amount, 13.2); // 24 * 0.55
  assert.equal(getCashSummary(state).realCashBalance, 715.87); // 729.07 - 13.20
});

test('general cashbook entries and separated profit calculation', () => {
  let state = createDefaultState();
  state = addCashEntry(state, {
    date: '2026-12-01',
    type: 'expense',
    category: 'Küchenutensilien / Backpapier / Töpfe',
    amount: 19.07,
    note: 'Topfset & Backpapier',
    adminName: 'Heidkamp',
  }).state;
  state = addCashEntry(state, {
    date: '2026-12-01',
    type: 'income',
    category: 'Sonstiges',
    amount: 10.0,
    note: 'Spende',
    adminName: 'Heidkamp',
  }).state;
  state = bookDrink(state, { memberId: 'm_hank', drinkId: 'd_energy' }).state;

  const cash = getCashSummary(state);
  assert.equal(cash.realCashBalance, 720.0); // 729.07 - 19.07 + 10.00
  assert.equal(cash.totalDrinkProfit, 0.5); // 1.20 - 0.70
});

test('coffee modes: flat_rate charges only coffeeAbo members, per_cup books individual cups', () => {
  let state = createDefaultState();
  state = saveMember(state, {
    id: 'm_akalan',
    name: 'Akalan',
    status: 'active',
    coffeeAbo: true,
  }).state;

  // Flat rate mode
  state = updateSettings(state, {
    coffeeMode: COFFEE_MODES.FLAT_RATE,
    coffeeFlatRate: 4.0,
  }).state;

  const openMap = getMemberOpenAmountMap(state);
  assert.equal(openMap.get('m_akalan'), 4.0);
  assert.equal(openMap.get('m_berisha'), 0);

  // Per cup mode
  state = updateSettings(state, {
    coffeeMode: COFFEE_MODES.PER_CUP,
    coffeeCupPrice: 0.5,
  }).state;
  state = bookCoffeeCup(state, { memberId: 'm_berisha' }).state;
  assert.equal(getMemberOpenAmountMap(state).get('m_berisha'), 0.5);
  assert.equal(getMemberOpenAmountMap(state).get('m_akalan'), 0);
});

test('quarterly settlement markQuarterPaid and startNewQuarter keep cash & stock running', () => {
  let state = createDefaultState(new Date('2026-12-01T10:00:00Z'));
  state = bookDrink(state, { memberId: 'm_lensen', drinkId: 'd_cola' }).state;
  state = bookDrink(state, { memberId: 'm_lensen', drinkId: 'd_spezi' }).state;

  assert.equal(getMemberOpenAmountMap(state).get('m_lensen'), 2.0);

  // Mark paid -> books 2.00 income in cashbook
  state = markQuarterPaid(state, { memberId: 'm_lensen', adminName: 'Opheys' }).state;
  const rowAfterPay = getMemberQuarterReport(state).find((r) => r.memberId === 'm_lensen');
  assert.equal(rowAfterPay.paymentStatus, 'paid');
  assert.equal(rowAfterPay.openAmount, 0);
  assert.equal(getCashSummary(state).realCashBalance, 731.07);

  // Add an unpaid booking for Lorenz before closing quarter
  state = bookDrink(state, { memberId: 'm_lorenz', drinkId: 'd_energy' }).state;
  const colaStockBeforeClose = state.drinks.find((d) => d.id === 'd_cola').stock;
  const energyStockBeforeClose = state.drinks.find((d) => d.id === 'd_energy').stock;

  // Start new quarter Q1/2027
  const qRes = startNewQuarter(state, { adminName: 'Heidkamp' });
  state = qRes.state;

  assert.equal(state.settings.currentQuarterName, 'Q1/2027');
  assert.equal(getMemberOpenAmountMap(state).get('m_lorenz'), 0);
  assert.equal(getCashSummary(state).realCashBalance, 731.07);
  assert.equal(state.drinks.find((d) => d.id === 'd_cola').stock, colaStockBeforeClose);
  assert.equal(state.drinks.find((d) => d.id === 'd_energy').stock, energyStockBeforeClose);

  // Archived Q4/2026 report still accessible and intact
  const archivedReport = getMemberQuarterReport(state, 'Q4/2026');
  assert.equal(archivedReport.find((r) => r.memberId === 'm_lensen').paymentStatus, 'paid');
  assert.equal(archivedReport.find((r) => r.memberId === 'm_lorenz').openAmount, 1.2);
});

test('CSV export produces UTF-8 BOM semicolon-delimited archive report', () => {
  let state = createDefaultState(new Date('2026-12-01T10:00:00Z'));
  state = bookDrink(state, { memberId: 'm_jedamski', drinkId: 'd_cola' }).state;

  const csv = buildQuarterCsv(state, 'Q4/2026');
  assert.equal(csv.startsWith('\uFEFF'), true);
  assert.match(csv, /Quartal;Mitglied;Status;Kaffee-Abo;Cola \(Stk\)/);
  assert.match(csv, /Q4\/2026;Jedamski;Aktiv;Nein;1;0;0;1,00;0;0,00;1,00;0,00;1,00;Offen/);
});
