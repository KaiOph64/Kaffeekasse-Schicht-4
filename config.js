/**
 * Globale Konfiguration für die PWA "Kaffeekasse Schicht 4"
 */

export const CONFIG = {
  WEB_APP_URL: "https://script.google.com/macros/s/AKfycbwpybdqHEYmBf_A7ufqCGlCJGd-0-9dUzJZoXIGwJs_lCaO-ZmN1NdSnX1_cHWDqKQwHw/exec",
  APP_NAME: "Kaffeekasse Schicht 4",
  ADMINS: ["Opheys", "Heidkamp"],
  START_BALANCE: 729.07,
};

export default CONFIG;

// Ermöglicht den direkten Zugriff im Browser über window.CONFIG
if (typeof window !== "undefined") {
  window.CONFIG = CONFIG;
}
