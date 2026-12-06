const euroFormatter = new Intl.NumberFormat('de-DE', {
  style: 'currency',
  currency: 'EUR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const dateFormatter = new Intl.DateTimeFormat('de-DE', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

const dateTimeFormatter = new Intl.DateTimeFormat('de-DE', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

export function roundCents(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export function formatEuro(value) {
  const num = Number(value);
  return euroFormatter.format(Number.isFinite(num) ? num : 0);
}

export function formatDate(isoOrDate) {
  if (!isoOrDate) return '–';
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return String(isoOrDate);
  return dateFormatter.format(d);
}

export function formatDateTime(isoOrDate) {
  if (!isoOrDate) return '–';
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return String(isoOrDate);
  return dateTimeFormatter.format(d);
}

export function todayIsoDate(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getQuarterLabel(date = new Date()) {
  const q = Math.floor(date.getMonth() / 3) + 1;
  return `Q${q}/${date.getFullYear()}`;
}

export function getNextQuarterLabel(currentLabel) {
  const match = /^Q([1-4])\/(\d{4})$/.exec(String(currentLabel || '').trim());
  if (!match) {
    return getQuarterLabel(new Date());
  }
  let q = Number(match[1]) + 1;
  let y = Number(match[2]);
  if (q > 4) {
    q = 1;
    y += 1;
  }
  return `Q${q}/${y}`;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function csvEscape(value) {
  const str = String(value ?? '');
  if (/[;"\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}
