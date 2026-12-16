// Моє світло: чи є світло за моєю адресою і коли воно зміниться.
const KEY = 'moye-svitlo-v7';
const SCHED_KEY = 'moye-svitlo-schedule';
const OWN_KEY = 'moye-svitlo-own';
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
// Дані за адресою діють лише якщо вони свіжі й для тієї ж черги, що збережена в застосунку
function ownInfo(now) {
  if (!own || !addr || own.queue !== addr.queue || !own.fetched) return null;
  const f = Date.parse(own.fetched);
  if (!Number.isFinite(f) || Date.now() - f > OWN_FRESH_MIN * 60000) return null;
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

// ---------- відмальовка ----------
function setState(s) { document.body.dataset.state = s; }

function row(label, value) {
  const div = document.createElement('div');
  const dt = document.createElement('dt'), dd = document.createElement('dd');
  dt.textContent = label; dd.textContent = value;
  div.append(dt, dd); return div;
}

function renderStatus(now) {
  const facts = $('facts'); facts.replaceChildren();
  const text = $('stateText'), lead = $('lead');
  const finish = (state, t, l) => { setState(state); text.textContent = t; lead.textContent = l || ''; };

  if (!addr) return finish('none', 'Додай адресу', 'Щоб побачити, чи є світло за твоєю адресою і коли воно зміниться.');
  const today = dayData(now.key);
  if (!today) {
    if (net === 'error' && !sched) return finish('none', 'Немає даних', 'Не вдалося завантажити графік. Перевір інтернет і натисни «Оновити».');
    if (!sched) return finish('none', 'Завантаження…', '');
    return finish('none', 'Графіка немає', 'ДТЕК ще не опублікував графік на сьогодні для черги ' + addr.queue + '.');
  }

  const info = ownInfo(now);
  if (info && info.active) {
    const end = dtekMs(info.end), wait = end ? Math.round((end - nowMs(now)) / 60000) : null;
    finish('off', 'Світла немає',
      wait != null && wait > 0 ? `Світло з’явиться орієнтовно о ${info.end.slice(0, 5)}, через ${dur(wait)}.` : 'Очікуємо відновлення.');
    facts.append(
      row('Причина', (info.reason || 'Відключення').replace(/\s*\(.*\)\s*$/, '')),
      row('Початок', short(info.start) || '—'),
      row('Орієнтовне відновлення', info.end ? `до ${short(info.end)}` : 'невідомо'),
      row('Інформацію оновлено', new Date(info.fetched).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }).replace(', ', ' ')),
    );
    return;
  }
  const tomorrow = dayData(addDays(now.key, 1));
  const seq = tomorrow ? today.concat(tomorrow) : today;
  const i0 = Math.min(SLOTS - 1, Math.floor(now.mins / 30));
  const cur = seq[i0];
  let j = i0 + 1; while (j < seq.length && seq[j] === cur) j++;
  let s = i0; while (s > 0 && seq[s - 1] === cur) s--;
  const dateAt = (idx) => ddmm(addDays(now.key, Math.floor(idx / SLOTS)));
  const at = (idx) => `${hhmm(idx % SLOTS)} ${dateAt(idx)}`;
  const reachesEnd = j >= seq.length;
  const wait = j * 30 - now.mins;

  if (cur === 1) {
    finish('off', 'Світла немає',
      reachesEnd ? 'Відновлення не раніше ' + (tomorrow ? 'кінця графіка' : '24:00') + '.'
        : `Світло з’явиться о ${hhmm(j % SLOTS)}, через ${dur(wait)}.`);
    facts.append(
      row('Причина', 'Стабілізаційне відключення (за графіком)'),
      row('Початок', s === 0 ? 'з минулої доби' : at(s)),
      row('Орієнтовне відновлення', reachesEnd ? (tomorrow ? 'після кінця графіка' : 'після 24:00, графік на завтра ще не опубліковано') : `до ${at(j)}`),
    );
  } else {
    finish('on', 'Світло є',
      reachesEnd ? (tomorrow ? 'Відключень до кінця графіка немає.' : 'Сьогодні більше відключень немає.')
        : `Наступне відключення о ${hhmm(j % SLOTS)}, через ${dur(wait)}.`);
    if (!reachesEnd) {
      let e = j; while (e < seq.length && seq[e] === 1) e++;
      facts.append(row('Наступне відключення', at(j)), row('Орієнтовно до', e >= seq.length ? 'після кінця графіка' : at(e)));
    }
  }
  const upd = updatedText();
  if (upd) facts.append(row('Графік оновлено', upd.replace(/\.\d{4}/, '')));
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

  const key = addDays(now.key, day), data = dayData(key);
  const bar = $('bar'); bar.replaceChildren(); bar.classList.toggle('empty', !data);
  for (let h = 0; h < 24; h++) {
    const cell = document.createElement('div');
    cell.className = 'hr' + (day === 0 && h < Math.floor(now.mins / 60) ? ' past' : '');
    for (let k = 0; k < 2; k++) {
      const sp = document.createElement('span');
      if (data && data[h * 2 + k] === 1) sp.className = 'off';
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
  if (!data) { r.innerHTML = `<span class="none">${day ? 'Графік на завтра ще не опубліковано.' : 'Графіка на сьогодні немає.'}</span>`; return; }
  const off = runs(data, 1);
  if (!off.length) { r.innerHTML = '<span class="none">Відключень не заплановано.</span>'; return; }
  const total = off.reduce((a, [x, y]) => a + (y - x), 0) / 2;
  r.innerHTML = `Без світла <b>${String(total).replace('.', ',')} год</b>: ` +
    off.map(([x, y]) => `${hhmm(x)}–${y === SLOTS ? '24:00' : hhmm(y)}`).join(', ');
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
  $('updated').textContent = net === 'error' ? 'Немає зв’язку' + (upd ? ' · показано збережений графік' : '')
    : upd ? `Дані ДТЕК від ${upd.replace(/\.\d{4}/, '')}` : '';
}

function render() {
  const now = kyivNow();
  renderStatus(now); renderSched(now); renderChrome();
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
  await loadOwn();
  $('refresh').textContent = 'Оновити';
  render();
}
async function loadOwn() {
  try {
    const r = await fetch('data/address.json', { cache: 'no-store' });
    if (!r.ok) return;
    const d = await r.json();
    if (d && typeof d.active === 'boolean') { own = d; localStorage.setItem(OWN_KEY, JSON.stringify(d)); }
  } catch { /* файлу ще немає: показуємо графік */ }
}
$('refresh').onclick = () => loadSchedule(true);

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
loadSchedule();
setInterval(() => { if (!document.hidden && !dlg.open) render(); }, 30000);
setInterval(() => { if (!document.hidden) loadSchedule(); }, 5 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); loadSchedule(); } });
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
