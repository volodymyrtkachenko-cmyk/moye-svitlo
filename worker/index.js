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

const tr = (s) => String(s || '').replace(/[aceiopxkmhtbyACEIOPXKMHTBY]/g, (c) => LOOKALIKES[c] || c);
const norm = (s) => String(s || '').replace(/[’ʼ`ʹ]/g, "'").trim().replace(/\s+/g, ' ');
const stripPrefix = (s) => norm(s).replace(STREET_PREFIX_RE, ' ').replace(/,/g, ' ').trim().replace(/\s+/g, ' ');

function extractQueries(q) {
  const tokens = stripPrefix(q)
    .split(/[\s,./]+/)
    .map((t) => t.replace(/^[-'"]+|[-'"]+$/g, ''))
    .filter((t) => t.length >= 3)
    .sort((a, b) => b.length - a.length);
  return tokens.length ? tokens.slice(0, 2) : (norm(q).length >= 2 ? [norm(q)] : []);
}

function streetMatches(val, rawQuery) {
  const s = stripPrefix(rawQuery);
  if (!s) return true;
  const hay = tr(norm(val)).toLowerCase();
  const toks = s.split(/[\s,./]+/).map((t) => tr(t.replace(/^[-'"]+|[-'"]+$/g, '')).toLowerCase()).filter((t) => t.length >= 2);
  return !toks.length || toks.every((t) => hay.includes(t));
}

function jsonResponse(payload, status = 200, maxAge = 0) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Cache-Control': maxAge > 0 ? `public, max-age=${maxAge}` : 'no-store',
    },
  });
}

async function fetchJson(url) {
  const resp = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'MoyeSvitloWorker/1.0' } });
  return { status: resp.status, data: resp.ok ? await resp.json() : null };
}

function slotsTo48(slots, val = 1) {
  const out = new Array(48).fill(0);
  for (const s of slots || []) {
    if (s?.type !== 'Definite') continue;
    for (let i = 0; i < 48; i++) {
      if (s.start < (i + 1) * 30 && s.end > i * 30) out[i] = val;
    }
  }
  return out;
}

function normalizeOperator(dsoId, planned, probable) {
  const meta = OPERATORS[dsoId];
  const days = {};
  const statuses = {};
  const queues = new Set();
  let latest = 0;

  for (const [q, p] of Object.entries(planned || {})) {
    queues.add(q);
    if (p.updatedOn) latest = Math.max(latest, Date.parse(p.updatedOn) || 0);
    for (const k of ['today', 'tomorrow']) {
      const b = p[k];
      if (!b?.date) continue;
      const dk = String(b.date).slice(0, 10);
      if (b.status) statuses[dk] = b.status;
      if (b.status !== 'WaitingForSchedule' || (b.slots && b.slots.length)) {
        days[dk] = days[dk] || {};
        days[dk][q] = slotsTo48(b.slots, 1);
      }
    }
  }

  const prob = {};
  const gmap = probable?.[String(REGION_ID)]?.dsos?.[String(dsoId)]?.groups || {};
  for (const [q, g] of Object.entries(gmap)) {
    queues.add(q);
    prob[q] = {};
    for (let wd = 0; wd < 7; wd++) prob[q][String(wd)] = slotsTo48(g?.slots?.[String(wd)], 2);
  }

  const sortedQueues = [...queues].sort((a, b) => {
    const [a1, a2 = '0'] = a.split('.');
    const [b1, b2 = '0'] = b.split('.');
    return Number(a1) - Number(b1) || Number(a2) - Number(b2);
  });

  let updated = '';
  if (latest) {
    const parts = {};
    for (const pt of new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Kyiv',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(latest))) {
      parts[pt.type] = pt.value;
    }
    updated = `${parts.day}.${parts.month}.${parts.year} ${parts.hour}:${parts.minute}`;
  }

  return { id: meta.id, name: meta.name, short: meta.short, queues: sortedQueues, updated, days, statuses, probable: prob };
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return jsonResponse(null, 204);
    const url = new URL(request.url);
    const path = url.pathname;
    const sp = url.searchParams;

    if (path === '/api/health') {
      return jsonResponse({ ok: true, mode: 'live', regionId: REGION_ID, defaultCity: { id: 6, value: 'м. Дніпро' } }, 200, 60);
    }

    const cache = caches.default;
    const cacheKey = new Request(url.toString(), request);
    const cached = await cache.match(cacheKey);
    if (cached) return cached;

    let response;
    if (path === '/api/schedule') {
      const [p301, prob301, p303, prob303, noticeRes] = await Promise.all([
        fetchJson(`${YASNO_BASE}/regions/${REGION_ID}/dsos/301/planned-outages`),
        fetchJson(`${YASNO_BASE}/probable-outages?regionId=${REGION_ID}&dsoId=301`).catch(() => ({ data: null })),
        fetchJson(`${YASNO_BASE}/regions/${REGION_ID}/dsos/303/planned-outages`).catch(() => ({ data: null })),
        fetchJson(`${YASNO_BASE}/probable-outages?regionId=${REGION_ID}&dsoId=303`).catch(() => ({ data: null })),
        fetchJson(DTEK_NOTICE_URL).catch(() => ({ data: null })),
      ]);
      const op301 = normalizeOperator(301, p301.data, prob301.data);
      const operators = { 301: op301 };
      if (p303?.data) operators['303'] = normalizeOperator(303, p303.data, prob303.data);
      const n = noticeRes?.data?.notice;
      const dtek_notice = n?.text ? { text: n.text, fetchedAt: n.fetchedAt || '', sourceUpdatedAt: noticeRes.data?.status?.sourceUpdatedAt || '' } : null;
      response = jsonResponse({ source: YASNO_BASE, mode: 'live', dtek_updated: op301.updated, dtek_notice, days: op301.days, statuses: op301.statuses, probable: op301.probable, operators }, 200, 120);
    } else if (path === '/api/cities') {
      const q = norm(sp.get('q')) || 'Дніп';
      const r = await fetchJson(`${YASNO_BASE}/addresses/v2/cities?${new URLSearchParams({ regionId: '3', dsoId: '301', query: q })}`);
      response = jsonResponse({ items: Array.isArray(r.data) ? r.data : [] }, 200, 900);
    } else if (path === '/api/streets') {
      const q = sp.get('q') || '';
      const queries = extractQueries(q);
      if (!queries.length) return jsonResponse({ items: [] });
      const dso = sp.get('dso') || 'all';
      const csv301 = (sp.get('cityIds301') || sp.get('cityId') || '6').split(',').slice(0, 3).map(Number).filter(Boolean);
      const csv303 = (sp.get('cityIds303') || '').split(',').slice(0, 2).map(Number).filter(Boolean);
      const targets = [];
      if (dso !== '303') for (const cid of csv301) targets.push({ dsoId: 301, cid });
      if (dso !== '301') for (const cid of (csv303.length ? csv303 : [Number(sp.get('cityId') || 6)])) targets.push({ dsoId: 303, cid });
      const hits = await Promise.all(
        targets.map(async ({ dsoId, cid }) => {
          const r = await fetchJson(`${YASNO_BASE}/addresses/v2/streets?${new URLSearchParams({ regionId: '3', cityId: String(cid), dsoId: String(dsoId), query: queries[0] })}`);
          return { dsoId, cid, rows: Array.isArray(r.data) ? r.data : [] };
        }),
      );
      const dedup = new Map();
      for (const { dsoId, cid, rows } of hits) {
        const meta = OPERATORS[dsoId];
        for (const row of rows) {
          if (!row?.id || !row?.value || !streetMatches(row.value, q)) continue;
          const key = `${dsoId}:${row.id}`;
          if (!dedup.has(key)) dedup.set(key, { id: row.id, cityId: cid, value: row.value.trim(), dsoId, dsoShort: meta.short, dsoName: meta.name });
        }
      }
      response = jsonResponse({ items: [...dedup.values()] }, 200, 900);
    } else if (path === '/api/houses') {
      const cityId = sp.get('cityId') || '6';
      const dsoId = sp.get('dsoId') || '301';
      const streetId = sp.get('streetId');
      if (!streetId) return jsonResponse({ error: 'Missing streetId' }, 400);
      const q = tr(norm(sp.get('q') || ''));
      const r = await fetchJson(`${YASNO_BASE}/addresses/v2/houses?${new URLSearchParams({ regionId: '3', cityId, dsoId, streetId, query: q })}`);
      const items = (Array.isArray(r.data) ? r.data : []).map((x) => ({ id: x.id, value: String(x.value).trim() }));
      response = jsonResponse({ items }, 200, 900);
    } else if (path === '/api/group') {
      const cityId = sp.get('cityId') || '6';
      const dsoId = Number(sp.get('dsoId') || 301);
      const streetId = sp.get('streetId');
      const houseId = sp.get('houseId');
      if (!streetId || !houseId) return jsonResponse({ error: 'Missing streetId or houseId' }, 400);
      const r = await fetchJson(`${YASNO_BASE}/addresses/v2/group?${new URLSearchParams({ regionId: '3', cityId, dsoId: String(dsoId), streetId, houseId })}`);
      const meta = OPERATORS[dsoId] || OPERATORS[301];
      if (!r.data || r.data.group == null || r.data.subgroup == null) {
        response = jsonResponse({ queue: null, notFound: true, dsoId, dsoShort: meta.short, dsoName: meta.name }, 200, 300);
      } else {
        response = jsonResponse({ group: r.data.group, subgroup: r.data.subgroup, queue: `${r.data.group}.${r.data.subgroup}`, notFound: false, dsoId, dsoShort: meta.short, dsoName: meta.name }, 200, 3600);
      }
    } else {
      return jsonResponse({ error: 'Not found' }, 404);
    }

    ctx.waitUntil(cache.put(cacheKey, response.clone()));
    return response;
  },
};
