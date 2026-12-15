import { sortQueueList } from './time.js';

let apiMode = 'unknown'; // 'live' | 'static' | 'offline'
let snapshotPromise = null;

const LOOKALIKE_MAP = {
  a: 'а', c: 'с', e: 'е', i: 'і', o: 'о', p: 'р', x: 'х', k: 'к', m: 'м', h: 'н', t: 'т', b: 'в', y: 'у',
};

export function normalizeLookalikes(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/[’ʼ`ʹ]/g, "'")
    .replace(/[aceiopxkmhtby]/g, (ch) => LOOKALIKE_MAP[ch] || ch);
}

export function getApiMode() {
  return apiMode;
}

async function fetchWithTimeout(url, ms = 2500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const resp = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
    return resp;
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

export async function fetchSchedule() {
  try {
    const r = await fetchWithTimeout('api/schedule', 2800);
    if (r.ok) {
      const data = normalizeSchedulePayload(await r.json());
      if (data) {
        apiMode = data.mode === 'fallback' ? 'static' : 'live';
        return data;
      }
    }
  } catch {
    /* статичний або GitHub Pages режим */
  }

  try {
    const r = await fetch('data/schedule.json', { cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    const data = normalizeSchedulePayload(await r.json());
    if (!data) throw new Error('Bad schedule schema');
    apiMode = 'static';
    return data;
  } catch {
    apiMode = 'offline';
    return null;
  }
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
  if (apiMode === 'live') {
    try {
      const r = await fetchWithTimeout(`api/cities?q=${encodeURIComponent(query)}`, 4000);
      if (r.ok) {
        const json = await r.json();
        if (Array.isArray(json.items)) return json.items;
      }
    } catch {
      /* fallback below */
    }
  }
  return [{ id: 6, value: 'м. Дніпро' }];
}

export async function searchStreets(cityId, query) {
  const clean = String(query || '').trim();
  if (clean.length < 2) return [];

  if (apiMode === 'live') {
    try {
      const r = await fetchWithTimeout(
        `api/streets?cityId=${encodeURIComponent(cityId)}&q=${encodeURIComponent(clean)}&dso=all`,
        6000,
      );
      if (r.ok) {
        const json = await r.json();
        return Array.isArray(json.items) ? json.items : [];
      }
    } catch {
      /* fallback to snapshot */
    }
  }

  const snap = await loadSnapshot();
  const norm = normalizeLookalikes(clean)
    .replace(/\b(вул|вулиця|просп|проспект|пр-т|пр|пров|провулок|наб|набережна|бул|бульвар|ж\/м|ж-м|пл|площа)\.?/g, '')
    .trim();
  const tokens = norm.split(/[\s,./]+/).filter((t) => t.length >= 2);
  if (!tokens.length) return [];

  return (snap.streets || [])
    .filter((s) => {
      const hay = normalizeLookalikes(s.value);
      return tokens.every((t) => hay.includes(t));
    })
    .slice(0, 24);
}

export async function searchHouses(cityId, dsoId, streetId, query = '') {
  if (apiMode === 'live') {
    try {
      const r = await fetchWithTimeout(
        `api/houses?cityId=${encodeURIComponent(cityId)}&dsoId=${encodeURIComponent(dsoId)}&streetId=${encodeURIComponent(streetId)}&q=${encodeURIComponent(query)}`,
        6000,
      );
      if (r.ok) {
        const json = await r.json();
        return Array.isArray(json.items) ? json.items : [];
      }
    } catch {
      /* fallback to snapshot */
    }
  }

  const snap = await loadSnapshot();
  const street = (snap.streets || []).find((s) => Number(s.id) === Number(streetId) && Number(s.dsoId) === Number(dsoId));
  if (!street) return [];
  const normQ = normalizeLookalikes(query);
  const houses = street.houses || [];
  if (!normQ) return houses;
  return houses.filter((h) => normalizeLookalikes(h.value).includes(normQ));
}

export async function resolveGroup(cityId, dsoId, streetId, houseId) {
  if (apiMode === 'live') {
    try {
      const r = await fetchWithTimeout(
        `api/group?cityId=${encodeURIComponent(cityId)}&dsoId=${encodeURIComponent(dsoId)}&streetId=${encodeURIComponent(streetId)}&houseId=${encodeURIComponent(houseId)}`,
        6000,
      );
      if (r.ok) {
        return await r.json();
      }
    } catch {
      /* fallback to snapshot */
    }
  }

  const snap = await loadSnapshot();
  const street = (snap.streets || []).find((s) => Number(s.id) === Number(streetId) && Number(s.dsoId) === Number(dsoId));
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
