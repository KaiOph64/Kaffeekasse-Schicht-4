/**
 * ============================================================================
 * Kaffeekasse Schicht 4 – Google Apps Script Backend (Google Sheets)
 * ============================================================================
 *
 * Tabellenblätter (Sheets):
 * - Mitglieder:   [MitgliedID, Name, Status, OffenEuro, KaffeeAbo, ErstelltAm]
 * - Getraenke:    [GetraenkeID, Sorte, EK, VK, Bestand, MinBestand, Aktiv]
 * - Buchungen:    [BuchungsID, Zeitstempel, MitgliedID, MitgliedName, Sorte, Menge, EinzelpreisVK, GesamtVK, Quartal, BezahltStatus]
 * - Kassenbuch:   [EintragsID, Zeitstempel, Typ, Kategorie, Beschreibung, Betrag, Saldo, ErstelltVon]
 * - Einstellungen:[Schluessel, Wert, Beschreibung]
 */

var CONFIG = {
  APP_NAME: 'Kaffeekasse Schicht 4',
  ADMINS: ['Opheys', 'Heidkamp'],
  CORE_MEMBERS: ['Akalan', 'Berisha', 'Demir', 'Hank', 'Heidkamp', 'Jedamski', 'Lensen', 'Lorenz', 'Opheys'],
  START_BALANCE: 729.07,
  DEFAULT_PIN: '2027',
};

var SHEET_NAMES = {
  MEMBERS: 'Mitglieder',
  DRINKS: 'Getraenke',
  BOOKINGS: 'Buchungen',
  CASH: 'Kassenbuch',
  SETTINGS: 'Einstellungen',
};

var HEADERS = {
  MEMBERS: ['MitgliedID', 'Name', 'Status', 'OffenEuro', 'KaffeeAbo', 'ErstelltAm', 'Stammbelegschaft'],
  DRINKS: ['GetraenkeID', 'Sorte', 'EK', 'VK', 'Bestand', 'MinBestand', 'Aktiv'],
  BOOKINGS: ['BuchungsID', 'Zeitstempel', 'MitgliedID', 'MitgliedName', 'Sorte', 'Menge', 'EinzelpreisVK', 'GesamtVK', 'Quartal', 'BezahltStatus'],
  CASH: ['EintragsID', 'Zeitstempel', 'Typ', 'Kategorie', 'Beschreibung', 'Betrag', 'Saldo', 'ErstelltVon'],
  SETTINGS: ['Schluessel', 'Wert', 'Beschreibung'],
};

// ============================================================================
// HTTP GET Handler
// ============================================================================
function doGet(e) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    initSheetsIfMissing_(ss);

    var settings = getSettingsMap_(ss);
    var mitglieder = getMembersData_(ss);
    var getraenke = getDrinksData_(ss);
    var kassenbuch = getCashData_(ss);

    // Letzte Einträge bzw. aktuelles Quartal für Buchungen
    var currentQuarter = settings.AktuellesQuartal || getQuarterLabel_(new Date());
    var buchungen = getBookingsData_(ss, currentQuarter, 250);

    // SICHERHEIT: AdminPIN NIEMALS im Klartext an unautorisierte Anrufer ausliefern
    var sanitizedSettings = sanitizeSettings_(settings, e && e.parameter ? e.parameter.pin : null);

    // Zusätzlicher State-Container für direkte PWA-Store-Kompatibilität
    var stateCompatibility = {
      settings: {
        startBalance: Number(settings.Startsaldo) || CONFIG.START_BALANCE,
        currentQuarterName: currentQuarter,
        quarterStartDate: settings.QuartalsStart || new Date().toISOString(),
        coffeeMode: mapCoffeeModeToPwa_(settings.KaffeeModus),
        coffeeFlatRate: Number(settings.KaffeePauschale) || 4.0,
        coffeeCupPrice: Number(settings.KaffeePreis) || 0.5,
      },
      members: mitglieder.map(function(m) {
        return {
          id: m.MitgliedID,
          name: m.Name,
          status: String(m.Status).toLowerCase() === 'pausiert' ? 'paused' : 'active',
          coffeeAbo: Boolean(m.KaffeeAbo),
          openEuro: Number(m.OffenEuro) || 0,
          createdAt: m.ErstelltAm || new Date().toISOString(),
          isCoreMember: Boolean(m.Stammbelegschaft),
        };
      }),
      drinks: getraenke.map(function(d) {
        return {
          id: d.GetraenkeID,
          name: d.Sorte,
          ek: Number(d.EK) || 0,
          vk: Number(d.VK) || 0,
          stock: Number(d.Bestand) || 0,
          minStock: Number(d.MinBestand) || 0,
          active: Boolean(d.Aktiv),
        };
      }),
      bookings: buchungen.map(function(b) {
        return {
          id: b.BuchungsID,
          memberId: b.MitgliedID,
          memberName: b.MitgliedName,
          drinkId: b.Sorte,
          drinkName: b.Sorte,
          quantity: Number(b.Menge) || 1,
          totalPrice: Number(b.GesamtVK) || 0,
          date: b.Zeitstempel,
          quarter: b.Quartal,
          status: b.BezahltStatus,
        };
      }),
      cashEntries: kassenbuch.map(function(c) {
        return {
          id: c.EintragsID,
          date: c.Zeitstempel,
          type: String(c.Typ).toLowerCase() === 'einnahme' ? 'deposit' : 'expense',
          category: c.Kategorie,
          note: c.Beschreibung,
          amount: Number(c.Betrag) || 0,
          balance: Number(c.Saldo) || 0,
          createdBy: c.ErstelltVon,
        };
      }),
    };

    return jsonResponse_({
      ok: true,
      appName: CONFIG.APP_NAME,
      einstellungen: sanitizedSettings,
      mitglieder: mitglieder,
      getraenke: getraenke,
      buchungen: buchungen,
      kassenbuch: kassenbuch,
      state: stateCompatibility,
    });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
}

// ============================================================================
// HTTP POST Handler
// ============================================================================
function doPost(e) {
  var lock = LockService.getScriptLock();
  // 25 Sekunden warten, um Parallelkonflikte bei Schnellbuchungen auszuschließen
  lock.waitLock(25000);

  try {
    var rawBody = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    var body = {};
    try {
      body = JSON.parse(rawBody);
    } catch (_) {
      body = e.parameter || {};
    }

    var action = body.action || body.type;
    var payload = body.payload || body;

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    initSheetsIfMissing_(ss);

    var settings = getSettingsMap_(ss);
    var result = null;

    switch (action) {
      // 1. Getränkebuchung (Dose pfandfrei)
      case 'bookDrink':
        result = handleBookDrink_(ss, payload, settings);
        break;

      // 2. Buchungsstorno anhand BuchungsID
      case 'undoBooking':
        result = handleUndoBooking_(ss, payload);
        break;

      case 'verifyAdmin':
        var verifiedAdmin = assertAdminAuth_(payload, settings, ss);
        result = { verified: true, admin: verifiedAdmin };
        break;

      case 'changeAdminPin':
        var pinAdmin = assertAdminAuth_(payload, settings, ss);
        result = handleChangeAdminPin_(ss, payload, pinAdmin);
        break;

      // --- Admin-Aktionen (Autorisierung: Stammbelegschaft & individuelle 4-stellige PIN) ---
      case 'setMemberStatus':
        assertAdminAuth_(payload, settings, ss);
        result = handleSetMemberStatus_(ss, payload);
        break;

      case 'addMember':
        assertAdminAuth_(payload, settings, ss);
        result = handleAddMember_(ss, payload);
        break;

      case 'renameMember':
        assertAdminAuth_(payload, settings, ss);
        result = handleRenameMember_(ss, payload);
        break;

      case 'deleteMember':
        assertAdminAuth_(payload, settings, ss);
        result = handleDeleteMember_(ss, payload);
        break;

      case 'renameDrink':
        assertAdminAuth_(payload, settings, ss);
        result = handleRenameDrink_(ss, payload);
        break;

      case 'addOrUpdateDrink':
      case 'saveDrink':
        assertAdminAuth_(payload, settings, ss);
        result = handleAddOrUpdateDrink_(ss, payload);
        break;

      case 'deleteDrink':
        assertAdminAuth_(payload, settings, ss);
        result = handleDeleteDrink_(ss, payload);
        break;

      case 'restockDrink':
        assertAdminAuth_(payload, settings, ss);
        result = handleRestockDrink_(ss, payload, settings);
        break;

      case 'addCashEntry':
        assertAdminAuth_(payload, settings, ss);
        result = handleAddCashEntry_(ss, payload, settings);
        break;

      case 'updateCashEntry':
        assertAdminAuth_(payload, settings, ss);
        result = handleUpdateCashEntry_(ss, payload, settings);
        break;

      case 'deleteCashEntry':
        assertAdminAuth_(payload, settings, ss);
        result = handleDeleteCashEntry_(ss, payload, settings);
        break;

      case 'rebuildCashbook':
        assertAdminAuth_(payload, settings, ss);
        result = rebuildCashbookSheet_(ss, settings);
        break;

      case 'cashCount':
      case 'kassensturz':
        assertAdminAuth_(payload, settings, ss);
        result = handleCashCount_(ss, payload, settings);
        break;

      case 'setCoffeeMode':
        assertAdminAuth_(payload, settings, ss);
        result = handleSetCoffeeMode_(ss, payload);
        break;

      case 'settleQuarter':
      case 'markQuarterPaid':
        assertAdminAuth_(payload, settings, ss);
        result = handleSettleQuarter_(ss, payload, settings);
        break;

      default:
        throw new Error('Unbekannte Aktion: ' + action);
    }

    return jsonResponse_({
      ok: true,
      action: action,
      result: result,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// Buchungs-Logik: 1-Klick Buchung & Storno
// ============================================================================

/**
 * Reduziert Bestand in Getraenke, erhöht OffenEuro in Mitglieder,
 * setzt BezahltStatus auf 'Offen', schreibt Zeile in Buchungen.
 */
function handleBookDrink_(ss, payload, settings) {
  var memberIdent = String(payload.mitgliedId || payload.memberId || payload.mitgliedName || payload.memberName || '').trim();
  var drinkIdent = String(payload.sorte || payload.drinkId || payload.drinkName || '').trim();
  var menge = Math.max(1, parseInt(payload.menge || payload.quantity || 1, 10));
  var buchungsId = String(payload.buchungsId || payload.bookingId || generateId_('b'));
  var zeitstempel = payload.zeitstempel || payload.date || payload.now || new Date().toISOString();
  var quartal = String(payload.quartal || settings.AktuellesQuartal || getQuarterLabel_(new Date()));

  if (!memberIdent) throw new Error('Mitglied fehlt.');
  if (!drinkIdent) throw new Error('Getränk fehlt.');

  // 0. Idempotenz: Prüfen ob BuchungsID bereits existiert (z. B. bei Sync-Retry)
  var bookingsSheet = getSheetByAliases_(ss, [SHEET_NAMES.BOOKINGS, 'Buchungen']);
  if (!bookingsSheet) {
    bookingsSheet = getOrCreateSheetWithHeaders_(ss, SHEET_NAMES.BOOKINGS, HEADERS.BOOKINGS);
  }
  var bookingsData = bookingsSheet.getDataRange().getValues();
  var bCols = getColumnIndexMap_(bookingsData[0] || HEADERS.BOOKINGS);
  var bIdCol = resolveCol_(bCols, ['buchungsid', 'id'], 0);
  var bDateCol = resolveCol_(bCols, ['zeitstempel', 'datum', 'date'], 1);
  var bMemIdCol = resolveCol_(bCols, ['mitgliedid', 'memberid'], 2);
  var bMemNameCol = resolveCol_(bCols, ['mitgliedname', 'membername'], 3);
  var bDrinkCol = resolveCol_(bCols, ['sorte', 'drinkname', 'name'], 4);
  var bQtyCol = resolveCol_(bCols, ['menge', 'quantity'], 5);
  var bUnitCol = resolveCol_(bCols, ['einzelpreisvk', 'vk'], 6);
  var bTotalCol = resolveCol_(bCols, ['gesamtvk', 'totalprice'], 7);
  var bQuarterCol = resolveCol_(bCols, ['quartal', 'quarter'], 8);
  var bStatusCol = resolveCol_(bCols, ['bezahltstatus', 'status'], 9);

  for (var k = 1; k < bookingsData.length; k++) {
    if (String(bookingsData[k][bIdCol] || '').trim() === buchungsId) {
      return {
        buchungsId: buchungsId,
        zeitstempel: bookingsData[k][bDateCol],
        mitgliedId: bookingsData[k][bMemIdCol],
        mitgliedName: bookingsData[k][bMemNameCol],
        sorte: bookingsData[k][bDrinkCol],
        menge: Number(bookingsData[k][bQtyCol]) || menge,
        einzelpreisVK: roundCents_(parseNumber_(bookingsData[k][bUnitCol], 0)),
        gesamtVK: roundCents_(parseNumber_(bookingsData[k][bTotalCol], 0)),
        quartal: bookingsData[k][bQuarterCol],
        bezahltStatus: String(bookingsData[k][bStatusCol] || 'Offen'),
        duplicate: true,
      };
    }
  }

  // 1. Getränk finden und prüfen
  var drinksSheet = getSheetByAliases_(ss, [SHEET_NAMES.DRINKS, 'Getränke']);
  if (!drinksSheet) throw new Error('Tabellenblatt Getraenke nicht gefunden.');
  var drinksData = drinksSheet.getDataRange().getValues();
  var dCols = getColumnIndexMap_(drinksData[0]);
  var dIdCol = resolveCol_(dCols, ['getraenkeid', 'id'], 0);
  var dNameCol = resolveCol_(dCols, ['sorte', 'name'], 1);
  var dEkCol = resolveCol_(dCols, ['ek'], 2);
  var dVkCol = resolveCol_(dCols, ['vk'], 3);
  var dStockCol = resolveCol_(dCols, ['bestand', 'stock'], 4);
  var dMinCol = resolveCol_(dCols, ['minbestand', 'minstock'], 5);
  var dActiveCol = resolveCol_(dCols, ['aktiv', 'active'], 6);
  var drinkRowIdx = -1;
  var drinkObj = null;

  for (var i = 1; i < drinksData.length; i++) {
    var rowId = String(drinksData[i][dIdCol] || '').trim();
    var rowName = String(drinksData[i][dNameCol] || '').trim();
    if (rowId.toLowerCase() === drinkIdent.toLowerCase() || rowName.toLowerCase() === drinkIdent.toLowerCase()) {
      drinkRowIdx = i + 1; // 1-basiert für Sheets
      drinkObj = {
        id: drinksData[i][dIdCol],
        sorte: drinksData[i][dNameCol],
        ek: Number(drinksData[i][dEkCol]) || 0,
        vk: Number(drinksData[i][dVkCol]) || 0,
        bestand: Number(drinksData[i][dStockCol]) || 0,
        minBestand: Number(drinksData[i][dMinCol]) || 0,
        aktiv: drinksData[i][dActiveCol] === true || String(drinksData[i][dActiveCol]).toLowerCase() === 'true',
      };
      break;
    }
  }

  if (!drinkObj) throw new Error('Getränk "' + drinkIdent + '" nicht gefunden.');
  if (drinkObj.bestand < menge) {
    throw new Error('Getränk "' + drinkObj.sorte + '" ist ausverkauft (Bestand: ' + drinkObj.bestand + ').');
  }

  // 2. Mitglied finden
  var membersSheet = ss.getSheetByName(SHEET_NAMES.MEMBERS);
  var membersData = membersSheet.getDataRange().getValues();
  var mCols = getColumnIndexMap_(membersData[0]);
  var mIdCol = resolveCol_(mCols, ['mitgliedid', 'id'], 0);
  var mNameCol = resolveCol_(mCols, ['name'], 1);
  var mStatusCol = resolveCol_(mCols, ['status'], 2);
  var mOffenCol = resolveCol_(mCols, ['offeneuro'], 3);
  var mBezahltCol = resolveCol_(mCols, ['bezahltstatus'], -1);
  var memberRowIdx = -1;
  var memberObj = null;

  for (var j = 1; j < membersData.length; j++) {
    var mId = String(membersData[j][mIdCol] || '').trim();
    var mName = String(membersData[j][mNameCol] || '').trim();
    if (mId.toLowerCase() === memberIdent.toLowerCase() || mName.toLowerCase() === memberIdent.toLowerCase()) {
      memberRowIdx = j + 1;
      memberObj = {
        id: membersData[j][mIdCol],
        name: membersData[j][mNameCol],
        status: membersData[j][mStatusCol],
        offenEuro: Number(membersData[j][mOffenCol]) || 0,
      };
      break;
    }
  }

  if (!memberObj) throw new Error('Mitglied "' + memberIdent + '" nicht gefunden.');

  var einzelpreisVK = roundCents_(drinkObj.vk);
  var gesamtVK = roundCents_(einzelpreisVK * menge);

  // 3. Bestand in Getraenke reduzieren
  var newBestand = drinkObj.bestand - menge;
  drinksSheet.getRange(drinkRowIdx, dStockCol + 1).setValue(newBestand);

  // 4. OffenEuro in Mitglieder erhöhen (und BezahltStatus falls Spalte vorhanden)
  var newOffenEuro = roundCents_(memberObj.offenEuro + gesamtVK);
  membersSheet.getRange(memberRowIdx, mOffenCol + 1).setValue(newOffenEuro);
  if (mBezahltCol >= 0) {
    membersSheet.getRange(memberRowIdx, mBezahltCol + 1).setValue('Offen');
  }

  // 5. Buchungszeile in Buchungen schreiben
  var bHeaders = bookingsData[0] || HEADERS.BOOKINGS;
  var bookingRow = new Array(bHeaders.length);
  for (var bc = 0; bc < bHeaders.length; bc++) bookingRow[bc] = '';
  bookingRow[bIdCol] = buchungsId;
  bookingRow[bDateCol] = zeitstempel;
  bookingRow[bMemIdCol] = memberObj.id;
  bookingRow[bMemNameCol] = memberObj.name;
  bookingRow[bDrinkCol] = drinkObj.sorte;
  bookingRow[bQtyCol] = menge;
  bookingRow[bUnitCol] = einzelpreisVK;
  bookingRow[bTotalCol] = gesamtVK;
  bookingRow[bQuarterCol] = quartal;
  bookingRow[bStatusCol] = 'Offen';
  bookingsSheet.appendRow(bookingRow);

  return {
    buchungsId: buchungsId,
    zeitstempel: zeitstempel,
    mitgliedId: memberObj.id,
    mitgliedName: memberObj.name,
    sorte: drinkObj.sorte,
    menge: menge,
    einzelpreisVK: einzelpreisVK,
    gesamtVK: gesamtVK,
    quartal: quartal,
    bezahltStatus: 'Offen',
    neuerBestand: newBestand,
    neuesOffenEuro: newOffenEuro,
  };
}

/**
 * Macht eine Buchung anhand BuchungsID wieder rückgängig:
 * Stellt Bestand wieder her, zieht OffenEuro beim Mitglied ab und markiert Buchung als 'Storniert'.
 */
function handleUndoBooking_(ss, payload) {
  var buchungsId = String(payload.buchungsId || payload.bookingId || '').trim();
  if (!buchungsId) throw new Error('BuchungsID zum Stornieren fehlt.');

  var bookingsSheet = getSheetByAliases_(ss, [SHEET_NAMES.BOOKINGS, 'Buchungen']);
  if (!bookingsSheet) throw new Error('Tabellenblatt Buchungen nicht gefunden.');
  var bookingsData = bookingsSheet.getDataRange().getValues();
  var bCols = getColumnIndexMap_(bookingsData[0] || HEADERS.BOOKINGS);
  var bIdCol = resolveCol_(bCols, ['buchungsid', 'id'], 0);
  var bDateCol = resolveCol_(bCols, ['zeitstempel', 'datum', 'date'], 1);
  var bMemIdCol = resolveCol_(bCols, ['mitgliedid', 'memberid'], 2);
  var bMemNameCol = resolveCol_(bCols, ['mitgliedname', 'membername'], 3);
  var bDrinkCol = resolveCol_(bCols, ['sorte', 'drinkname', 'name'], 4);
  var bQtyCol = resolveCol_(bCols, ['menge', 'quantity'], 5);
  var bUnitCol = resolveCol_(bCols, ['einzelpreisvk', 'vk'], 6);
  var bTotalCol = resolveCol_(bCols, ['gesamtvk', 'totalprice'], 7);
  var bQuarterCol = resolveCol_(bCols, ['quartal', 'quarter'], 8);
  var bStatusCol = resolveCol_(bCols, ['bezahltstatus', 'status'], 9);

  var bookingRowIdx = -1;
  var booking = null;

  for (var i = 1; i < bookingsData.length; i++) {
    if (String(bookingsData[i][bIdCol] || '').trim() === buchungsId) {
      bookingRowIdx = i + 1;
      booking = {
        buchungsId: bookingsData[i][bIdCol],
        zeitstempel: bookingsData[i][bDateCol],
        mitgliedId: bookingsData[i][bMemIdCol],
        mitgliedName: bookingsData[i][bMemNameCol],
        sorte: bookingsData[i][bDrinkCol],
        menge: Number(bookingsData[i][bQtyCol]) || 1,
        einzelpreisVK: roundCents_(parseNumber_(bookingsData[i][bUnitCol], 0)),
        gesamtVK: roundCents_(parseNumber_(bookingsData[i][bTotalCol], 0)),
        quartal: bookingsData[i][bQuarterCol],
        bezahltStatus: bookingsData[i][bStatusCol],
      };
      break;
    }
  }

  if (!booking) throw new Error('Buchung mit ID "' + buchungsId + '" nicht gefunden.');
  if (String(booking.bezahltStatus).toLowerCase() === 'storniert') {
    return {
      buchungsId: buchungsId,
      status: 'Storniert',
      rueckgaengigGemachtVK: booking.gesamtVK,
      sorte: booking.sorte,
      menge: booking.menge,
      duplicate: true,
    };
  }

  // 1. Bestand in Getraenke zurückbuchen
  var drinksSheet = getSheetByAliases_(ss, [SHEET_NAMES.DRINKS, 'Getränke']);
  var drinksData = drinksSheet ? drinksSheet.getDataRange().getValues() : [];
  if (drinksData.length > 1) {
    var dCols = getColumnIndexMap_(drinksData[0]);
    var dIdCol = resolveCol_(dCols, ['getraenkeid', 'id'], 0);
    var dNameCol = resolveCol_(dCols, ['sorte', 'name'], 1);
    var dStockCol = resolveCol_(dCols, ['bestand', 'stock'], 4);
    for (var d = 1; d < drinksData.length; d++) {
      var dSorte = String(drinksData[d][dNameCol] || '').trim();
      var dId = String(drinksData[d][dIdCol] || '').trim();
      if (dSorte.toLowerCase() === String(booking.sorte).trim().toLowerCase() || dId.toLowerCase() === String(booking.sorte).trim().toLowerCase()) {
        var currentStock = Number(drinksData[d][dStockCol]) || 0;
        drinksSheet.getRange(d + 1, dStockCol + 1).setValue(currentStock + booking.menge);
        break;
      }
    }
  }

  // 2. OffenEuro bei Mitglied reduzieren
  var membersSheet = ss.getSheetByName(SHEET_NAMES.MEMBERS);
  var membersData = membersSheet.getDataRange().getValues();
  var mCols = getColumnIndexMap_(membersData[0]);
  var mIdCol = resolveCol_(mCols, ['mitgliedid', 'id'], 0);
  var mNameCol = resolveCol_(mCols, ['name'], 1);
  var mOffenCol = resolveCol_(mCols, ['offeneuro'], 3);
  var mBezahltCol = resolveCol_(mCols, ['bezahltstatus'], -1);
  for (var m = 1; m < membersData.length; m++) {
    var mId = String(membersData[m][mIdCol] || '').trim();
    var mName = String(membersData[m][mNameCol] || '').trim();
    if (
      mId.toLowerCase() === String(booking.mitgliedId).trim().toLowerCase() ||
      mName.toLowerCase() === String(booking.mitgliedName).trim().toLowerCase()
    ) {
      var currentOffen = Number(membersData[m][mOffenCol]) || 0;
      var correctedOffen = Math.max(0, roundCents_(currentOffen - booking.gesamtVK));
      membersSheet.getRange(m + 1, mOffenCol + 1).setValue(correctedOffen);
      if (mBezahltCol >= 0) {
        membersSheet.getRange(m + 1, mBezahltCol + 1).setValue(correctedOffen <= 0 ? 'Bezahlt' : 'Offen');
      }
      break;
    }
  }

  // 3. Buchungszeile auf 'Storniert' setzen
  bookingsSheet.getRange(bookingRowIdx, bStatusCol + 1).setValue('Storniert');

  return {
    buchungsId: buchungsId,
    status: 'Storniert',
    rueckgaengigGemachtVK: booking.gesamtVK,
    sorte: booking.sorte,
    menge: booking.menge,
  };
}

// ============================================================================
// Admin-Aktionen (Autorisiert: Stammbelegschaft & individuelle 4-stellige PIN)
// ============================================================================

function getAdminPinSettingKey_(adminName) {
  return 'AdminPIN_' + String(adminName || '').trim();
}

function getExpectedPinForAdmin_(settings, adminName) {
  var targetKey = normalizeHeaderKey_(getAdminPinSettingKey_(adminName));
  for (var k in settings) {
    if (Object.prototype.hasOwnProperty.call(settings, k)) {
      if (normalizeHeaderKey_(k) === targetKey) {
        var val = String(settings[k] || '').replace(/^['`]+/, '').trim();
        if (/^\d{4}$/.test(val)) return val;
      }
    }
  }
  return CONFIG.DEFAULT_PIN;
}

function isCoreMemberName_(name, membersList) {
  var clean = String(name || '').trim().toLowerCase();
  if (!clean) return null;
  if (Array.isArray(membersList) && membersList.length > 0) {
    for (var i = 0; i < membersList.length; i++) {
      if (String(membersList[i].Name || '').trim().toLowerCase() === clean) {
        return membersList[i].Stammbelegschaft ? membersList[i].Name : null;
      }
    }
    return null;
  }
  for (var j = 0; j < CONFIG.CORE_MEMBERS.length; j++) {
    if (CONFIG.CORE_MEMBERS[j].toLowerCase() === clean) {
      return CONFIG.CORE_MEMBERS[j];
    }
  }
  return null;
}

/**
 * Autorisierungsprüfung:
 * - Admin muss zur Stammbelegschaft (isCoreMember / Stammbelegschaft) gehören.
 * - PIN muss 4-stellig sein und mit der individuellen PIN (Start-PIN '2027') übereinstimmen.
 */
function assertAdminAuth_(payload, settings, ss) {
  var adminName = String(payload.admin || payload.adminName || payload.user || '').trim();
  var pin = String(payload.pin || payload.adminPin || '').replace(/^['`]+/, '').trim();

  var membersList = ss ? getMembersData_(ss) : null;
  var canonicalCoreName = isCoreMemberName_(adminName, membersList);

  if (!canonicalCoreName) {
    throw new Error('Nicht autorisiert: "' + (adminName || 'Unbekannt') + '" gehört nicht zur Stammbelegschaft.');
  }

  var expectedPin = getExpectedPinForAdmin_(settings, canonicalCoreName);

  if (!/^\d{4}$/.test(pin) || pin !== expectedPin) {
    throw new Error('Nicht autorisiert: Ungültige Admin-PIN.');
  }

  return canonicalCoreName;
}

/**
 * Individuelle 4-stellige Admin-PIN für das eingeloggte Stammmitglied ändern.
 */
function handleChangeAdminPin_(ss, payload, canonicalAdminName) {
  var newPin = String(payload.newPin || payload.neuePin || '').replace(/^['`]+/, '').trim();
  if (!/^\d{4}$/.test(newPin)) {
    throw new Error('Ungültige PIN: Die neue PIN muss genau 4 Ziffern enthalten.');
  }

  var key = getAdminPinSettingKey_(canonicalAdminName);
  updateSettingRow_(ss, key, "'" + newPin, 'Individuelle 4-stellige Admin-PIN für ' + canonicalAdminName);

  return {
    admin: canonicalAdminName,
    updated: true,
  };
}

/**
 * Mitgliederstatus setzen: Aktiv / Pausiert
 */
function handleAddMember_(ss, payload) {
  var name = String(payload.name || '').trim();
  if (!name) throw new Error('Name des Kollegen fehlt.');
  var statusRaw = String(payload.status || '').trim().toLowerCase();
  var status = (statusRaw === 'pausiert' || statusRaw === 'paused') ? 'Pausiert' : 'Aktiv';
  var sheet = ss.getSheetByName(SHEET_NAMES.MEMBERS);
  var data = sheet.getDataRange().getValues();
  var headers = data[0] || HEADERS.MEMBERS;
  var cols = getColumnIndexMap_(headers);
  var idCol = resolveCol_(cols, ['mitgliedid', 'id'], 0);
  var nameCol = resolveCol_(cols, ['name'], 1);
  var statusCol = resolveCol_(cols, ['status'], 2);

  for (var i = 1; i < data.length; i++) {
    if (String(data[i][nameCol] || '').trim().toLowerCase() === name.toLowerCase()) {
      return {
        mitgliedId: String(data[i][idCol]).trim(),
        name: String(data[i][nameCol]).trim(),
        status: String(data[i][statusCol]).trim() || status,
        alreadyExists: true,
      };
    }
  }

  var id = String(payload.mitgliedId || payload.memberId || ('m_' + Date.now())).trim();
  var row = new Array(headers.length);
  for (var c = 0; c < headers.length; c++) {
    var h = normalizeHeaderKey_(headers[c]);
    if (h === 'mitgliedid' || h === 'id') row[c] = id;
    else if (h === 'name') row[c] = name;
    else if (h === 'status') row[c] = status;
    else if (h === 'offeneuro') row[c] = 0.00;
    else if (h === 'kaffeeabo') row[c] = Boolean(payload.coffeeAbo || payload.kaffeeAbo || false);
    else if (h === 'bezahltstatus') row[c] = 'Bezahlt';
    else if (h === 'erstelltam') row[c] = new Date().toISOString();
    else if (h === 'stammbelegschaft' || h === 'iscoremember' || h === 'coremember') row[c] = false;
    else row[c] = '';
  }
  sheet.appendRow(row);
  return { mitgliedId: id, name: name, status: status, isCoreMember: false };
}

function handleRenameMember_(ss, payload) {
  var nextName = String(payload.name || '').trim();
  if (!nextName) throw new Error('Neuer Name erforderlich.');
  var memberId = String(payload.mitgliedId || payload.memberId || '').trim();
  var oldNameInput = String(payload.oldName || '').trim();
  if (!memberId && !oldNameInput) throw new Error('Mitglieds-ID oder alter Name erforderlich.');
  var sheet = ss.getSheetByName(SHEET_NAMES.MEMBERS);
  var data = sheet.getDataRange().getValues();
  var cols = getColumnIndexMap_(data[0]);
  var idCol = resolveCol_(cols, ['mitgliedid', 'id'], 0);
  var nameCol = resolveCol_(cols, ['name'], 1);
  for (var i = 1; i < data.length; i++) {
    var id = String(data[i][idCol] || '').trim();
    var oldName = String(data[i][nameCol] || '').trim();
    if (
      (memberId && id.toLowerCase() === memberId.toLowerCase()) ||
      (oldNameInput && oldName.toLowerCase() === oldNameInput.toLowerCase())
    ) {
      sheet.getRange(i + 1, nameCol + 1).setValue(nextName);
      return { mitgliedId: id, oldName: oldName, name: nextName };
    }
  }
  throw new Error('Mitglied "' + (memberId || oldNameInput) + '" nicht gefunden.');
}

function handleRenameDrink_(ss, payload) {
  var nextName = String(payload.name || payload.sorte || '').trim();
  if (!nextName) throw new Error('Neuer Getränkename erforderlich.');
  var drinkId = String(payload.drinkId || payload.getraenkeId || payload.id || '').trim();
  var oldName = String(payload.oldName || payload.oldSorte || '').trim();
  if (!drinkId && !oldName) throw new Error('Getränke-ID oder alter Name erforderlich.');
  var sheet = getSheetByAliases_(ss, [SHEET_NAMES.DRINKS, 'Getränke']);
  if (!sheet) throw new Error('Tabellenblatt Getraenke nicht gefunden.');
  var data = sheet.getDataRange().getValues();
  var cols = getColumnIndexMap_(data[0]);
  var idCol = resolveCol_(cols, ['getraenkeid', 'id'], 0);
  var nameCol = resolveCol_(cols, ['sorte', 'name'], 1);
  for (var i = 1; i < data.length; i++) {
    var rowId = String(data[i][idCol] || '').trim();
    var rowName = String(data[i][nameCol] || '').trim();
    if ((drinkId && rowId.toLowerCase() === drinkId.toLowerCase()) || (oldName && rowName.toLowerCase() === oldName.toLowerCase())) {
      sheet.getRange(i + 1, nameCol + 1).setValue(nextName);
      return { drinkId: rowId, oldName: rowName, name: nextName };
    }
  }
  throw new Error('Getränk "' + (oldName || drinkId) + '" nicht gefunden.');
}

function handleSetMemberStatus_(ss, payload) {
  var memberIdent = String(payload.mitgliedId || payload.memberId || payload.name || '').trim();
  var statusRaw = String(payload.status || '').trim();
  var status = statusRaw.toLowerCase() === 'pausiert' || statusRaw.toLowerCase() === 'paused' ? 'Pausiert' : 'Aktiv';

  if (!memberIdent) throw new Error('Mitglieds-ID oder Name erforderlich.');

  var sheet = ss.getSheetByName(SHEET_NAMES.MEMBERS);
  var data = sheet.getDataRange().getValues();
  var cols = getColumnIndexMap_(data[0]);
  var idCol = resolveCol_(cols, ['mitgliedid', 'id'], 0);
  var nameCol = resolveCol_(cols, ['name'], 1);
  var statusCol = resolveCol_(cols, ['status'], 2);

  for (var i = 1; i < data.length; i++) {
    var id = String(data[i][idCol] || '').trim();
    var name = String(data[i][nameCol] || '').trim();
    if (id.toLowerCase() === memberIdent.toLowerCase() || name.toLowerCase() === memberIdent.toLowerCase()) {
      sheet.getRange(i + 1, statusCol + 1).setValue(status);
      return { mitgliedId: id, name: name, status: status };
    }
  }

  throw new Error('Mitglied "' + memberIdent + '" nicht gefunden.');
}

function handleDeleteMember_(ss, payload) {
  var memberId = String(payload.mitgliedId || payload.memberId || '').trim();
  var memberName = String(payload.name || '').trim();
  if (!memberId && !memberName) {
    throw new Error('Mitglieds-ID oder Name zum Löschen erforderlich.');
  }

  var sheet = ss.getSheetByName(SHEET_NAMES.MEMBERS);
  var data = sheet.getDataRange().getValues();
  var cols = getColumnIndexMap_(data[0]);
  var idCol = resolveCol_(cols, ['mitgliedid', 'id'], 0);
  var nameCol = resolveCol_(cols, ['name'], 1);

  var targetIdx = -1;
  if (memberId) {
    for (var i = 1; i < data.length; i++) {
      if (String(data[i][idCol] || '').trim().toLowerCase() === memberId.toLowerCase()) {
        targetIdx = i;
        break;
      }
    }
  }
  if (targetIdx === -1 && memberName) {
    for (var j = 1; j < data.length; j++) {
      if (String(data[j][nameCol] || '').trim().toLowerCase() === memberName.toLowerCase()) {
        targetIdx = j;
        break;
      }
    }
  }

  if (targetIdx === -1) {
    throw new Error('Mitglied "' + (memberId || memberName) + '" nicht gefunden.');
  }

  var deletedId = String(data[targetIdx][idCol] || '').trim();
  var deletedName = String(data[targetIdx][nameCol] || '').trim();
  sheet.deleteRow(targetIdx + 1);

  return {
    mitgliedId: deletedId,
    name: deletedName,
    deleted: true,
  };
}

/**
 * Getränk anlegen oder aktualisieren: EK, VK, Bestand, MinBestand, Aktiv
 */
function handleAddOrUpdateDrink_(ss, payload) {
  var sorte = String(payload.sorte || payload.name || '').trim();
  if (!sorte) throw new Error('Getränkesorte fehlt.');

  var id = String(payload.id || payload.getraenkeId || payload.drinkId || ('d_' + sorte.toLowerCase().replace(/[^a-z0-9]/g, '')));
  var hasEk = payload.ek !== undefined && payload.ek !== null && payload.ek !== '';
  var hasVk = payload.vk !== undefined && payload.vk !== null && payload.vk !== '';
  var hasStock = (payload.bestand !== undefined && payload.bestand !== null && payload.bestand !== '') ||
                 (payload.stock !== undefined && payload.stock !== null && payload.stock !== '');
  var hasMinStock = (payload.minBestand !== undefined && payload.minBestand !== null && payload.minBestand !== '') ||
                    (payload.minStock !== undefined && payload.minStock !== null && payload.minStock !== '');
  var hasAktiv = payload.aktiv !== undefined || payload.active !== undefined;

  var sheet = getSheetByAliases_(ss, [SHEET_NAMES.DRINKS, 'Getränke']);
  if (!sheet) throw new Error('Tabellenblatt Getraenke nicht gefunden.');
  var data = sheet.getDataRange().getValues();
  var headers = data[0] || HEADERS.DRINKS;
  var cols = getColumnIndexMap_(headers);
  var idCol = resolveCol_(cols, ['getraenkeid', 'id'], 0);
  var nameCol = resolveCol_(cols, ['sorte', 'name'], 1);
  var ekCol = resolveCol_(cols, ['ek'], 2);
  var vkCol = resolveCol_(cols, ['vk'], 3);
  var stockCol = resolveCol_(cols, ['bestand', 'stock'], 4);
  var minCol = resolveCol_(cols, ['minbestand', 'minstock'], 5);
  var activeCol = resolveCol_(cols, ['aktiv', 'active'], 6);
  var foundRow = -1;
  var foundIdx = -1;

  for (var i = 1; i < data.length; i++) {
    var existingId = String(data[i][idCol] || '').trim();
    var existingSorte = String(data[i][nameCol] || '').trim();
    if (existingId.toLowerCase() === id.toLowerCase() || existingSorte.toLowerCase() === sorte.toLowerCase()) {
      foundRow = i + 1;
      foundIdx = i;
      break;
    }
  }

  var existingRow = foundIdx >= 0 ? data[foundIdx] : null;
  var ek = hasEk ? roundCents_(parseNumber_(payload.ek, 0.55)) : (existingRow ? roundCents_(parseNumber_(existingRow[ekCol], 0.55)) : 0.55);
  var vk = hasVk ? roundCents_(parseNumber_(payload.vk, 1.00)) : (existingRow ? roundCents_(parseNumber_(existingRow[vkCol], 1.00)) : 1.00);
  var rawStock = payload.bestand !== undefined ? payload.bestand : payload.stock;
  var bestand = hasStock ? Math.max(0, parseInt(rawStock, 10) || 0) : (existingRow ? (parseInt(existingRow[stockCol], 10) || 0) : 24);
  var rawMin = payload.minBestand !== undefined ? payload.minBestand : payload.minStock;
  var minBestand = hasMinStock ? Math.max(0, parseInt(rawMin, 10) || 0) : (existingRow ? (parseInt(existingRow[minCol], 10) || 6) : 6);
  var aktiv = hasAktiv
    ? (payload.aktiv !== undefined ? Boolean(payload.aktiv) : Boolean(payload.active))
    : (existingRow ? (existingRow[activeCol] !== false && String(existingRow[activeCol]).toLowerCase() !== 'false') : true);

  if (foundRow > 0) {
    sheet.getRange(foundRow, nameCol + 1).setValue(sorte);
    sheet.getRange(foundRow, ekCol + 1).setValue(ek);
    sheet.getRange(foundRow, vkCol + 1).setValue(vk);
    sheet.getRange(foundRow, stockCol + 1).setValue(bestand);
    sheet.getRange(foundRow, minCol + 1).setValue(minBestand);
    sheet.getRange(foundRow, activeCol + 1).setValue(aktiv);
  } else {
    var row = new Array(headers.length);
    for (var c = 0; c < headers.length; c++) row[c] = '';
    row[idCol] = id;
    row[nameCol] = sorte;
    row[ekCol] = ek;
    row[vkCol] = vk;
    row[stockCol] = bestand;
    row[minCol] = minBestand;
    row[activeCol] = aktiv;
    sheet.appendRow(row);
  }

  return {
    getraenkeId: id,
    sorte: sorte,
    ek: ek,
    vk: vk,
    bestand: bestand,
    minBestand: minBestand,
    aktiv: aktiv,
  };
}

/**
 * Getränk löschen (nur zulässig bei Bestand === 0)
 */
function handleDeleteDrink_(ss, payload) {
  var drinkId = String(payload.drinkId || payload.getraenkeId || payload.id || '').trim();
  var drinkName = String(payload.sorte || payload.name || '').trim();
  if (!drinkId && !drinkName) {
    throw new Error('Getränke-ID oder Name zum Löschen erforderlich.');
  }

  var sheet = getSheetByAliases_(ss, [SHEET_NAMES.DRINKS, 'Getränke']);
  if (!sheet) throw new Error('Tabellenblatt Getraenke nicht gefunden.');

  var data = sheet.getDataRange().getValues();
  var cols = getColumnIndexMap_(data[0]);
  var idCol = resolveCol_(cols, ['getraenkeid', 'id'], 0);
  var nameCol = resolveCol_(cols, ['sorte', 'name'], 1);
  var stockCol = resolveCol_(cols, ['bestand', 'stock'], 4);

  var targetIdx = -1;
  if (drinkId) {
    for (var i = 1; i < data.length; i++) {
      if (String(data[i][idCol] || '').trim().toLowerCase() === drinkId.toLowerCase()) {
        targetIdx = i;
        break;
      }
    }
  }
  if (targetIdx === -1 && drinkName) {
    for (var j = 1; j < data.length; j++) {
      if (String(data[j][nameCol] || '').trim().toLowerCase() === drinkName.toLowerCase()) {
        targetIdx = j;
        break;
      }
    }
  }

  if (targetIdx === -1) {
    throw new Error('Getränk "' + (drinkName || drinkId) + '" nicht gefunden.');
  }

  var currentStock = parseInt(data[targetIdx][stockCol], 10) || 0;
  var deletedId = String(data[targetIdx][idCol] || '').trim();
  var deletedName = String(data[targetIdx][nameCol] || '').trim();

  if (currentStock > 0) {
    throw new Error('Getränk "' + deletedName + '" kann nur bei Bestand 0 gelöscht werden (aktueller Bestand: ' + currentStock + ').');
  }

  sheet.deleteRow(targetIdx + 1);

  return {
    drinkId: deletedId,
    sorte: deletedName,
    deleted: true,
  };
}

/**
 * Getränkebestand nachfüllen (restockDrink) und optional Ausgabe im Kassenbuch erfassen
 */
function handleRestockDrink_(ss, payload, settings) {
  var sorteIdent = String(payload.sorte || payload.drinkId || payload.id || '').trim();
  var menge = parseInt(payload.menge || payload.quantity || 0, 10);
  if (menge <= 0) throw new Error('Nachfüllmenge muss größer als 0 sein.');

  // Idempotenz: Prüfen ob zugehöriger Kassenbucheintrag bereits verbucht wurde
  var restockEntryId = String(payload.eintragsId || '').trim();
  if (restockEntryId) {
    var cashCheckSheet = getSheetByAliases_(ss, [SHEET_NAMES.CASH, 'Kassenbuch']);
    if (cashCheckSheet && cashCheckSheet.getLastRow() > 1) {
      var cData = cashCheckSheet.getDataRange().getValues();
      var cCols = getColumnIndexMap_(cData[0] || HEADERS.CASH);
      var cIdCol = resolveCol_(cCols, ['eintragsid', 'id'], 0);
      for (var ci = 1; ci < cData.length; ci++) {
        if (String(cData[ci][cIdCol] || '').trim() === restockEntryId) {
          return {
            sorte: sorteIdent,
            menge: menge,
            duplicate: true,
          };
        }
      }
    }
  }

  var sheet = getSheetByAliases_(ss, [SHEET_NAMES.DRINKS, 'Getränke']);
  if (!sheet) throw new Error('Tabellenblatt Getraenke nicht gefunden.');
  var data = sheet.getDataRange().getValues();
  var cols = getColumnIndexMap_(data[0]);
  var idCol = resolveCol_(cols, ['getraenkeid', 'id'], 0);
  var nameCol = resolveCol_(cols, ['sorte', 'name'], 1);
  var ekCol = resolveCol_(cols, ['ek'], 2);
  var vkCol = resolveCol_(cols, ['vk'], 3);
  var stockCol = resolveCol_(cols, ['bestand', 'stock'], 4);
  var targetRow = -1;
  var drink = null;

  for (var i = 1; i < data.length; i++) {
    var id = String(data[i][idCol] || '').trim();
    var sName = String(data[i][nameCol] || '').trim();
    if (id.toLowerCase() === sorteIdent.toLowerCase() || sName.toLowerCase() === sorteIdent.toLowerCase()) {
      targetRow = i + 1;
      drink = {
        id: data[i][idCol],
        sorte: data[i][nameCol],
        ek: Number(data[i][ekCol]) || 0,
        vk: Number(data[i][vkCol]) || 0,
        bestand: Number(data[i][stockCol]) || 0,
      };
      break;
    }
  }

  if (!drink) throw new Error('Getränk "' + sorteIdent + '" nicht gefunden.');

  var newBestand = drink.bestand + menge;
  sheet.getRange(targetRow, stockCol + 1).setValue(newBestand);

  // Optional EK aktualisieren falls übergeben
  if (payload.ek !== undefined && Number(payload.ek) > 0) {
    drink.ek = roundCents_(payload.ek);
    sheet.getRange(targetRow, ekCol + 1).setValue(drink.ek);
  }

  // Automatischer Ausgabeneintrag im Kassenbuch, falls gewünscht oder Kosten beziffert
  var totalCost = payload.totalCost !== undefined ? roundCents_(payload.totalCost) : roundCents_(drink.ek * menge);
  var cashEntry = null;
  if (payload.recordExpense !== false && totalCost > 0) {
    cashEntry = handleAddCashEntry_(ss, {
      eintragsId: payload.eintragsId || payload.id,
      zeitstempel: payload.zeitstempel || payload.date,
      admin: payload.admin || payload.adminName,
      typ: 'Ausgabe',
      kategorie: 'Getränkeeinkauf',
      beschreibung: 'Nachfüllung ' + drink.sorte + ' (+' + menge + ' Dosen)',
      betrag: totalCost,
    }, settings);
  }

  return {
    getraenkeId: drink.id,
    sorte: drink.sorte,
    alterBestand: drink.bestand,
    neuerBestand: newBestand,
    menge: menge,
    kassenbuchEintrag: cashEntry,
  };
}

/**
 * Hilfsfunktion: Letzten gültigen Saldo aus dem Kassenbuch ermitteln (ignoriert leere Zeilen).
 */
function getLastCashBalance_(cashData, balanceCol, settings) {
  var fallbackBalance = parseNumber_(settings.Startsaldo, CONFIG.START_BALANCE);
  for (var i = cashData.length - 1; i >= 1; i--) {
    var row = cashData[i];
    var hasAny = row.some(function(cell) { return cell !== '' && cell !== null && cell !== undefined; });
    if (!hasAny) continue;
    var rawSaldo = row[balanceCol];
    if (rawSaldo !== '' && rawSaldo !== null && rawSaldo !== undefined) {
      var parsed = parseNumber_(rawSaldo, NaN);
      if (!isNaN(parsed)) {
        return roundCents_(parsed);
      }
    }
  }
  return roundCents_(fallbackBalance);
}

/**
 * Eintrag ins Kassenbuch (Einnahmen / Ausgaben, z.B. Küchenutensilien, Backpapier, Töpfe, Getränkegewinn).
 * Der Startsaldo von 729.07 bleibt dabei mathematisch als Basis erhalten.
 */
function handleAddCashEntry_(ss, payload, settings) {
  var typRaw = String(payload.typ || payload.type || '').trim();
  var typ = typRaw.toLowerCase() === 'einnahme' || typRaw.toLowerCase() === 'deposit' ? 'Einnahme' : 'Ausgabe';
  var kategorie = String(payload.kategorie || payload.category || 'Sonstiges').trim();
  var beschreibung = normalizeCashNote_(payload.beschreibung !== undefined ? payload.beschreibung : payload.note, kategorie);
  var rawBetrag = payload.betrag !== undefined ? payload.betrag : payload.amount;
  var betrag = roundCents_(parseNumber_(rawBetrag, NaN));
  var adminName = String(payload.admin || payload.adminName || payload.createdBy || 'Admin').trim();
  var zeitstempel = payload.zeitstempel || payload.date || new Date().toISOString();
  var eintragsId = String(payload.eintragsId || payload.id || generateId_('c')).trim();

  if (isNaN(betrag) || betrag <= 0) throw new Error('Betrag muss größer als 0 sein.');

  var cashSheet = getSheetByAliases_(ss, [SHEET_NAMES.CASH, 'Kassenbuch']);
  if (!cashSheet) {
    cashSheet = getOrCreateSheetWithHeaders_(ss, SHEET_NAMES.CASH, HEADERS.CASH);
  }
  var cashData = cashSheet.getDataRange().getValues();
  var headers = cashData[0] || HEADERS.CASH;
  var cols = getColumnIndexMap_(headers);
  var idCol = resolveCol_(cols, ['eintragsid', 'id'], 0);
  var dateCol = resolveCol_(cols, ['zeitstempel', 'datum', 'date'], 1);
  var typeCol = resolveCol_(cols, ['typ', 'type'], 2);
  var catCol = resolveCol_(cols, ['kategorie', 'category'], 3);
  var descCol = resolveCol_(cols, ['beschreibung', 'notiz', 'note'], 4);
  var amountCol = resolveCol_(cols, ['betrag', 'amount'], 5);
  var balanceCol = resolveCol_(cols, ['saldo', 'kassenstand', 'balance'], 6);
  var byCol = resolveCol_(cols, ['erstelltvon', 'admin', 'createdby'], 7);

  // Idempotenz: Doppelten Eintrag bei Sync-Retry vermeiden
  for (var i = 1; i < cashData.length; i++) {
    if (String(cashData[i][idCol] || '').trim() === eintragsId) {
      return {
        eintragsId: eintragsId,
        zeitstempel: cashData[i][dateCol],
        typ: String(cashData[i][typeCol] || typ),
        kategorie: String(cashData[i][catCol] || kategorie),
        beschreibung: String(cashData[i][descCol] || beschreibung),
        betrag: roundCents_(parseNumber_(cashData[i][amountCol], betrag)),
        saldo: roundCents_(parseNumber_(cashData[i][balanceCol], 0)),
        erstelltVon: String(cashData[i][byCol] || adminName),
        duplicate: true,
      };
    }
  }

  var currentBalance = getLastCashBalance_(cashData, balanceCol, settings);
  var newSaldo = typ === 'Einnahme' ? roundCents_(currentBalance + betrag) : roundCents_(currentBalance - betrag);

  var row = new Array(headers.length);
  for (var c = 0; c < headers.length; c++) row[c] = '';
  row[idCol] = eintragsId;
  row[dateCol] = zeitstempel;
  row[typeCol] = typ;
  row[catCol] = kategorie;
  row[descCol] = beschreibung;
  row[amountCol] = betrag;
  row[balanceCol] = newSaldo;
  row[byCol] = adminName;

  cashSheet.appendRow(row);

  var memberIdent = String(payload.mitgliedId || payload.memberId || payload.mitgliedName || payload.memberName || '').trim();
  if (!memberIdent) {
    memberIdent = extractMemberIdentFromCashNote_(beschreibung);
  }
  var memberResult = null;
  if (memberIdent) {
    var delta = typ === 'Ausgabe' ? betrag : -betrag;
    memberResult = adjustMemberOpenBalance_(ss, memberIdent, delta);
  }

  return {
    eintragsId: eintragsId,
    zeitstempel: zeitstempel,
    typ: typ,
    kategorie: kategorie,
    beschreibung: beschreibung,
    betrag: betrag,
    saldo: newSaldo,
    erstelltVon: adminName,
    mitgliedId: memberResult ? memberResult.mitgliedId : '',
    mitgliedName: memberResult ? memberResult.name : '',
    neuesOffenEuro: memberResult ? memberResult.offenEuro : undefined,
  };
}

/**
 * Bargeld-Kassensturz im 4-Augen-Prinzip:
 * Protokolliert Datum, gezählten Bargeldbetrag (neuer Kassenbestand) und beide Prüfer im Kassenbuch.
 */
function handleCashCount_(ss, payload, settings) {
  var rawCounted = payload.countedAmount !== undefined ? payload.countedAmount : (payload.gezaehlterBetrag !== undefined ? payload.gezaehlterBetrag : payload.betrag);
  var countedAmount = roundCents_(parseNumber_(rawCounted, NaN));
  if (isNaN(countedAmount) || countedAmount < 0) {
    throw new Error('Gezählter Bargeldbetrag muss >= 0 sein.');
  }

  var person1 = String(payload.person1 || payload.pruefer1 || '').trim();
  var person2 = String(payload.person2 || payload.pruefer2 || '').trim();
  if (!person1 || !person2) {
    throw new Error('Für das 4-Augen-Prinzip müssen beide Prüfer (Person 1 und Person 2) angegeben werden.');
  }
  if (person1.toLowerCase() === person2.toLowerCase()) {
    throw new Error('Für das 4-Augen-Prinzip müssen zwei unterschiedliche Personen angegeben werden.');
  }

  var datum = String(payload.datum || payload.date || new Date().toISOString().slice(0, 10)).trim();
  var notiz = String(payload.notiz || payload.note || payload.beschreibung || '').trim();
  var eintragsId = String(payload.eintragsId || payload.id || generateId_('cs')).trim();
  var zeitstempel = payload.zeitstempel || datum;

  var cashSheet = getSheetByAliases_(ss, [SHEET_NAMES.CASH, 'Kassenbuch']);
  if (!cashSheet) {
    cashSheet = getOrCreateSheetWithHeaders_(ss, SHEET_NAMES.CASH, HEADERS.CASH);
  }
  var cashData = cashSheet.getDataRange().getValues();
  var headers = cashData[0] || HEADERS.CASH;
  var cols = getColumnIndexMap_(headers);
  var idCol = resolveCol_(cols, ['eintragsid', 'id'], 0);
  var dateCol = resolveCol_(cols, ['zeitstempel', 'datum', 'date'], 1);
  var typeCol = resolveCol_(cols, ['typ', 'type'], 2);
  var catCol = resolveCol_(cols, ['kategorie', 'category'], 3);
  var descCol = resolveCol_(cols, ['beschreibung', 'notiz', 'note'], 4);
  var amountCol = resolveCol_(cols, ['betrag', 'amount'], 5);
  var balanceCol = resolveCol_(cols, ['saldo', 'kassenstand', 'balance'], 6);
  var byCol = resolveCol_(cols, ['erstelltvon', 'admin', 'createdby'], 7);

  for (var i = 1; i < cashData.length; i++) {
    if (String(cashData[i][idCol] || '').trim() === eintragsId) {
      return {
        eintragsId: eintragsId,
        zeitstempel: cashData[i][dateCol],
        typ: String(cashData[i][typeCol]),
        kategorie: String(cashData[i][catCol]),
        beschreibung: String(cashData[i][descCol]),
        betrag: roundCents_(parseNumber_(cashData[i][amountCol], 0)),
        saldo: roundCents_(parseNumber_(cashData[i][balanceCol], countedAmount)),
        erstelltVon: String(cashData[i][byCol]),
        duplicate: true,
      };
    }
  }

  var previousBalance = getLastCashBalance_(cashData, balanceCol, settings);
  var diff = roundCents_(countedAmount - previousBalance);
  var typ = diff >= 0 ? 'Einnahme' : 'Ausgabe';
  var betrag = Math.abs(diff);
  var kategorie = 'Kassensturz (4-Augen)';
  var diffPrefix = diff >= 0 ? '+' : '';
  var beschreibung = 'Kassensturz am ' + datum +
    ' | Soll: ' + formatEuro_(previousBalance) +
    ' -> Ist: ' + formatEuro_(countedAmount) +
    ' (Diff: ' + diffPrefix + formatEuro_(diff) + ')' +
    ' | Prüfer: ' + person1 + ' & ' + person2 +
    (notiz ? ' | ' + notiz : '');
  var erstelltVon = person1 + ' & ' + person2;

  var row = new Array(headers.length);
  for (var c = 0; c < headers.length; c++) row[c] = '';
  row[idCol] = eintragsId;
  row[dateCol] = zeitstempel;
  row[typeCol] = typ;
  row[catCol] = kategorie;
  row[descCol] = beschreibung;
  row[amountCol] = betrag;
  row[balanceCol] = countedAmount;
  row[byCol] = erstelltVon;

  cashSheet.appendRow(row);

  return {
    eintragsId: eintragsId,
    zeitstempel: zeitstempel,
    typ: typ,
    kategorie: kategorie,
    beschreibung: beschreibung,
    betrag: betrag,
    saldo: countedAmount,
    erstelltVon: erstelltVon,
    sollBestand: previousBalance,
    differenz: diff,
    person1: person1,
    person2: person2,
    datum: datum,
  };
}

function extractMemberIdentFromCashNote_(note) {
  var match = /\[Mitglied:\s*([^\]]+)\]/i.exec(String(note || ''));
  return match && match[1] ? match[1].trim() : '';
}

function adjustMemberOpenBalance_(ss, memberIdent, deltaEuro) {
  var ident = String(memberIdent || '').trim();
  if (!ident) return null;
  var sheet = ss.getSheetByName(SHEET_NAMES.MEMBERS);
  if (!sheet) return null;
  var data = sheet.getDataRange().getValues();
  if (data.length < 2) return null;

  var cols = getColumnIndexMap_(data[0]);
  var idCol = resolveCol_(cols, ['mitgliedid', 'id'], 0);
  var nameCol = resolveCol_(cols, ['name'], 1);
  var offenCol = resolveCol_(cols, ['offeneuro'], 3);
  var bezahltCol = resolveCol_(cols, ['bezahltstatus'], -1);

  for (var i = 1; i < data.length; i++) {
    var rowId = String(data[i][idCol] || '').trim();
    var rowName = String(data[i][nameCol] || '').trim();
    if (rowId.toLowerCase() === ident.toLowerCase() || rowName.toLowerCase() === ident.toLowerCase()) {
      var currentOffen = roundCents_(parseNumber_(data[i][offenCol], 0));
      var nextOffen = Math.max(0, roundCents_(currentOffen + Number(deltaEuro || 0)));
      sheet.getRange(i + 1, offenCol + 1).setValue(nextOffen);
      if (bezahltCol >= 0) {
        sheet.getRange(i + 1, bezahltCol + 1).setValue(nextOffen <= 0 ? 'Bezahlt' : 'Offen');
      }
      return {
        mitgliedId: rowId,
        name: rowName,
        offenEuro: nextOffen,
      };
    }
  }
  return null;
}

function normalizeCashNote_(rawNote, category) {
  var note = String(rawNote === undefined || rawNote === null ? '' : rawNote).trim();
  var cat = String(category || 'Sonstiges').trim() || 'Sonstiges';
  if (!note) return cat;
  if (/^\d+$/.test(note)) {
    return cat + ' (' + note + ')';
  }
  return note;
}

function isProtectedSystemCashRow_(entryId, category, description) {
  var id = String(entryId || '').trim().toLowerCase();
  var cat = String(category || '').trim().toLowerCase();
  var note = String(description || '').trim().toLowerCase();
  var hasCarryOver = function(text) {
    return text.indexOf('übertrag') !== -1 || text.indexOf('uebertrag') !== -1;
  };
  var hasStartContext = function(text) {
    return (
      text.indexOf('startsaldo') !== -1 ||
      text.indexOf('schicht 4') !== -1 ||
      text.indexOf('initial') !== -1 ||
      hasCarryOver(text)
    );
  };

  return (
    id === 'c_init' ||
    cat.indexOf('startsaldo') !== -1 ||
    hasCarryOver(cat) ||
    (cat.indexOf('kassenbestand') !== -1 && (hasStartContext(cat) || hasStartContext(note))) ||
    (note.indexOf('startsaldo') !== -1 &&
      (note.indexOf('schicht 4') !== -1 || hasCarryOver(note) || note.indexOf('kassenbestand') !== -1 || note.indexOf('initial') !== -1)) ||
    (hasCarryOver(note) &&
      (note.indexOf('startsaldo') !== -1 || note.indexOf('kassenbestand') !== -1 || note.indexOf('schicht 4') !== -1 || note.indexOf('kasse') !== -1)) ||
    (note.indexOf('kassenbestand') !== -1 &&
      (note.indexOf('startsaldo') !== -1 || note.indexOf('initial') !== -1 || note.indexOf('schicht 4') !== -1 || hasCarryOver(note)))
  );
}

/**
 * Berechnet alle Salden im Kassenbuch-Blatt ab Startsaldo konsistent neu.
 */
function recalculateCashbookBalances_(ss, settings) {
  var cashSheet = getSheetByAliases_(ss, [SHEET_NAMES.CASH, 'Kassenbuch']);
  if (!cashSheet) return [];
  var lastRow = cashSheet.getLastRow();
  var lastCol = cashSheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];

  var values = cashSheet.getRange(1, 1, lastRow, lastCol).getValues();
  var cols = getColumnIndexMap_(values[0]);
  var idCol = resolveCol_(cols, ['eintragsid', 'id'], 0);
  var dateCol = resolveCol_(cols, ['zeitstempel', 'datum', 'date'], 1);
  var typeCol = resolveCol_(cols, ['typ', 'type'], 2);
  var catCol = resolveCol_(cols, ['kategorie', 'category'], 3);
  var descCol = resolveCol_(cols, ['beschreibung', 'notiz', 'note'], 4);
  var amountCol = resolveCol_(cols, ['betrag', 'amount'], 5);
  var balanceCol = resolveCol_(cols, ['saldo', 'kassenstand', 'balance'], 6);
  var byCol = resolveCol_(cols, ['erstelltvon', 'admin', 'createdby'], 7);

  var startBalance = roundCents_(parseNumber_(settings && settings.Startsaldo, CONFIG.START_BALANCE));
  var runningBalance = startBalance;
  var updatedEntries = [];

  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    var hasAny = row.some(function(cell) { return cell !== '' && cell !== null && cell !== undefined; });
    if (!hasAny) continue;

    var entryId = String(row[idCol] || '').trim();
    var category = String(row[catCol] || 'Sonstiges').trim();
    var isInit = isProtectedSystemCashRow_(entryId, category, row[descCol]);
    var typRaw = String(row[typeCol] || '').trim().toLowerCase();
    var typ = (isInit || typRaw === 'einnahme' || typRaw === 'deposit') ? 'Einnahme' : 'Ausgabe';
    var betrag = roundCents_(Math.abs(parseNumber_(row[amountCol], 0)));
    var note = normalizeCashNote_(row[descCol], category);
    var rowSaldo = runningBalance;

    if (isInit) {
      betrag = betrag > 0 ? betrag : startBalance;
      rowSaldo = startBalance;
    } else {
      runningBalance = typ === 'Einnahme'
        ? roundCents_(runningBalance + betrag)
        : roundCents_(runningBalance - betrag);
      rowSaldo = runningBalance;
    }

    if (String(row[typeCol] || '').trim() !== typ) {
      cashSheet.getRange(i + 1, typeCol + 1).setValue(typ);
    }
    if (String(row[descCol] || '').trim() !== note) {
      cashSheet.getRange(i + 1, descCol + 1).setValue(note);
    }
    cashSheet.getRange(i + 1, amountCol + 1).setValue(betrag);
    cashSheet.getRange(i + 1, balanceCol + 1).setValue(rowSaldo);

    updatedEntries.push({
      EintragsID: entryId,
      Zeitstempel: row[dateCol] || '',
      Typ: typ,
      Kategorie: category,
      Beschreibung: note,
      Betrag: betrag,
      Saldo: rowSaldo,
      ErstelltVon: String(row[byCol] || ''),
    });
  }

  return updatedEntries;
}

/**
 * Bestehenden Kassenbuch-Eintrag nachträglich bearbeiten und Salden neu berechnen.
 */
function handleUpdateCashEntry_(ss, payload, settings) {
  var eintragsId = String(payload.eintragsId || payload.id || '').trim();
  if (!eintragsId) throw new Error('EintragsID zum Bearbeiten fehlt.');

  var cashSheet = getSheetByAliases_(ss, [SHEET_NAMES.CASH, 'Kassenbuch']);
  if (!cashSheet) throw new Error('Tabellenblatt Kassenbuch nicht gefunden.');

  var data = cashSheet.getDataRange().getValues();
  var cols = getColumnIndexMap_(data[0] || HEADERS.CASH);
  var idCol = resolveCol_(cols, ['eintragsid', 'id'], 0);
  var dateCol = resolveCol_(cols, ['zeitstempel', 'datum', 'date'], 1);
  var typeCol = resolveCol_(cols, ['typ', 'type'], 2);
  var catCol = resolveCol_(cols, ['kategorie', 'category'], 3);
  var descCol = resolveCol_(cols, ['beschreibung', 'notiz', 'note'], 4);
  var amountCol = resolveCol_(cols, ['betrag', 'amount'], 5);

  var targetRow = -1;
  var targetIdx = -1;
  for (var i = 1; i < data.length; i++) {
    if (String(data[i][idCol] || '').trim() === eintragsId) {
      targetRow = i + 1;
      targetIdx = i;
      break;
    }
  }

  if (targetRow === -1) {
    throw new Error('Kassenbucheintrag "' + eintragsId + '" nicht gefunden.');
  }

  var currentCat = String(data[targetIdx][catCol] || '');
  var currentDesc = String(data[targetIdx][descCol] || '');
  if (isProtectedSystemCashRow_(eintragsId, currentCat, currentDesc)) {
    throw new Error('Der System-Startsaldo kann nicht bearbeitet werden.');
  }

  var typRaw = String(payload.typ || payload.type || data[targetIdx][typeCol] || '').trim().toLowerCase();
  var typ = (typRaw === 'einnahme' || typRaw === 'deposit') ? 'Einnahme' : 'Ausgabe';
  var kategorie = String(payload.kategorie || payload.category || currentCat || 'Sonstiges').trim();
  var beschreibung = normalizeCashNote_(
    payload.beschreibung !== undefined ? payload.beschreibung : (payload.note !== undefined ? payload.note : data[targetIdx][descCol]),
    kategorie
  );
  var rawBetrag = payload.betrag !== undefined ? payload.betrag : (payload.amount !== undefined ? payload.amount : data[targetIdx][amountCol]);
  var betrag = roundCents_(parseNumber_(rawBetrag, NaN));
  var isKassensturz = kategorie.toLowerCase().indexOf('kassensturz') !== -1;

  if (isNaN(betrag) || betrag < 0 || (!isKassensturz && betrag <= 0)) {
    throw new Error('Betrag muss größer als 0 sein.');
  }

  var oldTypRaw = String(data[targetIdx][typeCol] || '').trim().toLowerCase();
  var oldTyp = (oldTypRaw === 'einnahme' || oldTypRaw === 'deposit') ? 'Einnahme' : 'Ausgabe';
  var oldBetrag = roundCents_(Math.abs(parseNumber_(data[targetIdx][amountCol], 0)));
  var oldNote = String(data[targetIdx][descCol] || '');

  var zeitstempel = payload.zeitstempel || payload.date || data[targetIdx][dateCol];

  cashSheet.getRange(targetRow, dateCol + 1).setValue(zeitstempel);
  cashSheet.getRange(targetRow, typeCol + 1).setValue(typ);
  cashSheet.getRange(targetRow, catCol + 1).setValue(kategorie);
  cashSheet.getRange(targetRow, descCol + 1).setValue(beschreibung);
  cashSheet.getRange(targetRow, amountCol + 1).setValue(betrag);

  var memberIdent = String(payload.mitgliedId || payload.memberId || payload.mitgliedName || payload.memberName || '').trim();
  if (!memberIdent) {
    memberIdent = extractMemberIdentFromCashNote_(oldNote) || extractMemberIdentFromCashNote_(beschreibung);
  }
  if (memberIdent) {
    var revertDelta = oldTyp === 'Einnahme' ? oldBetrag : -oldBetrag;
    var applyDelta = typ === 'Ausgabe' ? betrag : -betrag;
    adjustMemberOpenBalance_(ss, memberIdent, revertDelta + applyDelta);
  }

  var recalculated = recalculateCashbookBalances_(ss, settings);
  var updatedRow = null;
  for (var r = 0; r < recalculated.length; r++) {
    if (recalculated[r].EintragsID === eintragsId) {
      updatedRow = recalculated[r];
      break;
    }
  }

  return {
    eintragsId: eintragsId,
    updated: true,
    entry: updatedRow,
    kassenbuch: recalculated,
  };
}

/**
 * Kassenbuch-Eintrag löschen und Salden der übrigen Einträge neu berechnen.
 */
function handleDeleteCashEntry_(ss, payload, settings) {
  var eintragsId = String(payload.eintragsId || payload.id || '').trim();
  if (!eintragsId) throw new Error('EintragsID zum Löschen fehlt.');

  var cashSheet = getSheetByAliases_(ss, [SHEET_NAMES.CASH, 'Kassenbuch']);
  if (!cashSheet) throw new Error('Tabellenblatt Kassenbuch nicht gefunden.');

  var data = cashSheet.getDataRange().getValues();
  var cols = getColumnIndexMap_(data[0] || HEADERS.CASH);
  var idCol = resolveCol_(cols, ['eintragsid', 'id'], 0);
  var catCol = resolveCol_(cols, ['kategorie', 'category'], 3);

  var targetIdx = -1;
  for (var i = 1; i < data.length; i++) {
    if (String(data[i][idCol] || '').trim() === eintragsId) {
      targetIdx = i;
      break;
    }
  }

  if (targetIdx === -1) {
    throw new Error('Kassenbucheintrag "' + eintragsId + '" nicht gefunden.');
  }

  var descCol = resolveCol_(cols, ['beschreibung', 'notiz', 'note'], 4);
  var currentCat = String(data[targetIdx][catCol] || '');
  var currentDesc = String(data[targetIdx][descCol] || '');
  if (isProtectedSystemCashRow_(eintragsId, currentCat, currentDesc)) {
    throw new Error('Der System-Startsaldo kann nicht gelöscht werden.');
  }

  var typeCol = resolveCol_(cols, ['typ', 'type'], 2);
  var amountCol = resolveCol_(cols, ['betrag', 'amount'], 5);
  var oldTypRaw = String(data[targetIdx][typeCol] || '').trim().toLowerCase();
  var oldTyp = (oldTypRaw === 'einnahme' || oldTypRaw === 'deposit') ? 'Einnahme' : 'Ausgabe';
  var oldBetrag = roundCents_(Math.abs(parseNumber_(data[targetIdx][amountCol], 0)));
  var oldNote = String(data[targetIdx][descCol] || '');

  var memberIdent = String(payload.mitgliedId || payload.memberId || payload.mitgliedName || payload.memberName || '').trim();
  if (!memberIdent) {
    memberIdent = extractMemberIdentFromCashNote_(oldNote);
  }
  if (memberIdent) {
    var revertDelta = oldTyp === 'Einnahme' ? oldBetrag : -oldBetrag;
    adjustMemberOpenBalance_(ss, memberIdent, revertDelta);
  }

  cashSheet.deleteRow(targetIdx + 1);
  var recalculated = recalculateCashbookBalances_(ss, settings);
  var lastSaldo = recalculated.length > 0
    ? recalculated[recalculated.length - 1].Saldo
    : roundCents_(parseNumber_(settings && settings.Startsaldo, CONFIG.START_BALANCE));

  return {
    eintragsId: eintragsId,
    deleted: true,
    saldo: lastSaldo,
    kassenbuch: recalculated,
  };
}

/**
 * Baut das Blatt 'Kassenbuch' sauber mit den kanonischen Kopfzeilen neu auf,
 * bereinigt leere Zeilen/unklare Beschreibungen und berechnet alle Salden neu.
 */
function rebuildCashbookSheet_(ss, settings) {
  var cashSheet = getSheetByAliases_(ss, [SHEET_NAMES.CASH, 'Kassenbuch']);
  if (!cashSheet) {
    cashSheet = ss.insertSheet(SHEET_NAMES.CASH);
  } else if (cashSheet.getName() !== SHEET_NAMES.CASH) {
    cashSheet.setName(SHEET_NAMES.CASH);
  }

  var existingEntries = getCashData_(ss);
  var startBalance = roundCents_(parseNumber_(settings && settings.Startsaldo, CONFIG.START_BALANCE));
  var hasInit = existingEntries.some(function(e) {
    return isProtectedSystemCashRow_(e.EintragsID, e.Kategorie, e.Beschreibung);
  });

  if (!hasInit) {
    existingEntries.unshift({
      EintragsID: 'c_init',
      Zeitstempel: new Date().toISOString(),
      Typ: 'Einnahme',
      Kategorie: 'Startsaldo',
      Beschreibung: 'Übertrag / Startsaldo Kaffeekasse Schicht 4',
      Betrag: startBalance,
      Saldo: startBalance,
      ErstelltVon: 'System',
    });
  }

  var runningBalance = startBalance;
  var cleanRows = [];
  for (var i = 0; i < existingEntries.length; i++) {
    var e = existingEntries[i];
    var eId = String(e.EintragsID || generateId_('c')).trim();
    var cat = String(e.Kategorie || 'Sonstiges').trim() || 'Sonstiges';
    var typ = String(e.Typ || '').trim().toLowerCase() === 'einnahme' ? 'Einnahme' : 'Ausgabe';
    var betrag = roundCents_(Math.abs(parseNumber_(e.Betrag, 0)));
    var note = normalizeCashNote_(e.Beschreibung, cat);
    var createdBy = String(e.ErstelltVon || 'Admin').trim() || 'Admin';

    if (i === 0 && isProtectedSystemCashRow_(eId, cat, note)) {
      typ = 'Einnahme';
      cat = 'Startsaldo';
      betrag = betrag > 0 ? betrag : startBalance;
      runningBalance = betrag;
    } else {
      runningBalance = typ === 'Einnahme'
        ? roundCents_(runningBalance + betrag)
        : roundCents_(runningBalance - betrag);
    }

    cleanRows.push([
      eId,
      e.Zeitstempel || new Date().toISOString(),
      typ,
      cat,
      note,
      betrag,
      runningBalance,
      createdBy,
    ]);
  }

  cashSheet.clearContents();
  cashSheet.getRange(1, 1, 1, HEADERS.CASH.length).setValues([HEADERS.CASH]);
  cashSheet.getRange(1, 1, 1, HEADERS.CASH.length).setFontWeight('bold');
  cashSheet.setFrozenRows(1);

  if (cleanRows.length > 0) {
    cashSheet.getRange(2, 1, cleanRows.length, HEADERS.CASH.length).setValues(cleanRows);
    cashSheet.getRange(2, 6, cleanRows.length, 2).setNumberFormat('#,##0.00 "€"');
  }

  return {
    rebuilt: true,
    count: cleanRows.length,
    saldo: runningBalance,
    kassenbuch: getCashData_(ss),
  };
}

/**
 * Direkt im Apps Script Editor ausführbare Setup-/Bereinigungsfunktion für das Kassenbuch.
 */
function setupCashbookSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  initSheetsIfMissing_(ss);
  var settings = getSettingsMap_(ss);
  return rebuildCashbookSheet_(ss, settings);
}

/**
 * Kaffeemodus einstellen: Sponsor / Pauschale / Einzel + KaffeePreis
 */
function handleSetCoffeeMode_(ss, payload) {
  var modeInput = String(payload.modus || payload.coffeeMode || 'Sponsor').trim();
  var coffeeMode = 'Sponsor';
  var lower = modeInput.toLowerCase();
  if (lower === 'pauschale' || lower === 'flat_rate') coffeeMode = 'Pauschale';
  else if (lower === 'einzel' || lower === 'per_cup') coffeeMode = 'Einzel';

  var preis = payload.preis !== undefined ? roundCents_(payload.preis) : (payload.kaffeePreis !== undefined ? roundCents_(payload.kaffeePreis) : 0.50);
  var pauschale = payload.pauschale !== undefined ? roundCents_(payload.pauschale) : (payload.kaffeePauschale !== undefined ? roundCents_(payload.kaffeePauschale) : 4.00);

  updateSettingRow_(ss, 'KaffeeModus', coffeeMode, 'Kaffeemodus (Sponsor / Pauschale / Einzel)');
  updateSettingRow_(ss, 'KaffeePreis', preis, 'Preis pro Tasse bei Einzelabrechnung');
  updateSettingRow_(ss, 'KaffeePauschale', pauschale, 'Monatliche/Quartals-Pauschale');

  return {
    kaffeeModus: coffeeMode,
    kaffeePreis: preis,
    kaffeePauschale: pauschale,
  };
}

/**
 * Quartalsabrechnung:
 * - Markiert fällige Salden in Buchungen als 'Bezahlt'
 * - Setzt OffenEuro in Mitglieder auf 0.00 zurück
 * - Schaltet das Quartal in den Einstellungen fort
 */
function handleSettleQuarter_(ss, payload, settings) {
  var currentQuarter = String(payload.quartal || settings.AktuellesQuartal || getQuarterLabel_(new Date())).trim();
  var nextQuarter = String(payload.nextQuartal || getNextQuarterLabel_(currentQuarter)).trim();

  // 1. Offene Buchungen des Quartals als 'Bezahlt' markieren
  var bookingsSheet = getSheetByAliases_(ss, [SHEET_NAMES.BOOKINGS, 'Buchungen']);
  var bookingsData = bookingsSheet ? bookingsSheet.getDataRange().getValues() : [];
  var settledBookingsCount = 0;
  if (bookingsData.length > 1) {
    var bCols = getColumnIndexMap_(bookingsData[0] || HEADERS.BOOKINGS);
    var bQuarterCol = resolveCol_(bCols, ['quartal', 'quarter'], 8);
    var bStatusCol = resolveCol_(bCols, ['bezahltstatus', 'status'], 9);

    for (var b = 1; b < bookingsData.length; b++) {
      var bQuarter = String(bookingsData[b][bQuarterCol]).trim();
      var bStatus = String(bookingsData[b][bStatusCol]).trim();
      if (bQuarter === currentQuarter && bStatus === 'Offen') {
        bookingsSheet.getRange(b + 1, bStatusCol + 1).setValue('Bezahlt');
        settledBookingsCount++;
      }
    }
  }

  // 2. OffenEuro in Mitglieder auf 0 zurücksetzen (und BezahltStatus falls Spalte vorhanden)
  var membersSheet = ss.getSheetByName(SHEET_NAMES.MEMBERS);
  var membersData = membersSheet.getDataRange().getValues();
  var mCols = getColumnIndexMap_(membersData[0]);
  var mOffenCol = resolveCol_(mCols, ['offeneuro'], 3);
  var mBezahltCol = resolveCol_(mCols, ['bezahltstatus'], -1);
  var totalSettledAmount = 0;

  for (var m = 1; m < membersData.length; m++) {
    var openVal = Number(membersData[m][mOffenCol]) || 0;
    totalSettledAmount += openVal;
    membersSheet.getRange(m + 1, mOffenCol + 1).setValue(0.00);
    if (mBezahltCol >= 0) {
      membersSheet.getRange(m + 1, mBezahltCol + 1).setValue('Bezahlt');
    }
  }

  // 3. Einstellungen aktualisieren: Neues Quartal
  updateSettingRow_(ss, 'AktuellesQuartal', nextQuarter, 'Aktives Abrechnungsquartal');
  updateSettingRow_(ss, 'LetzteAbrechnung', new Date().toISOString(), 'Zeitpunkt der letzten Quartalsabrechnung');

  return {
    abgerechnetesQuartal: currentQuarter,
    naechstesQuartal: nextQuarter,
    anzahlBuchungenAbgerechnet: settledBookingsCount,
    abgerechneteGesamtsummeEuro: roundCents_(totalSettledAmount),
  };
}

// ============================================================================
// Sheet Hilfs- und Initialisierungsfunktionen
// ============================================================================

function initSheetsIfMissing_(ss) {
  getOrCreateSheetWithHeaders_(ss, SHEET_NAMES.MEMBERS, HEADERS.MEMBERS);
  if (!getSheetByAliases_(ss, [SHEET_NAMES.DRINKS, 'Getränke'])) {
    getOrCreateSheetWithHeaders_(ss, SHEET_NAMES.DRINKS, HEADERS.DRINKS);
  }
  getOrCreateSheetWithHeaders_(ss, SHEET_NAMES.BOOKINGS, HEADERS.BOOKINGS);
  getOrCreateSheetWithHeaders_(ss, SHEET_NAMES.CASH, HEADERS.CASH);
  getOrCreateSheetWithHeaders_(ss, SHEET_NAMES.SETTINGS, HEADERS.SETTINGS);

  seedInitialDataIfEmpty_(ss);
}

function getSheetByAliases_(ss, names) {
  for (var i = 0; i < names.length; i++) {
    var s = ss.getSheetByName(names[i]);
    if (s) return s;
  }
  return null;
}

function normalizeHeaderKey_(header) {
  return String(header || '')
    .trim()
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]/g, '');
}

function getColumnIndexMap_(headersRow) {
  var map = {};
  if (!headersRow) return map;
  for (var i = 0; i < headersRow.length; i++) {
    var key = normalizeHeaderKey_(headersRow[i]);
    if (key) map[key] = i;
  }
  return map;
}

function resolveCol_(colMap, aliases, fallbackIdx) {
  for (var i = 0; i < aliases.length; i++) {
    var key = normalizeHeaderKey_(aliases[i]);
    if (colMap[key] !== undefined) return colMap[key];
  }
  return fallbackIdx;
}

function getOrCreateSheetWithHeaders_(ss, name, headers) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() < 1) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function seedInitialDataIfEmpty_(ss) {
  var nowIso = new Date().toISOString();

  // Mitglieder initialisieren
  var memSheet = ss.getSheetByName(SHEET_NAMES.MEMBERS);
  if (memSheet.getLastRow() <= 1) {
    var initialMembers = CONFIG.CORE_MEMBERS;
    var memRows = initialMembers.map(function(name) {
      var id = 'm_' + name.toLowerCase().replace(/[^a-z0-9]/g, '');
      return [id, name, 'Aktiv', 0.00, false, nowIso, true];
    });
    memSheet.getRange(2, 1, memRows.length, HEADERS.MEMBERS.length).setValues(memRows);
  }

  // Getränke initialisieren
  var drinkSheet = getSheetByAliases_(ss, [SHEET_NAMES.DRINKS, 'Getränke']);
  if (drinkSheet && drinkSheet.getLastRow() <= 1) {
    var initialDrinks = [
      ['d_cola', 'Cola', 0.55, 1.00, 24, 6, true],
      ['d_spezi', 'Spezi', 0.55, 1.00, 24, 6, true],
      ['d_energy', 'Energy', 0.70, 1.20, 24, 6, true],
    ];
    drinkSheet.getRange(2, 1, initialDrinks.length, HEADERS.DRINKS.length).setValues(initialDrinks);
  }

  // Kassenbuch initialisieren (Startsaldo 729.07 bleibt dauerhaft verankert)
  var cashSheet = ss.getSheetByName(SHEET_NAMES.CASH);
  if (cashSheet.getLastRow() <= 1) {
    var initCashRow = [
      'c_init',
      nowIso,
      'Einnahme',
      'Startsaldo',
      'Übertrag / Startsaldo Kaffeekasse Schicht 4',
      CONFIG.START_BALANCE,
      CONFIG.START_BALANCE,
      'System',
    ];
    cashSheet.appendRow(initCashRow);
  }

  // Einstellungen initialisieren
  var setSheet = ss.getSheetByName(SHEET_NAMES.SETTINGS);
  if (setSheet.getLastRow() <= 1) {
    var initSettings = [
      ['Startsaldo', String(CONFIG.START_BALANCE), 'Anfangsbestand Kasse Schicht 4'],
      ['AdminPIN', CONFIG.DEFAULT_PIN, 'Vierstellige Admin-PIN zur Autorisierung'],
      ['Admins', CONFIG.ADMINS.join(', '), 'Autorisierte Verwalter (Opheys, Heidkamp)'],
      ['AktuellesQuartal', getQuarterLabel_(new Date()), 'Laufendes Abrechnungsquartal'],
      ['KaffeeModus', 'Sponsor', 'Sponsor / Pauschale / Einzel'],
      ['KaffeePreis', '0.50', 'Einzelpreis pro Tasse Kaffee in Euro'],
      ['KaffeePauschale', '4.00', 'Pauschalpreis in Euro'],
      ['QuartalsStart', nowIso, 'Beginn des laufenden Quartals'],
    ];
    setSheet.getRange(2, 1, initSettings.length, HEADERS.SETTINGS.length).setValues(initSettings);
  }
}

function getSettingsMap_(ss) {
  var sheet = ss.getSheetByName(SHEET_NAMES.SETTINGS);
  var rows = readSheetObjects_(sheet);
  var map = {
    Startsaldo: CONFIG.START_BALANCE,
    AdminPIN: CONFIG.DEFAULT_PIN,
    Admins: CONFIG.ADMINS.join(', '),
    AktuellesQuartal: getQuarterLabel_(new Date()),
    KaffeeModus: 'Sponsor',
    KaffeePreis: 0.50,
    KaffeePauschale: 4.00,
  };
  rows.forEach(function(r) {
    if (r.Schluessel !== undefined) {
      map[String(r.Schluessel).trim()] = r.Wert;
    }
  });
  return map;
}

function updateSettingRow_(ss, key, val, desc) {
  var sheet = ss.getSheetByName(SHEET_NAMES.SETTINGS);
  var data = sheet.getDataRange().getValues();
  for (var i = 1; i < data.length; i++) {
    if (String(data[i][0]).trim() === key) {
      sheet.getRange(i + 1, 2).setValue(String(val));
      if (desc) sheet.getRange(i + 1, 3).setValue(desc);
      return;
    }
  }
  sheet.appendRow([key, String(val), desc || '']);
}

function sanitizeSettings_(settings, providedPin) {
  var sanitized = {};
  for (var k in settings) {
    if (Object.prototype.hasOwnProperty.call(settings, k)) {
      if (k === 'AdminPIN' || k.indexOf('AdminPIN_') === 0) {
        // Individuelle und globale Admin-PINs NIEMALS im Klartext über doGet offenlegen
        sanitized.hasAdminPin = true;
        if (k === 'AdminPIN') {
          if (providedPin && String(providedPin).trim() === String(settings.AdminPIN).trim()) {
            sanitized.AdminPIN = settings.AdminPIN;
          } else {
            sanitized.AdminPIN = '***';
          }
        }
      } else {
        sanitized[k] = settings[k];
      }
    }
  }
  return sanitized;
}

function getMembersData_(ss) {
  var sheet = ss.getSheetByName(SHEET_NAMES.MEMBERS);
  return readSheetObjects_(sheet).map(function(m) {
    var name = String(m.Name || m.name || '').trim();
    var rawCore = m.Stammbelegschaft !== undefined ? m.Stammbelegschaft : (m.isCoreMember !== undefined ? m.isCoreMember : m.CoreMember);
    var isCore = false;
    if (rawCore !== undefined && rawCore !== '') {
      var sCore = String(rawCore).trim().toLowerCase();
      isCore = rawCore === true || sCore === 'true' || sCore === 'ja' || sCore === '1';
    } else {
      isCore = CONFIG.CORE_MEMBERS.some(function(coreName) {
        return coreName.toLowerCase() === name.toLowerCase();
      });
    }
    return {
      MitgliedID: String(m.MitgliedID || m.ID || m.id || ''),
      Name: name,
      Status: String(m.Status || 'Aktiv'),
      OffenEuro: roundCents_(parseNumber_(m.OffenEuro, 0)),
      KaffeeAbo: String(m.KaffeeAbo).toLowerCase() === 'true' || m.KaffeeAbo === true,
      BezahltStatus: String(m.BezahltStatus || ''),
      ErstelltAm: m.ErstelltAm || '',
      Stammbelegschaft: isCore,
    };
  });
}

function getDrinksData_(ss) {
  var sheet = getSheetByAliases_(ss, [SHEET_NAMES.DRINKS, 'Getränke']);
  return readSheetObjects_(sheet).map(function(d) {
    return {
      GetraenkeID: String(d.GetraenkeID || d.ID || d.id || ''),
      Sorte: String(d.Sorte || d.Name || ''),
      EK: roundCents_(d.EK || 0),
      VK: roundCents_(d.VK || 0),
      Bestand: parseInt(d.Bestand !== undefined ? d.Bestand : 0, 10),
      MinBestand: parseInt(d.MinBestand !== undefined ? d.MinBestand : 6, 10),
      Aktiv: d.Aktiv !== false && String(d.Aktiv).toLowerCase() !== 'false',
    };
  });
}

function getBookingsData_(ss, quarter, limit) {
  var sheet = ss.getSheetByName(SHEET_NAMES.BOOKINGS);
  var rows = readSheetObjects_(sheet);
  if (quarter) {
    rows = rows.filter(function(b) {
      return String(b.Quartal).trim() === String(quarter).trim();
    });
  }
  if (limit && rows.length > limit) {
    rows = rows.slice(rows.length - limit);
  }
  return rows;
}

function getCashData_(ss) {
  var sheet = getSheetByAliases_(ss, [SHEET_NAMES.CASH, 'Kassenbuch']);
  if (!sheet) return [];
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];

  var values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  var cols = getColumnIndexMap_(values[0]);
  var idCol = resolveCol_(cols, ['eintragsid', 'id'], 0);
  var dateCol = resolveCol_(cols, ['zeitstempel', 'datum', 'date'], 1);
  var typeCol = resolveCol_(cols, ['typ', 'type'], 2);
  var catCol = resolveCol_(cols, ['kategorie', 'category'], 3);
  var descCol = resolveCol_(cols, ['beschreibung', 'notiz', 'note'], 4);
  var amountCol = resolveCol_(cols, ['betrag', 'amount'], 5);
  var balanceCol = resolveCol_(cols, ['saldo', 'kassenstand', 'balance'], 6);
  var byCol = resolveCol_(cols, ['erstelltvon', 'admin', 'createdby'], 7);

  var list = [];
  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    var hasContent = row.some(function(cell) { return cell !== '' && cell !== null && cell !== undefined; });
    if (!hasContent) continue;
    var entryId = String(row[idCol] || '');
    var rawTyp = String(row[typeCol] || '').trim().toLowerCase();
    var normCat = String(row[catCol] || 'Sonstiges').trim() || 'Sonstiges';
    var isInit = isProtectedSystemCashRow_(entryId, normCat, row[descCol]);
    var normTyp = (isInit || rawTyp === 'einnahme' || rawTyp === 'deposit') ? 'Einnahme' : 'Ausgabe';
    var normNote = normalizeCashNote_(row[descCol], normCat);
    list.push({
      EintragsID: entryId,
      Zeitstempel: row[dateCol] || '',
      Typ: normTyp,
      Kategorie: normCat,
      Beschreibung: normNote,
      Betrag: roundCents_(Math.abs(parseNumber_(row[amountCol], 0))),
      Saldo: roundCents_(parseNumber_(row[balanceCol], 0)),
      ErstelltVon: String(row[byCol] || ''),
    });
  }
  return list;
}

function readSheetObjects_(sheet) {
  if (!sheet) return [];
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];

  var values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  var headers = values[0];
  var list = [];

  for (var i = 1; i < values.length; i++) {
    var obj = {};
    var hasContent = false;
    for (var j = 0; j < headers.length; j++) {
      var header = String(headers[j]).trim();
      var cellVal = values[i][j];
      if (cellVal !== '' && cellVal !== null && cellVal !== undefined) {
        hasContent = true;
      }
      obj[header] = cellVal;
    }
    if (hasContent) list.push(obj);
  }
  return list;
}

// ============================================================================
// Hilfsfunktionen (Formatting, ID, Response)
// ============================================================================

function parseNumber_(val, fallback) {
  if (typeof val === 'number') return isNaN(val) ? fallback : val;
  if (val === null || val === undefined || val === '') return fallback;
  var cleaned = String(val).trim().replace(/\s+/g, '').replace(/€/g, '').replace(',', '.');
  var num = Number(cleaned);
  return isNaN(num) ? fallback : num;
}

function formatEuro_(val) {
  return roundCents_(val).toFixed(2).replace('.', ',') + ' €';
}

function roundCents_(val) {
  return Math.round((Number(val || 0) + Number.EPSILON) * 100) / 100;
}

function getQuarterLabel_(date) {
  var d = date || new Date();
  var q = Math.floor(d.getMonth() / 3) + 1;
  return 'Q' + q + '/' + d.getFullYear();
}

function getNextQuarterLabel_(currentLabel) {
  var match = /^Q([1-4])\/(\d{4})$/.exec(String(currentLabel || '').trim());
  if (!match) return getQuarterLabel_(new Date());
  var q = Number(match[1]) + 1;
  var y = Number(match[2]);
  if (q > 4) {
    q = 1;
    y += 1;
  }
  return 'Q' + q + '/' + y;
}

function generateId_(prefix) {
  return prefix + '_' + new Date().getTime().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

function mapCoffeeModeToPwa_(germanMode) {
  var m = String(germanMode || '').toLowerCase();
  if (m === 'pauschale') return 'flat_rate';
  if (m === 'einzel') return 'per_cup';
  return 'sponsored';
}

function jsonResponse_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(
    ContentService.MimeType.JSON
  );
}
