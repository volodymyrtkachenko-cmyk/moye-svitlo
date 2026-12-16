// Моє світло: чи є світло за моєю адресою і коли воно зміниться.
const KEY = 'moye-svitlo-v7';
const SCHED_KEY = 'moye-svitlo-schedule';
const OWN_KEY = 'moye-svitlo-own';
const HIST_KEY = 'moye-svitlo-history';
const GH = 'volodymyrtkachenko-cmyk/moye-svitlo';
const OWN_FRESH_MIN = 120;   // скільки хвилин дані за адресою вважаємо свіжими
const SLOTS = 48;
const REMOTE_API = 'https://moye-svitlo.vercel.app';

const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
const qs = new URLSearchParams(location.search);
// На GitHub Pages серверних функцій немає, тому пошук адрес іде на Vercel.
const API = (qs.get('api') || (location.hostname.endsWith('github.io') ? REMOTE_API : '')).replace(/\/+$/, '');

// ---------- стан ----------
let addr = null;      // {city, street, house, queue, dsoId}
let sched = null;     // відповідь /api/schedule або data/schedule.json
let net = 'idle';     // idle | ok | error
let day = 0;          // 0 = сьогодні, 1 = завтра
try { addr = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { addr = null; }
try { sched = JSON.parse(localStorage.getItem(SCHED_KEY) || 'null'); } catch { sched = null; }
let hist = null;      // data/history.json: минулі графіки для прогнозу
try { hist = JSON.parse(localStorage.getItem(HIST_KEY) || 'null'); } catch { hist = null; }
let checkedAt = Number(localStorage.getItem('moye-svitlo-checked')) || 0;   // коли GitHub востаннє успішно перевірив ДТЕК
let refreshing = false;
let own = null;       // data/address.json: жовтий блок ДТЕК «за вашою адресою»
try { own = JSON.parse(localStorage.getItem(OWN_KEY) || 'null'); } catch { own = null; }
if (!addr?.queue) addr = null;

// ---------- час (завжди за Києвом) ----------
const kyivFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
function kyivNow() {
  const o = {};
  for (const p of kyivFmt.formatToParts(new Date())) o[p.type] = p.value;
  let mins = +o.hour * 60 + +o.minute;
  const dbg = qs.get('now'); // ?now=14:10 для перевірки станів
  if (dbg && /^\d{1,2}:\d{2}$/.test(dbg)) { const [h, m] = dbg.split(':'); mins = +h * 60 + +m; }
  return { key: `${o.year}-${o.month}-${o.day}`, mins };
}
const addDays = (key, n) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const ddmm = (key) => `${key.slice(8, 10)}.${key.slice(5, 7)}`;
const hhmm = (slot) => `${pad(Math.floor(slot / 2) % 24)}:${slot % 2 ? '30' : '00'}`;
const dur = (min) => {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  if (!h && !m) return 'менше хвилини';
  return (h ? `${h} год` : '') + (h && m ? ' ' : '') + (m ? `${m} хв` : '');
};

// «04:19 16.12.2026» -> хвилини від епохи у «київській» шкалі (як kyivNow)
function dtekMs(t) {
  const m = /^(\d{1,2}):(\d{2}) (\d{2})\.(\d{2})\.(\d{4})$/.exec(t || '');
  return m ? Date.UTC(+m[5], +m[4] - 1, +m[3], +m[1], +m[2]) : null;
}
const nowMs = (now) => { const [y, mo, d] = now.key.split('-').map(Number); return Date.UTC(y, mo - 1, d, 0, now.mins); };
const short = (t) => (t || '').replace(/\.\d{4}$/, '');
const lastCheck = () => Math.max(Date.parse(own?.fetched) || 0, checkedAt);
// Дані за адресою діють лише якщо вони свіжі й для тієї ж черги, що збережена в застосунку
function ownInfo(now) {
  if (!own || !addr || own.queue !== addr.queue || !own.fetched) return null;
  if (!lastCheck() || Date.now() - lastCheck() > OWN_FRESH_MIN * 60000) return null;
  return own;
}

// ---------- графік ----------
function dayData(key) {
  if (!sched || !addr) return null;
  const op = sched.operators?.[String(addr.dsoId)];
  const days = op?.days || (addr.dsoId === 301 ? sched.days : null);
  const d = days?.[key]?.[addr.queue];
  return Array.isArray(d) && d.length === SLOTS ? d : null;
}
const updatedText = () => {
  const op = sched?.operators?.[String(addr?.dsoId)];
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
// Графіки ДТЕК повторюються з тижневим циклом: «завтра» схоже на той самий день тижня минулого тижня.
// На історії з 1 по 16 грудня (18 черг) такий прогноз збігався зі справжнім графіком у 82% півгодинних слотів,
// усі інші способи (учора, середнє за дні, ротація черг) були на рівні 45–64%.
const unpack = (str) => (typeof str === 'string' && str.length === SLOTS ? [...str].map(Number) : null);
// Способи прогнозу. Застосунок сам обирає той, що точніше вгадував останні дні для вашої черги.
const FC_METHODS = {
  week: (get) => get(7),                                    // як тиждень тому
  vote: (get) => {                                          // більшість із трьох останніх тижнів
    const a = [7, 14, 21].map(get);
    return a.some((x) => !x) ? null : a[0].map((_, i) => (a[0][i] + a[1][i] + a[2][i] >= 2 ? 1 : 0));
  },
};
function fcRun(method, key) {
  const q = addr.queue;
  return FC_METHODS[method]((k) => unpack(hist.days[addDays(key, -k)]?.[q]));
}
function fcScore(method, key) {      // точність способу на останніх (до 7) днях перед key
  let hit = 0, n = 0, days = 0;
  for (let k = 2; k <= 21 && days < 7; k++) {
    const d = addDays(key, -k), a = unpack(hist.days[d]?.[addr.queue]), p = a && fcRun(method, d);
    if (!p) continue;
    for (let i = 0; i < SLOTS; i++) { n++; if (a[i] === p[i]) hit++; }
    days++;
  }
  return n ? { acc: hit / n, days } : null;
}
function forecast(key) {
  if (!hist?.days || !addr || addr.dsoId !== 301) return null;
  const week = fcRun('week', key);
  if (!week) return null;
  let method = 'week', score = fcScore('week', key);
  const vote = fcRun('vote', key), vs = vote && fcScore('vote', key);
  if (vote && vs && vs.days >= 3 && (!score || vs.acc > score.acc + 0.01)) { method = 'vote'; score = vs; }
  return { data: method === 'vote' ? vote : week, method, score, unsure: fcUnsure(key, addr.queue) };
}
// Години, де минулі тижні розходяться між собою: там прогноз ненадійний
function fcUnsure(key, q) {
  const w = [7, 14, 21].map((k) => unpack(hist.days[addDays(key, -k)]?.[q])).filter(Boolean);
  if (w.length < 2) return null;
  return w[0].map((_, i) => w.some((x) => x[i] !== w[0][i]));
}
// Як часто прогноз вгадує там, де тижні збіглись і де розійшлись (за всією накопиченою історією ДТЕК ДнЕМ)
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
  relCache = { sig, v }; return v;
}
const forecastDay = (key) => forecast(key)?.data || null;
const FC_TEXT = {
  week: (key) => `так було в ${wdName(addDays(key, -7))}, ${ddmm(addDays(key, -7))}`,
  vote: (key) => `більшість із трьох останніх тижнів (${[7, 14, 21].map((k) => ddmm(addDays(key, -k))).join(', ')})`,
};
const WD = ['неділя', 'понеділок', 'вівторок', 'середа', 'четвер', 'пʼятниця', 'субота'];
const wdName = (key) => WD[new Date(key + 'T12:00:00Z').getUTCDay()];

// ---------- відмальовка ----------
function setState(s) { document.body.dataset.state = s; }

function row(label, value) {
  const div = document.createElement('div');
  const dt = document.createElement('dt'), dd = document.createElement('dd');
  dt.textContent = label; dd.textContent = value;
  div.append(dt, dd); return div;
}

const clock = (abs) => `${pad(Math.floor(abs / 60) % 24)}:${pad(((abs % 60) + 60) % 60)}`;
const fetchedText = () => new Date(lastCheck()).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit' });
let model = null;   // для живого відліку

// Графік доби, виправлений реальними даними ДТЕК за адресою:
// відключення почалось пізніше/раніше, світло дали раніше або поза графіком.
function effToday(now, info) {
  const base = dayData(now.key) || (info?.active ? new Array(SLOTS).fill(0) : null);
  if (!base) return null;
  const data = base.slice(); let adj = null;
  if (!info) return { data, base, adj };
  const d0 = nowMs(now) - now.mins * 60000;
  const rel = (t) => { const ms = dtekMs(t); return ms == null ? null : (ms - d0) / 60000; };
  const sched = runs(base, 1).map(([x, y]) => [x * 30, y * 30]);
  const nowSlot = Math.min(SLOTS - 1, Math.floor(now.mins / 30));
  if (info.active) {
    const s = rel(info.start) ?? now.mins;
    const endRaw = rel(info.end);
    const e = endRaw != null && endRaw > now.mins ? endRaw : now.mins + 30;
    for (const [x, y] of sched) if (x < e && y > s) for (let i = x / 30; i < y / 30; i++) data[i] = 0;
    for (let i = 0; i < SLOTS; i++) { const c = i * 30 + 15; if (c >= s && c < e) data[i] = 1; }
    let best = null, bo = 0;
    for (const [x, y] of sched) { const o = Math.min(y, e) - Math.max(x, s); if (o > bo) { bo = o; best = [x, y]; } }
    adj = { type: best ? 'shift' : 'extra', s, e, endRaw, sched: best };
  } else if (base[nowSlot] === 1) {
    const r = runs(base, 1).find(([x, y]) => nowSlot >= x && nowSlot < y);
    for (let i = nowSlot; i < r[1]; i++) data[i] = 0;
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

function renderStatus(now) {
  const facts = $('facts'); facts.replaceChildren(); model = null;
  const text = $('stateText'), lead = $('lead');
  const finish = (state, t, l) => { setState(state); text.textContent = t; lead.textContent = l || ''; };

  if (!addr) return finish('none', 'Додай адресу', 'Щоб побачити, чи є світло за твоєю адресою і коли воно зміниться.');
  const info = ownInfo(now);
  const eff = effToday(now, info);
  if (!eff) {
    if (net === 'error' && !sched) return finish('none', 'Немає даних', 'Не вдалося завантажити графік. Перевір інтернет і натисни «Оновити».');
    if (!sched) return finish('none', 'Завантаження…', '');
    return finish('none', 'Графіка немає', 'ДТЕК ще не опублікував графік на сьогодні для черги ' + addr.queue + '.');
  }

  const tomorrowReal = dayData(addDays(now.key, 1));
  const tomorrow = tomorrowReal || forecastDay(addDays(now.key, 1));
  const seq = tomorrow ? eff.data.concat(tomorrow) : eff.data;
  const fcMark = (idx) => (!tomorrowReal && idx >= SLOTS ? ' (прогноз)' : '');
  const i0 = Math.min(SLOTS - 1, Math.floor(now.mins / 30));
  const cur = seq[i0];
  let j = i0 + 1; while (j < seq.length && seq[j] === cur) j++;
  let s = i0; while (s > 0 && seq[s - 1] === cur) s--;
  const dateAt = (idx) => ddmm(addDays(now.key, Math.floor(idx / SLOTS)));
  const at = (idx) => `${hhmm(idx % SLOTS)} ${dateAt(idx)}${fcMark(idx)}`;
  const reachesEnd = j >= seq.length;
  const diff = diffText(eff.adj, now);
  const checked = info ? row('Перевірено', fetchedText()) : null;

  if (cur === 1) {
    if (info?.active) {
      const known = eff.adj.endRaw != null && eff.adj.endRaw > now.mins;
      const wait = known ? Math.round(eff.adj.endRaw - now.mins) : null;
      finish('off', 'Світла немає', known ? `Світло з’явиться орієнтовно о ${clock(eff.adj.endRaw)}, через ${dur(wait)}.` : 'Очікуємо відновлення.');
      facts.append(
        row('Причина', (info.reason || 'Відключення').replace(/\s*\(.*\)\s*$/, '')),
        row('Початок', short(info.start) || '—'),
        row('Орієнтовне відновлення', info.end ? `до ${short(info.end)}` : 'невідомо'),
      );
      if (diff) facts.append(row('Відносно графіка', diff));
      facts.append(checked);
      model = { target: known ? eff.adj.endRaw : null, start: eff.adj.s, label: 'до світла' };
      return;
    }
    finish('off', 'Світла немає',
      reachesEnd ? 'Відновлення не раніше ' + (tomorrow ? 'кінця графіка' : '24:00') + '.'
        : `Світло з’явиться о ${hhmm(j % SLOTS)}${fcMark(j)}, через ${dur(j * 30 - now.mins)}.`);
    facts.append(
      row('Причина', 'Стабілізаційне відключення (за графіком)'),
      row('Початок', s === 0 ? 'з минулої доби' : at(s)),
      row('Орієнтовне відновлення', reachesEnd ? (tomorrow ? 'після кінця графіка' : 'після 24:00, графік на завтра ще не опубліковано') : `до ${at(j)}`),
    );
    const upd = updatedText(); if (upd) facts.append(row('Графік оновлено', upd.replace(/\.\d{4}/, '')));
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
  if (checked) facts.append(checked);
  else { const upd = updatedText(); if (upd) facts.append(row('Графік оновлено', upd.replace(/\.\d{4}/, ''))); }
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
  const eff = addr ? effToday(now, ownInfo(now)) : null, data = eff?.data;
  const cur = Math.floor(now.mins / 30);
  for (let i = 0; i < SLOTS; i++) {
    const cls = 'seg ' + (data ? (data[i] === 1 ? 'off' : 'on') : 'nil') + (i < cur ? ' past' : '');
    svg.append(svgEl('path', { d: arc(100, i * 7.5 + .5, i * 7.5 + 7), class: cls }));
  }
  [['00', 0], ['06', 90], ['12', 180], ['18', 270]].forEach(([t, deg]) => {
    const [x, y] = pt(82, deg);
    const tx = svgEl('text', { x: x.toFixed(1), y: (y + 3.5).toFixed(1), class: 'tk' }); tx.textContent = t; svg.append(tx);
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
    label.textContent = !addr ? '' : model ? 'без змін до кінця графіка' : '';
    cd.textContent = !addr ? '' : model ? '✓' : (document.body.dataset.state === 'off' ? '…' : '');
    if (prog) prog.setAttribute('stroke-dasharray', '0 100');
    return;
  }
  const n = kyivNow(), nowSec = n.mins * 60 + new Date().getSeconds();
  const left = model.target * 60 - nowSec;
  if (left <= 0) { render(); return; }
  label.textContent = model.label; cd.textContent = hms(left);
  document.body.dataset.soon = left <= 1800 ? '1' : '0';   // менше пів години до зміни: лампочка «нервує»
  if (prog) {
    const total = model.target * 60 - model.start * 60;
    const p = total > 0 ? Math.max(0, Math.min(1, (nowSec - model.start * 60) / total)) : 0;
    prog.setAttribute('stroke-dasharray', `${(p * 100).toFixed(2)} 100`);
  }
}

function renderSched(now) {
  const days = $('days'); days.replaceChildren();
  [['Сьогодні', 0], ['Завтра', 1]].forEach(([name, n]) => {
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(day === n));
    b.textContent = `${name} ${ddmm(addDays(now.key, n))}`;
    b.onclick = () => { day = n; render(); };
    days.append(b);
  });

  const key = addDays(now.key, day);
  let data = day === 0 && addr ? effToday(now, ownInfo(now))?.data || null : dayData(key);
  const fc = !data && day === 1 ? forecast(key) : null, fcData = fc?.data || null;
  if (fcData) data = fcData;
  $('sched').classList.toggle('hasfc', !!fcData);
  const bar = $('bar'); bar.replaceChildren(); bar.classList.toggle('empty', !data); bar.classList.toggle('fc', !!fcData);
  for (let h = 0; h < 24; h++) {
    const cell = document.createElement('div');
    cell.className = 'hr' + (day === 0 && h < Math.floor(now.mins / 60) ? ' past' : '');
    for (let k = 0; k < 2; k++) {
      const sp = document.createElement('span');
      if (data && data[h * 2 + k] === 1) sp.className = 'off';
      if (fc?.unsure?.[h * 2 + k]) sp.classList.add('unsure');
      cell.append(sp);
    }
    if (data) cell.title = `${pad(h)}:00–${pad(h + 1)}:00`;
    bar.append(cell);
  }
  if (day === 0 && data) {
    const needle = document.createElement('i'); needle.className = 'now';
    needle.style.left = (now.mins / 1440 * 100) + '%'; bar.append(needle);
  }

  const r = $('ranges'); r.replaceChildren();
  if (!addr) { r.innerHTML = '<span class="none">Додай адресу, щоб побачити графік.</span>'; return; }
  if (!data) { r.innerHTML = `<span class="none">${day ? 'Графік на завтра ще не опубліковано, а для прогнозу бракує історії.' : 'Графіка на сьогодні немає.'}</span>`; return; }
  const off = runs(data, 1);
  if (!off.length) { r.innerHTML = '<span class="none">Відключень не заплановано.</span>'; return; }
  const total = off.reduce((a, [x, y]) => a + (y - x), 0) / 2;
  r.innerHTML = (fcData ? 'Прогноз: без світла ' : 'Без світла ') + `<b>${String(total).replace('.', ',')} год</b>: ` +
    off.map(([x, y]) => `${hhmm(x)}–${y === SLOTS ? '24:00' : hhmm(y)}`).join(', ');
  if (fcData) {
    const sc = fc.score, rel = fcReliability(), unsureH = (fc.unsure || []).filter(Boolean).length / 2;
    const note = document.createElement('span'); note.className = 'fcnote';
    note.textContent = `ДТЕК ще не опублікував графік на завтра. Це прогноз: ${FC_TEXT[fc.method](key)}.` +
      (sc ? ` Для вашої черги такий прогноз збігався зі справжнім графіком на ${Math.round(sc.acc * 100)}% (за ${sc.days} ${sc.days === 1 ? 'день' : 'днів'}).` : '') +
      (unsureH && rel ? ` Жовтим позначено ${String(unsureH).replace('.', ',')} год, де минулі тижні розходяться: там прогноз вгадує лише ~${Math.round(rel.split * 100)}%, решта ~${Math.round(rel.agree * 100)}%.` : '');
    r.append(note);
  }
}

function renderChrome() {
  const btn = $('addrText'), tag = $('queueTag');
  if (addr) {
    btn.textContent = `${addr.street.value}, ${addr.house.value}`;
    tag.hidden = false; tag.textContent = addr.queue;
  } else { btn.textContent = 'Додати адресу'; tag.hidden = true; }
  const foot = document.querySelector('.foot');
  const upd = updatedText();
  foot.classList.toggle('stale', net === 'error');
  $('updated').textContent = refreshing ? 'Перевіряю дані ДТЕК…' : net === 'error' ? 'Немає зв’язку' + (upd ? ' · показано збережений графік' : '')
    : ownInfo(kyivNow()) ? `Перевірено о ${fetchedText()} · дані ДТЕК` : upd ? `Дані ДТЕК від ${upd.replace(/\.\d{4}/, '')}` : '';
}

function render() {
  const now = kyivNow();
  renderStatus(now); renderRing(now); renderSched(now); renderChrome(); tick();
}

// ---------- мережа ----------
async function getJSON(path, timeout = 12000) {
  const r = await fetch(API + path, { signal: AbortSignal.timeout(timeout) });
  if (!r.ok) throw new Error(r.status);
  return r.json();
}
async function loadSchedule(manual) {
  if (manual) $('refresh').textContent = 'Оновлюю…';
  let data = null;
  for (const get of [() => getJSON('/api/schedule'), () => fetch('data/schedule.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : Promise.reject()))]) {
    try { data = await get(); if (data?.days || data?.operators) break; data = null; } catch { data = null; }
  }
  if (data) { sched = data; net = 'ok'; try { localStorage.setItem(SCHED_KEY, JSON.stringify(data)); } catch { /* повний сховок */ } }
  else net = 'error';
  await Promise.all([loadOwn(), loadHistory()]);
  $('refresh').textContent = 'Оновити';
  render();
}
async function loadOwn() {
  let d = null;
  if (qs.get('gh') !== '0') try {   // напряму з GitHub: без чекання на перебудову сайту
    const r = await fetch(`https://api.github.com/repos/${GH}/contents/data/address.json`, { headers: { Accept: 'application/vnd.github.raw+json' }, cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (r.ok) d = await r.json();
  } catch { /* ліміт GitHub або немає мережі */ }
  if (!d) { try { const r = await fetch('data/address.json', { cache: 'no-store' }); if (r.ok) d = await r.json(); } catch { /* файлу ще немає */ } }
  if (d && typeof d.active === 'boolean') { own = d; localStorage.setItem(OWN_KEY, JSON.stringify(d)); }
  await loadChecked();
}
async function loadChecked() {
  if (qs.get('gh') === '0') return;
  try {
    const r = await fetch(`https://api.github.com/repos/${GH}/actions/workflows/fetch-address.yml/runs?per_page=1&status=success`, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    const t = Date.parse((await r.json()).workflow_runs?.[0]?.updated_at);
    if (Number.isFinite(t)) { checkedAt = t; localStorage.setItem('moye-svitlo-checked', String(t)); }
  } catch { /* лишаємо попереднє значення */ }
}
async function loadHistory() {
  try {
    const r = await fetch('data/history.json', { cache: 'no-store' });
    const d = r.ok ? await r.json() : null;
    if (d?.days) { hist = d; try { localStorage.setItem(HIST_KEY, JSON.stringify(d)); } catch { /* повний сховок */ } }
  } catch { /* лишаємо збережену історію */ }
}
// Просимо сервер негайно перевірити ДТЕК, якщо дані не свіжі, і чекаємо на результат (запуск ~1–2 хв)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function freshen() {
  if (!addr || refreshing || Date.now() - lastCheck() < 8 * 60000) return;
  refreshing = true; renderChrome();
  try {
    const r = await getJSON('/api/refresh', 15000);
    if (r?.ok) {
      const before = checkedAt, t0 = Date.now();
      while (Date.now() - t0 < 4 * 60000) {
        await sleep(10000);
        await loadChecked();
        if (checkedAt > before) { await loadOwn(); break; }
      }
    }
  } catch { /* сервер оновлення не налаштований: працюємо з наявними даними */ }
  refreshing = false; render();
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
const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const hideLists = () => Object.values(F).forEach((f) => { f.list.hidden = true; });

function showList(name, items, label, pick) {
  const ul = F[name].list; ul.replaceChildren();
  if (!items.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = 'Нічого не знайдено'; ul.append(li); }
  items.slice(0, 40).forEach((it) => {
    const li = document.createElement('li'); li.setAttribute('role', 'option');
    li.innerHTML = label(it);
    li.onmousedown = (e) => { e.preventDefault(); pick(it); ul.hidden = true; };
    ul.append(li);
  });
  ul.hidden = false;
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function resetFrom(level) {
  if (level <= 1) { sel.street = null; F.street.input.value = ''; F.street.input.disabled = level === 0 ? !sel.city : true; }
  if (level <= 2) { sel.house = null; F.house.input.value = ''; F.house.input.disabled = true; }
  sel.queue = ''; $('dlgSave').disabled = true; msg('');
}

const searchCity = debounce(async () => {
  const q = F.city.input.value.trim(); if (q.length < 2) return hideLists();
  try { showList('city', (await getJSON('/api/cities?q=' + encodeURIComponent(q))).items || [], (c) => esc(c.value), pickCity); }
  catch { msg('Пошук адрес недоступний. Перевір інтернет.', 'err'); }
});
const searchStreet = debounce(async () => {
  const q = F.street.input.value.trim(); if (!sel.city || q.length < 2) return hideLists();
  const c = sel.city, p = new URLSearchParams({ cityId: c.id, q, cityIds301: (c.dso301Ids || []).join(','), cityIds303: (c.dso303Ids || []).join(',') });
  try { showList('street', (await getJSON('/api/streets?' + p)).items || [], (s) => `${esc(s.value)} <small>${esc(s.dsoShort || '')}</small>`, pickStreet); }
  catch { msg('Не вдалося знайти вулицю.', 'err'); }
});
const searchHouse = debounce(async () => {
  if (!sel.street) return;
  const s = sel.street, p = new URLSearchParams({ cityId: s.cityId, dsoId: s.dsoId, streetId: s.id, q: F.house.input.value.trim() });
  try { showList('house', (await getJSON('/api/houses?' + p)).items || [], (h) => esc(h.value), pickHouse); }
  catch { msg('Не вдалося знайти будинок.', 'err'); }
});

function pickCity(c) { sel.city = c; F.city.input.value = c.value; resetFrom(1); F.street.input.disabled = false; F.street.input.focus(); }
function pickStreet(s) { sel.street = s; sel.dsoId = s.dsoId; F.street.input.value = s.value; resetFrom(2); F.house.input.disabled = false; F.house.input.focus(); searchHouse(); }
async function pickHouse(h) {
  sel.house = h; F.house.input.value = h.value; sel.queue = ''; $('dlgSave').disabled = true; msg('Визначаю чергу…');
  const s = sel.street, p = new URLSearchParams({ cityId: s.cityId, dsoId: s.dsoId, streetId: s.id, houseId: h.id });
  try {
    const g = await getJSON('/api/group?' + p);
    if (g.notFound || !g.queue) return msg('Для цього будинку черга не знайдена.', 'err');
    sel.queue = g.queue; $('dlgSave').disabled = false; msg(`Черга ${g.queue} · ${g.dsoShort || 'ДТЕК'}`, 'ok');
  } catch { msg('Не вдалося визначити чергу.', 'err'); }
}

F.city.input.addEventListener('input', () => { sel.city = null; resetFrom(0); F.street.input.disabled = true; searchCity(); });
F.street.input.addEventListener('input', () => { sel.street = null; resetFrom(2); searchStreet(); });
F.house.input.addEventListener('input', () => { sel.house = null; sel.queue = ''; $('dlgSave').disabled = true; msg(''); searchHouse(); });
F.house.input.addEventListener('focus', () => { if (sel.street && !sel.house) searchHouse(); });
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); if (!e.target.closest('.field')) hideLists(); });

$('addrBtn').onclick = () => {
  Object.assign(sel, addr ? { city: addr.city, street: addr.street, house: addr.house, queue: addr.queue, dsoId: addr.dsoId }
    : { city: null, street: null, house: null, queue: '', dsoId: 301 });
  F.city.input.value = sel.city?.value || (addr ? '' : 'м. Дніпро');
  F.street.input.value = sel.street?.value || ''; F.house.input.value = sel.house?.value || '';
  F.street.input.disabled = !sel.city; F.house.input.disabled = !sel.street;
  $('dlgSave').disabled = !sel.queue; msg(sel.queue ? `Черга ${sel.queue}` : '', sel.queue ? 'ok' : '');
  hideLists(); dlg.showModal();
  if (!addr) { searchDefaultCity(); }
};
async function searchDefaultCity() {
  // «м. Дніпро» підставлено за замовчуванням: одразу обираємо його, якщо він знайдений
  try {
    const items = (await getJSON('/api/cities?q=' + encodeURIComponent('Дніпро'))).items || [];
    const c = items.find((x) => x.value === 'м. Дніпро') || items[0];
    if (c && !sel.city && F.city.input.value === 'м. Дніпро') { sel.city = c; F.street.input.disabled = false; F.street.input.focus(); }
  } catch { /* без мережі лишаємо порожнім */ }
}
$('dlgSave').onclick = () => {
  if (!sel.queue || !sel.street || !sel.house || !sel.city) return;
  addr = { city: { id: sel.city.id, value: sel.city.value }, street: { id: sel.street.id, value: sel.street.value, cityId: sel.street.cityId, dsoId: sel.street.dsoId },
    house: { id: sel.house.id, value: sel.house.value }, queue: sel.queue, dsoId: sel.dsoId };
  localStorage.setItem(KEY, JSON.stringify(addr));
  dlg.close(); day = 0; render();
};

// ---------- запуск ----------
render();
loadSchedule().then(freshen);
setInterval(() => { if (!document.hidden && !dlg.open) render(); }, 30000);
setInterval(() => { if (!document.hidden && !dlg.open) loadSchedule().then(freshen); }, 3 * 60 * 1000);
window.addEventListener('online', () => loadSchedule().then(freshen));
document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); loadSchedule().then(freshen); } });
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
setInterval(tick, 1000);
