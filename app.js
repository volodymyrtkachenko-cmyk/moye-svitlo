(() => {
  'use strict';

  const KEY = 'moye-svitlo';
  const AUTO_KEY = KEY + '-auto';
  const SLOTS = 48;                       // півгодинні проміжки доби
  const QUEUES = Array.from({ length: 18 }, (_, i) => `${i + 1}.1`); // ДТЕК ДнЕМ: GPV1.1–GPV18.1
  const LEADS = [10, 15, 30, 60];
  const STALE_HOURS = 6;                  // після скількох годин без оновлень ДТЕК попереджаємо

  const $ = (id) => document.getElementById(id);
  const pad = (n) => String(n).padStart(2, '0');
  const NS = 'http://www.w3.org/2000/svg';

  // ---------- налаштування ----------
  const defaults = { queue: '', notify: false, lead: 15, notified: [] };
  let st = { ...defaults };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    st = { ...defaults, queue: QUEUES.includes(raw.queue) ? raw.queue : '', notify: !!raw.notify,
      lead: LEADS.includes(raw.lead) ? raw.lead : 15, notified: Array.isArray(raw.notified) ? raw.notified : [] };
  } catch { /* порожні налаштування */ }
  const save = () => localStorage.setItem(KEY, JSON.stringify(st));

  // ---------- час (завжди за Києвом, навіть якщо телефон в іншому поясі) ----------
  const fmtKyiv = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const dbg = new URLSearchParams(location.search).get('now'); // ?now=14:10 для перевірки станів
  function kyivNow() {
    const o = {};
    for (const p of fmtKyiv.formatToParts(new Date())) o[p.type] = p.value;
    let mins = +o.hour * 60 + +o.minute;
    if (dbg && /^\d{1,2}:\d{2}$/.test(dbg)) { const [h, m] = dbg.split(':'); mins = +h * 60 + +m; }
    return { key: `${o.year}-${o.month}-${o.day}`, mins };
  }
  const addDays = (key, n) => {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  };
  const slotTime = (i) => `${pad(Math.floor(i / 2) % 24)}:${i % 2 ? '30' : '00'}`;
  const dur = (min) => {
    if (min < 1) return 'менше хвилини';
    const h = Math.floor(min / 60), m = Math.round(min % 60);
    return (h ? `${h} год` : '') + (h && m ? ' ' : '') + (m ? `${m} хв` : '');
  };
  const hoursText = (slots) => { const h = slots / 2; return (Number.isInteger(h) ? h : h.toFixed(1).replace('.', ',')) + ' год'; };

  // ---------- дані ДТЕК ----------
  let auto = null, loadState = 'idle', fetchedOk = 0;
  try { auto = JSON.parse(localStorage.getItem(AUTO_KEY) || 'null'); } catch { auto = null; }
  const dayData = (key) => (st.queue && auto?.days?.[key]?.[st.queue]) || null;

  async function loadAuto(manual) {
    loadState = 'loading'; if (manual) $('refresh').textContent = 'Оновлюю…';
    try {
      const r = await fetch('data/schedule.json', { cache: 'no-store' });
      if (!r.ok) throw new Error(r.status);
      const data = await r.json();
      if (!data || typeof data.days !== 'object') throw new Error('bad data');
      auto = data; loadState = 'ok'; fetchedOk = Date.now();
      localStorage.setItem(AUTO_KEY, JSON.stringify(auto));
      if (manual) toast('Графік оновлено');
    } catch {
      loadState = 'error';
      if (manual) toast('Не вдалося завантажити. Перевір інтернет.');
    }
    $('refresh').textContent = 'Оновити';
    render();
  }

  // послідовність слотів від сьогодні: [{key, slots}], поки дні є в графіку
  function sequence(today) {
    const seq = [];
    for (let d = 0; d < 4; d++) {
      const data = dayData(addDays(today, d));
      if (!data) break;
      seq.push(...data);
    }
    return seq;
  }

  const STATE_NAME = ['Світло є', 'Світла немає', 'Можливе відключення'];
  const STATE_CLS = ['on', 'off', 'maybe'];

  // ---------- кільце доби ----------
  const R = 118, C = 160, SW = 24;
  const polar = (deg, r = R) => { const a = (deg - 90) * Math.PI / 180; return [C + r * Math.cos(a), C + r * Math.sin(a)]; };
  const f = (n) => n.toFixed(2);
  function arcPath(a0, a1) {
    const [x0, y0] = polar(a0), [x1, y1] = polar(a1);
    return `M${f(x0)} ${f(y0)}A${R} ${R} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${f(x1)} ${f(y1)}`;
  }
  const el = (name, attrs) => { const e = document.createElementNS(NS, name); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };

  function runs(arr, from = 0) {
    const out = []; let s = from;
    for (let i = from + 1; i <= arr.length; i++) {
      if (i === arr.length || arr[i] !== arr[s]) { out.push({ a: s, b: i, v: arr[s] }); s = i; }
    }
    return out;
  }

  function drawRing(today, mins) {
    const svg = $('ring'); svg.innerHTML = '';
    svg.append(el('circle', { cx: C, cy: C, r: R, fill: 'none', stroke: 'rgba(255,255,255,.06)', 'stroke-width': SW }));

    const data = dayData(today);
    if (data) {
      const nowDeg = mins / 1440 * 360;
      const g = el('g', { fill: 'none', 'stroke-width': SW, class: 'seg' });
      const gap = 0.7;
      for (const r of runs(data)) {
        const a0 = r.a / SLOTS * 360 + gap, a1 = r.b / SLOTS * 360 - gap;
        g.append(el('path', { d: arcPath(a0, a1), class: 'seg-' + STATE_CLS[r.v], 'stroke-linecap': 'butt' }));
      }
      // минуле тьмяніє: яскрава копія обрізана клином від «зараз» до кінця доби
      const dim = g.cloneNode(true); dim.setAttribute('opacity', '.32');
      const pts = [`${C},${C}`];
      for (let d = nowDeg; d <= 360; d += 5) pts.push(polar(d, 200).map(f).join(','));
      pts.push(polar(360, 200).map(f).join(','));
      const clip = el('clipPath', { id: 'future' }); clip.append(el('polygon', { points: pts.join(' ') }));
      svg.append(clip, dim);
      g.setAttribute('clip-path', 'url(#future)');
      svg.append(g);

      const [nx, ny] = polar(nowDeg);
      svg.append(el('circle', { cx: f(nx), cy: f(ny), r: 11, class: 'needle' }));
    }

    for (const [h, label] of [[0, '00'], [6, '06'], [12, '12'], [18, '18']]) {
      const [x, y] = polar(h / 24 * 360, R + 26);
      const t = el('text', { x: f(x), y: f(y), class: 'lbl' }); t.textContent = label; svg.append(t);
    }
  }

  // ---------- головний рендер ----------
  function setState(s) {
    document.body.dataset.state = s;
    $('themeColor').content = '#0b0c0e';
  }

  function render() {
    const now = kyivNow(), today = now.key, mins = now.mins;
    $('queueLabel').textContent = st.queue ? `Черга ${st.queue}` : 'Обрати чергу';
    $('clock').textContent = `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;
    renderFooter();

    const seq = sequence(today);
    drawRing(today, mins);
    const nextBox = $('nextBox'); nextBox.hidden = true;
    $('daySum').innerHTML = '';

    if (!st.queue) return empty('Обери чергу', 'Дізнатись її можна на сайті ДТЕК', '');
    if (!seq.length) {
      if (!auto) return empty(loadState === 'error' ? 'Немає даних' : 'Завантажую…',
        loadState === 'error' ? 'Не вдалося завантажити графік ДТЕК' : 'Графік ДТЕК', '');
      return empty('Графіка немає', 'ДТЕК ще не опублікував графік на сьогодні', '');
    }

    const i0 = Math.min(SLOTS - 1, Math.floor(mins / 30)), cur = seq[i0];
    setState(STATE_CLS[cur]);
    $('kicker').textContent = 'зараз';
    $('status').textContent = STATE_NAME[cur];

    let j = i0 + 1; while (j < seq.length && seq[j] === cur) j++;
    if (j >= seq.length) {
      $('until').textContent = 'без змін до кінця графіка';
      $('count').textContent = '';
    } else {
      $('until').textContent = cur === 0 ? 'до відключення' : cur === 1 ? 'до появи світла' : 'можливе до';
      $('count').textContent = dur(j * 30 - mins);
    }

    const t = dayData(today);
    const off = t.filter((v) => v === 1).length, mb = t.filter((v) => v === 2).length;
    $('daySum').innerHTML = off || mb
      ? `Сьогодні без світла <b>${hoursText(off)}</b>${mb ? `, можливо ще <b>${hoursText(mb)}</b>` : ''}`
      : 'Сьогодні відключень не заплановано';

    renderNext(seq, j, mins);
    checkNotify(seq, mins, today);
  }

  function empty(title, sub, kicker) {
    setState('none');
    $('kicker').textContent = kicker || '';
    $('status').textContent = title;
    $('until').textContent = sub;
    $('count').textContent = '';
  }

  function renderNext(seq, from, mins) {
    const list = $('nextList'); list.innerHTML = '';
    if (from >= seq.length) return;
    const dayLbl = (slot) => { const d = Math.floor(slot / SLOTS); return d === 0 ? '' : d === 1 ? 'завтра · ' : `+${d} дн. · `; };
    const inText = (min) => (min >= 180 ? `${min % 60 ? '≈' : ''}${Math.round(min / 60)} год` : dur(min));
    let shown = 0;
    for (const r of runs(seq, from)) {
      if (shown >= 3) break;
      const li = document.createElement('li');
      const cls = STATE_CLS[r.v], open = r.b >= seq.length;
      const title = r.v === 0 ? 'Світло з’явиться' : r.v === 1 ? 'Відключення' : 'Можливе відключення';
      li.innerHTML =
        `<span class="dot" style="background:var(--${cls})"></span>` +
        `<div><div class="t1">${title}</div><div class="t2">${open ? 'щонайменше ' : ''}${dur((r.b - r.a) * 30)}</div></div>` +
        `<div class="when"><div class="time">${slotTime(r.a)}</div><div class="in">${dayLbl(r.a)}за ${inText(r.a * 30 - mins)}</div></div>`;
      list.append(li); shown++;
    }
    $('nextBox').hidden = !shown;
  }

  function renderFooter() {
    const foot = $('foot'), u = $('updated'); foot.classList.remove('stale');
    if (!auto) { u.textContent = loadState === 'error' ? 'Графік не завантажено' : 'Завантажую графік…'; return; }
    const m = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2})$/.exec(auto.dtek_updated || '');
    let txt = auto.dtek_updated ? `Дані ДТЕК від ${auto.dtek_updated.replace(/\.\d{4}/, '')}` : 'Дані ДТЕК';
    if (m) {
      // dtek_updated — київський час; порівнюємо з «зараз» через ту ж зону
      const k = kyivNow(), [y, mo, d] = k.key.split('-').map(Number);
      const nowMs = Date.UTC(y, mo - 1, d, 0, k.mins), thenMs = Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4], +m[5]);
      if ((nowMs - thenMs) / 3.6e6 > STALE_HOURS) { foot.classList.add('stale'); txt += ' · давно не оновлювалось'; }
    }
    if (loadState === 'error') { foot.classList.add('stale'); txt += ' · офлайн'; }
    u.textContent = txt;
  }

  // ---------- аркуш налаштувань ----------
  const sheet = $('sheet');
  const qBox = $('queues');
  QUEUES.forEach((q) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'q'; b.textContent = q; b.setAttribute('role', 'radio'); b.dataset.q = q;
    b.onclick = () => { st.queue = q; save(); syncSheet(); render(); };
    qBox.append(b);
  });
  const leadBox = $('lead');
  LEADS.forEach((m) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = m === 60 ? '1 год' : `${m} хв`; b.setAttribute('role', 'radio'); b.dataset.m = m;
    b.onclick = () => { st.lead = m; save(); syncSheet(); };
    leadBox.append(b);
  });
  function syncSheet() {
    qBox.querySelectorAll('.q').forEach((b) => b.setAttribute('aria-checked', b.dataset.q === st.queue));
    leadBox.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', +b.dataset.m === st.lead));
    $('notify').checked = st.notify;
    leadBox.classList.toggle('disabled', !st.notify);
  }
  const openSheet = () => { syncSheet(); sheet.showModal(); };
  $('queueChip').onclick = openSheet;
  $('closeSheet').onclick = () => sheet.close();
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
  sheet.addEventListener('close', render);

  $('notify').onchange = async (e) => {
    if (e.target.checked) {
      if (!('Notification' in window)) { e.target.checked = false; toast('Браузер не підтримує сповіщення'); return; }
      const p = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      if (p !== 'granted') { e.target.checked = false; toast('Сповіщення заборонено в налаштуваннях браузера'); return; }
    }
    st.notify = e.target.checked; save(); syncSheet();
  };

  // ---------- сповіщення ----------
  async function checkNotify(seq, mins, today) {
    if (!st.notify || !('Notification' in window) || Notification.permission !== 'granted') return;
    for (let j = Math.floor(mins / 30) + 1; j < seq.length; j++) {
      const until = j * 30 - mins;
      if (until > st.lead) break;
      if (seq[j] === 1 && seq[j - 1] !== 1) {
        const id = `${addDays(today, Math.floor(j / SLOTS))}#${j % SLOTS}#${st.queue}`;
        if (st.notified.includes(id)) continue;
        st.notified = [...st.notified.filter((x) => x.slice(0, 10) >= addDays(today, -1)), id]; save();
        const body = `Відключення о ${slotTime(j)}, через ${dur(until)}. Черга ${st.queue}.`;
        try {
          const reg = await navigator.serviceWorker?.getRegistration();
          if (reg) reg.showNotification('Моє світло', { body, icon: 'icon-192.png', tag: id });
          else new Notification('Моє світло', { body, icon: 'icon-192.png', tag: id });
        } catch { /* ignore */ }
      }
    }
  }

  // ---------- дрібниці ----------
  let toastT;
  function toast(text) {
    const e = $('toast'); e.textContent = text; e.classList.add('show');
    clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove('show'), 2200);
  }
  $('refresh').onclick = () => loadAuto(true);

  // ---------- запуск ----------
  render();
  loadAuto().then(() => { if (!st.queue && !sheet.open) openSheet(); });
  if (!st.queue) openSheet();
  let lastMin = -1;
  setInterval(() => {
    const m = kyivNow().mins;
    if (m !== lastMin) { lastMin = m; if (!sheet.open) render(); }
  }, 10000);
  setInterval(() => { if (!document.hidden) loadAuto(); }, 5 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); loadAuto(); } });

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
