import { ADMIN_USERS, CASH_CATEGORIES, COFFEE_MODES, createDefaultState } from './defaults.js';
import { csvEscape, formatDate, formatEuro, getNextQuarterLabel, roundCents, todayIsoDate } from './format.js';

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export function generateId(prefix = 'id') {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function normalizeState(raw) {
  const base = createDefaultState();
  if (!raw || typeof raw !== 'object') return base;

  const settings = {
    ...base.settings,
    ...(raw.settings || {}),
  };
  settings.startBalance = roundCents(Number(settings.startBalance ?? base.settings.startBalance));
  settings.coffeeFlatRate = roundCents(Number(settings.coffeeFlatRate ?? base.settings.coffeeFlatRate));
  settings.coffeeCupPrice = roundCents(Number(settings.coffeeCupPrice ?? base.settings.coffeeCupPrice));
  if (!Object.values(COFFEE_MODES).includes(settings.coffeeMode)) {
    settings.coffeeMode = COFFEE_MODES.SPONSORED;
  }
  if (!settings.adminPin) {
    settings.adminPin = '2026';
  }

  const members = Array.isArray(raw.members)
    ? raw.members.map((m) => ({
        id: String(m.id),
        name: String(m.name || '').trim(),
        status: m.status === 'paused' ? 'paused' : 'active',
        coffeeAbo: Boolean(m.coffeeAbo),
        createdAt: m.createdAt || base.settings.quarterStartDate,
      }))
    : base.members;

  const drinks = Array.isArray(raw.drinks)
    ? raw.drinks.map((d) => ({
        id: String(d.id),
        name: String(d.name || '').trim(),
        ek: roundCents(Number(d.ek || 0)),
        vk: roundCents(Number(d.vk || 0)),
        stock: Math.max(0, Math.floor(Number(d.stock || 0))),
        minStock: Math.max(0, Math.floor(Number(d.minStock ?? 6))),
        active: d.active !== false,
      }))
    : base.drinks;

  const bookings = Array.isArray(raw.bookings)
    ? raw.bookings.map((b) => ({
        id: String(b.id),
        quarter: String(b.quarter || settings.currentQuarterName),
        timestamp: b.timestamp || new Date().toISOString(),
        memberId: String(b.memberId),
        memberName: String(b.memberName || ''),
        itemType: b.itemType === 'coffee' ? 'coffee' : 'drink',
        drinkId: String(b.drinkId || ''),
        itemName: String(b.itemName || ''),
        quantity: Math.max(1, Math.floor(Number(b.quantity || 1))),
        unitVk: roundCents(Number(b.unitVk || 0)),
        unitEk: roundCents(Number(b.unitEk || 0)),
        status: b.status === 'undone' ? 'undone' : 'active',
      }))
    : [];

  const cashEntries = Array.isArray(raw.cashEntries)
    ? raw.cashEntries.map((c) => ({
        id: String(c.id),
        date: String(c.date || todayIsoDate()),
        createdAt: c.createdAt || new Date().toISOString(),
        type: c.type === 'income' ? 'income' : 'expense',
        category: String(c.category || 'Sonstiges'),
        amount: roundCents(Math.max(0, Number(c.amount || 0))),
        note: String(c.note || ''),
        createdBy: String(c.createdBy || ''),
      }))
    : [];

  const quarterPayments = Array.isArray(raw.quarterPayments)
    ? raw.quarterPayments.map((p) => ({
        id: String(p.id),
        quarter: String(p.quarter || settings.currentQuarterName),
        memberId: String(p.memberId),
        amount: roundCents(Math.max(0, Number(p.amount || 0))),
        paidAt: p.paidAt || new Date().toISOString(),
        paidByAdmin: String(p.paidByAdmin || ''),
        cashEntryId: String(p.cashEntryId || ''),
      }))
    : [];

  const quarterArchives = Array.isArray(raw.quarterArchives) ? raw.quarterArchives : [];

  return {
    version: 1,
    settings,
    members,
    drinks,
    bookings,
    cashEntries,
    quarterPayments,
    quarterArchives,
  };
}

export function verifyAdminAuth(state, adminName, pin) {
  if (!ADMIN_USERS.includes(adminName)) {
    return false;
  }
  return String(pin ?? '').trim() === String(state.settings.adminPin ?? '2026').trim();
}

export function getActiveMembers(state) {
  return state.members
    .filter((m) => m.status === 'active')
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

export function getAllMembersSorted(state) {
  return state.members
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

export function getActiveDrinks(state) {
  return state.drinks.filter((d) => d.active !== false);
}

export function getLowStockDrinks(state) {
  return state.drinks.filter((d) => d.active !== false && d.stock <= d.minStock);
}

export function getQuarterSettings(state, quarterName) {
  if (quarterName === state.settings.currentQuarterName) {
    return {
      coffeeMode: state.settings.coffeeMode,
      coffeeFlatRate: state.settings.coffeeFlatRate,
      coffeeCupPrice: state.settings.coffeeCupPrice,
    };
  }
  const archive = state.quarterArchives.find((a) => a.quarter === quarterName);
  if (archive && archive.settings) {
    return archive.settings;
  }
  return {
    coffeeMode: state.settings.coffeeMode,
    coffeeFlatRate: state.settings.coffeeFlatRate,
    coffeeCupPrice: state.settings.coffeeCupPrice,
  };
}

export function getMemberQuarterReport(state, quarterName = state.settings.currentQuarterName) {
  const qSettings = getQuarterSettings(state, quarterName);
  const activeBookings = state.bookings.filter(
    (b) => b.status === 'active' && b.quarter === quarterName
  );
  const payments = state.quarterPayments.filter((p) => p.quarter === quarterName);

  const memberMap = new Map();
  for (const m of state.members) {
    memberMap.set(m.id, {
      memberId: m.id,
      name: m.name,
      status: m.status,
      coffeeAbo: m.coffeeAbo,
      drinkCounts: {},
      drinkAmounts: {},
      totalDrinksCount: 0,
      drinksTotal: 0,
      coffeeCupCount: 0,
      coffeeCupAmount: 0,
      coffeeFlatRateAmount: 0,
      totalAmount: 0,
      paidAmount: 0,
      openAmount: 0,
      paymentStatus: 'none',
    });
  }

  for (const b of activeBookings) {
    if (!memberMap.has(b.memberId)) {
      memberMap.set(b.memberId, {
        memberId: b.memberId,
        name: b.memberName || b.memberId,
        status: 'paused',
        coffeeAbo: false,
        drinkCounts: {},
        drinkAmounts: {},
        totalDrinksCount: 0,
        drinksTotal: 0,
        coffeeCupCount: 0,
        coffeeCupAmount: 0,
        coffeeFlatRateAmount: 0,
        totalAmount: 0,
        paidAmount: 0,
        openAmount: 0,
        paymentStatus: 'none',
      });
    }
    const row = memberMap.get(b.memberId);
    const lineAmount = roundCents(b.unitVk * b.quantity);
    if (b.itemType === 'coffee') {
      row.coffeeCupCount += b.quantity;
      row.coffeeCupAmount = roundCents(row.coffeeCupAmount + lineAmount);
    } else {
      row.drinkCounts[b.drinkId] = (row.drinkCounts[b.drinkId] || 0) + b.quantity;
      row.drinkAmounts[b.drinkId] = roundCents((row.drinkAmounts[b.drinkId] || 0) + lineAmount);
      row.totalDrinksCount += b.quantity;
      row.drinksTotal = roundCents(row.drinksTotal + lineAmount);
    }
  }

  for (const p of payments) {
    const row = memberMap.get(p.memberId);
    if (row) {
      row.paidAmount = roundCents(row.paidAmount + p.amount);
    }
  }

  const rows = [];
  for (const row of memberMap.values()) {
    if (qSettings.coffeeMode === COFFEE_MODES.FLAT_RATE && row.coffeeAbo) {
      row.coffeeFlatRateAmount = roundCents(qSettings.coffeeFlatRate);
    }
    row.totalAmount = roundCents(row.drinksTotal + row.coffeeCupAmount + row.coffeeFlatRateAmount);
    row.openAmount = roundCents(Math.max(0, row.totalAmount - row.paidAmount));
    if (row.totalAmount === 0 && row.paidAmount === 0) {
      row.paymentStatus = 'none';
    } else if (row.openAmount <= 0.001) {
      row.paymentStatus = 'paid';
      row.openAmount = 0;
    } else {
      row.paymentStatus = 'open';
    }
    rows.push(row);
  }

  return rows.sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

export function getMemberOpenAmountMap(state, quarterName = state.settings.currentQuarterName) {
  const report = getMemberQuarterReport(state, quarterName);
  const map = new Map();
  for (const r of report) {
    map.set(r.memberId, r.openAmount);
  }
  return map;
}

export function getCashSummary(state) {
  const startBalance = roundCents(state.settings.startBalance);
  let totalIncome = 0;
  let totalExpense = 0;

  for (const entry of state.cashEntries) {
    if (entry.type === 'income') {
      totalIncome = roundCents(totalIncome + entry.amount);
    } else {
      totalExpense = roundCents(totalExpense + entry.amount);
    }
  }

  const realCashBalance = roundCents(startBalance + totalIncome - totalExpense);

  let totalDrinkProfit = 0;
  let quarterDrinkProfit = 0;
  let totalDrinkRevenue = 0;
  let totalDrinkCost = 0;

  for (const b of state.bookings) {
    if (b.status !== 'active' || b.itemType !== 'drink') continue;
    const revenue = roundCents(b.unitVk * b.quantity);
    const cost = roundCents(b.unitEk * b.quantity);
    const profit = roundCents(revenue - cost);
    totalDrinkRevenue = roundCents(totalDrinkRevenue + revenue);
    totalDrinkCost = roundCents(totalDrinkCost + cost);
    totalDrinkProfit = roundCents(totalDrinkProfit + profit);
    if (b.quarter === state.settings.currentQuarterName) {
      quarterDrinkProfit = roundCents(quarterDrinkProfit + profit);
    }
  }

  const report = getMemberQuarterReport(state);
  const totalOpenQuarterAmount = roundCents(
    report.reduce((sum, r) => sum + r.openAmount, 0)
  );

  return {
    startBalance,
    totalIncome,
    totalExpense,
    realCashBalance,
    totalDrinkProfit,
    quarterDrinkProfit,
    totalDrinkRevenue,
    totalDrinkCost,
    totalOpenQuarterAmount,
  };
}

export function bookDrink(state, { memberId, drinkId, bookingId, now = new Date() }) {
  const next = clone(state);
  const member = next.members.find((m) => m.id === memberId);
  if (!member) {
    throw new Error('Mitglied nicht gefunden.');
  }
  const drink = next.drinks.find((d) => d.id === drinkId);
  if (!drink || drink.active === false) {
    throw new Error('Getränk nicht gefunden.');
  }
  if (drink.stock < 1) {
    throw new Error(`${drink.name} ist leider ausverkauft.`);
  }

  drink.stock -= 1;

  const booking = {
    id: bookingId || generateId('b'),
    quarter: next.settings.currentQuarterName,
    timestamp: now instanceof Date ? now.toISOString() : String(now),
    memberId: member.id,
    memberName: member.name,
    itemType: 'drink',
    drinkId: drink.id,
    itemName: drink.name,
    quantity: 1,
    unitVk: roundCents(drink.vk),
    unitEk: roundCents(drink.ek),
    status: 'active',
  };

  next.bookings.push(booking);
  return { state: next, booking };
}

export function bookCoffeeCup(state, { memberId, bookingId, now = new Date() }) {
  const next = clone(state);
  if (next.settings.coffeeMode !== COFFEE_MODES.PER_CUP) {
    throw new Error('Einzelbuchung pro Tasse ist nicht aktiviert.');
  }
  const member = next.members.find((m) => m.id === memberId);
  if (!member) {
    throw new Error('Mitglied nicht gefunden.');
  }

  const booking = {
    id: bookingId || generateId('b'),
    quarter: next.settings.currentQuarterName,
    timestamp: now instanceof Date ? now.toISOString() : String(now),
    memberId: member.id,
    memberName: member.name,
    itemType: 'coffee',
    drinkId: 'coffee',
    itemName: 'Kaffee (Tasse)',
    quantity: 1,
    unitVk: roundCents(next.settings.coffeeCupPrice),
    unitEk: 0,
    status: 'active',
  };

  next.bookings.push(booking);
  return { state: next, booking };
}

export function undoBooking(state, bookingId) {
  const next = clone(state);
  const booking = next.bookings.find((b) => b.id === bookingId && b.status === 'active');
  if (!booking) {
    throw new Error('Buchung konnte nicht rückgängig gemacht werden.');
  }
  booking.status = 'undone';
  if (booking.itemType === 'drink') {
    const drink = next.drinks.find((d) => d.id === booking.drinkId);
    if (drink) {
      drink.stock += booking.quantity;
    }
  }
  return { state: next, booking };
}

export function saveMember(state, { id, newId, name, status, coffeeAbo, now = new Date() }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    throw new Error('Bitte einen Namen angeben.');
  }
  const next = clone(state);
  const duplicate = next.members.find(
    (m) => m.name.toLowerCase() === cleanName.toLowerCase() && m.id !== id
  );
  if (duplicate) {
    throw new Error(`Ein Mitglied namens "${cleanName}" existiert bereits.`);
  }

  if (id) {
    const member = next.members.find((m) => m.id === id);
    if (!member) throw new Error('Mitglied nicht gefunden.');
    member.name = cleanName;
    member.status = status === 'paused' ? 'paused' : 'active';
    member.coffeeAbo = Boolean(coffeeAbo);
    return { state: next, member };
  }

  const member = {
    id: newId || generateId('m'),
    name: cleanName,
    status: status === 'paused' ? 'paused' : 'active',
    coffeeAbo: Boolean(coffeeAbo),
    createdAt: now instanceof Date ? now.toISOString() : String(now),
  };
  next.members.push(member);
  return { state: next, member };
}

export function saveDrink(state, { id, newId, name, ek, vk, stock, minStock, active = true }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    throw new Error('Bitte einen Getränkenamen angeben.');
  }
  const parsedEk = roundCents(Number(ek));
  const parsedVk = roundCents(Number(vk));
  const parsedStock = Math.max(0, Math.floor(Number(stock ?? 0)));
  const parsedMinStock = Math.max(0, Math.floor(Number(minStock ?? 6)));

  if (!Number.isFinite(parsedEk) || parsedEk < 0) {
    throw new Error('Ungültiger Einkaufspreis (EK).');
  }
  if (!Number.isFinite(parsedVk) || parsedVk < 0) {
    throw new Error('Ungültiger Verkaufspreis (VK).');
  }

  const next = clone(state);
  if (id) {
    const drink = next.drinks.find((d) => d.id === id);
    if (!drink) throw new Error('Getränk nicht gefunden.');
    drink.name = cleanName;
    drink.ek = parsedEk;
    drink.vk = parsedVk;
    drink.stock = parsedStock;
    drink.minStock = parsedMinStock;
    drink.active = active !== false;
    return { state: next, drink };
  }

  const drink = {
    id: newId || generateId('d'),
    name: cleanName,
    ek: parsedEk,
    vk: parsedVk,
    stock: parsedStock,
    minStock: parsedMinStock,
    active: active !== false,
  };
  next.drinks.push(drink);
  return { state: next, drink };
}

export function restockDrink(
  state,
  { drinkId, quantity, totalCost, date, adminName = 'Admin', note, cashEntryId, now = new Date() }
) {
  const qty = Math.floor(Number(quantity));
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error('Bitte eine positive Stückzahl für den Wareneingang angeben.');
  }

  const next = clone(state);
  const drink = next.drinks.find((d) => d.id === drinkId);
  if (!drink) {
    throw new Error('Getränk nicht gefunden.');
  }

  drink.stock += qty;

  const computedCost =
    totalCost !== undefined && totalCost !== null && totalCost !== ''
      ? roundCents(Number(totalCost))
      : roundCents(drink.ek * qty);

  if (!Number.isFinite(computedCost) || computedCost < 0) {
    throw new Error('Ungültiger Einkaufsbetrag.');
  }

  const entry = {
    id: cashEntryId || generateId('c'),
    date: date || todayIsoDate(now instanceof Date ? now : new Date(now)),
    createdAt: now instanceof Date ? now.toISOString() : String(now),
    type: 'expense',
    category: 'Getränkeeinkauf',
    amount: computedCost,
    note: note ? String(note).trim() : `Wareneingang: +${qty}× ${drink.name}`,
    createdBy: adminName,
  };

  if (computedCost > 0) {
    next.cashEntries.push(entry);
  }

  return { state: next, drink, cashEntry: computedCost > 0 ? entry : null };
}

export function addCashEntry(
  state,
  { id, date, type, category, amount, note, adminName = 'Admin', now = new Date() }
) {
  const parsedAmount = roundCents(Number(amount));
  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    throw new Error('Bitte einen Betrag größer als 0,00 € angeben.');
  }
  const entryType = type === 'income' ? 'income' : 'expense';
  const cleanCategory = String(category || CASH_CATEGORIES[2]).trim();

  const next = clone(state);
  const entry = {
    id: id || generateId('c'),
    date: date || todayIsoDate(now instanceof Date ? now : new Date(now)),
    createdAt: now instanceof Date ? now.toISOString() : String(now),
    type: entryType,
    category: cleanCategory,
    amount: parsedAmount,
    note: String(note || '').trim(),
    createdBy: adminName,
  };

  next.cashEntries.push(entry);
  return { state: next, cashEntry: entry };
}

export function deleteCashEntry(state, entryId) {
  const next = clone(state);
  const idx = next.cashEntries.findIndex((c) => c.id === entryId);
  if (idx === -1) {
    throw new Error('Kassenbuch-Eintrag nicht gefunden.');
  }
  const [removed] = next.cashEntries.splice(idx, 1);
  return { state: next, removed };
}

export function updateSettings(state, patch) {
  const next = clone(state);
  if (patch.startBalance !== undefined) {
    const val = roundCents(Number(patch.startBalance));
    if (!Number.isFinite(val)) throw new Error('Ungültiger Startsaldo.');
    next.settings.startBalance = val;
  }
  if (patch.coffeeMode !== undefined) {
    if (!Object.values(COFFEE_MODES).includes(patch.coffeeMode)) {
      throw new Error('Ungültiger Kaffeegeld-Modus.');
    }
    next.settings.coffeeMode = patch.coffeeMode;
  }
  if (patch.coffeeFlatRate !== undefined) {
    const val = roundCents(Number(patch.coffeeFlatRate));
    if (!Number.isFinite(val) || val < 0) throw new Error('Ungültige Kaffeepauschale.');
    next.settings.coffeeFlatRate = val;
  }
  if (patch.coffeeCupPrice !== undefined) {
    const val = roundCents(Number(patch.coffeeCupPrice));
    if (!Number.isFinite(val) || val < 0) throw new Error('Ungültiger Tassenpreis.');
    next.settings.coffeeCupPrice = val;
  }
  if (patch.adminPin !== undefined) {
    const cleanPin = String(patch.adminPin).trim();
    if (cleanPin.length < 4) {
      throw new Error('Die Admin-PIN muss mindestens 4 Zeichen lang sein.');
    }
    next.settings.adminPin = cleanPin;
  }
  if (patch.currentQuarterName !== undefined) {
    const q = String(patch.currentQuarterName).trim();
    if (q) next.settings.currentQuarterName = q;
  }
  return { state: next };
}

export function markQuarterPaid(
  state,
  { memberId, adminName = 'Admin', paymentId, cashEntryId, now = new Date() }
) {
  const quarterName = state.settings.currentQuarterName;
  const report = getMemberQuarterReport(state, quarterName);
  const row = report.find((r) => r.memberId === memberId);
  if (!row) {
    throw new Error('Mitglied nicht gefunden.');
  }
  if (row.openAmount <= 0) {
    throw new Error('Kein offener Betrag vorhanden.');
  }

  const next = clone(state);
  const isoNow = now instanceof Date ? now.toISOString() : String(now);
  const cId = cashEntryId || generateId('c');
  const pId = paymentId || generateId('p');

  const cashEntry = {
    id: cId,
    date: todayIsoDate(now instanceof Date ? now : new Date(now)),
    createdAt: isoNow,
    type: 'income',
    category: 'Quartalsabrechnung',
    amount: row.openAmount,
    note: `Quartalszahlung ${quarterName} – ${row.name}`,
    createdBy: adminName,
  };

  const payment = {
    id: pId,
    quarter: quarterName,
    memberId: row.memberId,
    amount: row.openAmount,
    paidAt: isoNow,
    paidByAdmin: adminName,
    cashEntryId: cId,
  };

  next.cashEntries.push(cashEntry);
  next.quarterPayments.push(payment);

  return { state: next, payment, cashEntry };
}

export function startNewQuarter(
  state,
  { nextQuarterName, adminName = 'Admin', now = new Date() }
) {
  const next = clone(state);
  const closingQuarter = next.settings.currentQuarterName;
  const isoNow = now instanceof Date ? now.toISOString() : String(now);

  const report = getMemberQuarterReport(next, closingQuarter);
  next.quarterArchives.push({
    quarter: closingQuarter,
    closedAt: isoNow,
    closedByAdmin: adminName,
    settings: {
      coffeeMode: next.settings.coffeeMode,
      coffeeFlatRate: next.settings.coffeeFlatRate,
      coffeeCupPrice: next.settings.coffeeCupPrice,
    },
    rows: report,
  });

  const targetQuarter =
    String(nextQuarterName || '').trim() || getNextQuarterLabel(closingQuarter);

  next.settings.currentQuarterName = targetQuarter;
  next.settings.quarterStartDate = isoNow;

  return {
    state: next,
    closedQuarter: closingQuarter,
    newQuarter: targetQuarter,
  };
}

export function buildQuarterCsv(state, quarterName = state.settings.currentQuarterName) {
  const report = getMemberQuarterReport(state, quarterName);
  const qSettings = getQuarterSettings(state, quarterName);

  // Include all known drinks plus any historical drinkIds appearing in that quarter's bookings
  const drinkCols = state.drinks.map((d) => ({ id: d.id, name: d.name }));
  const knownIds = new Set(drinkCols.map((d) => d.id));
  for (const r of report) {
    for (const dId of Object.keys(r.drinkCounts)) {
      if (!knownIds.has(dId)) {
        knownIds.add(dId);
        drinkCols.push({ id: dId, name: dId });
      }
    }
  }

  const headers = [
    'Quartal',
    'Mitglied',
    'Status',
    'Kaffee-Abo',
    ...drinkCols.map((d) => `${d.name} (Stk)`),
    'Getränke Summe (EUR)',
    'Kaffee Tassen (Stk)',
    'Kaffeegeld (EUR)',
    'Gesamtsumme (EUR)',
    'Bezahlt (EUR)',
    'Offen (EUR)',
    'Abrechnungsstatus',
  ];

  const statusLabel = (s) => {
    if (s === 'paid') return 'Bezahlt';
    if (s === 'open') return 'Offen';
    return 'Keine Buchung';
  };

  const lines = [headers.map(csvEscape).join(';')];

  for (const r of report) {
    const coffeeEuro = roundCents(r.coffeeCupAmount + r.coffeeFlatRateAmount);
    const row = [
      quarterName,
      r.name,
      r.status === 'paused' ? 'Pausiert / Schichtwechsel' : 'Aktiv',
      r.coffeeAbo ? 'Ja' : 'Nein',
      ...drinkCols.map((d) => r.drinkCounts[d.id] || 0),
      r.drinksTotal.toFixed(2).replace('.', ','),
      r.coffeeCupCount,
      coffeeEuro.toFixed(2).replace('.', ','),
      r.totalAmount.toFixed(2).replace('.', ','),
      r.paidAmount.toFixed(2).replace('.', ','),
      r.openAmount.toFixed(2).replace('.', ','),
      statusLabel(r.paymentStatus),
    ];
    lines.push(row.map(csvEscape).join(';'));
  }

  const cash = getCashSummary(state);
  lines.push('');
  lines.push(['Exportdatum', formatDate(new Date())].map(csvEscape).join(';'));
  lines.push(
    ['Kaffeegeld-Modus', qSettings.coffeeMode].map(csvEscape).join(';')
  );
  lines.push(
    ['Realer Kassenbestand', formatEuro(cash.realCashBalance)].map(csvEscape).join(';')
  );
  lines.push(
    ['Getränke-Gewinn (VK - EK) Gesamt', formatEuro(cash.totalDrinkProfit)]
      .map(csvEscape)
      .join(';')
  );

  // UTF-8 BOM for clean Excel import in Germany
  return '\uFEFF' + lines.join('\r\n');
}
