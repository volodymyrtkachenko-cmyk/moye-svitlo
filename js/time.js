export const SLOTS = 48;
export const KYIV_TZ = 'Europe/Kyiv';
export const WEEKDAY_NAMES = ['Понеділок', 'Вівторок', 'Середа', 'Четвер', 'П’ятниця', 'Субота', 'Неділя'];
export const WEEKDAY_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'];

const fmtKyiv = new Intl.DateTimeFormat('en-CA', {
  timeZone: KYIV_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Поточний час у Києві. Підтримує `?now=HH:MM` для тестування станів доби.
 */
export function kyivNow() {
  const parts = {};
  for (const p of fmtKyiv.formatToParts(new Date())) {
    parts[p.type] = p.value;
  }
  const dateKey = `${parts.year}-${parts.month}-${parts.day}`;
  let mins = Number(parts.hour) * 60 + Number(parts.minute);
  const dbg = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('now') : null;
  if (dbg && /^\d{1,2}:\d{2}$/.test(dbg)) {
    const [h, m] = dbg.split(':').map(Number);
    if (h >= 0 && h < 24 && m >= 0 && m < 60) mins = h * 60 + m;
  }
  const weekday = weekdayOf(dateKey);
  const label = `${pad2(Math.floor(mins / 60))}:${pad2(mins % 60)}`;
  return { dateKey, mins, weekday, label };
}

export function addDays(dateKey, delta) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

/** 0 = Понеділок ... 6 = Неділя (відповідає формату YASNO probable-outages). */
export function weekdayOf(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const jsDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
  return (jsDay + 6) % 7;
}

export function slotToTime(slotIdx) {
  const norm = ((slotIdx % SLOTS) + SLOTS) % SLOTS;
  if (slotIdx > 0 && norm === 0) return '24:00';
  return `${pad2(Math.floor(norm / 2))}:${norm % 2 ? '30' : '00'}`;
}

export function slotRangeText(startSlot, endSlot) {
  const s = `${pad2(Math.floor((startSlot % SLOTS) / 2))}:${startSlot % 2 ? '30' : '00'}`;
  const endNorm = endSlot % SLOTS;
  const e = endSlot > startSlot && endNorm === 0 ? '24:00' : `${pad2(Math.floor(endNorm / 2))}:${endNorm % 2 ? '30' : '00'}`;
  return `${s}–${e}`;
}

export function formatDuration(mins) {
  if (mins < 1) return 'менше хвилини';
  const h = Math.floor(mins / 60);
  const m = Math.round(mins % 60);
  if (h && m) return `${h} год ${m} хв`;
  if (h) return `${h} год`;
  return `${m} хв`;
}

export function formatHours(slotsCount) {
  const h = slotsCount / 2;
  return `${Number.isInteger(h) ? h : h.toFixed(1).replace('.', ',')} год`;
}

export function formatShortDate(dateKey) {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return dateKey || '';
  const [, m, d] = dateKey.split('-');
  return `${d}.${m}`;
}

export function extractRuns(arr, from = 0) {
  if (!Array.isArray(arr) || from >= arr.length) return [];
  const out = [];
  let start = from;
  for (let i = from + 1; i <= arr.length; i++) {
    if (i === arr.length || arr[i] !== arr[start]) {
      out.push({ a: start, b: i, v: arr[start] });
      start = i;
    }
  }
  return out;
}

export function parseDtekTimestamp(str) {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2})$/.exec(String(str || '').trim());
  if (!m) return null;
  return Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4], +m[5]);
}

export function sortQueueList(list) {
  return [...new Set(list)].sort((a, b) => {
    const [a1, a2 = '0'] = String(a).split('.');
    const [b1, b2 = '0'] = String(b).split('.');
    return Number(a1) - Number(b1) || Number(a2) - Number(b2);
  });
}
