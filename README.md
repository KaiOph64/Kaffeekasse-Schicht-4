# Team-Kaffeekasse & Getränke (PWA)

Moderne, responsive Progressive Web App (PWA) für unsere interne Team-Kaffeekasse und pfandfreie Getränkedosen (Luxemburg/Dänemark) – optimiert für Android, iPhone (iOS), Desktop und das Kiosk-Tablet am Kühlschrank.

## Funktionen im Überblick

- **Öffentliche Schnellbuchung (ohne Login):**
  - Große Touch-Kacheln für alle aktiven Mitglieder (Startliste: *Akalan, Berisha, Demir, Hank, Heidkamp, Jedamski, Lensen, Lorenz, Opheys*) inkl. offenem Quartalsbetrag.
  - Nach Klick auf ein Mitglied: Auswahl verfügbarer Getränkedosen mit Verkaufspreis (VK) und aktuellem Restbestand.
  - Sofortbuchung mit **8-Sekunden-Bestätigungsbanner & „Rückgängig“-Button** zur Korrektur von Fehlklicks.
  - Transparente Anzeige des **aktuellen Gesamtkassenstands** und der **Restbestände**.
- **Admin-Bereich (ausschließlich Opheys & Heidkamp, PIN-geschützt):**
  - Standard-PIN bei Ersteinrichtung: `2026` (im Admin-Bereich unter *Kaffeegeld & Google Sync* änderbar).
  - **Mitglieder & Schichtwechsel:** Kollegen anlegen, Namen bearbeiten, Status zwischen *Aktiv* und *Pausiert / Schichtwechsel* umschalten (historische Buchungen bleiben erhalten), sowie Schalter *Kaffee-Abo (Ja/Nein)*.
  - **Getränke & Bestand:** Sorten mit EK, VK, Bestand und Mindestbestand-Warnschwelle (Standard: `6` Dosen). **„+ Wareneingang einbuchen“** erhöht den Bestand und verbucht den Einkaufspreis automatisch als Ausgabe im Kassenbuch.
  - **Kassenbuch & Finanzen:** Startsaldo `729,07 €`, Formular für allgemeine Ausgaben/Einnahmen (*Küchenutensilien / Backpapier / Töpfe*, *Getränkeeinkauf*, *Sonstiges*), getrennte Anzeige von **realem Gesamtsaldo der Kasse** und **erwirtschaftetem Getränke-Gewinn (VK − EK)**.
  - **Optionales Kaffeegeld-Modul:** Umschaltbar zwischen *Vom Chef gesponsert (0,00 €)* (Standard), *Feste Pauschale pro Abrechnungszeitraum* (nur für *Kaffee-Abo = Ja*) und *Einzelbuchung pro Tasse* (mit Kaffee-Button auf der Startseite).
  - **Quartalsabrechnung & Archiv:** Übersichtstabelle pro Mitglied, *„Als bezahlt markieren“* (inkl. automatischer Kassenbuch-Einnahme), *„Neues Quartal starten“* (Kassen- und Dosenbestand laufen weiter) sowie Excel-kompatibler **CSV-Export**.

---

## Zentrale Google-Synchronisation einrichten (Google Sheets + Apps Script)

1. Erstelle ein neues **Google Sheet** in Google Drive.
2. Öffne im Menü **Erweiterungen → Apps Script**.
3. Kopiere den gesamten Inhalt von [`google-apps-script/Code.gs`](google-apps-script/Code.gs) in den Editor (`Code.gs`) und speichere.
4. Klicke rechts oben auf **Bereitstellen → Neue Bereitstellung → Typ: Web-App**:
   - **Ausführen als:** *Ich*
   - **Zugriff:** *Jeder* (oder innerhalb eurer Google-Domain)
5. Kopiere die erzeugte Web-App-URL (`https://script.google.com/macros/s/.../exec`).
6. Öffne die PWA → **Admin (Opheys/Heidkamp)** → Tab **Kaffeegeld & Google Sync** → URL einfügen und auf **„URL speichern & synchronisieren“** (bzw. **„Lokale Daten zu Google hochladen“**) klicken.
7. Optional: Über **„Team-Link kopieren“** erhältst du einen Link mit `?syncUrl=...`. Wenn Kollegen diesen Link einmal öffnen, wird die Sync-URL auf deren Handy oder dem Kiosk-Tablet automatisch gespeichert.

---

## Hosting & „Zum Startbildschirm hinzufügen“

Da die App komplett aus statischen Web-Dateien besteht (kein Build-Schritt nötig), kann sie kostenlos auf **GitHub Pages**, **Netlify**, **Vercel** oder jedem eigenen Webserver gehostet werden (HTTPS erforderlich für Service Worker & PWA-Installation).

- **Android (Chrome):** Menü `⋮` → *App installieren* / *Zum Startbildschirm hinzufügen*
- **iPhone / iPad (Safari):** *Teilen*-Symbol → *Zum Home-Bildschirm*

### Lokal starten & testen

```bash
# Entwicklungsserver starten (z. B. mit Python)
python3 -m http.server 8080

# Automatisierte Domain-Tests ausführen
node --test tests/domain.test.js
```
