'use strict';

const fs = require('node:fs');
const path = require('node:path');

const YASNO_BASE = 'https://app.yasno.ua/api/blackout-service/public/shutdowns';
const DTEK_MIRROR_URLS = [
  { url: 'https://raw.githubusercontent.com/uapowerguardkit/outage-data-ua/main/data/dnipro.json', name: 'uapowerguardkit/outage-data-ua' },
  { url: 'https://raw.githubusercontent.com/cr1ma/dnipro-outages/main/data/dnipro.json', name: 'cr1ma/dnipro-outages' },
];
const DTEK_NOTICE_URL = 'https://raw.githubusercontent.com/mrkaktuz/outages-data/data/dtek-dnem.json';
const REGION_ID = 3;

const OPERATORS = {
  301: { id: 301, name: 'АТ «ДТЕК Дніпровські електромережі»', short: 'ДТЕК ДнЕМ' },
  303: { id: 303, name: 'ПрАТ «ПЕЕМ «ЦЕК»', short: 'ЦЕК' },
};

const STATUS_PRIORITY = {
  EmergencyShutdowns: 4,
  ScheduleApplies: 3,
  NoOutages: 2,
  WaitingForSchedule: 1,
};

const MIRROR_CELL = {
  yes: [0, 0],
  no: [1, 1],
  first: [1, 0],
  second: [0, 1],
  maybe: [0, 0],
  mfirst: [0, 0],
  msecond: [0, 0],
};

const LOOKALIKES = {
  a: 'а', c: 'с', e: 'е', i: 'і', o: 'о', p: 'р', x: 'х', k: 'к', m: 'м', h: 'н', t: 'т', b: 'в', y: 'у',
  A: 'А', C: 'С', E: 'Е', I: 'І', O: 'О', P: 'Р', X: 'Х', K: 'К', M: 'М', H: 'Н', T: 'Т', B: 'В', Y: 'У',
};

const STREET_PREFIX_RE = /(?:^|(?<=[\s,./-]))(?:вулиця|вул\.?|проспект|просп\.?|пр-т|пр\.?|провулок|пров\.?|набережна|наб\.?|бульвар|бул\.?|б-р|площа|пл\.?|тупик|туп\.?|узвіз|шосе|ж\/м|ж-м|житломасив|м-н|мікрорайон)(?=$|[\s,./-])/giu;
const CITY_PREFIX_RE = /^(?:м\.|с\.|смт\.?|с-ще|тг|сільська\s+рада|селищна\s+рада|сщ\/рада|міська\s+рада)\s+/iu;

let cachedCities = null;
let cityById = null;

function loadOblastCities() {
  if (cachedCities) return { cities: cachedCities, byId: cityById };
  try {
    const file = path.join(__dirname, '..', 'data', 'oblast-cities.json');
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    cachedCities = Array.isArray(parsed.cities) ? parsed.cities : [];
  } catch {
    cachedCities = [];
  }
  cityById = new Map();
  for (const c of cachedCities) {
    cityById.set(Number(c.id), c);
    for (const id of c.dso301Ids || []) {
      if (!cityById.has(Number(id))) cityById.set(Number(id), c);
    }
    for (const id of c.dso303Ids || []) {
      if (!cityById.has(Number(id))) cityById.set(Number(id), c);
    }
  }
  return { cities: cachedCities, byId: cityById };
}

function translateLookalikes(text) {
  return String(text || '').replace(/[aceiopxkmhtbyACEIOPXKMHTBY]/g, (ch) => LOOKALIKES[ch] || ch);
}

function normalizeText(text) {
  return String(text || '').replace(/[’ʼ`ʹ]/g, "'").trim().replace(/\s+/g, ' ');
}

function normalizeCitySearch(text) {
  return translateLookalikes(normalizeText(text))
    .toLowerCase()
    .replace(/["«»]/g, '')
    .replace(CITY_PREFIX_RE, '')
    .trim()
    .replace(/підгородне|подгороднее|подгородное/g, 'підгороднє');
}

function stripStreetPrefixes(rawQuery) {
  return normalizeText(rawQuery).replace(STREET_PREFIX_RE, ' ').replace(/,/g, ' ').trim().replace(/\s+/g, ' ');
}

function extractStreetQueries(rawQuery) {
  const stripped = stripStreetPrefixes(rawQuery);
  const rawTokens = stripped.split(/[\s,./]+/);
  const seen = new Set();
  const tokens = [];
  for (const tok of rawTokens) {
    const clean = tok.replace(/^[-'"]+|[-'"]+$/g, '');
    if (clean.length >= 3 && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      tokens.push(clean);
    }
  }
  if (tokens.length) {
    tokens.sort((a, b) => b.length - a.length);
    return tokens.slice(0, 2);
  }
  const fallback = stripped.replace(/^[\s-'"]+|[\s-'"]+$/g, '');
  if (fallback.length >= 2) return [fallback];
  const rawClean = normalizeText(rawQuery);
  return rawClean.length >= 2 ? [rawClean] : [];
}

function streetMatchesTokens(streetValue, rawQuery) {
  const stripped = stripStreetPrefixes(rawQuery);
  if (!stripped) return true;
  const haystack = translateLookalikes(normalizeText(streetValue)).toLowerCase();
  const tokens = stripped
    .split(/[\s,./]+/)
    .map((t) => translateLookalikes(t.replace(/^[-'"]+|[-'"]+$/g, '')).toLowerCase())
    .filter((t) => t.length >= 2);
  if (!tokens.length) return true;
  return tokens.every((t) => haystack.includes(t));
}

function naturalHouseKey(val) {
  const m = /^(\d+)\s*(.*)$/.exec(String(val || '').trim());
  if (m) return [0, Number(m[1]), m[2].toLowerCase()];
  return [1, 0, String(val || '').toLowerCase()];
}

function compareHouseItems(a, b) {
  const ka = naturalHouseKey(a.value);
  const kb = naturalHouseKey(b.value);
  if (ka[0] !== kb[0]) return ka[0] - kb[0];
  if (ka[1] !== kb[1]) return ka[1] - kb[1];
  return ka[2].localeCompare(kb[2], 'uk');
}

async function fetchJsonRetry(url, timeoutMs = 10000) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'MoyeSvitloVercel/2.1' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (resp.status >= 500 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      if (!resp.ok) return { status: resp.status, data: null };
      return { status: resp.status, data: await resp.json() };
    } catch (err) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      throw err;
    }
  }
  return { status: 502, data: null };
}

function slotsTo48(slots, outageVal = 1) {
  const arr = new Array(48).fill(0);
  if (!Array.isArray(slots)) return arr;
  for (const s of slots) {
    if (!s || s.type !== 'Definite') continue;
    const start = Math.max(0, Math.min(1440, Number(s.start) || 0));
    const end = Math.max(0, Math.min(1440, Number(s.end) || 0));
    if (end <= start) continue;
    for (let i = 0; i < 48; i++) {
      if (start < (i + 1) * 30 && end > i * 30) arr[i] = outageVal;
    }
  }
  return arr;
}

function sortQueues(queues) {
  return [...new Set(queues)].sort((a, b) => {
    const [a1, a2 = '0'] = String(a).split('.');
    const [b1, b2 = '0'] = String(b).split('.');
    return Number(a1) - Number(b1) || Number(a2) - Number(b2);
  });
}

function formatKyivDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Kyiv',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d)) {
    parts[p.type] = p.value;
  }
  return `${parts.day}.${parts.month}.${parts.year} ${parts.hour}:${parts.minute}`;
}

function kyivDateKey(dateObj = new Date()) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(dateObj)) {
    parts[p.type] = p.value;
  }
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function pickStatus(current, candidate) {
  if (!candidate) return current;
  if (!current) return candidate;
  return (STATUS_PRIORITY[candidate] || 0) >= (STATUS_PRIORITY[current] || 0) ? candidate : current;
}

function hasAnyOutage(dayQueues) {
  if (!dayQueues || typeof dayQueues !== 'object') return false;
  return Object.values(dayQueues).some((arr) => Array.isArray(arr) && arr.some((v) => v === 1));
}

function normalizeYasnoOperator(dsoId, plannedRaw, probableRaw) {
  const meta = OPERATORS[dsoId] || { id: dsoId, name: `ОСР ${dsoId}`, short: `DSO ${dsoId}` };
  const days = {};
  const dayMeta = {};
  const statuses = {};
  const allQueues = new Set();
  let latestMs = 0;

  if (plannedRaw && typeof plannedRaw === 'object') {
    for (const [queue, payload] of Object.entries(plannedRaw)) {
      if (!payload || typeof payload !== 'object') continue;
      const q = String(queue).trim();
      allQueues.add(q);
      if (payload.updatedOn) {
        const ms = Date.parse(payload.updatedOn);
        if (ms > latestMs) latestMs = ms;
      }
      for (const dk of ['today', 'tomorrow']) {
        const block = payload[dk];
        if (!block || typeof block !== 'object') continue;
        const dateStr = String(block.date || '').slice(0, 10);
        if (!dateStr) continue;
        const status = String(block.status || '');
        if (status) statuses[dateStr] = pickStatus(statuses[dateStr], status);
        const slots = Array.isArray(block.slots) ? block.slots : [];
        const hasDefinite = slots.some((s) => s && s.type === 'Definite');
        // Never emit fake 48-zero arrays when EmergencyShutdowns or WaitingForSchedule returns empty slots.
        if (status === 'ScheduleApplies' || status === 'NoOutages' || hasDefinite) {
          if (!days[dateStr]) days[dateStr] = {};
          days[dateStr][q] = slotsTo48(slots, 1);
          dayMeta[dateStr] = 'yasno';
        }
      }
    }
  }

  const probable = {};
  const groupsMap = probableRaw?.[String(REGION_ID)]?.dsos?.[String(dsoId)]?.groups;
  if (groupsMap && typeof groupsMap === 'object') {
    for (const [queue, gdata] of Object.entries(groupsMap)) {
      const q = String(queue).trim();
      allQueues.add(q);
      const rawSlots = gdata?.slots || {};
      const wk = {};
      for (let wd = 0; wd < 7; wd++) {
        wk[String(wd)] = slotsTo48(rawSlots[String(wd)], 2);
      }
      probable[q] = wk;
    }
  }

  const updated = latestMs ? formatKyivDateTime(new Date(latestMs).toISOString()) : '';
  return {
    id: meta.id,
    name: meta.name,
    short: meta.short,
    queues: sortQueues(allQueues),
    updated,
    days,
    dayMeta,
    statuses,
    probable,
  };
}

function parseMirrorFact(raw, sourceName) {
  if (!raw || typeof raw !== 'object') return null;
  const days = {};
  const factData = raw.fact?.data;
  if (factData && typeof factData === 'object') {
    for (const [ts, groups] of Object.entries(factData)) {
      const numTs = Number(ts);
      if (!Number.isFinite(numTs) || !groups || typeof groups !== 'object') continue;
      const dateStr = kyivDateKey(new Date(numTs * 1000));
      const dayQueues = {};
      for (const [groupKey, cells] of Object.entries(groups)) {
        if (!cells || typeof cells !== 'object') continue;
        const q = String(groupKey).replace(/^GPV/, '').trim();
        const slots = [];
        for (let h = 1; h <= 24; h++) {
          const pair = MIRROR_CELL[cells[String(h)] || 'yes'] || [0, 0];
          slots.push(pair[0], pair[1]);
        }
        dayQueues[q] = slots;
      }
      if (Object.keys(dayQueues).length && hasAnyOutage(dayQueues)) {
        days[dateStr] = Object.fromEntries(sortQueues(Object.keys(dayQueues)).map((q) => [q, dayQueues[q]]));
      }
    }
  }

  const attText = typeof raw.attention?.text === 'string' ? raw.attention.text.trim() : '';
  const updatedIso = String(raw.lastUpdated || '');
  const notice = attText
    ? {
        text: attText,
        fetchedAt: updatedIso,
        sourceUpdatedAt: formatKyivDateTime(updatedIso) || String(raw.fact?.update || ''),
        sourceUrl: 'https://www.dtek-dnem.com.ua/ua/shutdowns',
        attribution: sourceName,
      }
    : null;

  return {
    days,
    notice,
    updated: formatKyivDateTime(updatedIso) || String(raw.fact?.update || ''),
    sourceName,
  };
}

async function fetchDtekMirror() {
  let bestDays = {};
  let bestNotice = null;
  let bestUpdated = '';
  let bestSource = '';

  for (const src of DTEK_MIRROR_URLS) {
    try {
      const { status, data } = await fetchJsonRetry(src.url, 6000);
      if (status !== 200 || !data) continue;
      const parsed = parseMirrorFact(data, src.name);
      if (!parsed) continue;
      if (!Object.keys(bestDays).length && Object.keys(parsed.days).length) {
        bestDays = parsed.days;
        bestUpdated = parsed.updated;
        bestSource = parsed.sourceName;
      }
      if (!bestNotice && parsed.notice) {
        bestNotice = parsed.notice;
      }
      if (Object.keys(bestDays).length && bestNotice) break;
    } catch {
      /* try next mirror */
    }
  }

  return Object.keys(bestDays).length || bestNotice
    ? { days: bestDays, notice: bestNotice, updated: bestUpdated, sourceName: bestSource }
    : null;
}

function isNoticeFresh(fetchedAt, sourceUpdatedAt, maxAgeHours = 36) {
  const candidates = [fetchedAt];
  if (sourceUpdatedAt && /^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/.test(sourceUpdatedAt)) {
    const [d, t] = sourceUpdatedAt.split(' ');
    const [dd, mm, yyyy] = d.split('.');
    candidates.push(`${yyyy}-${mm}-${dd}T${t}:00+02:00`);
  }
  const now = Date.now();
  for (const c of candidates) {
    const ms = Date.parse(c || '');
    if (Number.isFinite(ms) && now - ms <= maxAgeHours * 3600 * 1000) return true;
  }
  return false;
}

async function fetchLiveNotice() {
  try {
    const { status, data } = await fetchJsonRetry(DTEK_NOTICE_URL, 6000);
    if (status === 200 && data?.notice?.text) {
      const fetchedAt = String(data.notice.fetchedAt || '');
      const sourceUpdatedAt = String(data.status?.sourceUpdatedAt || '');
      if (!isNoticeFresh(fetchedAt, sourceUpdatedAt, 36)) return null;
      return {
        text: String(data.notice.text).trim(),
        fetchedAt,
        sourceUpdatedAt,
        sourceUrl: 'https://www.dtek-dnem.com.ua/ua/shutdowns',
        attribution: 'mrkaktuz/outages-data (CC BY 4.0)',
      };
    }
  } catch {
    /* ignore notice error */
  }
  return null;
}

function loadBundledFallbackDay(dateKey) {
  const root = path.join(__dirname, '..');
  for (const rel of ['data/schedule.json', 'data/history.json']) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
      const rawDay = rel.endsWith('history.json')
        ? parsed?.days?.[dateKey]
        : (parsed?.operators?.['301']?.days?.[dateKey] || parsed?.days?.[dateKey]);
      if (!rawDay || typeof rawDay !== 'object') continue;
      const out = {};
      for (const [q, val] of Object.entries(rawDay)) {
        if (typeof val === 'string' && val.length === 48) {
          out[q] = [...val].map((ch) => (ch === '1' ? 1 : 0));
        } else if (Array.isArray(val) && val.length === 48) {
          out[q] = val.map((v) => (v === 1 ? 1 : 0));
        }
      }
      if (hasAnyOutage(out)) {
        return Object.fromEntries(sortQueues(Object.keys(out)).map((q) => [q, out[q]]));
      }
    } catch {
      /* ignore missing/invalid fallback file */
    }
  }
  return null;
}

async function getSchedulePayload() {
  const [p301, prob301, p303, prob303, mirror, mrkNotice] = await Promise.all([
    fetchJsonRetry(`${YASNO_BASE}/regions/${REGION_ID}/dsos/301/planned-outages`).catch(() => ({ data: null })),
    fetchJsonRetry(`${YASNO_BASE}/probable-outages?regionId=${REGION_ID}&dsoId=301`).catch(() => ({ data: null })),
    fetchJsonRetry(`${YASNO_BASE}/regions/${REGION_ID}/dsos/303/planned-outages`).catch(() => ({ data: null })),
    fetchJsonRetry(`${YASNO_BASE}/probable-outages?regionId=${REGION_ID}&dsoId=303`).catch(() => ({ data: null })),
    fetchDtekMirror(),
    fetchLiveNotice(),
  ]);

  const op301 = normalizeYasnoOperator(301, p301?.data, prob301?.data);
  if (mirror?.days) {
    for (const [dateStr, dayQueues] of Object.entries(mirror.days)) {
      if (!op301.days[dateStr] || !Object.keys(op301.days[dateStr]).length) {
        op301.days[dateStr] = dayQueues;
        op301.dayMeta[dateStr] = op301.statuses[dateStr] === 'EmergencyShutdowns' ? 'reference_gpv' : 'mirror_fact';
        for (const q of Object.keys(dayQueues)) {
          if (!op301.queues.includes(q)) op301.queues.push(q);
        }
      }
    }
    op301.queues = sortQueues(op301.queues);
    if (!op301.updated && mirror.updated) op301.updated = mirror.updated;
  }

  const todayKey = kyivDateKey();
  if (!op301.days[todayKey] || !Object.keys(op301.days[todayKey]).length) {
    const fallbackDay = loadBundledFallbackDay(todayKey);
    if (fallbackDay) {
      op301.days[todayKey] = fallbackDay;
      op301.dayMeta[todayKey] = 'reference_gpv';
      op301.queues = sortQueues([...op301.queues, ...Object.keys(fallbackDay)]);
    }
  }

  const operators = { 301: op301 };
  if (p303?.data || prob303?.data) {
    operators['303'] = normalizeYasnoOperator(303, p303?.data, prob303?.data);
  }

  const notice = mirror?.notice || mrkNotice || null;
  const mode = p301?.data ? 'live' : (mirror?.days && Object.keys(mirror.days).length ? 'mirror' : 'fallback');

  return {
    source: YASNO_BASE,
    mode,
    dtek_updated: op301.updated,
    dtek_notice: notice,
    days: op301.days,
    dayMeta: op301.dayMeta,
    statuses: op301.statuses,
    probable: op301.probable,
    operators,
  };
}

function searchLocalCities(query) {
  const { cities } = loadOblastCities();
  const qNorm = normalizeCitySearch(query);
  if (!qNorm) return cities.slice(0, 30);

  const scored = [];
  cities.forEach((c, idx) => {
    const cands = [c.value, ...(c.aliases || [])];
    let best = null;
    for (const cand of cands) {
      const cn = normalizeCitySearch(cand);
      if (cn === qNorm) {
        best = 0;
        break;
      }
      if (cn.startsWith(qNorm)) {
        best = best === null ? 1 : Math.min(best, 1);
      } else if (cn.includes(qNorm) || translateLookalikes(normalizeText(cand)).toLowerCase().includes(qNorm)) {
        best = best === null ? 2 : Math.min(best, 2);
      }
    }
    if (best !== null) scored.push([best, idx, c]);
  });
  scored.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return scored.slice(0, 30).map((x) => x[2]);
}

function parseCsvInts(raw, limit) {
  if (!raw) return [];
  const out = [];
  for (const part of String(raw).split(',')) {
    const n = Number(part.trim());
    if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n);
    if (out.length >= limit) break;
  }
  return out;
}

async function searchLiveStreets(cityId, rawQuery, dsoFilter = 'all', csv301 = '', csv303 = '') {
  const queries = extractStreetQueries(rawQuery);
  if (!queries.length) return [];

  const { byId } = loadOblastCities();
  const entry = byId.get(Number(cityId));
  let ids301 = parseCsvInts(csv301, 3);
  let ids303 = parseCsvInts(csv303, 2);

  if (!ids301.length && !ids303.length) {
    if (entry) {
      ids301 = (entry.dso301Ids || []).slice(0, 3).map(Number);
      ids303 = (entry.dso303Ids || []).slice(0, 2).map(Number);
    } else {
      ids301 = [Number(cityId) || 6];
      ids303 = [Number(cityId) || 6];
    }
  }
  if (dsoFilter === '301') ids303 = [];
  else if (dsoFilter === '303') ids301 = [];

  const primary = queries[0];
  const alt = translateLookalikes(primary);
  const variants = alt !== primary ? [primary, alt] : [primary];

  const reqs = [];
  for (const cid of ids301) {
    for (const qv of variants) reqs.push({ dsoId: 301, cid, qv });
  }
  for (const cid of ids303) {
    for (const qv of variants) reqs.push({ dsoId: 303, cid, qv });
  }

  const results = await Promise.all(
    reqs.map(async ({ dsoId, cid, qv }) => {
      const qs = new URLSearchParams({ regionId: String(REGION_ID), cityId: String(cid), dsoId: String(dsoId), query: qv });
      try {
        const res = await fetchJsonRetry(`${YASNO_BASE}/addresses/v2/streets?${qs}`);
        return { dsoId, cid, rows: res.status === 200 && Array.isArray(res.data) ? res.data : [] };
      } catch {
        return { dsoId, cid, rows: [] };
      }
    }),
  );

  const dedup = new Map();
  for (const { dsoId, cid, rows } of results) {
    const meta = OPERATORS[dsoId];
    for (const row of rows) {
      if (!row || row.id == null || !row.value) continue;
      const val = String(row.value).trim();
      if (!streetMatchesTokens(val, rawQuery)) continue;
      const key = `${dsoId}:${row.id}`;
      if (!dedup.has(key)) {
        dedup.set(key, {
          id: Number(row.id),
          cityId: cid,
          value: val,
          dsoId,
          dsoShort: meta.short,
          dsoName: meta.name,
        });
      }
    }
  }

  const strippedCf = translateLookalikes(stripStreetPrefixes(rawQuery)).toLowerCase();
  return [...dedup.values()].sort((a, b) => {
    const ac = a.value.toLowerCase();
    const bc = b.value.toLowerCase();
    const aCorner = ac.startsWith('ріг ') ? 1 : 0;
    const bCorner = bc.startsWith('ріг ') ? 1 : 0;
    if (aCorner !== bCorner) return aCorner - bCorner;
    const aPre = strippedCf && stripStreetPrefixes(a.value).toLowerCase().startsWith(strippedCf) ? 0 : 1;
    const bPre = strippedCf && stripStreetPrefixes(b.value).toLowerCase().startsWith(strippedCf) ? 0 : 1;
    if (aPre !== bPre) return aPre - bPre;
    if (a.dsoId !== b.dsoId) return a.dsoId === 301 ? -1 : 1;
    return ac.localeCompare(bc, 'uk');
  });
}

async function searchLiveHouses(cityId, dsoId, streetId, rawQuery) {
  const normQ = translateLookalikes(normalizeText(rawQuery));
  const candidates = [normQ];
  const compact = normQ.replace(/[\s/]+/g, '');
  if (compact && !candidates.includes(compact)) candidates.push(compact);
  if (normQ.includes('/')) {
    const head = normQ.split('/', 1)[0].trim();
    if (head && !candidates.includes(head)) candidates.push(head);
  }

  for (const q of candidates) {
    const qs = new URLSearchParams({
      regionId: String(REGION_ID),
      cityId: String(cityId),
      dsoId: String(dsoId),
      streetId: String(streetId),
      query: q,
    });
    const res = await fetchJsonRetry(`${YASNO_BASE}/addresses/v2/houses?${qs}`);
    if (res.status === 200 && Array.isArray(res.data) && res.data.length) {
      return res.data
        .filter((r) => r && r.id != null && r.value)
        .map((r) => ({ id: Number(r.id), value: String(r.value).trim() }))
        .sort(compareHouseItems);
    }
  }
  return [];
}

async function resolveLiveGroup(cityId, dsoId, streetId, houseId) {
  const qs = new URLSearchParams({
    regionId: String(REGION_ID),
    cityId: String(cityId),
    dsoId: String(dsoId),
    streetId: String(streetId),
    houseId: String(houseId),
  });
  const res = await fetchJsonRetry(`${YASNO_BASE}/addresses/v2/group?${qs}`);
  const meta = OPERATORS[Number(dsoId)] || { id: Number(dsoId), short: `DSO ${dsoId}`, name: `ОСР ${dsoId}` };
  if (res.status === 404 || !res.data || res.data.group == null || res.data.subgroup == null) {
    return { queue: null, notFound: true, dsoId: Number(dsoId), dsoShort: meta.short, dsoName: meta.name };
  }
  return {
    group: res.data.group,
    subgroup: res.data.subgroup,
    queue: `${res.data.group}.${res.data.subgroup}`,
    notFound: false,
    dsoId: Number(dsoId),
    dsoShort: meta.short,
    dsoName: meta.name,
  };
}

function setCorsAndCache(res, sMaxAge = 0) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (sMaxAge > 0) {
    res.setHeader('Cache-Control', `public, s-maxage=${sMaxAge}, stale-while-revalidate=60`);
  } else {
    res.setHeader('Cache-Control', 'no-store');
  }
}

module.exports = {
  loadOblastCities,
  extractStreetQueries,
  searchLocalCities,
  getSchedulePayload,
  searchLiveStreets,
  searchLiveHouses,
  resolveLiveGroup,
  setCorsAndCache,
};
