const STORAGE_KEY = 'moye-svitlo-v5';
const LEGACY_KEY = 'moye-svitlo';
const SCHEDULE_CACHE_KEY = 'moye-svitlo-schedule-cache';

const DEFAULT_STATE = {
  theme: 'dark',
  apiBaseUrl: '',
  activeId: '',
  locations: [],
  notifyOutage: false,
  notifyRestore: false,
  lead: 15,
  notified: [],
};

function makeId() {
  return 'loc-' + Math.random().toString(36).slice(2, 9);
}

function normalizeLocation(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const queue = String(raw.queue || '').trim();
  if (!queue) return null;
  const dsoId = Number(raw.dsoId) === 303 ? 303 : 301;
  return {
    id: String(raw.id || makeId()),
    label: String(raw.label || `Черга ${queue}`).trim(),
    cityId: Number(raw.cityId) || 6,
    cityName: String(raw.cityName || 'м. Дніпро').trim(),
    streetId: raw.streetId ? Number(raw.streetId) : null,
    streetName: String(raw.streetName || '').trim(),
    houseId: raw.houseId ? Number(raw.houseId) : null,
    houseName: String(raw.houseName || '').trim(),
    dsoId,
    dsoShort: String(raw.dsoShort || (dsoId === 303 ? 'ЦЕК' : 'ДТЕК ДнЕМ')),
    queue,
  };
}

export function loadState() {
  let parsed = null;
  try {
    parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
  } catch {
    parsed = null;
  }

  const urlApi = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('api') : null;

  if (!parsed || typeof parsed !== 'object') {
    const migrated = { ...DEFAULT_STATE };
    try {
      const legacy = JSON.parse(localStorage.getItem(LEGACY_KEY) || 'null');
      if (legacy && typeof legacy === 'object' && legacy.queue) {
        const loc = normalizeLocation({
          id: 'loc-default',
          label: 'Моя черга',
          queue: legacy.queue,
          dsoId: 301,
        });
        if (loc) {
          migrated.locations = [loc];
          migrated.activeId = loc.id;
        }
        migrated.notifyOutage = !!legacy.notify;
        if ([10, 15, 30, 60].includes(Number(legacy.lead))) {
          migrated.lead = Number(legacy.lead);
        }
        migrated.notified = Array.isArray(legacy.notified) ? legacy.notified : [];
      }
    } catch {
      /* ignore legacy parse errors */
    }
    if (urlApi) migrated.apiBaseUrl = urlApi.replace(/\/+$/, '');
    saveState(migrated);
    return migrated;
  }

  const locations = Array.isArray(parsed.locations)
    ? parsed.locations.map(normalizeLocation).filter(Boolean)
    : [];

  const activeId = locations.some((l) => l.id === parsed.activeId)
    ? parsed.activeId
    : (locations[0]?.id || '');

  const apiBaseUrl = urlApi
    ? urlApi.replace(/\/+$/, '')
    : String(parsed.apiBaseUrl || '').trim().replace(/\/+$/, '');

  return {
    theme: parsed.theme === 'light' ? 'light' : 'dark',
    apiBaseUrl,
    activeId,
    locations,
    notifyOutage: !!parsed.notifyOutage,
    notifyRestore: !!parsed.notifyRestore,
    lead: [10, 15, 30, 60].includes(Number(parsed.lead)) ? Number(parsed.lead) : 15,
    notified: Array.isArray(parsed.notified) ? parsed.notified.slice(-40) : [],
  };
}

export function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* ignore storage quota errors */
  }
}

export function getActiveLocation(state) {
  const found = state.locations.find((l) => l.id === state.activeId) || state.locations[0];
  if (found) return { ...found, isDemo: false };
  return {
    id: 'demo',
    label: 'Демо-перегляд',
    cityId: 6,
    cityName: 'м. Дніпро',
    streetId: null,
    streetName: '',
    houseId: null,
    houseName: '',
    dsoId: 301,
    dsoShort: 'ДТЕК ДнЕМ',
    queue: '1.1',
    isDemo: true,
  };
}

export function upsertLocation(state, locInput) {
  const clean = normalizeLocation({ ...locInput, id: locInput.id || makeId() });
  if (!clean) return state;
  const idx = state.locations.findIndex((l) => l.id === clean.id);
  const nextLocs = [...state.locations];
  if (idx >= 0) nextLocs[idx] = clean;
  else nextLocs.push(clean);
  const next = { ...state, locations: nextLocs, activeId: clean.id };
  saveState(next);
  return next;
}

export function removeLocation(state, id) {
  const nextLocs = state.locations.filter((l) => l.id !== id);
  const activeId = state.activeId === id ? (nextLocs[0]?.id || '') : state.activeId;
  const next = { ...state, locations: nextLocs, activeId };
  saveState(next);
  return next;
}

export function setActiveLocation(state, id) {
  if (!state.locations.some((l) => l.id === id)) return state;
  const next = { ...state, activeId: id };
  saveState(next);
  return next;
}

export function loadCachedSchedule() {
  try {
    return JSON.parse(localStorage.getItem(SCHEDULE_CACHE_KEY) || 'null');
  } catch {
    return null;
  }
}

export function saveCachedSchedule(data) {
  try {
    localStorage.setItem(SCHEDULE_CACHE_KEY, JSON.stringify(data));
  } catch {
    /* ignore */
  }
}

export function exportBackupJson(state) {
  return JSON.stringify(
    {
      app: 'moye-svitlo-dnipro',
      version: 5,
      exportedAt: new Date().toISOString(),
      theme: state.theme,
      apiBaseUrl: state.apiBaseUrl,
      notifyOutage: state.notifyOutage,
      notifyRestore: state.notifyRestore,
      lead: state.lead,
      locations: state.locations,
    },
    null,
    2,
  );
}

export function importBackupJson(state, rawText) {
  const parsed = JSON.parse(rawText);
  if (!parsed || !Array.isArray(parsed.locations)) {
    throw new Error('Невірний формат резервної копії');
  }
  const locations = parsed.locations.map(normalizeLocation).filter(Boolean);
  if (!locations.length) {
    throw new Error('У файлі немає жодної збереженої локації');
  }
  const next = {
    ...state,
    theme: parsed.theme === 'light' ? 'light' : state.theme,
    apiBaseUrl: typeof parsed.apiBaseUrl === 'string' ? parsed.apiBaseUrl : state.apiBaseUrl,
    notifyOutage: typeof parsed.notifyOutage === 'boolean' ? parsed.notifyOutage : state.notifyOutage,
    notifyRestore: typeof parsed.notifyRestore === 'boolean' ? parsed.notifyRestore : state.notifyRestore,
    lead: [10, 15, 30, 60].includes(Number(parsed.lead)) ? Number(parsed.lead) : state.lead,
    locations,
    activeId: locations[0].id,
  };
  saveState(next);
  return next;
}
