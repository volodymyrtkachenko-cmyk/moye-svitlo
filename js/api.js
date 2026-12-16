import { parseDtekTimestamp, sortQueueList } from './time.js';

const DTEK_LIVE_FEED_URL = 'https://raw.githubusercontent.com/mrkaktuz/outages-data/data/dtek-dnem.json';

let apiMode = 'unknown'; // 'live' | 'static' | 'offline'
let apiBaseUrl = '';
let snapshotPromise = null;
let citiesPromise = null;

const LOOKALIKE_MAP = {
  a: 'а', c: 'с', e: 'е', i: 'і', o: 'о', p: 'р', x: 'х', k: 'к', m: 'м', h: 'н', t: 'т', b: 'в', y: 'у',
};

const DTEK_CELL = {
  yes: [0, 0],
  no: [1, 1],
  first: [1, 0],
  second: [0, 1],
  maybe: [2, 2],
  mfirst: [2, 0],
  msecond: [0, 2],
};

// На GitHub Pages немає серверних функцій, тому за замовчуванням ходимо на власний деплой у Vercel.
const DEFAULT_REMOTE_API = 'https://moye-svitlo.vercel.app';

function defaultApiBaseUrl() {
  const host = typeof location !== 'undefined' ? location.hostname : '';
  return host.endsWith('.github.io') ? DEFAULT_REMOTE_API : '';
}

export function setApiBaseUrl(url) {
  apiBaseUrl = String(url || '').trim().replace(/\/+$/, '') || defaultApiBaseUrl();
}

export function getApiBaseUrl() {
  return apiBaseUrl;
}

function apiUrl(path) {
  const clean = String(path || '').replace(/^\/+/, '');
  return apiBaseUrl ? `${apiBaseUrl}/${clean}` : clean;
}

export function normalizeLookalikes(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/[’ʼ`ʹ]/g, "'")
    .replace(/[aceiopxkmhtby]/g, (ch) => LOOKALIKE_MAP[ch] || ch);
}

export function normalizeCityKey(str) {
  return normalizeLookalikes(str)
    .replace(/["«»]/g, '')
    .replace(/^(?:м\.|с\.|смт\.?|с-ще|тг|сільська\s+рада|селищна\s+рада|сщ\/рада|міська\s+рада)\s+/iu, '')
    .trim()
    .replace(/підгородне|подгороднее|подгородное/g, 'підгороднє');
}

export function getApiMode() {
  return apiMode;
}

async function fetchWithTimeout(url, ms = 3500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { cache: 'no-store', signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeSchedulePayload(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.operators && raw.operators['301']) {
    return raw;
  }
  const days = raw.days || {};
  const firstDay = Object.values(days)[0] || {};
  const queues = sortQueueList(Object.keys(firstDay));
  const statuses = {};
  for (const d of Object.keys(days)) statuses[d] = 'ScheduleApplies';
  return {
    source: raw.source || '',
    dtek_updated: raw.dtek_updated || '',
    dtek_notice: raw.dtek_notice || null,
    days,
    statuses,
    probable: raw.probable || {},
    operators: {
      '301': {
        id: 301,
        name: 'АТ «ДТЕК Дніпровські електромережі»',
        short: 'ДТЕК ДнЕМ',
        queues,
        updated: raw.dtek_updated || '',
        days,
        statuses,
        probable: raw.probable || {},
      },
    },
    fetched: raw.fetched || '',
  };
}

function parseDtekRawFact(rawFact) {
  if (!rawFact || typeof rawFact.data !== 'object') return null;
  const days = {};
  const fmtDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  for (const [tsKey, groupMap] of Object.entries(rawFact.data)) {
    const tsNum = Number(tsKey);
    if (!Number.isFinite(tsNum) || !groupMap || typeof groupMap !== 'object') continue;
    const dateKey = fmtDate.format(new Date(tsNum > 1e12 ? tsNum : tsNum * 1000));
    const dayObj = {};
    for (const [grp, cells] of Object.entries(groupMap)) {
      if (!cells || typeof cells !== 'object') continue;
      const slots = [];
      for (let h = 1; h <= 24; h++) {
        const pair = DTEK_CELL[cells[String(h)] || 'yes'] || [0, 0];
        slots.push(pair[0], pair[1]);
      }
      dayObj[grp.replace(/^GPV/, '')] = slots;
    }
    if (Object.keys(dayObj).length) days[dateKey] = dayObj;
  }
  return {
    update: String(rawFact.update || ''),
    days,
  };
}

export async function fetchDtekLiveFeed() {
  try {
    const r = await fetchWithTimeout(DTEK_LIVE_FEED_URL, 4500);
    if (!r.ok) return null;
    const raw = await r.json();
    const noticeText = String(raw?.notice?.text || '').trim();
    const dtekNotice = noticeText
      ? {
          text: noticeText,
          fetchedAt: String(raw.notice.fetchedAt || ''),
          sourceUpdatedAt: String(raw.status?.sourceUpdatedAt || raw.raw?.fact?.update || ''),
          sourceUrl: 'https://www.dtek-dnem.com.ua/ua/shutdowns',
          attribution: 'mrkaktuz/outages-data (CC BY 4.0)',
        }
      : null;
    const fact = parseDtekRawFact(raw?.raw?.fact);
    return { dtek_notice: dtekNotice, fact };
  } catch {
    return null;
  }
}

export async function fetchSchedule() {
  let payload = null;
  let liveNoticePromise = null;

  try {
    const r = await fetchWithTimeout(apiUrl('api/schedule'), 3000);
    if (r.ok) {
      const data = normalizeSchedulePayload(await r.json());
      if (data) {
        apiMode = data.mode === 'fallback' ? 'static' : 'live';
        payload = data;
      }
    }
  } catch {
    /* статичний або GitHub Pages режим */
  }

  if (!payload) {
    liveNoticePromise = fetchDtekLiveFeed();
    try {
      const r = await fetch('data/schedule.json', { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      const data = normalizeSchedulePayload(await r.json());
      if (!data) throw new Error('Bad schedule schema');
      apiMode = 'static';
      payload = data;
    } catch {
      apiMode = 'offline';
      return null;
    }
  } else if (!payload.dtek_notice) {
    liveNoticePromise = fetchDtekLiveFeed();
  }

  if (liveNoticePromise) {
    const feed = await liveNoticePromise;
    if (feed?.dtek_notice) {
      payload.dtek_notice = feed.dtek_notice;
    }
    if (feed?.fact && Object.keys(feed.fact.days || {}).length) {
      const currentMs = parseDtekTimestamp(payload.dtek_updated) || 0;
      const feedMs = parseDtekTimestamp(feed.fact.update) || 0;
      if (feedMs > currentMs) {
        payload.dtek_updated = feed.fact.update;
        payload.days = { ...payload.days, ...feed.fact.days };
        if (payload.operators?.['301']) {
          payload.operators['301'].updated = feed.fact.update;
          payload.operators['301'].days = { ...payload.operators['301'].days, ...feed.fact.days };
        }
      }
    }
  }

  return payload;
}

export async function loadOblastCities() {
  if (!citiesPromise) {
    citiesPromise = fetch('data/oblast-cities.json')
      .then((r) => (r.ok ? r.json() : { cities: [] }))
      .then((d) => (Array.isArray(d.cities) ? d.cities : []))
      .catch(() => []);
  }
  return citiesPromise;
}

async function loadSnapshot() {
  if (!snapshotPromise) {
    snapshotPromise = fetch('data/dnipro-addresses.json')
      .then((r) => (r.ok ? r.json() : { streets: [] }))
      .catch(() => ({ streets: [] }));
  }
  return snapshotPromise;
}

export async function searchCities(query = '') {
  const cities = await loadOblastCities();
  const qNorm = normalizeCityKey(query);

  if (cities.length) {
    if (!qNorm) return cities.slice(0, 30);
    const scored = [];
    cities.forEach((c, idx) => {
      const cands = [c.value, ...(c.aliases || [])];
      let best = null;
      for (const cand of cands) {
        const cn = normalizeCityKey(cand);
        if (cn === qNorm) {
          best = 0;
          break;
        }
        if (cn.startsWith(qNorm)) {
          best = best === null ? 1 : Math.min(best, 1);
        } else if (cn.includes(qNorm) || normalizeLookalikes(cand).includes(qNorm)) {
          best = best === null ? 2 : Math.min(best, 2);
        }
      }
      if (best !== null) scored.push([best, idx, c]);
    });
    scored.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return scored.slice(0, 30).map((x) => x[2]);
  }

  if (apiMode === 'live') {
    try {
      const r = await fetchWithTimeout(apiUrl(`api/cities?q=${encodeURIComponent(query)}`), 4000);
      if (r.ok) {
        const json = await r.json();
        if (Array.isArray(json.items)) return json.items;
      }
    } catch {
      /* fallback below */
    }
  }
  return [{ id: 6, value: 'м. Дніпро', dso301Ids: [6], dso303Ids: [6], aliases: [] }];
}

export async function searchStreets(cityOrId, query) {
  const clean = String(query || '').trim();
  if (clean.length < 2) return { items: [], mode: apiMode };

  const cityObj = typeof cityOrId === 'object' && cityOrId
    ? cityOrId
    : { id: Number(cityOrId) || 6, dso301Ids: [Number(cityOrId) || 6], dso303Ids: [Number(cityOrId) || 6] };

  if (apiMode === 'live') {
    try {
      const qs = new URLSearchParams({
        cityId: String(cityObj.id || 6),
        q: clean,
        dso: 'all',
      });
      if (Array.isArray(cityObj.dso301Ids) && cityObj.dso301Ids.length) {
        qs.set('cityIds301', cityObj.dso301Ids.slice(0, 3).join(','));
      }
      if (Array.isArray(cityObj.dso303Ids) && cityObj.dso303Ids.length) {
        qs.set('cityIds303', cityObj.dso303Ids.slice(0, 2).join(','));
      }
      const r = await fetchWithTimeout(apiUrl(`api/streets?${qs}`), 7000);
      if (r.ok) {
        const json = await r.json();
        return { items: Array.isArray(json.items) ? json.items : [], mode: 'live' };
      }
    } catch {
      /* fallback to snapshot */
    }
  }

  const snap = await loadSnapshot();
  const cityIds = new Set([
    Number(cityObj.id || 6),
    ...(cityObj.dso301Ids || []).map(Number),
    ...(cityObj.dso303Ids || []).map(Number),
  ]);

  const norm = normalizeLookalikes(clean)
    .replace(/\b(вул|вулиця|просп|проспект|пр-т|пр|пров|провулок|наб|набережна|бул|бульвар|ж\/м|ж-м|пл|площа)\.?/g, '')
    .trim();
  const tokens = norm.split(/[\s,./]+/).filter((t) => t.length >= 2);
  if (!tokens.length) return { items: [], mode: 'static' };

  const items = (snap.streets || [])
    .filter((s) => {
      const scid = Number(s.cityId || 6);
      if (!cityIds.has(scid)) return false;
      const hay = normalizeLookalikes(s.value);
      return tokens.every((t) => hay.includes(t));
    })
    .slice(0, 24);

  return { items, mode: 'static' };
}

export async function searchHouses(cityId, dsoId, streetId, query = '') {
  if (apiMode === 'live') {
    try {
      const qs = new URLSearchParams({
        cityId: String(cityId || 6),
        dsoId: String(dsoId || 301),
        streetId: String(streetId),
        q: query,
      });
      const r = await fetchWithTimeout(apiUrl(`api/houses?${qs}`), 6500);
      if (r.ok) {
        const json = await r.json();
        return Array.isArray(json.items) ? json.items : [];
      }
    } catch {
      /* fallback to snapshot */
    }
  }

  const snap = await loadSnapshot();
  const street = (snap.streets || []).find(
    (s) => Number(s.id) === Number(streetId) && Number(s.dsoId) === Number(dsoId),
  );
  if (!street) return [];
  const normQ = normalizeLookalikes(query);
  const houses = street.houses || [];
  if (!normQ) return houses;
  return houses.filter((h) => normalizeLookalikes(h.value).includes(normQ));
}

export async function resolveGroup(cityId, dsoId, streetId, houseId) {
  if (apiMode === 'live') {
    try {
      const qs = new URLSearchParams({
        cityId: String(cityId || 6),
        dsoId: String(dsoId || 301),
        streetId: String(streetId),
        houseId: String(houseId),
      });
      const r = await fetchWithTimeout(apiUrl(`api/group?${qs}`), 6500);
      if (r.ok) {
        return await r.json();
      }
    } catch {
      /* fallback to snapshot */
    }
  }

  const snap = await loadSnapshot();
  const street = (snap.streets || []).find(
    (s) => Number(s.id) === Number(streetId) && Number(s.dsoId) === Number(dsoId),
  );
  const house = street?.houses?.find((h) => Number(h.id) === Number(houseId));
  if (house?.queue) {
    return {
      queue: house.queue,
      notFound: false,
      dsoId: Number(dsoId),
      dsoShort: Number(dsoId) === 303 ? 'ЦЕК' : 'ДТЕК ДнЕМ',
      fromSnapshot: true,
    };
  }
  return {
    queue: null,
    notFound: true,
    dsoId: Number(dsoId),
    dsoShort: Number(dsoId) === 303 ? 'ЦЕК' : 'ДТЕК ДнЕМ',
  };
}
