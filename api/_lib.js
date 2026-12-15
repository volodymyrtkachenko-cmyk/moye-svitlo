'use strict';

const fs = require('node:fs');
const path = require('node:path');

const YASNO_BASE = 'https://app.yasno.ua/api/blackout-service/public/shutdowns';
const DTEK_NOTICE_URL = 'https://raw.githubusercontent.com/mrkaktuz/outages-data/data/dtek-dnem.json';
const REGION_ID = 3;

const OPERATORS = {
  301: { id: 301, name: 'АТ «ДТЕК Дніпровські електромережі»', short: 'ДТЕК ДнЕМ' },
  303: { id: 303, name: 'ПрАТ «ПЕЕМ «ЦЕК»', short: 'ЦЕК' },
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

function normalizeYasnoOperator(dsoId, plannedRaw, probableRaw) {
  const meta = OPERATORS[dsoId] || { id: dsoId, name: `ОСР ${dsoId}`, short: `DSO ${dsoId}` };
  const days = {};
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
        if (status) statuses[dateStr] = status;
        const slots = Array.isArray(block.slots) ? block.slots : [];
        if (status !== 'WaitingForSchedule' || slots.length > 0) {
          if (!days[dateStr]) days[dateStr] = {};
          days[dateStr][q] = slotsTo48(slots, 1);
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
    statuses,
    probable,
  };
}

async function fetchLiveNotice() {
  try {
    const { status, data } = await fetchJsonRetry(DTEK_NOTICE_URL, 6000);
    if (status === 200 && data?.notice?.text) {
      return {
        text: String(data.notice.text).trim(),
        fetchedAt: String(data.notice.fetchedAt || ''),
        sourceUpdatedAt: String(data.status?.sourceUpdatedAt || ''),
        sourceUrl: 'https://www.dtek-dnem.com.ua/ua/shutdowns',
        attribution: 'mrkaktuz/outages-data (CC BY 4.0)',
      };
    }
  } catch {
    /* ignore notice error */
  }
  return null;
}

async function getSchedulePayload() {
  const [p301, prob301, p303, prob303, notice] = await Promise.all([
    fetchJsonRetry(`${YASNO_BASE}/regions/${REGION_ID}/dsos/301/planned-outages`),
    fetchJsonRetry(`${YASNO_BASE}/probable-outages?regionId=${REGION_ID}&dsoId=301`).catch(() => ({ data: null })),
    fetchJsonRetry(`${YASNO_BASE}/regions/${REGION_ID}/dsos/303/planned-outages`).catch(() => ({ data: null })),
    fetchJsonRetry(`${YASNO_BASE}/probable-outages?regionId=${REGION_ID}&dsoId=303`).catch(() => ({ data: null })),
    fetchLiveNotice(),
  ]);

  const op301 = normalizeYasnoOperator(301, p301.data, prob301.data);
  const operators = { 301: op301 };
  if (p303?.data) operators['303'] = normalizeYasnoOperator(303, p303.data, prob303.data);

  return {
    source: YASNO_BASE,
    mode: 'live',
    dtek_updated: op301.updated,
    dtek_notice: notice,
    days: op301.days,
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
