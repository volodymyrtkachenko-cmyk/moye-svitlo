// Моє світло: актуальні графіки та статус світла для м. Дніпро та Дніпропетровської області (ДТЕК ДнЕМ та ЦЕК).
const KEY = 'moye-svitlo-v7';
const PLACES_KEY = 'moye-svitlo-places-v1';
const SCHED_KEY = 'moye-svitlo-schedule';
const OWN_KEY = 'moye-svitlo-own';
const MANUAL_OWN_KEY = 'moye-svitlo-manual-own-v1';
const HIST_KEY = 'moye-svitlo-history';
const NOTIFY_KEY = 'moye-svitlo-notify';
const NOTIFY_SENT_KEY = 'moye-svitlo-notify-sent';
const GH = 'volodymyrtkachenko-cmyk/moye-svitlo';
const DTEK_URL = 'https://www.dtek-dnem.com.ua/ua/shutdowns';
const OWN_FRESH_MIN = 120;
const MANUAL_OWN_FRESH_MIN = 360;
const SLOTS = 48;
const REMOTE_API = 'https://moye-svitlo.vercel.app';

const OPERATORS = {
  301: { id: 301, short: 'ДТЕК ДнЕМ', name: 'АТ «ДТЕК Дніпровські електромережі»' },
  303: { id: 303, short: 'ЦЕК', name: 'ПрАТ «ПЕЕМ «ЦЕК»' },
};
const DEFAULT_QUEUES = {
  301: Array.from({ length: 18 }, (_, i) => `${i + 1}.1`),
  303: ['1.1', '1.2', '2.1', '2.2', '3.1', '3.2', '4.1', '4.2', '5.1', '5.2', '6.1', '6.2'],
};
const QUICK_CITIES = [
  { id: 6, value: 'м. Дніпро', dso301Ids: [6], dso303Ids: [6] },
  { id: 19, value: 'м. Підгороднє', dso301Ids: [19, 1033, 18], dso303Ids: [] },
  { id: 11, value: 'м. Кривий Ріг', dso301Ids: [11], dso303Ids: [] },
  { id: 9, value: 'м. Кам’янське', dso301Ids: [9], dso303Ids: [] },
  { id: 13, value: 'м. Нікополь', dso301Ids: [13], dso303Ids: [] },
  { id: 15, value: 'м. Павлоград', dso301Ids: [15], dso303Ids: [7] },
  { id: 382, value: 'смт Слобожанське', dso301Ids: [382], dso303Ids: [] },
];
const LOOKALIKES = {
  a: 'а', c: 'с', e: 'е', i: 'і', o: 'о', p: 'р', x: 'х', k: 'к', m: 'м', h: 'н', t: 'т', b: 'в', y: 'у',
  A: 'А', C: 'С', E: 'Е', I: 'І', O: 'О', P: 'Р', X: 'Х', K: 'К', M: 'М', H: 'Н', T: 'Т', B: 'В', Y: 'У',
};

const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const qs = new URLSearchParams(location.search);
const API = (qs.get('api') || (location.hostname.endsWith('github.io') ? REMOTE_API : '')).replace(/\/+$/, '');

// ---------- стан ----------
function loadJSON(storageKey, fallback = null) {
  try { return JSON.parse(localStorage.getItem(storageKey) || 'null') ?? fallback; } catch { return fallback; }
}
function saveJSON(storageKey, val) {
  try { localStorage.setItem(storageKey, JSON.stringify(val)); } catch { /* повний сховок */ }
}

const makePlaceId = (a) => {
  if (!a) return '';
  return a.id || `${a.dsoId || 301}:${a.city?.id || 0}:${a.street?.id || 0}:${a.house?.id || a.house?.value || a.queue}`;
};

let places = loadJSON(PLACES_KEY, []);
if (!Array.isArray(places)) places = [];
let addr = loadJSON(KEY, null);
if (addr && !addr.queue) addr = null;
if (addr && !places.length) {
  addr.id = makePlaceId(addr);
  places = [addr];
  saveJSON(PLACES_KEY, places);
} else if (!addr && places.length) {
  addr = places[0];
  saveJSON(KEY, addr);
} else if (addr) {
  addr.id = makePlaceId(addr);
  if (!places.some((p) => makePlaceId(p) === addr.id)) {
    places.unshift(addr);
    saveJSON(PLACES_KEY, places);
  }
}

let sched = loadJSON(SCHED_KEY, null);
let hist = loadJSON(HIST_KEY, null);
let own = loadJSON(OWN_KEY, null);
let manualOwn = loadJSON(MANUAL_OWN_KEY, {});
if (!manualOwn || typeof manualOwn !== 'object') manualOwn = {};
let checkedAt = Number(localStorage.getItem('moye-svitlo-checked')) || 0;
let notifyOn = localStorage.getItem(NOTIFY_KEY) === '1' && ('Notification' in window) && Notification.permission === 'granted';
let net = 'idle';   // idle | ok | error
let day = 0;        // 0 = сьогодні, 1 = завтра
let activeSlot = null;
let model = null;
let localCities = null;
let localDnipro = null;
let editingId = null;
let manualDso = 301;
let queuesDso = 301;
let toastTimer = null;
let extReady = document.documentElement.dataset.msExt === '1';
let dtekModalActive = true;

function setActivePlace(place) {
  addr = place ? { ...place, id: makePlaceId(place) } : null;
  if (addr) saveJSON(KEY, addr);
  else localStorage.removeItem(KEY);
  activeSlot = null;
}

function upsertPlace(place) {
  const id = makePlaceId(place);
  const clean = { ...place, id };
  const idx = places.findIndex((p) => makePlaceId(p) === id);
  if (idx >= 0) places[idx] = clean;
  else places.push(clean);
  saveJSON(PLACES_KEY, places);
  setActivePlace(clean);
}

function removePlace(id) {
  places = places.filter((p) => makePlaceId(p) !== id);
  saveJSON(PLACES_KEY, places);
  if (manualOwn[id]) { delete manualOwn[id]; saveJSON(MANUAL_OWN_KEY, manualOwn); }
  if (addr && makePlaceId(addr) === id) setActivePlace(places[0] || null);
}

function placeShortLabel(p) {
  if (p.label) return p.label;
  if (p.street?.value && p.house?.value && p.street.value !== `Черга ${p.queue}`) {
    return `${p.street.value}, ${p.house.value}`;
  }
  const city = p.city?.value || '';
  return city ? `${city.replace(/^(м|с|смт)\.?\s+/i, '')} · ${p.queue}` : `Черга ${p.queue}`;
}

function showToast(text) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

// ---------- час (завжди за Києвом) ----------
const kyivFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
function kyivNow() {
  const o = {};
  for (const p of kyivFmt.formatToParts(new Date())) o[p.type] = p.value;
  let mins = +o.hour * 60 + +o.minute;
  const dbg = qs.get('now');
  if (dbg && /^\d{1,2}:\d{2}$/.test(dbg)) { const [h, m] = dbg.split(':'); mins = +h * 60 + +m; }
  return { key: `${o.year}-${o.month}-${o.day}`, mins };
}
const addDays = (key, n) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const ddmm = (key) => `${key.slice(8, 10)}.${key.slice(5, 7)}`;
const hhmm = (slot) => `${pad(Math.floor(slot / 2) % 24)}:${slot % 2 ? '30' : '00'}`;
const clock = (abs) => `${pad(Math.floor(abs / 60) % 24)}:${pad(((Math.round(abs) % 60) + 60) % 60)}`;
const fmtHours = (h) => `${String(Number(h.toFixed(1))).replace('.', ',')} год`;
const dur = (min) => {
  const total = Math.max(0, Math.round(min));
  const h = Math.floor(total / 60), m = total % 60;
  if (!h && !m) return 'менше хвилини';
  return (h ? `${h} год` : '') + (h && m ? ' ' : '') + (m ? `${m} хв` : '');
};
const WD = ['неділя', 'понеділок', 'вівторок', 'середа', 'четвер', 'пʼятниця', 'субота'];
const wdName = (key) => WD[new Date(key + 'T12:00:00Z').getUTCDay()];
const yasnoWeekday = (key) => (new Date(key + 'T12:00:00Z').getUTCDay() + 6) % 7;

function dtekMs(t) {
  const m = /^(\d{1,2}):(\d{2}) (\d{2})\.(\d{2})\.(\d{4})$/.exec(t || '');
  return m ? Date.UTC(+m[5], +m[4] - 1, +m[3], +m[1], +m[2]) : null;
}
const nowMs = (now) => { const [y, mo, d] = now.key.split('-').map(Number); return Date.UTC(y, mo - 1, d, 0, now.mins); };
const short = (t) => (t || '').replace(/\.\d{4}$/, '');
const lastCheck = () => Math.max(Date.parse(own?.fetched) || 0, checkedAt);

function getManualOwn(place = addr) {
  if (!place) return null;
  const entry = manualOwn[makePlaceId(place)];
  if (!entry || typeof entry.active !== 'boolean' || !entry.fetched) return null;
  const fetchedMs = Date.parse(entry.fetched) || 0;
  if (!fetchedMs) return null;
  // Якщо вказано час відновлення, запис актуальний ще 2 год після нього (макс. 18 год)
  const ageMin = (Date.now() - fetchedMs) / 60000;
  if (entry.active && entry.end) {
    const m = /^(\d{1,2}):(\d{2}) (\d{2})\.(\d{2})\.(\d{4})$/.exec(entry.end);
    if (m) {
      const endMsKyiv = Date.UTC(+m[5], +m[4] - 1, +m[3], +m[1], +m[2]);
      const now = kyivNow();
      const diffEnd = (endMsKyiv - nowMs(now)) / 60000;
      if (diffEnd < -120 || ageMin > 1080) return null;
      return entry;
    }
  }
  if (ageMin > MANUAL_OWN_FRESH_MIN) return null;
  return entry;
}

function ownInfo(place = addr) {
  if (!place) return null;
  const man = getManualOwn(place);
  if (man) return man;
  if (!own || own.blocked || own.queue !== place.queue || !own.fetched) return null;
  if (!lastCheck() || Date.now() - lastCheck() > OWN_FRESH_MIN * 60000) return null;
  return own;
}

function parseDtekText(raw, now = kyivNow()) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text) return null;

  const isOn = /(?:світло\s*є|електроенергі[яюї]\s*є|відключень\s+немає|зафіксовано\s+відключень\s+немає|немає\s+відключень)/i.test(text);
  const fullDates = [...text.matchAll(/(\d{1,2}:\d{2})\s+(\d{2}\.\d{2}\.\d{4})/g)].map((m) => `${pad(+m[1].split(':')[0])}:${m[1].split(':')[1]} ${m[2]}`);

  const fmtWithDate = (hh, mm, rollIfPast) => {
    const mins = +hh * 60 + +mm;
    const dKey = rollIfPast && mins < now.mins - 60 ? addDays(now.key, 1) : now.key;
    return `${pad(+hh)}:${pad(+mm)} ${ddmm(dKey)}.${dKey.slice(0, 4)}`;
  };

  let start = '';
  let end = '';
  const startMatch = /(?:^|[\s,.;:(])(?:початк[а-яіїєґ']*|вимкнули|відключили|з)(?=[\s:–—-])[^0-9]{0,18}(\d{1,2}:\d{2})(?:\s+(\d{2}\.\d{2}\.\d{4}))?/i.exec(text);
  const endMatch = /(?:^|[\s,.;:(])(?:відновлен[а-яіїєґ']*|включен[а-яіїєґ']*|очіку[а-яіїєґ']*|увімкн[а-яіїєґ']*|дадуть|до)(?=[\s:–—-])[^0-9]{0,22}(\d{1,2}:\d{2})(?:\s+(\d{2}\.\d{2}\.\d{4}))?/i.exec(text);

  if (startMatch) {
    start = startMatch[2]
      ? `${pad(+startMatch[1].split(':')[0])}:${startMatch[1].split(':')[1]} ${startMatch[2]}`
      : fmtWithDate(+startMatch[1].split(':')[0], +startMatch[1].split(':')[1], false);
  }
  if (endMatch) {
    end = endMatch[2]
      ? `${pad(+endMatch[1].split(':')[0])}:${endMatch[1].split(':')[1]} ${endMatch[2]}`
      : fmtWithDate(+endMatch[1].split(':')[0], +endMatch[1].split(':')[1], true);
  }
  if (!start && !end && fullDates.length >= 2) {
    [start, end] = fullDates;
  } else if (!end && fullDates.length === 1) {
    end = fullDates[0];
  } else if (!end) {
    const bare = /(\d{1,2}):(\d{2})/.exec(text);
    if (bare && !isOn) end = fmtWithDate(+bare[1], +bare[2], true);
  }

  let reason = '';
  if (/екстрені|екстрен/i.test(text)) reason = 'Екстрене відключення';
  else if (/аварійн/i.test(text)) reason = 'Аварійне відключення';
  else if (/стабілізаційн|графіку?\s+погодинних|гпв/i.test(text)) reason = 'Стабілізаційне відключення';
  else if (/планов|ремонт/i.test(text)) reason = 'Планові ремонтні роботи';

  const queueMatch = /(?:черг[аиу]?|підчерг[аиу]?|gpv)\s*[:№]?\s*(\d{1,2}\.\d)/i.exec(text);
  const active = isOn && !end ? false : true;
  if (!end && !start && !reason && !isOn) return null;
  return {
    active,
    reason: active ? (reason || 'Відключення (з ДТЕК)') : '',
    start: active ? start : '',
    end: active ? end : '',
    queue: queueMatch ? queueMatch[1] : (addr?.queue || ''),
  };
}

// ---------- графік і статуси ----------
function getOp(dsoId = addr?.dsoId || 301) {
  return sched?.operators?.[String(dsoId)] || null;
}
function dayStatus(key, dsoId = addr?.dsoId || 301) {
  const op = getOp(dsoId);
  return op?.statuses?.[key] || (Number(dsoId) === 301 ? sched?.statuses?.[key] : '') || '';
}
function dayMeta(key, dsoId = addr?.dsoId || 301) {
  const op = getOp(dsoId);
  return op?.dayMeta?.[key] || (Number(dsoId) === 301 ? sched?.dayMeta?.[key] : '') || '';
}
function dayData(key, dsoId = addr?.dsoId, queue = addr?.queue) {
  if (!sched || !queue || !dsoId) return null;
  const op = getOp(dsoId);
  const days = op?.days || (Number(dsoId) === 301 ? sched.days : null);
  const d = days?.[key]?.[queue];
  return Array.isArray(d) && d.length === SLOTS ? d : null;
}
function opQueues(dsoId) {
  const op = getOp(dsoId);
  if (op?.queues?.length) return op.queues;
  return DEFAULT_QUEUES[dsoId] || DEFAULT_QUEUES[301];
}
const updatedText = (dsoId = addr?.dsoId || 301) => {
  const op = getOp(dsoId);
  return op?.updated || sched?.dtek_updated || '';
};

function runs(arr, val) {
  const out = []; let s = -1;
  for (let i = 0; i <= arr.length; i++) {
    if (i < arr.length && arr[i] === val) { if (s < 0) s = i; }
    else if (s >= 0) { out.push([s, i]); s = -1; }
  }
  return out;
}

// ---------- прогноз на завтра ----------
const unpack = (str) => (typeof str === 'string' && str.length === SLOTS ? [...str].map(Number) : null);
const FC_METHODS = {
  week: (get) => get(7),
  vote: (get) => {
    const a = [7, 14, 21].map(get);
    return a.some((x) => !x) ? null : a[0].map((_, i) => (a[0][i] + a[1][i] + a[2][i] >= 2 ? 1 : 0));
  },
};
function fcRun(method, key, queue) {
  return FC_METHODS[method]((k) => unpack(hist?.days?.[addDays(key, -k)]?.[queue]));
}
// Частка вгаданих годин окремо «без світла» і «зі світлом», усереднена: 50% = монетка.
// Проста точність тут обманює: у спокійні дні «світло є завжди» набирає 80%, нічого не вгадавши.
const FC_DAYS = 4;       // за скільки останніх днів перевіряємо метод (по всіх чергах)
const FC_MIN = 0.7;      // нижче цього погодинний прогноз не показуємо
function fcScore(method, key) {
  const c = [[0, 0], [0, 0]];
  for (let k = 1; k <= FC_DAYS; k++) {
    const d = addDays(key, -k);
    for (const q of Object.keys(hist?.days?.[d] || {})) {
      const a = unpack(hist.days[d][q]), p = a && fcRun(method, d, q);
      if (!p) continue;
      for (let i = 0; i < SLOTS; i++) { const t = c[a[i] === 1 ? 1 : 0]; t[1]++; if (a[i] === p[i]) t[0]++; }
    }
  }
  return c[0][1] >= 50 && c[1][1] >= 50 ? (c[0][0] / c[0][1] + c[1][0] / c[1][1]) / 2 : null;
}
let bestCache = null;
function fcBest(key) {
  const sig = `${key}:${hist?.updated || ''}:${Object.keys(hist?.days || {}).length}`;
  if (bestCache?.sig === sig) return bestCache.v;
  let v = null;
  for (const method of Object.keys(FC_METHODS)) {
    const score = fcScore(method, key);
    if (score != null && (!v || score > v.score)) v = { method, score };
  }
  bestCache = { sig, v };
  return v;
}
// Скільки годин на добу черга була без світла за останній тиждень (факт, не прогноз)
function pastRange(key, queue) {
  const h = [];
  for (let k = 1; k <= 7; k++) {
    const a = unpack(hist?.days?.[addDays(key, -k)]?.[queue]);
    if (a) h.push(a.reduce((x, y) => x + y, 0) / 2);
  }
  return h.length >= 3 ? { min: Math.min(...h), max: Math.max(...h), days: h.length } : null;
}
function fcUnsure(key, q) {
  const w = [7, 14, 21].map((k) => unpack(hist?.days?.[addDays(key, -k)]?.[q])).filter(Boolean);
  if (w.length < 2) return null;
  return w[0].map((_, i) => w.some((x) => x[i] !== w[0][i]));
}
let relCache = null;
function fcReliability() {
  if (!hist?.days) return null;
  const sig = Object.keys(hist.days).length;
  if (relCache?.sig === sig) return relCache.v;
  const t = { agree: [0, 0], split: [0, 0] };
  for (const key of Object.keys(hist.days)) {
    for (const q of Object.keys(hist.days[key])) {
      const act = unpack(hist.days[key][q]), w7 = unpack(hist.days[addDays(key, -7)]?.[q]), m = act && w7 && fcUnsure(key, q);
      if (!m) continue;
      for (let i = 0; i < SLOTS; i++) { const b = m[i] ? t.split : t.agree; b[1]++; if (w7[i] === act[i]) b[0]++; }
    }
  }
  const v = t.agree[1] > 200 && t.split[1] > 100 ? { agree: t.agree[0] / t.agree[1], split: t.split[0] / t.split[1] } : null;
  relCache = { sig, v };
  return v;
}
function forecast(key, dsoId = addr?.dsoId, queue = addr?.queue) {
  if (!queue) return null;
  if (Number(dsoId) === 301 && hist?.days) {
    const best = fcBest(key);
    if (best) {
      if (best.score < FC_MIN) return null;   // прогноз зараз не вгадує, тому не вигадуємо години
      const data = fcRun(best.method, key, queue);
      if (data) return { data, method: best.method, score: best.score, unsure: fcUnsure(key, queue) };
    }
  }
  // Для ЦЕК (або якщо немає історії) використовуємо тижневий ймовірний графік YASNO
  const prob = getOp(dsoId)?.probable?.[queue]?.[String(yasnoWeekday(key))];
  if (Array.isArray(prob) && prob.length === SLOTS) {
    return { data: prob.map((v) => (v > 0 ? 1 : 0)), method: 'probable', score: null, unsure: null };
  }
  return null;
}
const FC_TEXT = {
  week: (key) => `так було в ${wdName(addDays(key, -7))}, ${ddmm(addDays(key, -7))}`,
  vote: (key) => `більшість із трьох останніх тижнів (${[7, 14, 21].map((k) => ddmm(addDays(key, -k))).join(', ')})`,
  probable: () => 'тижневий ймовірний графік оператора',
};

// ---------- обчислення стану адреси ----------
function effToday(now, info, place = addr) {
  if (!place) return null;
  const base = dayData(now.key, place.dsoId, place.queue) || (info?.active ? new Array(SLOTS).fill(0) : null);
  if (!base) return null;
  const data = base.slice();
  let adj = null;
  if (!info || place.queue !== addr?.queue) return { data, base, adj };
  const d0 = nowMs(now) - now.mins * 60000;
  const rel = (t) => { const ms = dtekMs(t); return ms == null ? null : (ms - d0) / 60000; };
  const sch = runs(base, 1).map(([x, y]) => [x * 30, y * 30]);
  const nowSlot = Math.min(SLOTS - 1, Math.floor(now.mins / 30));
  if (info.active) {
    const s = rel(info.start) ?? now.mins;
    const endRaw = rel(info.end);
    // Час відновлення невідомий: не обіцяємо світло раніше, ніж закінчиться планове відключення
    const planned = sch.find(([x, y]) => now.mins >= x && now.mins < y);
    const e = endRaw != null && endRaw > now.mins ? endRaw : Math.max(now.mins + 30, planned ? planned[1] : 0);
    for (const [x, y] of sch) if (x < e && y > s) for (let i = x / 30; i < y / 30; i++) data[i] = 0;
    for (let i = 0; i < SLOTS; i++) { const c = i * 30 + 15; if (c >= s && c < e) data[i] = 1; }
    let best = null, bo = 0;
    for (const [x, y] of sch) { const o = Math.min(y, e) - Math.max(x, s); if (o > bo) { bo = o; best = [x, y]; } }
    adj = { type: best ? 'shift' : 'extra', s, e, endRaw, sched: best };
  } else if (base[nowSlot] === 1) {
    const r = runs(base, 1).find(([x, y]) => nowSlot >= x && nowSlot < y);
    if (r) for (let i = nowSlot; i < r[1]; i++) data[i] = 0;
    adj = { type: 'early' };
  }
  return { data, base, adj };
}

function diffText(adj, now) {
  if (!adj) return '';
  if (adj.type === 'early') return 'світло з’явилось раніше за графік';
  if (adj.type === 'extra') return 'відключення поза графіком';
  const [x, y] = adj.sched, out = [];
  const ds = adj.s - x;
  if (Math.abs(ds) >= 15) out.push(`початок на ${dur(Math.abs(ds))} ${ds < 0 ? 'раніше' : 'пізніше'}`);
  if (adj.endRaw != null) {
    if (adj.endRaw <= now.mins) out.push('відновлення затримується');
    else { const de = adj.endRaw - y; if (Math.abs(de) >= 15) out.push(`відновлення на ${dur(Math.abs(de))} ${de < 0 ? 'раніше' : 'пізніше'}`); }
  }
  return out.join(', ');
}

function quickState(place, now) {
  const st = dayStatus(now.key, place.dsoId);
  if (st === 'EmergencyShutdowns') return 'emergency';
  const data = dayData(now.key, place.dsoId, place.queue);
  if (!data) return 'none';
  const slot = Math.min(SLOTS - 1, Math.floor(now.mins / 30));
  return data[slot] === 1 ? 'off' : 'on';
}

// ---------- відмальовка ----------
function setState(s) { document.body.dataset.state = s; }

function row(label, value) {
  const div = document.createElement('div');
  const dt = document.createElement('dt'), dd = document.createElement('dd');
  dt.textContent = label; dd.textContent = value;
  div.append(dt, dd);
  return div;
}

function fetchedText(info = ownInfo()) {
  const ts = info?.fetched ? Date.parse(info.fetched) : lastCheck();
  if (!ts) return '';
  return new Date(ts).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit' });
}

function addDtekCheckFact(facts, info) {
  if (info) return;
  if (!addr || Number(addr.dsoId) !== 301) return;
  const div = document.createElement('div');
  const dt = document.createElement('dt');
  const dd = document.createElement('dd');
  dt.textContent = 'Дані за будинком';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'fact-link';
  btn.textContent = own?.blocked ? 'ДТЕК блокує сервер · Перевірити ↗' : 'Перевірити точний час ↗';
  btn.onclick = () => openDtekDialog();
  dd.append(btn);
  div.append(dt, dd);
  facts.append(div);
}

function renderNotice(now) {
  const bar = $('noticeBar'), titleEl = $('noticeTitle'), textEl = $('noticeText'), timeEl = $('noticeTime');
  const isEmergency = addr ? dayStatus(now.key, addr.dsoId) === 'EmergencyShutdowns' : (dayStatus(now.key, 301) === 'EmergencyShutdowns');
  const notice = sched?.dtek_notice;
  const noticeText = notice?.text ? notice.text.trim() : '';

  if (!isEmergency && !noticeText) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  titleEl.textContent = isEmergency ? 'Екстрені відключення в області' : 'Офіційне повідомлення ДТЕК';
  textEl.textContent = noticeText || 'За командою НЕК «Укренерго» в області діють аварійні відключення поза плановим графіком.';
  timeEl.textContent = notice?.sourceUpdatedAt ? notice.sourceUpdatedAt.replace(/\.\d{4}/, '') : '';
}

function renderSavedBar(now) {
  const bar = $('savedBar');
  bar.replaceChildren();
  if (!places.length) { bar.hidden = true; return; }
  bar.hidden = false;
  const activeId = addr ? makePlaceId(addr) : '';
  places.forEach((p) => {
    const pid = makePlaceId(p);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'place-chip';
    btn.setAttribute('aria-pressed', String(pid === activeId));
    const st = quickState(p, now);
    btn.innerHTML = `<i class="pdot ${st}" aria-hidden="true"></i><span>${esc(placeShortLabel(p))}</span>`;
    btn.onclick = () => {
      setActivePlace(p);
      day = 0;
      render();
    };
    bar.append(btn);
  });
  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.id = 'addPlaceBtn';
  addBtn.className = 'place-chip add-chip';
  addBtn.title = 'Додати ще одну адресу або чергу';
  addBtn.setAttribute('aria-label', 'Додати адресу або чергу');
  addBtn.textContent = '+';
  addBtn.onclick = () => openAddrDialog(null);
  bar.append(addBtn);
}

// Коли графік не діє, про світло вдома знає лише людина: питаємо в один дотик
function renderAsk(now) {
  const box = $('ask'), info = ownInfo();
  const mine = info?.source === 'user' || info?.source === 'ext';
  box.replaceChildren();
  box.hidden = !addr || !(mine || (!info && dayStatus(now.key, addr.dsoId) === 'EmergencyShutdowns'));
  if (box.hidden) return;
  const add = (text, active) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'act-btn'; b.textContent = text;
    b.onclick = () => markLight(active);
    box.append(b);
  };
  if (!mine) { add('У мене світло є', false); add('У мене немає', true); }
  else if (info.active) add('Світло дали', false);
  else add('Світло зникло', true);
}
function markLight(off) {
  const now = kyivNow();
  applyDtekResult({
    placeId: makePlaceId(addr), active: off, queue: addr.queue,
    reason: off ? 'Позначено вручну' : '',
    start: off ? `${clock(now.mins)} ${ddmm(now.key)}.${now.key.slice(0, 4)}` : '', end: '',
  }, 'user');
}

function renderStatus(now) {
  const facts = $('facts'); facts.replaceChildren(); model = null;
  const text = $('stateText'), lead = $('lead');
  const finish = (state, t, l) => { setState(state); text.textContent = t; lead.textContent = l || ''; };

  if (!addr) {
    return finish('none', 'Додай адресу', 'Обери місто, село чи чергу на Дніпропетровщині, щоб бачити живий статус та графік.');
  }

  const info = ownInfo();
  const statusToday = dayStatus(now.key, addr.dsoId);
  const isEmergency = statusToday === 'EmergencyShutdowns';
  const opMeta = OPERATORS[addr.dsoId] || { short: 'ДТЕК ДнЕМ' };
  const eff = effToday(now, info);
  const upd = updatedText();

  // Пріоритет 1: підтверджене індивідуальне відключення за адресою (від користувача, розширення або ДТЕК)
  if (info?.active && eff) {
    const known = eff.adj.endRaw != null && eff.adj.endRaw > now.mins;
    const wait = known ? Math.round(eff.adj.endRaw - now.mins) : null;
    const srcNote = info.source === 'ext' ? 'через розширення ДТЕК' : (info.source === 'user' ? 'уточнено вручну' : 'за даними ДТЕК');
    finish('off', 'Світла немає', known ? `Світло з’явиться орієнтовно о ${clock(eff.adj.endRaw)}, через ${dur(wait)}.` : (info.source === 'user' ? 'Час відновлення невідомий. Коли дадуть світло, познач це тут.' : 'Очікуємо відновлення за даними ДТЕК.'));
    facts.append(
      row('Причина', (info.reason || 'Відключення').replace(/\s*\(.*\)\s*$/, '')),
      row('Початок', short(info.start) || '—'),
      row('Орієнтовне відновлення', info.end ? `до ${short(info.end)}` : 'невідомо'),
    );
    const diff = diffText(eff.adj, now);
    if (diff && !isEmergency) facts.append(row('Відносно графіка', diff));
    const chk = fetchedText(info);
    if (chk) facts.append(row('Перевірено', `${chk} · ${srcNote}`));
    model = known ? { target: eff.adj.endRaw, start: eff.adj.s, label: 'до світла' }
      : { target: null, since: eff.adj.s, note: 'без світла вже' };
    return;
  }

  // Пріоритет 1b: користувач або розширення щойно підтвердили, що за адресою світло є
  if (info && info.active === false && (info.source === 'user' || info.source === 'ext')) {
    const chk = fetchedText(info);
    const srcNote = info.source === 'ext' ? 'через розширення ДТЕК' : 'уточнено вручну';
    finish('on', 'Світло є', isEmergency ? 'За вашою адресою підтверджено світло (в області ще діють аварійні обмеження).' : 'За вашою адресою відключень зараз немає.');
    facts.append(row('Перевірено', chk ? `${chk} · ${srcNote}` : srcNote));
    if (upd) facts.append(row('Графік оновлено', upd.replace(/\.\d{4}/, '')));
    model = { target: null, note: chk ? `підтверджено о ${chk}` : 'підтверджено' };
    return;
  }

  const tomorrowReal = dayData(addDays(now.key, 1), addr.dsoId, addr.queue);
  const tomorrow = tomorrowReal || forecast(addDays(now.key, 1))?.data || null;
  const fcMark = (idx) => (!tomorrowReal && idx >= SLOTS ? ' (прогноз)' : '');
  const i0 = Math.min(SLOTS - 1, Math.floor(now.mins / 30));

  // Пріоритет 2: екстрені / аварійні відключення в області (ніколи не показуємо фальшиве зелене «Світло є»)
  if (isEmergency) {
    if (eff) {
      const seq = tomorrow ? eff.data.concat(tomorrow) : eff.data;
      const cur = seq[i0];
      let j = i0 + 1; while (j < seq.length && seq[j] === cur) j++;
      let s = i0; while (s > 0 && seq[s - 1] === cur) s--;
      const reachesEnd = j >= seq.length;
      const at = (idx) => `${hhmm(idx % SLOTS)} ${ddmm(addDays(now.key, Math.floor(idx / SLOTS)))}${fcMark(idx)}`;

      if (cur === 1) {
        finish(
          'emergency',
          'Екстрені відключення',
          reachesEnd
            ? 'У регіоні діють аварійні обмеження. За орієнтиром черги зараз слот відключення.'
            : `У регіоні аварійні обмеження. За графіком черги відключення мало б тривати до ${hhmm(j % SLOTS)}${fcMark(j)} — реальний час може відрізнятися.`,
        );
        facts.append(
          row('Режим', 'Аварійні / екстрені (поза графіком)'),
          row('Орієнтир черги', `${s === 0 ? 'з 00:00' : at(s)} — ${reachesEnd ? 'після 24:00' : at(j)}`),
          row('Оператор', `${opMeta.short} · черга ${addr.queue}`),
        );
        addDtekCheckFact(facts, info);
        if (upd) facts.append(row('Оновлено', upd.replace(/\.\d{4}/, '')));
        model = { target: null, note: 'графік зараз не діє' };
        return;
      }

      finish(
        'emergency',
        'Екстрені відключення',
        'В області діють аварійні відключення поза графіком. Планові години тимчасово не гарантують наявність світла.',
      );
      facts.append(
        row('Режим', 'Аварійні / екстрені (поза графіком)'),
        row('Оператор', `${opMeta.short} · черга ${addr.queue}`),
      );
      if (!reachesEnd) facts.append(row('Наступний слот черги', `з ${at(j)}`));
      addDtekCheckFact(facts, info);
      if (upd) facts.append(row('Оновлено', upd.replace(/\.\d{4}/, '')));
      model = { target: null, note: 'графік зараз не діє' };
      return;
    }

    finish(
      'emergency',
      'Екстрені відключення',
      'В області діють аварійні відключення поза графіком. Погодинний графік тимчасово не діє.',
    );
    facts.append(
      row('Режим', 'Аварійні / екстрені відключення'),
      row('Оператор', `${opMeta.short} · черга ${addr.queue}`),
    );
    addDtekCheckFact(facts, info);
    if (upd) facts.append(row('Оновлено', upd.replace(/\.\d{4}/, '')));
    model = { target: null, note: 'графік зараз не діє' };
    return;
  }

  if (!eff) {
    if (net === 'error' && !sched) return finish('none', 'Немає даних', 'Не вдалося завантажити графік. Перевір інтернет і натисни «Оновити».');
    if (!sched) return finish('none', 'Завантаження…', '');
    return finish('none', 'Графіка немає', `${opMeta.short} ще не опублікував графік на сьогодні для черги ${addr.queue}.`);
  }

  // Пріоритет 3: плановий / стабілізаційний графік
  const seq = tomorrow ? eff.data.concat(tomorrow) : eff.data;
  const cur = seq[i0];
  let j = i0 + 1; while (j < seq.length && seq[j] === cur) j++;
  let s = i0; while (s > 0 && seq[s - 1] === cur) s--;
  const dateAt = (idx) => ddmm(addDays(now.key, Math.floor(idx / SLOTS)));
  const at = (idx) => `${hhmm(idx % SLOTS)} ${dateAt(idx)}${fcMark(idx)}`;
  const reachesEnd = j >= seq.length;
  const diff = diffText(eff.adj, now);
  const checked = info ? row('Перевірено', fetchedText(info)) : null;

  if (cur === 1) {
    finish('off', 'Світла немає',
      reachesEnd ? 'Відновлення не раніше ' + (tomorrow ? 'кінця графіка' : '24:00') + '.'
        : `Світло з’явиться о ${hhmm(j % SLOTS)}${fcMark(j)}, через ${dur(j * 30 - now.mins)}.`);
    facts.append(
      row('Причина', 'Стабілізаційне відключення (за графіком)'),
      row('Початок', s === 0 ? 'з минулої доби' : at(s)),
      row('Орієнтовне відновлення', reachesEnd ? (tomorrow ? 'після кінця графіка' : 'після 24:00') : `до ${at(j)}`),
    );
    addDtekCheckFact(facts, info);
    if (upd) facts.append(row('Графік оновлено', upd.replace(/\.\d{4}/, '')));
    model = { target: reachesEnd ? null : j * 30, start: s === 0 ? 0 : s * 30, label: 'до світла' };
    return;
  }

  finish('on', 'Світло є',
    reachesEnd ? (tomorrow ? 'Відключень до кінця графіка немає.' : 'Сьогодні більше відключень немає.')
      : `Наступне відключення о ${hhmm(j % SLOTS)}${fcMark(j)}, через ${dur(j * 30 - now.mins)}.`);
  if (diff) facts.append(row('Відносно графіка', diff));
  if (!reachesEnd) {
    let e = j; while (e < seq.length && seq[e] === 1) e++;
    facts.append(row('Наступне відключення', at(j)), row('Орієнтовно до', e >= seq.length ? 'після кінця графіка' : at(e)));
  }
  addDtekCheckFact(facts, info);
  if (checked) facts.append(checked);
  else if (upd) facts.append(row('Графік оновлено', upd.replace(/\.\d{4}/, '')));
  model = { target: reachesEnd ? null : j * 30, start: s === 0 ? 0 : s * 30, label: 'до відключення' };
}

// ---------- кільце доби ----------
const SVGNS = 'http://www.w3.org/2000/svg';
const svgEl = (name, attrs) => { const e = document.createElementNS(SVGNS, name); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
const pt = (r, deg) => { const a = (deg - 90) * Math.PI / 180; return [120 + r * Math.cos(a), 120 + r * Math.sin(a)]; };
function arc(r, d0, d1) {
  const [x0, y0] = pt(r, d0), [x1, y1] = pt(r, d1);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}
function renderRing(now) {
  const svg = $('ring'); svg.replaceChildren();
  const eff = addr ? effToday(now, ownInfo()) : null;
  const data = eff?.data;
  const cur = Math.floor(now.mins / 30);
  for (let i = 0; i < SLOTS; i++) {
    const cls = 'seg ' + (data ? (data[i] === 1 ? 'off' : 'on') : 'nil') + (i < cur ? ' past' : '');
    const p = svgEl('path', { d: arc(100, i * 7.5 + .5, i * 7.5 + 7), class: cls });
    if (data) {
      p.addEventListener('mouseenter', () => showSlotDetail(i, data, null, now));
      p.addEventListener('click', () => { activeSlot = i; showSlotDetail(i, data, null, now); });
    }
    svg.append(p);
  }
  [['00', 0], ['06', 90], ['12', 180], ['18', 270]].forEach(([t, deg]) => {
    const [x, y] = pt(82, deg);
    const tx = svgEl('text', { x: x.toFixed(1), y: (y + 3.5).toFixed(1), class: 'tk' });
    tx.textContent = t; svg.append(tx);
  });
  svg.append(svgEl('circle', { cx: 120, cy: 120, r: 70, class: 'trk' }));
  svg.append(svgEl('circle', { cx: 120, cy: 120, r: 70, class: 'prog', id: 'prog', pathLength: 100, 'stroke-dasharray': '0 100', transform: 'rotate(-90 120 120)' }));
  const [nx, ny] = pt(100, now.mins / 1440 * 360);
  svg.append(svgEl('circle', { cx: nx.toFixed(2), cy: ny.toFixed(2), r: 11, class: 'halo' }));
  svg.append(svgEl('circle', { cx: nx.toFixed(2), cy: ny.toFixed(2), r: 6.5, class: 'needle' }));
}

const hms = (sec) => { const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60; return `${h}:${pad(m)}:${pad(s)}`; };
function tick() {
  const label = $('cdLabel'), cd = $('cd');
  const prog = document.getElementById('prog');
  if (!model || !model.target) {
    document.body.dataset.soon = '0';
    if (!addr) {
      label.textContent = '';
      cd.textContent = '';
    } else if (model?.since != null) {
      const n = kyivNow();
      label.textContent = model.note;
      cd.textContent = hms(Math.max(0, n.mins * 60 + new Date().getSeconds() - Math.round(model.since * 60)));
    } else if (document.body.dataset.state === 'emergency') {
      label.textContent = model?.note || 'графік зараз не діє';
      cd.textContent = '?';
    } else {
      label.textContent = model ? model.note || 'без змін до кінця графіка' : '';
      cd.textContent = model ? '✓' : (document.body.dataset.state === 'off' ? '…' : '');
    }
    if (prog) prog.setAttribute('stroke-dasharray', '0 100');
    return;
  }
  const n = kyivNow(), nowSec = n.mins * 60 + new Date().getSeconds();
  const left = model.target * 60 - nowSec;
  if (left <= 0) { render(); return; }
  label.textContent = model.label; cd.textContent = hms(left);
  document.body.dataset.soon = left <= 1800 ? '1' : '0';
  if (prog) {
    const total = model.target * 60 - model.start * 60;
    const p = total > 0 ? Math.max(0, Math.min(1, (nowSec - model.start * 60) / total)) : 0;
    prog.setAttribute('stroke-dasharray', `${(p * 100).toFixed(2)} 100`);
  }
}

function showSlotDetail(slotIdx, data, fc, now) {
  const el = $('slotInfo');
  if (!data || slotIdx == null) {
    el.textContent = data ? 'Натисни або наведи на годину для деталей' : '';
    return;
  }
  const state = data[slotIdx];
  const isUnsure = fc?.unsure?.[slotIdx];
  let s = slotIdx; while (s > 0 && data[s - 1] === state) s--;
  let e = slotIdx + 1; while (e < SLOTS && data[e] === state) e++;
  const statusLbl = isUnsure ? 'Нестійкий прогноз' : (state === 1 ? 'Світла немає' : 'Світло є');
  const rangeStr = `${hhmm(s)}–${e === SLOTS ? '24:00' : hhmm(e)}`;
  el.innerHTML = `<b>${hhmm(slotIdx)}–${slotIdx + 1 === SLOTS ? '24:00' : hhmm(slotIdx + 1)}</b> · ${statusLbl} (інтервал ${rangeStr}, ${fmtHours((e - s) / 2)})`;
  document.querySelectorAll('#bar .hr').forEach((cell, h) => {
    cell.classList.toggle('active', h === Math.floor(slotIdx / 2));
  });
}

function renderWindows(data, fc, now) {
  const box = $('windows');
  // Під час екстрених відключень вікна зі світлом з графіка нічого не гарантують
  if (!addr || !data || (day === 0 && dayStatus(now.key, addr.dsoId) === 'EmergencyShutdowns')) { box.hidden = true; return; }
  const offSlots = data.reduce((a, v) => a + (v === 1 ? 1 : 0), 0);
  const onSlots = SLOTS - offSlots;
  const startSlot = day === 0 ? Math.min(SLOTS - 1, Math.floor(now.mins / 30)) : 0;
  const goodWins = runs(data, 0)
    .filter(([x, y]) => y > startSlot && (y - Math.max(x, startSlot)) >= 3)
    .map(([x, y]) => {
      const s = Math.max(x, startSlot);
      return `${hhmm(s)}–${y === SLOTS ? '24:00' : hhmm(y)} (${fmtHours((y - s) / 2)})`;
    });

  box.hidden = false;
  box.innerHTML =
    `<div>Баланс доби${fc ? ' (прогноз)' : ''}: <span class="win-ok">світло ${fmtHours(onSlots / 2)}</span> · без світла <b>${fmtHours(offSlots / 2)}</b></div>` +
    (goodWins.length
      ? `<div>${day === 0 ? 'Найближчі вікна зі світлом' : 'Вікна зі світлом'} (≥ 1,5 год): <b>${goodWins.slice(0, 3).join(', ')}</b></div>`
      : `<div>${day === 0 ? 'До кінця доби тривалих вікон (≥ 1,5 год) немає.' : 'Тривалих вікон (≥ 1,5 год) не очікується.'}</div>`);
}

function renderSched(now) {
  const days = $('days'); days.replaceChildren();
  [['Сьогодні', 0], ['Завтра', 1]].forEach(([name, n]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.id = n === 0 ? 'tabToday' : 'tabTomorrow';
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(day === n));
    b.textContent = `${name} ${ddmm(addDays(now.key, n))}`;
    b.onclick = () => { day = n; activeSlot = null; render(); };
    days.append(b);
  });

  const key = addDays(now.key, day);
  const st = addr ? dayStatus(key, addr.dsoId) : '';
  const meta = addr ? dayMeta(key, addr.dsoId) : '';
  let data = day === 0 && addr ? effToday(now, ownInfo())?.data || null : dayData(key, addr?.dsoId, addr?.queue);
  const fc = !data && day === 1 && addr ? forecast(key) : null;
  const fcData = fc?.data || null;
  if (fcData) data = fcData;

  const regimeNote = $('regimeNote');
  if (addr && st === 'EmergencyShutdowns' && data && !fcData) {
    regimeNote.hidden = false;
    regimeNote.textContent = meta === 'reference_gpv'
      ? 'Діють екстрені відключення — показано останній погодинний графік черги як орієнтир.'
      : 'Діють екстрені відключення — фактичні перерви можуть відрізнятися від графіка.';
  } else if (addr && st === 'EmergencyShutdowns' && !data && day === 0) {
    regimeNote.hidden = false;
    regimeNote.textContent = 'Діють екстрені відключення. Актуальний погодинний графік тимчасово відсутній.';
  } else {
    regimeNote.hidden = true;
  }

  $('sched').classList.toggle('hasfc', !!fcData);
  const bar = $('bar'); bar.replaceChildren();
  bar.classList.toggle('empty', !data);
  bar.classList.toggle('fc', !!fcData);
  for (let h = 0; h < 24; h++) {
    const cell = document.createElement('div');
    cell.className = 'hr' + (day === 0 && h < Math.floor(now.mins / 60) ? ' past' : '');
    cell.setAttribute('role', 'button');
    cell.tabIndex = data ? 0 : -1;
    cell.setAttribute('aria-label', `${pad(h)}:00–${pad(h + 1)}:00`);
    for (let k = 0; k < 2; k++) {
      const sp = document.createElement('span');
      const idx = h * 2 + k;
      if (data && data[idx] === 1) sp.className = 'off';
      if (fc?.unsure?.[idx]) sp.classList.add('unsure');
      cell.append(sp);
    }
    if (data) {
      cell.title = `${pad(h)}:00–${pad(h + 1)}:00`;
      cell.addEventListener('mouseenter', () => showSlotDetail(h * 2, data, fc, now));
      cell.addEventListener('click', () => { activeSlot = h * 2; showSlotDetail(h * 2, data, fc, now); });
      cell.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activeSlot = h * 2; showSlotDetail(h * 2, data, fc, now); }
      });
    }
    bar.append(cell);
  }
  if (day === 0 && data) {
    const needle = document.createElement('i'); needle.className = 'now';
    needle.style.left = (now.mins / 1440 * 100) + '%'; bar.append(needle);
  }
  showSlotDetail(activeSlot, data, fc, now);

  const r = $('ranges'); r.replaceChildren();
  if (!addr) {
    r.innerHTML = '<span class="none">Додай адресу або чергу, щоб побачити графік.</span>';
    renderWindows(null, null, now);
    return;
  }
  if (!data) {
    const best = day === 1 && Number(addr.dsoId) === 301 ? fcBest(key) : null;
    const none = document.createElement('span'); none.className = 'none';
    none.textContent = !day ? 'Погодинний графік на сьогодні відсутній.'
      : st === 'EmergencyShutdowns' ? 'На завтра графіка немає: діють екстрені відключення.'
        : best ? 'Графіка на завтра ще немає, а по годинах його зараз не вгадати.'
          : 'Графік на завтра ще не опубліковано, а для прогнозу бракує історії.';
    r.append(none);
    if (best) {
      const past = pastRange(key, addr.queue);
      const note = document.createElement('span'); note.className = 'fcnote';
      note.textContent = `Графік перестав повторюватися щотижня: за останні ${FC_DAYS} дні прогноз вгадував ~${Math.round(best.score * 100)}% годин (50% це монетка). Повернеться сам, щойно знову почне вгадувати.` +
        (past ? ` За минулі ${past.days} днів у твоїй черзі було від ${fmtHours(past.min).replace(' год', '')} до ${fmtHours(past.max)} без світла на добу.` : '');
      r.append(note);
    }
    renderWindows(null, null, now);
    return;
  }
  const off = runs(data, 1);
  if (!off.length) {
    r.innerHTML = st === 'EmergencyShutdowns'
      ? '<span class="none">Планових годин немає, але діють екстрені відключення.</span>'
      : '<span class="none">Відключень не заплановано.</span>';
  } else {
    const total = off.reduce((a, [x, y]) => a + (y - x), 0) / 2;
    const prefix = fcData ? 'Прогноз: без світла ' : (st === 'EmergencyShutdowns' ? 'Орієнтир черги: без світла ' : 'Без світла ');
    r.innerHTML = prefix + `<b>${fmtHours(total)}</b>: ` +
      off.map(([x, y]) => `${hhmm(x)}–${y === SLOTS ? '24:00' : hhmm(y)}`).join(', ');
  }
  if (fcData) {
    const rel = fcReliability(), unsureH = (fc.unsure || []).filter(Boolean).length / 2;
    const note = document.createElement('span'); note.className = 'fcnote';
    note.textContent = `Офіційного графіка на завтра ще немає. Це прогноз: ${FC_TEXT[fc.method](key)}.` +
      (fc.score ? ` За останні ${FC_DAYS} дні він вгадував ~${Math.round(fc.score * 100)}% годин.` : '') +
      (unsureH && rel ? ` Жовтим позначено ${fmtHours(unsureH)}, де минулі тижні розходяться: там точність ~${Math.round(rel.split * 100)}%, решта ~${Math.round(rel.agree * 100)}%.` : '');
    r.append(note);
  }
  renderWindows(data, fc, now);
}

function renderChrome() {
  const btn = $('addrText'), tag = $('queueTag');
  if (addr) {
    btn.textContent = placeShortLabel(addr);
    tag.hidden = false; tag.textContent = addr.queue;
  } else {
    btn.textContent = 'Додати адресу';
    tag.hidden = true;
  }
  const foot = document.querySelector('.foot');
  const upd = updatedText();
  foot.classList.toggle('stale', net === 'error');
  $('updated').textContent = net === 'error'
    ? 'Немає зв’язку' + (upd ? ' · показано збережений графік' : '')
    : ownInfo()
      ? `Перевірено о ${fetchedText()} · дані ДТЕК`
      : upd
        ? `${(OPERATORS[addr?.dsoId]?.short || 'ДТЕК ДнЕМ')} від ${upd.replace(/\.\d{4}/, '')}`
        : '';

  const nb = $('notifyBtn');
  nb.setAttribute('aria-pressed', String(notifyOn));
  nb.textContent = notifyOn ? 'Сповіщення ✓' : 'Сповіщення';
}

function render() {
  const now = kyivNow();
  renderSavedBar(now);
  renderNotice(now);
  renderStatus(now);
  renderAsk(now);
  renderRing(now);
  renderSched(now);
  renderChrome();
  tick();
  checkNotifications(now);
}

// ---------- сповіщення (за 15 хв до зміни) ----------
function checkNotifications(now) {
  if (!notifyOn || !addr || !model?.target || !('Notification' in window) || Notification.permission !== 'granted') return;
  const left = model.target - now.mins;
  if (left > 0 && left <= 15) {
    const id = `${now.key}:${addr.dsoId}:${addr.queue}:${model.target}:${model.label}`;
    if (localStorage.getItem(NOTIFY_SENT_KEY) === id) return;
    localStorage.setItem(NOTIFY_SENT_KEY, id);
    try {
      new Notification('Моє світло', {
        body: `${placeShortLabel(addr)} (${addr.queue}): ${model.label} ~${dur(left)} (о ${clock(model.target)})`,
        icon: 'icon-192.png',
      });
    } catch { /* ігноруємо обмеження браузера */ }
  }
}

$('notifyBtn').onclick = async () => {
  if (!('Notification' in window)) return showToast('Браузер не підтримує сповіщення');
  if (notifyOn) {
    notifyOn = false;
    localStorage.setItem(NOTIFY_KEY, '0');
    renderChrome();
    return showToast('Сповіщення вимкнено');
  }
  const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (perm !== 'granted') return showToast('Дозвіл на сповіщення не надано');
  notifyOn = true;
  localStorage.setItem(NOTIFY_KEY, '1');
  renderChrome();
  showToast('Сповістимо за 15 хв до зміни');
};

// ---------- поділитися ----------
$('shareBtn').onclick = async () => {
  if (!addr) return showToast('Спершу обери адресу або чергу');
  const now = kyivNow();
  const key = addDays(now.key, day);
  const st = dayStatus(key, addr.dsoId);
  const real = day === 0 ? effToday(now, ownInfo())?.data || null : dayData(key, addr.dsoId, addr.queue);
  const fc = !real && day === 1 ? forecast(key) : null;
  const data = real || fc?.data || null;
  const op = OPERATORS[addr.dsoId]?.short || 'ДТЕК ДнЕМ';
  const lines = [`Моє світло · ${placeShortLabel(addr)} (${op}, черга ${addr.queue})`, `${day === 0 ? 'Сьогодні' : 'Завтра'} (${ddmm(key)})`];
  if (st === 'EmergencyShutdowns') lines.push('⚠️ В області діють екстрені відключення.');
  if (data) {
    const off = runs(data, 1);
    const total = off.reduce((a, [x, y]) => a + (y - x), 0) / 2;
    lines.push(off.length
      ? `${fc ? 'Прогноз: б' : 'Б'}ез світла ${fmtHours(total)}: ${off.map(([x, y]) => `${hhmm(x)}–${y === SLOTS ? '24:00' : hhmm(y)}`).join(', ')}`
      : 'Відключень не заплановано.');
  } else {
    lines.push('Погодинний графік ще не опубліковано.');
  }
  const text = lines.join('\n');
  try {
    if (navigator.share) { await navigator.share({ text }); return; }
    await navigator.clipboard.writeText(text);
    showToast('Графік скопійовано');
  } catch {
    try { await navigator.clipboard.writeText(text); showToast('Графік скопійовано'); } catch { showToast('Не вдалося скопіювати'); }
  }
};

// ---------- усі черги ----------
const queuesDlg = $('queuesDlg');
function renderAllQueues() {
  const now = kyivNow();
  const key = addDays(now.key, day);
  const st = dayStatus(key, queuesDso);
  const op = OPERATORS[queuesDso] || OPERATORS[301];
  const queues = opQueues(queuesDso);
  $('queuesDso301').setAttribute('aria-selected', String(queuesDso === 301));
  $('queuesDso303').setAttribute('aria-selected', String(queuesDso === 303));
  $('queuesDlgSub').textContent = `${op.short} · ${day === 0 ? 'Сьогодні' : 'Завтра'} ${ddmm(key)}`;
  const hasAnyQueueData = queues.some((q) => Boolean(dayData(key, queuesDso, q)));
  $('queuesSummary').textContent = st === 'EmergencyShutdowns'
    ? (hasAnyQueueData
        ? 'Діють екстрені відключення — показано орієнтовні графіки черг.'
        : `${op.short} тимчасово не віддає погодинний графік під час екстрених відключень.`)
    : (day === 1 && !hasAnyQueueData ? (queues.some((q) => forecast(key, queuesDso, q)) ? 'Офіційного графіка на завтра ще немає — показано прогноз.' : 'Графіка на завтра ще немає, а по годинах його зараз не вгадати.') : 'Натисни на чергу, щоб переглянути або зберегти її.');

  const list = $('queuesList');
  list.replaceChildren();
  const nowPct = (now.mins / 1440 * 100) + '%';
  queues.forEach((q) => {
    const real = dayData(key, queuesDso, q);
    const fc = !real && day === 1 ? forecast(key, queuesDso, q) : null;
    const data = real || fc?.data || null;
    const curSlot = Math.min(SLOTS - 1, Math.floor(now.mins / 30));
    const dotCls = st === 'EmergencyShutdowns' ? 'emergency' : (data && day === 0 ? (data[curSlot] === 1 ? 'off' : 'on') : 'none');
    const offH = data ? data.reduce((a, v) => a + (v === 1 ? 1 : 0), 0) / 2 : null;
    const isCurrent = addr && Number(addr.dsoId) === queuesDso && addr.queue === q;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'q-row' + (isCurrent ? ' current' : '');
    let miniHtml = '';
    if (data) {
      for (let i = 0; i < SLOTS; i++) {
        const cls = fc?.unsure?.[i] ? 'unsure' : (data[i] === 1 ? 'off' : '');
        miniHtml += `<span${cls ? ` class="${cls}"` : ''}></span>`;
      }
      if (day === 0) miniHtml += `<i class="mnow" style="left:${nowPct}"></i>`;
    }
    btn.innerHTML =
      `<div class="q-row-id"><i class="${dotCls}"></i><span>${esc(q)}</span></div>` +
      `<div class="q-mini">${miniHtml}</div>` +
      `<div class="q-row-meta">${offH != null ? `${fc ? '~' : ''}<b>${fmtHours(offH)}</b> без світла` : 'немає даних'}</div>`;
    btn.onclick = () => {
      const quickPlace = {
        id: `manual:${queuesDso}:${q}`,
        city: { id: 0, value: op.short },
        street: { id: 0, value: `Черга ${q}`, cityId: 0, dsoId: queuesDso },
        house: { id: 0, value: '' },
        queue: q,
        dsoId: queuesDso,
        label: `${queuesDso === 303 ? 'ЦЕК' : 'ДТЕК'} ${q}`,
      };
      upsertPlace(quickPlace);
      queuesDlg.close();
      render();
      showToast(`Обрано чергу ${q} (${op.short})`);
    };
    list.append(btn);
  });
}
$('allQueuesBtn').onclick = () => { queuesDso = Number(addr?.dsoId) === 303 ? 303 : 301; renderAllQueues(); queuesDlg.showModal(); };
$('queuesClose').onclick = () => queuesDlg.close();
$('queuesDso301').onclick = () => { queuesDso = 301; renderAllQueues(); };
$('queuesDso303').onclick = () => { queuesDso = 303; renderAllQueues(); };
queuesDlg.addEventListener('click', (e) => { if (e.target === queuesDlg) queuesDlg.close(); });

// ---------- мережа ----------
async function getJSON(path, timeout = 12000) {
  const r = await fetch(API + path, { signal: AbortSignal.timeout(timeout) });
  if (!r.ok) throw new Error(r.status);
  return r.json();
}
async function loadLocalCities() {
  if (localCities) return localCities;
  try {
    const r = await fetch('data/oblast-cities.json');
    if (r.ok) { const d = await r.json(); localCities = Array.isArray(d.cities) ? d.cities : []; }
  } catch { localCities = []; }
  return localCities;
}
async function loadLocalDnipro() {
  if (localDnipro) return localDnipro;
  try {
    const r = await fetch('data/dnipro-addresses.json');
    if (r.ok) { const d = await r.json(); localDnipro = Array.isArray(d.streets) ? d.streets : []; }
  } catch { localDnipro = []; }
  return localDnipro;
}
async function loadSchedule(manual) {
  if (manual) $('refresh').textContent = 'Оновлюю…';
  let data = null;
  for (const get of [
    () => getJSON('/api/schedule'),
    () => fetch('data/schedule.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : Promise.reject())),
  ]) {
    try {
      const cand = await get();
      if (cand?.days || cand?.operators) { data = cand; break; }
    } catch { /* next source */ }
  }
  if (data) {
    sched = data;
    net = 'ok';
    saveJSON(SCHED_KEY, data);
  } else {
    net = 'error';
  }
  await Promise.all([loadOwn(), loadHistory()]);
  $('refresh').textContent = 'Оновити';
  render();
}
async function loadOwn() {
  let d = null;
  if (qs.get('gh') !== '0') {
    try {
      const r = await fetch(`https://api.github.com/repos/${GH}/contents/data/address.json`, {
        headers: { Accept: 'application/vnd.github.raw+json' }, cache: 'no-store', signal: AbortSignal.timeout(7000),
      });
      if (r.ok) d = await r.json();
    } catch { /* ліміт або немає мережі */ }
  }
  if (!d) {
    try { const r = await fetch('data/address.json', { cache: 'no-store' }); if (r.ok) d = await r.json(); } catch { /* файлу немає */ }
  }
  if (d && typeof d.active === 'boolean') {
    own = d;
    saveJSON(OWN_KEY, d);
  }
}
async function loadHistory() {
  try {
    const r = await fetch('data/history.json', { cache: 'no-store' });
    const d = r.ok ? await r.json() : null;
    if (d?.days) { hist = d; saveJSON(HIST_KEY, d); }
  } catch { /* лишаємо збережену історію */ }
}
// Тихе фонове оновлення без 4-хвилинного блокування футера
let refreshPingAt = 0;
async function freshen() {
  if (!addr || own?.blocked || Date.now() - refreshPingAt < 10 * 60000 || Date.now() - lastCheck() < 15 * 60000) return;
  refreshPingAt = Date.now();
  try {
    const r = await getJSON('/api/refresh', 8000);
    if (r?.ok && r.started) {
      setTimeout(() => { loadOwn().then(render); }, 25000);
    }
  } catch { /* ігноруємо */ }
}
$('refresh').onclick = () => loadSchedule(true).then(freshen);

// ---------- діалог адреси ----------
const dlg = $('dlg');
const sel = { city: null, street: null, house: null, queue: '', dsoId: 301 };
const F = {
  city: { input: $('cityIn'), list: $('cityList') },
  street: { input: $('streetIn'), list: $('streetList') },
  house: { input: $('houseIn'), list: $('houseList') },
};
const msg = (t, cls = '') => { const m = $('dlgMsg'); m.textContent = t; m.className = 'msg ' + cls; };
const debounce = (fn, ms = 220) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const hideLists = () => Object.values(F).forEach((f) => { f.list.hidden = true; });

const trLook = (s) => String(s || '').replace(/[aceiopxkmhtbyACEIOPXKMHTBY]/g, (c) => LOOKALIKES[c] || c);
const normCityQ = (s) => trLook(String(s || '').toLowerCase().replace(/^(м|с|смт)\.?\s+/i, '').trim()).replace(/підгородне|подгороднее|подгородное/g, 'підгороднє');

function renderQuickCities() {
  const box = $('quickCities');
  box.replaceChildren();
  QUICK_CITIES.forEach((qc) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'qc-btn' + (sel.city?.id === qc.id ? ' active' : '');
    b.textContent = qc.value;
    b.onclick = () => { pickCity(qc); renderQuickCities(); };
    box.append(b);
  });
}

function renderManualQueues() {
  $('manualDso301').setAttribute('aria-selected', String(manualDso === 301));
  $('manualDso303').setAttribute('aria-selected', String(manualDso === 303));
  const grid = $('manualQueueGrid');
  grid.replaceChildren();
  opQueues(manualDso).forEach((q) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'q-pill' + (sel.dsoId === manualDso && sel.queue === q ? ' selected' : '');
    b.textContent = q;
    b.onclick = () => {
      sel.dsoId = manualDso;
      sel.queue = q;
      if (!sel.city) sel.city = { id: 0, value: OPERATORS[manualDso].short };
      $('dlgSave').disabled = false;
      msg(`Обрано вручну: черга ${q} · ${OPERATORS[manualDso].short}`, 'ok');
      renderManualQueues();
    };
    grid.append(b);
  });
}

function showList(name, items, label, pick) {
  const ul = F[name].list; ul.replaceChildren();
  if (!items.length) {
    const li = document.createElement('li'); li.className = 'empty'; li.textContent = 'Нічого не знайдено'; ul.append(li);
  }
  items.slice(0, 40).forEach((it) => {
    const li = document.createElement('li'); li.setAttribute('role', 'option');
    li.innerHTML = label(it);
    li.onmousedown = (e) => { e.preventDefault(); pick(it); ul.hidden = true; };
    ul.append(li);
  });
  ul.hidden = false;
}

function resetFrom(level) {
  if (level <= 1) { sel.street = null; F.street.input.value = ''; F.street.input.disabled = level === 0 ? !sel.city : true; }
  if (level <= 2) { sel.house = null; F.house.input.value = ''; F.house.input.disabled = true; }
  sel.queue = ''; $('dlgSave').disabled = true; msg('');
  renderManualQueues();
}

const searchCity = debounce(async () => {
  const q = F.city.input.value.trim();
  if (q.length < 2) return hideLists();
  const qNorm = normCityQ(q);
  let items = [];
  try { items = (await getJSON('/api/cities?q=' + encodeURIComponent(q), 6000)).items || []; } catch { items = []; }
  if (!items.length) {
    const all = await loadLocalCities();
    items = all.filter((c) => {
      const cands = [c.value, ...(c.aliases || [])];
      return cands.some((x) => normCityQ(x).includes(qNorm));
    }).slice(0, 30);
  }
  showList('city', items, (c) => `<span>${esc(c.value)}</span>`, pickCity);
});

const searchStreet = debounce(async () => {
  const q = F.street.input.value.trim();
  if (!sel.city || q.length < 2) return hideLists();
  const c = sel.city;
  const p = new URLSearchParams({ cityId: c.id, q, cityIds301: (c.dso301Ids || []).join(','), cityIds303: (c.dso303Ids || []).join(',') });
  let items = [];
  try { items = (await getJSON('/api/streets?' + p, 10000)).items || []; } catch { items = []; }
  if (!items.length) {
    const snap = await loadLocalDnipro();
    const qLow = trLook(q.toLowerCase());
    items = snap
      .filter((s) => (!c.id || s.cityId === c.id || (c.dso301Ids || []).includes(s.cityId)) && trLook(s.value.toLowerCase()).includes(qLow))
      .slice(0, 30);
  }
  if (!items.length) msg('Вулицю не знайдено — можна обрати чергу вручну нижче.', '');
  showList('street', items, (s) => `<span>${esc(s.value)}</span><small>${esc(s.dsoShort || '')}</small>`, pickStreet);
});

const searchHouse = debounce(async () => {
  if (!sel.street) return;
  const s = sel.street, q = F.house.input.value.trim();
  let items = [];
  if (s.houses && s.houses.length) {
    const qLow = q.toLowerCase();
    items = qLow ? s.houses.filter((h) => String(h.value).toLowerCase().includes(qLow)) : s.houses;
  } else {
    const p = new URLSearchParams({ cityId: s.cityId, dsoId: s.dsoId, streetId: s.id, q });
    try { items = (await getJSON('/api/houses?' + p, 10000)).items || []; } catch { items = []; }
  }
  showList('house', items, (h) => `<span>${esc(h.value)}</span>${h.queue ? `<small>${esc(h.queue)}</small>` : ''}`, pickHouse);
});

function pickCity(c) {
  sel.city = c; F.city.input.value = c.value;
  resetFrom(1);
  F.street.input.disabled = false;
  F.street.input.focus();
  renderQuickCities();
}
function pickStreet(s) {
  sel.street = s; sel.dsoId = s.dsoId; F.street.input.value = s.value;
  resetFrom(2);
  F.house.input.disabled = false;
  F.house.input.focus();
  searchHouse();
}
async function pickHouse(h) {
  sel.house = h; F.house.input.value = h.value; sel.queue = ''; $('dlgSave').disabled = true;
  if (h.queue) {
    sel.queue = h.queue;
    $('dlgSave').disabled = false;
    msg(`Черга ${h.queue} · ${OPERATORS[sel.dsoId]?.short || 'ДТЕК'}`, 'ok');
    renderManualQueues();
    return;
  }
  msg('Визначаю чергу…');
  const s = sel.street, p = new URLSearchParams({ cityId: s.cityId, dsoId: s.dsoId, streetId: s.id, houseId: h.id });
  try {
    const g = await getJSON('/api/group?' + p, 10000);
    if (g.notFound || !g.queue) {
      $('manualBox').open = true;
      return msg('Для цього будинку черга не знайдена — обери її вручну нижче.', 'err');
    }
    sel.queue = g.queue;
    sel.dsoId = Number(g.dsoId || sel.dsoId);
    $('dlgSave').disabled = false;
    msg(`Черга ${g.queue} · ${g.dsoShort || OPERATORS[sel.dsoId]?.short || 'ДТЕК'}`, 'ok');
    renderManualQueues();
  } catch {
    $('manualBox').open = true;
    msg('Не вдалося визначити чергу — обери її вручну нижче.', 'err');
  }
}

F.city.input.addEventListener('input', () => { sel.city = null; resetFrom(0); F.street.input.disabled = true; searchCity(); renderQuickCities(); });
F.street.input.addEventListener('input', () => { sel.street = null; resetFrom(2); searchStreet(); });
F.house.input.addEventListener('input', () => { sel.house = null; sel.queue = ''; $('dlgSave').disabled = true; msg(''); searchHouse(); });
F.house.input.addEventListener('focus', () => { if (sel.street && !sel.house) searchHouse(); });
$('manualDso301').onclick = () => { manualDso = 301; renderManualQueues(); };
$('manualDso303').onclick = () => { manualDso = 303; renderManualQueues(); };
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); if (!e.target.closest('.field')) hideLists(); });
$('dlgClose').onclick = () => dlg.close();
$('dlgCancel').onclick = () => dlg.close();

function openAddrDialog(target = addr) {
  editingId = target ? makePlaceId(target) : null;
  Object.assign(sel, target
    ? { city: target.city, street: target.street, house: target.house, queue: target.queue, dsoId: Number(target.dsoId || 301) }
    : { city: QUICK_CITIES[0], street: null, house: null, queue: '', dsoId: 301 });
  manualDso = sel.dsoId;
  F.city.input.value = sel.city?.value || '';
  F.street.input.value = sel.street?.value && sel.street.value !== `Черга ${sel.queue}` ? sel.street.value : '';
  F.house.input.value = sel.house?.value || '';
  $('placeLabel').value = target?.label || '';
  F.street.input.disabled = !sel.city;
  F.house.input.disabled = !sel.street;
  $('dlgSave').disabled = !sel.queue;
  $('dlgDelete').hidden = !editingId;
  $('manualBox').open = false;
  msg(sel.queue ? `Черга ${sel.queue} · ${OPERATORS[sel.dsoId]?.short || 'ДТЕК'}` : '', sel.queue ? 'ok' : '');
  hideLists();
  renderQuickCities();
  renderManualQueues();
  dlg.showModal();
  loadLocalCities();
}

$('addrBtn').onclick = () => openAddrDialog(addr);
$('dlgDelete').onclick = () => {
  if (!editingId) return;
  removePlace(editingId);
  dlg.close();
  render();
  showToast('Адресу видалено');
};
$('dlgSave').onclick = () => {
  if (!sel.queue) return;
  const label = $('placeLabel').value.trim();
  const cityObj = sel.city && sel.city.value
    ? { id: sel.city.id || 0, value: sel.city.value, dso301Ids: sel.city.dso301Ids, dso303Ids: sel.city.dso303Ids }
    : { id: 0, value: OPERATORS[sel.dsoId]?.short || 'ДТЕК ДнЕМ' };
  const streetObj = sel.street && sel.street.id
    ? { id: sel.street.id, value: sel.street.value, cityId: sel.street.cityId, dsoId: sel.street.dsoId }
    : { id: 0, value: F.street.input.value.trim() || `Черга ${sel.queue}`, cityId: cityObj.id, dsoId: sel.dsoId };
  const houseObj = sel.house && sel.house.id
    ? { id: sel.house.id, value: sel.house.value }
    : { id: 0, value: F.house.input.value.trim() };

  if (editingId) places = places.filter((p) => makePlaceId(p) !== editingId);
  const saved = {
    city: cityObj,
    street: streetObj,
    house: houseObj,
    queue: sel.queue,
    dsoId: sel.dsoId,
    label,
  };
  saved.id = makePlaceId(saved);
  upsertPlace(saved);
  dlg.close();
  day = 0;
  render();
  showToast(`Збережено · черга ${sel.queue}`);
};

// ---------- перевірка на сайті ДТЕК (ручна + міст для розширення) ----------
const dtekDlg = $('dtekDlg');

function fullAddressText(p = addr) {
  if (!p) return '';
  const parts = [];
  if (p.city?.value && p.city.value !== 'ДТЕК ДнЕМ' && p.city.value !== 'ЦЕК') parts.push(p.city.value);
  if (p.street?.value && p.street.value !== `Черга ${p.queue}`) parts.push(p.street.value);
  if (p.house?.value) parts.push(p.house.value);
  return parts.join(', ');
}

function setDtekModalState(isOff) {
  dtekModalActive = isOff;
  $('dtekStateOff').setAttribute('aria-selected', String(isOff));
  $('dtekStateOn').setAttribute('aria-selected', String(!isOff));
  $('dtekOffFields').hidden = !isOff;
  $('dtekReasonWrap').hidden = !isOff;
}

function updateExtUI() {
  $('extBadge').hidden = !extReady;
  $('dtekOpenBtn').textContent = extReady ? 'Автоперевірка в ДТЕК ↗' : 'Відкрити в ДТЕК ↗';
  if (extReady) {
    $('dtekHint').innerHTML = 'Розширення підключено: натисни <b>«Автоперевірка в ДТЕК»</b> — воно відкриє сайт, підставить обрану адресу і поверне точний час відновлення прямо сюди.';
  }
}

function openDtekDialog() {
  if (!addr) {
    showToast('Спершу обери адресу або чергу');
    openAddrDialog(null);
    return;
  }
  const addrTxt = fullAddressText(addr);
  $('dtekAddrTitle').textContent = addrTxt || placeShortLabel(addr);
  const op = OPERATORS[addr.dsoId]?.short || 'ДТЕК ДнЕМ';
  $('dtekAddrMeta').textContent = `${op} · черга ${addr.queue}`;
  $('dtekPasteIn').value = '';
  $('dtekPreview').hidden = true;

  const cur = getManualOwn(addr);
  setDtekModalState(cur ? cur.active : true);
  const extractTime = (s) => (/^(\d{1,2}):(\d{2})/.exec(s || '') ? `${pad(+RegExp.$1)}:${RegExp.$2}` : '');
  $('dtekStartIn').value = extractTime(cur?.start);
  $('dtekEndIn').value = extractTime(cur?.end);
  $('dtekReasonIn').value = cur?.reason || '';
  $('dtekClearBtn').hidden = !cur;
  updateExtUI();
  dtekDlg.showModal();
}

function applyDtekResult(payload, source = 'ext') {
  if (!payload || typeof payload.active !== 'boolean') return false;
  const targetPlace = (payload.placeId && places.find((p) => makePlaceId(p) === payload.placeId))
    || (payload.queue && places.find((p) => p.queue === payload.queue))
    || addr;
  if (!targetPlace) return false;
  const pid = makePlaceId(targetPlace);
  const time = (t) => (dtekMs(String(t || '').trim()) == null ? '' : String(t).trim());
  const ts = Date.parse(payload.fetched);   // час із майбутнього не дав би запису застаріти
  const end = time(payload.end);
  manualOwn[pid] = {
    active: payload.active,
    reason: String(payload.reason || '').trim().slice(0, 120),
    start: time(payload.start),
    end,
    queue: String(payload.queue || targetPlace.queue || '').slice(0, 5),
    fetched: new Date(ts > 0 && ts < Date.now() ? ts : Date.now()).toISOString(),
    source,
  };
  saveJSON(MANUAL_OWN_KEY, manualOwn);
  if (addr && makePlaceId(addr) !== pid) setActivePlace(targetPlace);
  day = 0;
  render();
  if (dtekDlg.open) dtekDlg.close();
  showToast(payload.active && end ? `Оновлено · світла немає до ${short(end)}` : (payload.active ? 'Оновлено · світла немає' : 'Оновлено · світло є'));
  return true;
}

function consumeDtekHash() {
  const m = /[#&]dtek=([^&]+)/.exec(location.hash || '');
  if (!m) return;
  try {
    const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '==='.slice((b64.length + 3) % 4);
    const jsonStr = decodeURIComponent(escape(atob(padded)));
    const payload = JSON.parse(jsonStr);
    applyDtekResult(payload, 'ext');
  } catch { /* некоректний хеш */ }
  history.replaceState(null, '', location.pathname + location.search);
}

$('dtekBtn').onclick = () => openDtekDialog();
$('dtekClose').onclick = () => dtekDlg.close();
$('dtekCancelBtn').onclick = () => dtekDlg.close();
$('dtekStateOff').onclick = () => setDtekModalState(true);
$('dtekStateOn').onclick = () => setDtekModalState(false);
dtekDlg.addEventListener('click', (e) => { if (e.target === dtekDlg) dtekDlg.close(); });

$('dtekCopyAddr').onclick = async () => {
  const txt = fullAddressText(addr);
  if (!txt) return showToast('Немає повної адреси для копіювання');
  try { await navigator.clipboard.writeText(txt); showToast('Адресу скопійовано'); } catch { showToast('Не вдалося скопіювати'); }
};

$('dtekOpenBtn').onclick = async () => {
  const txt = fullAddressText(addr);
  if (txt) { try { await navigator.clipboard.writeText(txt); } catch { /* ігноруємо */ } }
  if (extReady && addr) {
    window.postMessage({
      type: 'MOYE_SVITLO_CHECK_DTEK',
      payload: {
        placeId: makePlaceId(addr),
        city: addr.city?.value || '',
        street: addr.street?.value || '',
        house: addr.house?.value || '',
        queue: addr.queue || '',
        dsoId: Number(addr.dsoId || 301),
        returnUrl: location.origin + location.pathname,
      },
    }, '*');
    showToast('Відкриваю ДТЕК та підставляю адресу…');
    return;
  }
  window.open(DTEK_URL, '_blank', 'noopener');
  showToast(txt ? 'Адресу скопійовано — перевір у ДТЕК' : 'Відкрито сайт ДТЕК');
};

$('dtekPasteIn').addEventListener('input', () => {
  const prev = $('dtekPreview');
  const raw = $('dtekPasteIn').value;
  if (!raw.trim()) { prev.hidden = true; return; }
  const parsed = parseDtekText(raw);
  if (!parsed) {
    prev.hidden = false;
    prev.className = 'dtek-preview warn';
    prev.textContent = 'Не знайдено часу чи причини — вкажи час нижче вручну.';
    return;
  }
  setDtekModalState(parsed.active);
  const tOnly = (s) => (/^(\d{1,2}):(\d{2})/.exec(s || '') ? `${pad(+RegExp.$1)}:${RegExp.$2}` : '');
  if (parsed.start) $('dtekStartIn').value = tOnly(parsed.start);
  if (parsed.end) $('dtekEndIn').value = tOnly(parsed.end);
  if (parsed.reason) $('dtekReasonIn').value = parsed.reason;
  prev.hidden = false;
  prev.className = 'dtek-preview';
  prev.textContent = parsed.active
    ? `Розпізнано: ${parsed.reason}${parsed.start ? ` · з ${short(parsed.start)}` : ''}${parsed.end ? ` · до ${short(parsed.end)}` : ''}`
    : 'Розпізнано: світло є (відключень немає)';
});

$('dtekSaveBtn').onclick = () => {
  if (!addr) return;
  const now = kyivNow();
  const toFull = (hhmmStr, rollIfPast) => {
    if (!/^\d{2}:\d{2}$/.test(hhmmStr || '')) return '';
    const [h, m] = hhmmStr.split(':').map(Number);
    const dKey = rollIfPast && (h * 60 + m) < now.mins - 60 ? addDays(now.key, 1) : now.key;
    return `${pad(h)}:${pad(m)} ${ddmm(dKey)}.${dKey.slice(0, 4)}`;
  };
  const payload = dtekModalActive
    ? {
        placeId: makePlaceId(addr),
        active: true,
        reason: $('dtekReasonIn').value.trim() || 'Відключення (з ДТЕК)',
        start: toFull($('dtekStartIn').value, false),
        end: toFull($('dtekEndIn').value, true),
        queue: addr.queue,
        fetched: new Date().toISOString(),
      }
    : {
        placeId: makePlaceId(addr),
        active: false,
        reason: '',
        start: '',
        end: '',
        queue: addr.queue,
        fetched: new Date().toISOString(),
      };
  applyDtekResult(payload, 'user');
};

$('dtekClearBtn').onclick = () => {
  if (!addr) return;
  delete manualOwn[makePlaceId(addr)];
  saveJSON(MANUAL_OWN_KEY, manualOwn);
  dtekDlg.close();
  render();
  showToast('Ручний час скинуто');
};

window.addEventListener('message', (event) => {
  if (event.source !== window || !event.data || typeof event.data !== 'object') return;
  if (event.data.type === 'MOYE_SVITLO_EXT_READY') {
    extReady = true;
    updateExtUI();
  } else if (event.data.type === 'MOYE_SVITLO_DTEK_RESULT') {
    applyDtekResult(event.data.payload, 'ext');
  }
});
window.addEventListener('hashchange', consumeDtekHash);

// ---------- запуск ----------
consumeDtekHash();
render();
loadSchedule().then(freshen);
setInterval(() => { if (!document.hidden && !dlg.open && !queuesDlg.open && !dtekDlg.open) render(); }, 30000);
setInterval(() => { if (!document.hidden && !dlg.open && !queuesDlg.open && !dtekDlg.open) loadSchedule().then(freshen); }, 3 * 60 * 1000);
window.addEventListener('online', () => loadSchedule().then(freshen));
document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); loadSchedule().then(freshen); } });
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
setInterval(tick, 1000);
