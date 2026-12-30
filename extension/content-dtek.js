// Виконується лише у вкладці dtek-dnem.com.ua/ua/shutdowns, коли користувач натиснув «Автоперевірка в ДТЕК».
// Не обходить капчу чи WAF: чекає, поки сторінка нормально завантажиться у браузері користувача.
const PENDING_MAX_AGE_MS = 5 * 60 * 1000;
const LOOKALIKES = {
  A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', I: 'І', K: 'К', M: 'М', O: 'О', P: 'Р', T: 'Т', X: 'Х',
  a: 'а', c: 'с', e: 'е', i: 'і', o: 'о', p: 'р', x: 'х', y: 'у',
};
const normHouse = (h) => String(h || '')
  .trim()
  .replace(/[ABCEHIKMOPTXaceiopxy]/g, (c) => LOOKALIKES[c] || c)
  .replace(/\s+/g, '')
  .toUpperCase();

const stripStreet = (s) => String(s || '')
  .replace(/(?:вулиця|вул\.?|проспект|просп\.?|пр-т|провулок|пров\.?|бульвар|бул\.?|площа|пл\.?|тупик|туп\.?|шосе)/giu, '')
  .replace(/\s+/g, ' ')
  .trim();

function showBanner(text, actionLabel, onAction) {
  let box = document.getElementById('ms-ext-banner');
  if (!box) {
    box = document.createElement('div');
    box.id = 'ms-ext-banner';
    Object.assign(box.style, {
      position: 'fixed', right: '16px', bottom: '16px', zIndex: '999999',
      maxWidth: '340px', padding: '12px 14px', borderRadius: '14px',
      background: '#14161a', color: '#f4f5f7', border: '1px solid rgba(255,255,255,.16)',
      boxShadow: '0 14px 36px rgba(0,0,0,.5)', fontFamily: 'system-ui,sans-serif',
      fontSize: '13.5px', lineHeight: '1.4',
    });
    document.body.append(box);
  }
  box.replaceChildren();
  const title = document.createElement('div');
  title.style.fontWeight = '700';
  title.style.marginBottom = '4px';
  title.textContent = '⚡ Моє світло';
  const body = document.createElement('div');
  body.textContent = text;
  box.append(title, body);
  if (actionLabel && onAction) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = actionLabel;
    Object.assign(btn.style, {
      marginTop: '9px', padding: '7px 12px', borderRadius: '9px', border: '0',
      background: '#f59e0b', color: '#0b0c0e', fontWeight: '700', cursor: 'pointer',
    });
    btn.onclick = onAction;
    box.append(btn);
  }
}

function fillInputIfPresent(selector, value) {
  if (!value) return;
  const el = document.querySelector(selector);
  if (!el || el.value === value) return;
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function parseVisibleYellowBox() {
  const el = document.querySelector('#showCurOutage, .show-cur-outage, .m-attention, [id*="outage"]');
  const text = (el?.innerText || '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const startMatch = /(?:^|[\s,.;:(])(?:початк[а-яіїєґ']*|з)(?=[\s:–—-])[^0-9]{0,18}(\d{1,2}:\d{2}\s+\d{2}\.\d{2}\.\d{4})/i.exec(text);
  const endMatch = /(?:^|[\s,.;:(])(?:відновлен[а-яіїєґ']*|до)(?=[\s:–—-])[^0-9]{0,22}(\d{1,2}:\d{2}\s+\d{2}\.\d{2}\.\d{4})/i.exec(text);
  if (!startMatch && !endMatch && !/екстрені|аварійн|стабілізаційн|відключен/i.test(text)) return null;
  let reason = '';
  if (/екстрені|екстрен/i.test(text)) reason = 'Екстрене відключення';
  else if (/аварійн/i.test(text)) reason = 'Аварійне відключення';
  else if (/стабілізаційн/i.test(text)) reason = 'Стабілізаційне відключення';
  else if (/планов|ремонт/i.test(text)) reason = 'Планові ремонтні роботи';
  return {
    active: !/відключень немає/i.test(text) || Boolean(endMatch),
    reason,
    start: startMatch ? startMatch[1] : '',
    end: endMatch ? endMatch[1] : '',
    fetched: new Date().toISOString(),
  };
}

async function queryHomeNum(city, street) {
  const csrf = document.querySelector('meta[name="csrf-token"]')?.content || '';
  const ajax = document.querySelector('meta[name="ajaxUrl"]')?.content || '/ua/ajax';
  if (!csrf) return null;
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const upd = `${p(now.getDate())}.${p(now.getMonth() + 1)}.${now.getFullYear()} ${p(now.getHours())}:${p(now.getMinutes())}`;
  const body = new URLSearchParams();
  body.append('method', 'getHomeNum');
  body.append('data[0][name]', 'city'); body.append('data[0][value]', city);
  body.append('data[1][name]', 'street'); body.append('data[1][value]', street);
  body.append('data[2][name]', 'updateFact'); body.append('data[2][value]', upd);
  const r = await fetch(ajax, {
    method: 'POST',
    body,
    headers: { 'X-CSRF-Token': csrf, 'X-Requested-With': 'XMLHttpRequest' },
  });
  if (!r.ok) return null;
  const text = await r.text();
  try { return JSON.parse(text); } catch { return null; }
}

function sendResult(payload) {
  chrome.runtime.sendMessage({ type: 'DTEK_RESULT', payload });
}

async function runPending(req) {
  fillInputIfPresent('#city, input[name="city"]', req.city);
  fillInputIfPresent('#street, input[name="street"]', req.street);
  fillInputIfPresent('#house_num, input[name="house_num"]', req.house);

  if (!document.querySelector('meta[name="csrf-token"]')) {
    showBanner('Очікую повного завантаження сторінки ДТЕК. Якщо з’явилась перевірка безпеки — пройди її вручну, після чого онови сторінку.');
    return;
  }

  const sendVisibleBtn = () => showBanner(
    `Перевір будинок «${req.city}, ${req.street}, ${req.house}» на сторінці, а потім натисни кнопку нижче, щоб передати результат у додаток.`,
    'Передати результат у Моє світло',
    () => {
      const parsed = parseVisibleYellowBox();
      if (!parsed) {
        showBanner('Поки що не бачу жовтого блоку з відключенням на сторінці. Обери будинок у формі ДТЕК і натисни ще раз.', 'Спробувати ще раз', sendVisibleBtn);
        return;
      }
      sendResult({ ...parsed, queue: req.queue, placeId: req.placeId });
      showBanner('Дані передано в «Моє світло» ✓');
    },
  );

  if (!req.city || !req.street || !req.house) {
    sendVisibleBtn();
    return;
  }

  showBanner(`Запитую дані ДТЕК для «${req.city}, ${req.street}, ${req.house}»…`);
  const streetCandidates = [...new Set([req.street, stripStreet(req.street)].filter(Boolean))];
  let matched = null;
  for (const st of streetCandidates) {
    const home = await queryHomeNum(req.city, st);
    const houses = home?.data || {};
    const want = normHouse(req.house);
    const key = Object.keys(houses).find((k) => normHouse(k) === want);
    if (key) { matched = houses[key]; break; }
  }

  if (!matched) {
    sendVisibleBtn();
    return;
  }

  const groups = matched.sub_type_reason || [];
  const reason = (matched.sub_type || '').trim();
  const start = (matched.start_date || '').trim();
  const end = (matched.end_date || '').trim();
  const result = {
    placeId: req.placeId,
    active: Boolean(start || reason),
    reason,
    start,
    end,
    queue: groups[0] ? String(groups[0]).replace('GPV', '') : req.queue,
    fetched: new Date().toISOString(),
  };
  sendResult(result);
  showBanner(
    result.active && result.end
      ? `Знайдено відключення до ${result.end}. Повертаю в «Моє світло»…`
      : (result.active ? 'Знайдено активне відключення. Повертаю в «Моє світло»…' : 'За адресою зараз світло є. Повертаю в «Моє світло»…'),
  );
}

chrome.storage.local.get(['pendingDtek'], ({ pendingDtek }) => {
  if (!pendingDtek) return;
  if (Date.now() - (pendingDtek.createdAt || 0) > PENDING_MAX_AGE_MS) {
    chrome.storage.local.remove('pendingDtek');
    return;
  }
  runPending(pendingDtek).catch(() => {});
});
