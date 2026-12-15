(() => {
  'use strict';

  const KEY = 'moye-svitlo';
  const DTEK_URL = 'https://www.dtek-dnem.com.ua/ua/shutdowns';
  const SLOTS = 48;            // півгодинні проміжки
  const DAYS_AHEAD = 7;
  const NAMES = ['Світло є', 'Відключення', 'Можливе відключення'];
  const CLS = ['', 'off', 'maybe'];
  const QUEUES = [];
  for (let a = 1; a <= 18; a++) QUEUES.push(`${a}.1`); // ДТЕК ДнЕМ: черги GPV1.1–GPV18.1
  const WD = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

  const $ = (id) => document.getElementById(id);
  const pad = (n) => String(n).padStart(2, '0');

  // ---------- стан ----------
  const defaults = { v: 2, city: 'м. Дніпро', street: '', house: '', queue: '', theme: 'auto', notify: false, lead: 15, sched: {}, notified: [] };
  let st;
  try { st = Object.assign({}, defaults, JSON.parse(localStorage.getItem(KEY) || '{}')); }
  catch { st = { ...defaults }; }
  if (!st.sched || typeof st.sched !== 'object') st.sched = {};
  const save = () => localStorage.setItem(KEY, JSON.stringify(st));

  const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const dayOffset = (off) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + off); return d; };
  const qk = () => st.queue || '_';
  const bucket = () => (st.sched[qk()] ||= {});
  // Графік ДТЕК, який раз на ~20 хв оновлює GitHub Actions (data/schedule.json)
  const AUTO_KEY = KEY + '-auto';
  let auto = null;
  try { auto = JSON.parse(localStorage.getItem(AUTO_KEY) || 'null'); } catch { auto = null; }
  const autoDay = (key) => (st.queue && auto?.days?.[key]?.[st.queue]) || null;
  const manualDay = (key) => bucket()[key] || null;
  const getDay = (key) => manualDay(key) || autoDay(key);
  const ensureDay = (key) => (bucket()[key] ||= (autoDay(key) || Array(SLOTS).fill(0)).slice());

  // прибрати дні, старші за вчора
  (function cleanup() {
    const min = dateKey(dayOffset(-1));
    for (const q of Object.keys(st.sched)) {
      for (const k of Object.keys(st.sched[q])) if (k < min) delete st.sched[q][k];
      if (!Object.keys(st.sched[q]).length) delete st.sched[q];
    }
    st.notified = (st.notified || []).filter((k) => k.slice(0, 10) >= min);
    save();
  })();

  let sel = 0; // вибраний день (0 = сьогодні)

  // ---------- тема ----------
  function applyTheme() {
    if (st.theme === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', st.theme);
    $('themeBtn').title = { auto: 'Тема: як у системі', light: 'Тема: світла', dark: 'Тема: темна' }[st.theme];
  }
  $('themeBtn').onclick = () => {
    st.theme = { auto: 'light', light: 'dark', dark: 'auto' }[st.theme] || 'auto';
    save(); applyTheme(); toast($('themeBtn').title);
  };

  // ---------- тост ----------
  let toastT;
  function toast(text) {
    const e = $('toast'); e.textContent = text; e.classList.add('show');
    clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove('show'), 2000);
  }

  // ---------- адреса ----------
  const q = $('queue');
  q.append(new Option('Не знаю', ''));
  QUEUES.forEach((v) => q.append(new Option(`Черга ${v}`, v)));
  for (const k of ['city', 'street', 'house', 'queue']) {
    $(k).value = st[k] || '';
    $(k).addEventListener(k === 'queue' ? 'change' : 'input', (e) => { st[k] = e.target.value.trim(); save(); render(); });
  }
  const address = () => [st.city, st.street, st.house].filter(Boolean).join(', ');

  $('openDtek').onclick = () => {
    const a = address();
    if (st.street && navigator.clipboard) {
      navigator.clipboard.writeText(a).then(() => toast('Адресу скопійовано'), () => {});
    }
    window.open(DTEK_URL, '_blank', 'noopener');
  };

  // ---------- дні ----------
  function renderDays() {
    const box = $('days'); box.innerHTML = '';
    for (let i = 0; i < DAYS_AHEAD; i++) {
      const d = dayOffset(i), key = dateKey(d), data = getDay(key);
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'day' + (i === sel ? ' active' : '');
      b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', i === sel);
      b.setAttribute('aria-label', `${i < 2 ? (i ? 'Завтра' : 'Сьогодні') : WD[d.getDay()]}, ${d.getDate()}.${pad(d.getMonth() + 1)}`);
      const title = i === 0 ? 'Сьогодні' : i === 1 ? 'Завтра' : WD[d.getDay()];
      b.innerHTML = `<b>${title}</b><small>${d.getDate()}.${pad(d.getMonth() + 1)}</small><span class="dot${data && data.some(Boolean) ? ' has' : ''}"></span>`;
      b.onclick = () => { sel = i; render(); };
      box.append(b);
    }
  }

  // ---------- сітка ----------
  let paint = null; // значення, яким «малюємо» під час протягування
  function renderGrid() {
    const g = $('grid'); g.innerHTML = '';
    const data = getDay(dateKey(dayOffset(sel))) || Array(SLOTS).fill(0);
    const now = new Date(), curSlot = now.getHours() * 2 + (now.getMinutes() >= 30 ? 1 : 0);
    for (let h = 0; h < 24; h++) {
      const cell = document.createElement('div'); cell.className = 'hour';
      for (let half = 0; half < 2; half++) {
        const i = h * 2 + half, v = data[i];
        const s = document.createElement('button');
        s.type = 'button'; s.dataset.i = i;
        s.className = 'slot ' + CLS[v] + (sel === 0 && i === curSlot ? ' cur' : '') + (sel === 0 && i < curSlot ? ' past' : '');
        s.textContent = half ? ':30' : pad(h);
        s.setAttribute('aria-label', `${pad(h)}:${half ? '30' : '00'}–${half ? pad(h + 1) + ':00' : pad(h) + ':30'}, ${NAMES[v].toLowerCase()}`);
        cell.append(s);
      }
      g.append(cell);
    }
  }
  function setSlot(i, v) {
    const arr = ensureDay(dateKey(dayOffset(sel)));
    if (arr[i] === v) return;
    arr[i] = v;
    const el = $('grid').querySelector(`[data-i="${i}"]`);
    if (el) el.className = el.className.replace(/\b(off|maybe)\b/g, '').trim() + (CLS[v] ? ' ' + CLS[v] : '');
  }
  const grid = $('grid');
  // Дотик: тап змінює клітинку, протягування вбік фарбує кілька; вертикальний свайп лишається прокруткою.
  let start = null, painted = false;
  const cellVal = (i) => (getDay(dateKey(dayOffset(sel))) || [])[i] || 0;
  grid.addEventListener('pointerdown', (e) => {
    const s = e.target.closest('.slot'); if (!s) return;
    const i = +s.dataset.i;
    start = i; painted = false; paint = (cellVal(i) + 1) % 3;
  });
  grid.addEventListener('pointermove', (e) => {
    if (paint === null) return;
    const s = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.slot');
    if (!s) return;
    const i = +s.dataset.i;
    if (!painted && i === start) return;
    if (!painted) { setSlot(start, paint); painted = true; }
    setSlot(i, paint);
  });
  window.addEventListener('pointerup', () => {
    if (paint === null) return;
    if (!painted) setSlot(start, paint);
    paint = null; save(); render();
  });
  window.addEventListener('pointercancel', () => {
    if (paint === null) return;
    paint = null; if (painted) { save(); render(); }
  });
  grid.addEventListener('keydown', (e) => {
    const s = e.target.closest('.slot');
    if (s && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      const i = +s.dataset.i;
      setSlot(i, (cellVal(i) + 1) % 3); save(); render();
      $('grid').querySelector(`[data-i="${i}"]`)?.focus();
    }
  });

  $('copyPrev').onclick = () => {
    const prev = getDay(dateKey(dayOffset(sel - 1)));
    if (!prev || !prev.some(Boolean)) { toast('Попередній день порожній'); return; }
    bucket()[dateKey(dayOffset(sel))] = prev.slice(); save(); render(); toast('Скопійовано з попереднього дня');
  };
  $('clearDay').onclick = () => {
    const key = dateKey(dayOffset(sel));
    if (!manualDay(key)) { toast(autoDay(key) ? 'Це графік ДТЕК, його не змінено' : 'День і так порожній'); return; }
    delete bucket()[key]; save(); render();
    toast(autoDay(key) ? 'Повернуто графік ДТЕК' : 'День очищено');
  };

  // ---------- підсумок ----------
  const hrs = (n) => { const h = n / 2; return (Number.isInteger(h) ? h : h.toFixed(1).replace('.', ',')) + ' год'; };
  function ranges(arr, val) {
    const out = []; let s = -1;
    for (let i = 0; i <= SLOTS; i++) {
      if (i < SLOTS && arr[i] === val) { if (s < 0) s = i; }
      else if (s >= 0) { out.push(`${slotTime(s)}–${slotTime(i)}`); s = -1; }
    }
    return out;
  }
  const slotTime = (i) => `${pad(Math.floor(i / 2))}:${i % 2 ? '30' : '00'}`;
  function renderSum() {
    const data = getDay(dateKey(dayOffset(sel)));
    $('queueBadge').textContent = st.queue ? `Черга ${st.queue}` : 'Черга не вибрана';
    renderSource();
    if (!data || !data.some(Boolean)) { $('sum').textContent = data ? 'Відключень не заплановано.' : 'Графік на цей день не внесено.'; return; }
    const off = data.filter((v) => v === 1).length, mb = data.filter((v) => v === 2).length;
    const r = ranges(data, 1), rm = ranges(data, 2);
    $('sum').innerHTML = `Без світла <b>${hrs(off)}</b>${mb ? `, можливо ще <b>${hrs(mb)}</b>` : ''}.`
      + (r.length ? `<br>Відключення: ${r.join(', ')}` : '')
      + (rm.length ? `<br>Можливі: ${rm.join(', ')}` : '');
  }

  // ---------- джерело графіка ----------
  const shortDT = (s) => (s || '').replace(/^(\d{2})\.(\d{2})\.\d{4}\s*/, '$1.$2 ');
  function renderSource() {
    const key = dateKey(dayOffset(sel)), el = $('source');
    if (!el) return;
    const manual = manualDay(key), a = autoDay(key);
    $('clearDay').textContent = manual && a ? 'Повернути графік ДТЕК' : 'Очистити';
    el.className = 'source';
    if (!st.queue) {
      el.textContent = auto ? 'Вибери чергу вище, і графік ДТЕК підтягнеться сам.' : 'Вибери чергу вище.';
      el.classList.add('warn');
    } else if (manual) {
      el.textContent = a ? '✎ Змінено вручну. Графік ДТЕК для цього дня є, його можна повернути.' : '✎ Внесено вручну.';
    } else if (a) {
      el.textContent = `● Графік ДТЕК, оновлено ${shortDT(auto.dtek_updated)}`;
      el.classList.add('live');
    } else if (auto) {
      el.textContent = 'ДТЕК ще не опублікував графік на цей день.';
    } else {
      el.textContent = autoState === 'error' ? 'Не вдалося завантажити графік ДТЕК. Перевір інтернет.' : 'Завантажую графік ДТЕК…';
    }
  }
  let autoState = 'idle';
  async function loadAuto() {
    try {
      const r = await fetch('data/schedule.json?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) throw new Error(r.status);
      const data = await r.json();
      if (!data || typeof data.days !== 'object') throw new Error('bad data');
      const changed = JSON.stringify(data) !== JSON.stringify(auto);
      auto = data; autoState = 'ok';
      localStorage.setItem(AUTO_KEY, JSON.stringify(auto));
      if (changed && paint === null) render();
    } catch {
      autoState = 'error';
      if (paint === null) renderSum();
    }
  }

  // ---------- «зараз» ----------
  function timeline() {
    // послідовність слотів від сьогодні далі, поки дні внесені
    const seq = [];
    for (let d = 0; d < DAYS_AHEAD; d++) {
      const data = getDay(dateKey(dayOffset(d)));
      if (!data) { if (d === 0) return null; break; }
      seq.push(...data);
    }
    return seq;
  }
  function fmtDur(min) {
    const h = Math.floor(min / 60), m = min % 60;
    return (h ? `${h} год ` : '') + (m || !h ? `${m} хв` : '').trim();
  }
  function renderNow() {
    const box = $('now'), now = new Date();
    $('nowMeta').textContent = [address() || 'Адреса не вказана', st.queue && `черга ${st.queue}`].filter(Boolean).join(' · ');
    const today = getDay(dateKey(dayOffset(0)));
    const tl = $('timeline'); tl.innerHTML = '';
    (today || Array(SLOTS).fill(0)).forEach((v) => { const i = document.createElement('i'); if (CLS[v]) i.className = CLS[v]; tl.append(i); });
    const needle = document.createElement('span'); needle.className = 'needle';
    needle.style.left = ((now.getHours() * 60 + now.getMinutes()) / 1440 * 100) + '%';
    tl.append(needle);
    tl.style.opacity = today ? 1 : .35;

    const seq = timeline();
    box.className = 'now';
    if (!seq) {
      $('nowState').textContent = st.queue ? 'Графіка на сьогодні немає' : 'Вибери свою чергу';
      $('nowNext').textContent = !st.queue ? 'Черга потрібна, щоб підтягнути графік ДТЕК.'
        : auto ? 'ДТЕК ще не опублікував графік на сьогодні. Можна внести його вручну.'
        : autoState === 'error' ? 'Не вдалося завантажити графік ДТЕК. Можна внести його вручну.' : 'Завантажую графік ДТЕК…';
      return;
    }
    const mins = now.getHours() * 60 + now.getMinutes();
    const i0 = Math.floor(mins / 30), cur = seq[i0];
    box.classList.add('s' + cur);
    $('nowState').textContent = NAMES[cur];
    let j = i0 + 1; while (j < seq.length && seq[j] === cur) j++;
    if (j >= seq.length) {
      $('nowNext').textContent = seq.length > SLOTS ? 'Без змін до кінця внесеного графіка.' : 'Без змін до кінця дня. Графік на завтра ще не внесено.';
      return;
    }
    const at = slotTime(j % SLOTS), dd = Math.floor(j / SLOTS);
    const when = dd === 0 ? '' : dd === 1 ? ' завтра' : ` ${dayOffset(dd).getDate()}.${pad(dayOffset(dd).getMonth() + 1)}`;
    $('nowNext').textContent = `${NAMES[seq[j]]}${when} о ${at} — через ${fmtDur(j * 30 - mins)}.`;
  }

  // ---------- вставка текстом ----------
  const RANGE_RE = /(?:^|[^\d.:])(\d{1,2})(?:[:.](\d{2}))?\s*(?:[-–—]|до|по)\s*(\d{1,2})(?:[:.](\d{2}))?(?![\d])/gi;
  function parseText(text) {
    const items = [];
    for (const line of text.split(/\n+/)) {
      const val = /можлив/i.test(line) ? 2 : 1;
      RANGE_RE.lastIndex = 0; let m;
      while ((m = RANGE_RE.exec(line))) {
        const h1 = +m[1], m1 = +(m[2] || 0), h2 = +m[3], m2 = +(m[4] || 0);
        if (h1 > 24 || h2 > 24 || m1 > 59 || m2 > 59) continue;
        const a = Math.floor((h1 * 60 + m1) / 30);
        let b = Math.ceil((h2 * 60 + m2) / 30);
        if (b === 0) b = SLOTS;              // «до 00:00» = до півночі
        if (b <= a || b > SLOTS) continue;
        items.push({ a, b, val });
      }
    }
    return items;
  }
  function pastePreview() {
    const items = parseText($('pasteText').value);
    $('pastePreview').innerHTML = items.length
      ? 'Знайдено: ' + items.map((x) => `<b>${slotTime(x.a)}–${slotTime(x.b)}</b>${x.val === 2 ? ' (можливе)' : ''}`).join(', ')
      : 'Поки нічого не розпізнано.';
    return items;
  }
  $('pasteBtn').onclick = () => {
    const d = dayOffset(sel);
    $('pasteDlg').querySelector('h3').textContent = `Вставити графік на ${d.getDate()}.${pad(d.getMonth() + 1)}`;
    $('pasteText').value = ''; pastePreview(); $('pasteDlg').showModal(); $('pasteText').focus();
  };
  $('pasteText').addEventListener('input', pastePreview);
  $('pasteApply').onclick = (e) => {
    const items = pastePreview();
    if (!items.length) { e.preventDefault(); toast('Не знайшов жодного проміжку часу'); return; }
    const key = dateKey(dayOffset(sel));
    if ($('pasteReplace').checked) bucket()[key] = Array(SLOTS).fill(0);
    const arr = ensureDay(key);
    for (const { a, b, val } of items) for (let i = a; i < b; i++) arr[i] = (arr[i] === 1 || val === 1) ? 1 : Math.max(arr[i], val);
    save(); render(); toast(`Внесено проміжків: ${items.length}`);
  };

  // ---------- нагадування ----------
  $('notify').checked = !!st.notify;
  $('lead').value = String(st.lead || 15);
  $('lead').onchange = (e) => { st.lead = +e.target.value; save(); };
  $('notify').onchange = async (e) => {
    if (e.target.checked) {
      if (!('Notification' in window)) { e.target.checked = false; toast('Браузер не підтримує сповіщення'); return; }
      const p = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      if (p !== 'granted') { e.target.checked = false; toast('Сповіщення заборонено в браузері'); return; }
    }
    st.notify = e.target.checked; save();
    toast(st.notify ? 'Нагадування увімкнено' : 'Нагадування вимкнено');
  };
  async function checkNotify() {
    if (!st.notify || !('Notification' in window) || Notification.permission !== 'granted') return;
    const seq = timeline(); if (!seq) return;
    const now = new Date(), mins = now.getHours() * 60 + now.getMinutes();
    for (let j = Math.floor(mins / 30) + 1; j < seq.length; j++) {
      const until = j * 30 - mins;
      if (until > st.lead) break;
      if (seq[j] === 1 && seq[j - 1] !== 1) {
        const id = dateKey(dayOffset(Math.floor(j / SLOTS))) + '#' + (j % SLOTS);
        if (st.notified.includes(id)) continue;
        st.notified.push(id); save();
        const body = `Відключення о ${slotTime(j % SLOTS)}, через ${fmtDur(until)}.${st.queue ? ' Черга ' + st.queue + '.' : ''}`;
        try {
          const reg = await navigator.serviceWorker?.getRegistration();
          if (reg) reg.showNotification('Моє світло', { body, icon: 'icon-192.png', tag: id });
          else new Notification('Моє світло', { body, icon: 'icon-192.png', tag: id });
        } catch { /* ignore */ }
      }
    }
  }

  // ---------- резервна копія ----------
  $('exportBtn').onclick = () => {
    const blob = new Blob([JSON.stringify(st, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `moye-svitlo-${dateKey(new Date())}.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $('importBtn').onclick = () => $('importFile').click();
  $('importFile').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!data || typeof data !== 'object' || typeof data.sched !== 'object') throw new Error();
      st = Object.assign({}, defaults, data); save();
      for (const k of ['city', 'street', 'house', 'queue']) $(k).value = st[k] || '';
      applyTheme(); render(); toast('Дані відновлено');
    } catch { toast('Це не схоже на копію «Мого світла»'); }
    e.target.value = '';
  };

  // ---------- рендер ----------
  function render() { renderDays(); renderGrid(); renderSum(); renderNow(); }
  applyTheme(); render(); checkNotify();
  loadAuto().then(checkNotify);
  setInterval(() => { if (!document.hidden) loadAuto(); }, 5 * 60 * 1000);
  let lastMin = -1;
  setInterval(() => {
    const m = new Date().getMinutes();
    if (m !== lastMin) { lastMin = m; if (paint === null) { renderNow(); if (m % 30 === 0) renderGrid(); } checkNotify(); }
  }, 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); loadAuto().then(checkNotify); } });

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
