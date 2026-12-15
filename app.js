import {
  SLOTS,
  WEEKDAY_SHORT,
  addDays,
  extractRuns,
  formatDuration,
  formatHours,
  formatShortDate,
  kyivNow,
  parseDtekTimestamp,
  slotRangeText,
  slotToTime,
  sortQueueList,
} from './js/time.js';
import {
  fetchSchedule,
  getApiMode,
  normalizeCityKey,
  normalizeSchedulePayload,
  resolveGroup,
  searchCities,
  searchHouses,
  searchStreets,
  setApiBaseUrl,
} from './js/api.js';
import {
  exportBackupJson,
  getActiveLocation,
  importBackupJson,
  loadCachedSchedule,
  loadState,
  removeLocation,
  saveCachedSchedule,
  saveState,
  setActiveLocation,
  upsertLocation,
} from './js/store.js';
import {
  STATE_META,
  buildIcsCalendar,
  buildMultiDaySequence,
  buildShareText,
  computeCityPulse,
  findPowerWindows,
  formatOutageIntervalsText,
  getCurrentStatus,
  getOperatorData,
  resolveDaySlots,
} from './js/planner.js';
import { drawDialRing } from './js/ring.js';

const $ = (id) => document.getElementById(id);

const POPULAR_CITIES = [
  { id: 6, value: 'м. Дніпро', dso301Ids: [6], dso303Ids: [6] },
  { id: 19, value: 'м. Підгороднє', dso301Ids: [19, 1033, 18], dso303Ids: [] },
  { id: 10, value: 'м. Кривий Ріг', dso301Ids: [10], dso303Ids: [10] },
  { id: 8, value: 'м. Кам’янське', dso301Ids: [8, 9], dso303Ids: [] },
  { id: 15, value: 'м. Павлоград', dso301Ids: [15], dso303Ids: [7] },
  { id: 12, value: 'м. Нікополь', dso301Ids: [12], dso303Ids: [] },
  { id: 843, value: 'смт Слобожанське', dso301Ids: [843, 903, 982], dso303Ids: [] },
  { id: 836, value: 'смт Обухівка', dso301Ids: [836, 986, 1050], dso303Ids: [12] },
];

const POPULAR_STREETS_BY_CITY = {
  6: ['Яворницького', 'Слобожанський', 'Перемоги', 'Робоча', 'Калинова', 'Поля', 'Науки', 'Тополя', 'Титова'],
  19: ['Центральна', 'Шосейна', 'Партизанська', 'Кобзарська', 'Шевченка', 'Дніпровська', 'Кільченська', 'Миру'],
  10: ['Університетський', 'Металургів', 'Поштовий', 'Володимира Великого'],
  8: ['Свободи', 'Шевченка', 'Ювілейний'],
  15: ['Центральна', 'Соборна', 'Дніпровська'],
  843: ['Теплична', 'Слобожанська', 'Будівельників'],
  836: ['Центральна', 'Некрасова', 'Поштова'],
};

const DNIPRO_RAION_CITIES = ['дніпро', 'підгороднє', 'слобожанське', 'обухівка', 'новоолександрівка'];

let state = loadState();
setApiBaseUrl(state.apiBaseUrl);

let schedule = normalizeSchedulePayload(loadCachedSchedule());
let activeTab = 'my';
let dayTab = 'today';
let plannerDuration = 120;
let matrixDso = 301;
let matrixDayMode = 'today';
let matrixWeekday = kyivNow().weekday;
let matrixFilter = 'all';
let manualMode = false;
let manualQueueSelected = '1.1';
let deferredInstallPrompt = null;

// Стан конструктора адреси
const finder = {
  city: { id: 6, value: 'м. Дніпро', dso301Ids: [6], dso303Ids: [6], aliases: [] },
  cityItems: [],
  cityHighlight: -1,
  street: null,
  house: null,
  resolved: null,
  streetItems: [],
  houseItems: [],
  streetHighlight: -1,
  houseHighlight: -1,
};

let toastTimer = null;
function showToast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function applyTheme(theme) {
  const t = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', t);
  $('themeColorMeta').content = t === 'light' ? '#f6f5f1' : '#0c0e12';
  const btn = $('btnThemeToggle');
  btn.setAttribute('aria-label', t === 'light' ? 'Увімкнути темну тему' : 'Увімкнути світлу тему');
}

function switchTab(tab, updateUrl = true) {
  activeTab = ['my', 'addresses', 'schedules'].includes(tab) ? tab : 'my';
  const panels = { my: $('panelMy'), addresses: $('panelAddresses'), schedules: $('panelSchedules') };
  const tabs = { my: $('tabMy'), addresses: $('tabAddresses'), schedules: $('tabSchedules') };

  for (const key of Object.keys(panels)) {
    const selected = key === activeTab;
    panels[key].hidden = !selected;
    tabs[key].setAttribute('aria-selected', String(selected));
  }

  if (updateUrl && typeof history !== 'undefined') {
    const url = new URL(location.href);
    url.searchParams.set('tab', activeTab);
    history.replaceState(null, '', url);
  }
  render();
}

async function refreshSchedule(manual = false) {
  const btn = $('btnRefresh');
  btn.classList.add('is-spinning');
  if (manual) $('dataModeText').textContent = 'Оновлення…';

  const data = await fetchSchedule();
  btn.classList.remove('is-spinning');

  if (data) {
    schedule = data;
    saveCachedSchedule(data);
    if (manual) showToast('Графік і статус ДТЕК оновлено');
  } else if (manual) {
    showToast('Не вдалося оновити. Показано збережені дані.');
  }

  render();
}

function renderHeader(now) {
  $('kyivClock').textContent = now.label;

  const badge = $('dataModeBadge');
  const txt = $('dataModeText');
  const mode = getApiMode();
  badge.classList.remove('is-static', 'is-offline');

  if (mode === 'live') {
    txt.textContent = 'Онлайн · API YASNO';
  } else if (mode === 'static') {
    badge.classList.add('is-static');
    txt.textContent = 'Статичний режим';
  } else if (!schedule) {
    badge.classList.add('is-offline');
    txt.textContent = 'Немає зв’язку';
  } else {
    badge.classList.add('is-static');
    txt.textContent = 'Кеш браузера';
  }

  const foot = $('footer');
  const updEl = $('footerUpdated');
  foot.classList.remove('is-stale');

  const active = getActiveLocation(state);
  const op = getOperatorData(schedule, active.dsoId);
  const updStr = op?.updated || schedule?.dtek_updated || '';

  if (!schedule) {
    updEl.textContent = 'Очікуємо на завантаження графіка…';
  } else {
    let label = updStr ? `Оновлено оператором: ${updStr}` : 'Графік завантажено';
    const tsMs = parseDtekTimestamp(updStr);
    if (tsMs) {
      const [y, m, d] = now.dateKey.split('-').map(Number);
      const nowUtcMs = Date.UTC(y, m - 1, d, Math.floor(now.mins / 60), now.mins % 60);
      if ((nowUtcMs - tsMs) / 3.6e6 > 6) {
        foot.classList.add('is-stale');
        label += ' · дані можуть бути застарілими';
      }
    }
    updEl.textContent = label;
  }
}

function renderBanners(todayStatus) {
  const reg = $('regimeBanner');
  reg.hidden = true;
  reg.classList.remove('is-emergency', 'is-waiting');

  if (todayStatus === 'EmergencyShutdowns') {
    reg.hidden = false;
    reg.classList.add('is-emergency');
    $('regimeBannerTitle').textContent = 'Екстрені / аварійні відключення по області';
    $('regimeBannerSub').textContent = 'За даними оператора діють аварійні обмеження — погодинний графік може тимчасово не застосовуватись.';
  } else if (todayStatus === 'WaitingForSchedule') {
    reg.hidden = false;
    reg.classList.add('is-waiting');
    $('regimeBannerTitle').textContent = 'Графік на сьогодні оновлюється оператором';
    $('regimeBannerSub').textContent = 'Поки немає підтвердженого розкладу, показано тижневий прогноз для вашої черги.';
  }

  $('onboardingBanner').hidden = state.locations.length > 0 || activeTab === 'addresses';
}

function renderLocationsBar(now) {
  const bar = $('locationsBar');
  const addBtn = $('btnQuickAddLocation');
  bar.querySelectorAll('.loc-chip').forEach((el) => el.remove());

  for (const loc of state.locations) {
    const seqInfo = buildMultiDaySequence(schedule, loc.dsoId, loc.queue, now.dateKey, 2);
    const todayRes = resolveDaySlots(schedule, loc.dsoId, loc.queue, now.dateKey);
    const stInfo = getCurrentStatus(seqInfo.slots, now.mins, todayRes.status);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'loc-chip' + (loc.id === state.activeId ? ' is-active' : '');
    btn.innerHTML =
      `<span class="loc-dot ${stInfo.stateCls}" aria-hidden="true"></span>` +
      `<span>${escapeHtml(loc.label)}</span>` +
      `<span class="loc-queue mono">${escapeHtml(loc.queue)}</span>` +
      (stInfo.countdownText ? `<span class="loc-eta mono">${escapeHtml(stInfo.countdownText)}</span>` : '');

    btn.addEventListener('click', () => {
      state = setActiveLocation(state, loc.id);
      render();
    });
    bar.insertBefore(btn, addBtn);
  }
}

// ---------- Живе повідомлення сайту ДТЕК ДнЕМ ----------
function renderDtekLiveCard(active) {
  const card = $('dtekLiveCard');
  const notice = schedule?.dtek_notice;
  const textEl = $('dtekNoticeText');
  const badgeEl = $('dtekLiveBadge');
  const emPill = $('dtekEmergencyPill');
  const areaEl = $('dtekAreaAlert');

  card.classList.remove('has-emergency');
  emPill.hidden = true;
  areaEl.hidden = true;
  areaEl.classList.remove('is-calm');

  if (!notice || !notice.text) {
    badgeEl.textContent = schedule?.dtek_updated ? `ДТЕК: ${schedule.dtek_updated.replace(/\.\d{4}/, '')}` : 'Офіційний статус';
    textEl.textContent = 'Актуальне повідомлення сайту ДТЕК ДнЕМ наразі завантажується або відсутнє. Використовуйте погодинний графік нижче.';
    return;
  }

  textEl.textContent = notice.text;

  // Час перевірки або оновлення
  let timeLabel = '';
  if (notice.fetchedAt) {
    try {
      const hm = new Intl.DateTimeFormat('uk-UA', {
        timeZone: 'Europe/Kyiv',
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(notice.fetchedAt));
      timeLabel = `Перевірено: ${hm}`;
    } catch {
      timeLabel = notice.sourceUpdatedAt || '';
    }
  } else if (notice.sourceUpdatedAt) {
    timeLabel = `Оновлено: ${notice.sourceUpdatedAt.replace(/\.\d{4}/, '')}`;
  }
  badgeEl.textContent = timeLabel || 'Сайт ДТЕК ДнЕМ';

  const lowNotice = notice.text.toLowerCase();
  const hasEmergency = lowNotice.includes('аварійн') || lowNotice.includes('екстрені') || lowNotice.includes('гав');
  if (hasEmergency) {
    card.classList.add('has-emergency');
    emPill.hidden = false;
  }

  // Перевіряємо збіг із містом чи районом активної локації
  const cityCore = normalizeCityKey(active.cityName || 'м. Дніпро');
  const mentionsCity = cityCore && lowNotice.includes(cityCore);
  const mentionsDniproDistrict = lowNotice.includes('дніпровський район') && DNIPRO_RAION_CITIES.includes(cityCore);

  if (hasEmergency && (mentionsCity || mentionsDniproDistrict)) {
    areaEl.hidden = false;
    areaEl.textContent = `Увага для «${active.cityName}»: сайт ДТЕК прямо згадує вашу територію у повідомленні про аварійні відключення — фактичний час знеструмлення може відрізнятися від графіка.`;
  } else if (hasEmergency) {
    areaEl.hidden = false;
    areaEl.classList.add('is-calm');
    areaEl.textContent = `Локація «${active.cityName}» не згадується окремо в переліку аварійних зон — орієнтуйтесь на графік черги ${active.queue}.`;
  }
}

// ---------- Панель 1: Моє світло ----------
function renderMyPanel(now, active) {
  const todayRes = resolveDaySlots(schedule, active.dsoId, active.queue, now.dateKey);
  const seqInfo = buildMultiDaySequence(schedule, active.dsoId, active.queue, now.dateKey, 3);
  const stInfo = getCurrentStatus(seqInfo.slots, now.mins, todayRes.status);

  document.body.dataset.state = stInfo.stateCls;
  renderBanners(todayRes.status);
  renderDtekLiveCard(active);

  $('heroKicker').textContent = active.isDemo ? `демо · черга ${active.queue}` : `${active.label} · ${active.queue}`;
  $('heroStateLabel').textContent = stInfo.stateName;
  $('heroUntilTime').textContent = stInfo.untilLabel;
  $('heroCountdown').textContent = stInfo.countdownText;
  $('heroProgressFill').style.width = `${stInfo.progressPct}%`;
  $('heroProgressText').textContent = stInfo.progressText;

  drawDialRing($('ringSvg'), todayRes.slots, now.mins, (html) => {
    $('ringTooltip').innerHTML = html;
  });

  if (todayRes.slots) {
    const onSlots = todayRes.slots.filter((v) => v === 0).length;
    const offSlots = todayRes.slots.filter((v) => v === 1 || v === 2).length;
    const outRuns = extractRuns(todayRes.slots).filter((r) => r.v === 1 || r.v === 2).length;
    $('kpiOnHours').textContent = formatHours(onSlots);
    $('kpiOffHours').textContent = formatHours(offSlots);
    $('kpiOutageCount').textContent = String(outRuns);
  } else {
    $('kpiOnHours').textContent = '—';
    $('kpiOffHours').textContent = '—';
    $('kpiOutageCount').textContent = '—';
  }

  $('passportTitle').textContent = active.isDemo ? `Черга ${active.queue}` : active.label;
  $('passportSubtitle').textContent = active.streetName
    ? `${active.cityName}, ${active.streetName}${active.houseName ? `, буд. ${active.houseName}` : ''}`
    : `${active.cityName} · Обрано чергу ${active.queue}${active.isDemo ? ' (демо)' : ''}`;
  $('passportOperator').textContent = active.dsoShort;
  $('passportQueue').textContent = active.queue;
  $('passportRegime').textContent =
    todayRes.status === 'EmergencyShutdowns'
      ? 'Аварійний'
      : todayRes.source === 'probable'
        ? 'Прогноз тижня'
        : 'Погодинний';

  $('dayTabToday').setAttribute('aria-pressed', String(dayTab === 'today'));
  $('dayTabTomorrow').setAttribute('aria-pressed', String(dayTab === 'tomorrow'));
  $('dayTabWeek').setAttribute('aria-pressed', String(dayTab === 'week'));

  const badge = $('dayScheduleBadge');
  badge.classList.remove('is-fact', 'is-probable', 'is-emergency');

  if (dayTab === 'week') {
    $('linearTimelineWrap').hidden = true;
    $('weeklyGrid').hidden = false;
    badge.classList.add('is-probable');
    badge.textContent = 'Тижнева сітка YASNO';
    renderWeeklyGrid(active, now.weekday);
  } else {
    $('linearTimelineWrap').hidden = false;
    $('weeklyGrid').hidden = true;
    const targetKey = dayTab === 'tomorrow' ? addDays(now.dateKey, 1) : now.dateKey;
    const targetRes = resolveDaySlots(schedule, active.dsoId, active.queue, targetKey);
    if (targetRes.status === 'EmergencyShutdowns') {
      badge.classList.add('is-emergency');
      badge.textContent = 'Аварійний режим';
    } else if (targetRes.source === 'fact') {
      badge.classList.add('is-fact');
      badge.textContent = `Підтверджено (${formatShortDate(targetKey)})`;
    } else if (targetRes.source === 'probable') {
      badge.classList.add('is-probable');
      badge.textContent = `Прогноз (${formatShortDate(targetKey)})`;
    } else {
      badge.textContent = 'Немає даних';
    }
    renderLinearTimeline(targetRes.slots, dayTab === 'today' ? now.mins : -1);
  }

  renderUpcomingChanges(seqInfo.slots, stInfo.nextChangeSlot, now.mins);
  renderSmartPlanner(seqInfo.slots, now.mins, now.dateKey);
}

function renderLinearTimeline(slots, nowMins) {
  const container = $('linearTimeline');
  container.innerHTML = '';
  const curSlot = nowMins >= 0 ? Math.min(SLOTS - 1, Math.floor(nowMins / 30)) : -1;

  for (let i = 0; i < SLOTS; i++) {
    const val = Array.isArray(slots) ? slots[i] : -1;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'l-slot';
    if (val >= 0) btn.dataset.v = String(val);
    if (curSlot >= 0 && i < curSlot) btn.classList.add('is-past');
    if (i === curSlot) btn.classList.add('is-now-slot');

    const meta = STATE_META[val];
    const info = `${slotRangeText(i, i + 1)} · ${meta ? meta.name : 'немає даних'}`;
    btn.setAttribute('aria-label', info);
    btn.addEventListener('mouseenter', () => {
      $('timelineTooltip').textContent = info;
    });
    btn.addEventListener('focus', () => {
      $('timelineTooltip').textContent = info;
    });
    container.append(btn);
  }
}

function renderWeeklyGrid(active, todayWd) {
  const grid = $('weeklyGrid');
  grid.innerHTML = '';
  const op = getOperatorData(schedule, active.dsoId);
  const weekObj = op?.probable?.[active.queue];
  if (!weekObj) {
    grid.innerHTML = '<div class="field-hint">Тижневий шаблон для цієї черги поки відсутній.</div>';
    return;
  }

  for (let wd = 0; wd < 7; wd++) {
    const slots = weekObj[String(wd)] || Array(SLOTS).fill(0);
    const offCount = slots.filter((v) => v > 0).length;
    const row = document.createElement('div');
    row.className = 'week-row' + (wd === todayWd ? ' is-today' : '');
    const barsHtml = slots.map((v) => `<span data-v="${v}"></span>`).join('');
    row.innerHTML =
      `<span class="week-day">${WEEKDAY_SHORT[wd]}${wd === todayWd ? ' ·' : ''}</span>` +
      `<div class="week-bars" aria-label="${WEEKDAY_SHORT[wd]}: без світла ${formatHours(offCount)}">${barsHtml}</div>` +
      `<span class="week-sum mono">${formatHours(offCount)}</span>`;
    grid.append(row);
  }
}

function renderUpcomingChanges(seqSlots, fromSlot, nowMins) {
  const list = $('upcomingList');
  list.innerHTML = '';
  if (!seqSlots.length || fromSlot >= seqSlots.length) {
    list.innerHTML = '<li class="field-hint">Змін у межах доступного графіка не заплановано.</li>';
    return;
  }

  let count = 0;
  for (const r of extractRuns(seqSlots, fromSlot)) {
    if (count >= 4) break;
    const meta = STATE_META[r.v] || STATE_META[0];
    const d = Math.floor(r.a / SLOTS);
    const dayPrefix = d === 0 ? '' : d === 1 ? 'завтра · ' : `+${d} дн. · `;
    const open = r.b >= seqSlots.length;
    const li = document.createElement('li');
    li.className = 'upcoming-item';
    li.innerHTML =
      `<span class="loc-dot ${meta.cls}" aria-hidden="true"></span>` +
      `<div><div class="upcoming-title">${meta.nextTitle}</div>` +
      `<div class="upcoming-sub">${open ? 'щонайменше ' : ''}${formatDuration((r.b - r.a) * 30)}</div></div>` +
      `<div class="upcoming-when"><div class="upcoming-time mono">${slotToTime(r.a)}</div>` +
      `<div class="upcoming-eta">${dayPrefix}за ${formatDuration(r.a * 30 - nowMins)}</div></div>`;
    list.append(li);
    count++;
  }
}

function renderSmartPlanner(seqSlots, nowMins, todayKey) {
  document.querySelectorAll('[data-dur]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(Number(btn.dataset.dur) === plannerDuration));
  });

  const box = $('plannerWindowsList');
  box.innerHTML = '';
  const windows = findPowerWindows(seqSlots, nowMins, plannerDuration, todayKey);
  if (!windows.length) {
    box.innerHTML = `<div class="field-hint">У найближчому графіку немає безперервного вікна зі світлом від ${formatDuration(plannerDuration)}.</div>`;
    return;
  }

  for (const w of windows) {
    const row = document.createElement('div');
    row.className = 'planner-row' + (w.isNow ? ' is-now' : '');
    row.innerHTML =
      `<div>` +
      `<div class="planner-range mono">${w.startText} – ${w.endText}</div>` +
      `<div class="planner-meta">${escapeHtml(w.dayLabel)} · ${w.isNow ? 'триває зараз' : `через ${formatDuration(w.startsInMins)}`}</div>` +
      `</div>` +
      `<span class="planner-badge mono">${w.openEnded ? '≥ ' : ''}${formatDuration(w.durationMins)}</span>`;
    box.append(row);
  }
}

// ---------- Панель 2: Адреси (уся область) ----------
function renderAddressesPanel(now) {
  $('staticProxyNotice').hidden = getApiMode() === 'live';

  const list = $('savedLocationsList');
  list.innerHTML = '';
  if (!state.locations.length) {
    list.innerHTML = '<div class="field-hint">Поки немає збережених адрес. Обери населений пункт, вулицю та будинок ліворуч або вкажи чергу вручну.</div>';
  } else {
    for (const loc of state.locations) {
      const seqInfo = buildMultiDaySequence(schedule, loc.dsoId, loc.queue, now.dateKey, 2);
      const todayRes = resolveDaySlots(schedule, loc.dsoId, loc.queue, now.dateKey);
      const stInfo = getCurrentStatus(seqInfo.slots, now.mins, todayRes.status);

      const card = document.createElement('div');
      card.className = 'saved-card' + (loc.id === state.activeId ? ' is-active' : '');
      const addrLine = loc.streetName
        ? `${loc.cityName}, ${loc.streetName}${loc.houseName ? `, буд. ${loc.houseName}` : ''} · ${loc.dsoShort} · Черга ${loc.queue}`
        : `${loc.cityName} · ${loc.dsoShort} · Черга ${loc.queue}`;

      card.innerHTML =
        `<div class="saved-main">` +
        `<div class="saved-title"><span class="loc-dot ${stInfo.stateCls}"></span><span>${escapeHtml(loc.label)}</span>` +
        `<span class="loc-queue mono">${escapeHtml(loc.queue)}</span></div>` +
        `<div class="saved-addr">${escapeHtml(addrLine)}</div>` +
        `<div class="field-hint" style="margin-top:3px">${escapeHtml(stInfo.stateName)}${stInfo.countdownText ? ` · ще ${escapeHtml(stInfo.countdownText)}` : ''}</div>` +
        `</div>` +
        `<div class="saved-actions">` +
        `<button class="btn btn-sm" type="button" data-act="select">${loc.id === state.activeId ? 'Активна' : 'Обрати'}</button>` +
        `<button class="icon-btn" type="button" data-act="del" aria-label="Видалити локацію">✕</button>` +
        `</div>`;

      card.querySelector('.saved-main').addEventListener('click', () => {
        state = setActiveLocation(state, loc.id);
        switchTab('my');
      });
      card.querySelector('[data-act="select"]').addEventListener('click', () => {
        state = setActiveLocation(state, loc.id);
        switchTab('my');
      });
      card.querySelector('[data-act="del"]').addEventListener('click', () => {
        state = removeLocation(state, loc.id);
        showToast('Локацію видалено');
        render();
      });
      list.append(card);
    }
  }

  const comp = $('comparisonTimeline');
  comp.innerHTML = '';
  const itemsToCompare = state.locations.length ? state.locations : [getActiveLocation(state)];
  for (const loc of itemsToCompare) {
    const res = resolveDaySlots(schedule, loc.dsoId, loc.queue, now.dateKey);
    const slots = res.slots || Array(SLOTS).fill(0);
    const onHrs = formatHours(slots.filter((v) => v === 0).length);
    const row = document.createElement('div');
    row.className = 'comp-row';
    row.innerHTML =
      `<div class="comp-head"><span>${escapeHtml(loc.label)} (${escapeHtml(loc.queue)})</span>` +
      `<span class="mono" style="color:var(--muted)">${onHrs} зі світлом</span></div>` +
      `<div class="comp-bars">${slots.map((v) => `<span data-v="${v}"></span>`).join('')}</div>`;
    comp.append(row);
  }

  renderManualQueueGrid();
}

function renderManualQueueGrid() {
  const dsoId = Number($('manualDsoSelect').value) === 303 ? 303 : 301;
  const op = getOperatorData(schedule, dsoId);
  const defaultQueues = dsoId === 303
    ? ['1.1', '1.2', '2.1', '2.2', '3.1', '3.2', '4.1', '4.2', '5.1', '5.2', '6.1', '6.2']
    : Array.from({ length: 18 }, (_, i) => `${i + 1}.1`);
  const queues = sortQueueList(op?.queues?.length ? op.queues : defaultQueues);
  if (!queues.includes(manualQueueSelected)) manualQueueSelected = queues[0];

  const grid = $('manualQueueGrid');
  grid.innerHTML = '';
  for (const q of queues) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'q-btn mono';
    b.textContent = q;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(q === manualQueueSelected));
    b.addEventListener('click', () => {
      manualQueueSelected = q;
      renderManualQueueGrid();
    });
    grid.append(b);
  }
}

// ---------- Пошук міст, вулиць та будинків ----------
function renderPopularCities() {
  const box = $('popularCitiesChips');
  box.innerHTML = '';
  for (const c of POPULAR_CITIES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quick-chip' + (finder.city.id === c.id ? ' is-selected' : '');
    btn.textContent = c.value;
    btn.addEventListener('click', () => selectCity(c));
    box.append(btn);
  }
}

function renderPopularStreets() {
  const box = $('popularStreetsChips');
  box.innerHTML = '';
  const list = POPULAR_STREETS_BY_CITY[finder.city.id] || ['Центральна', 'Шевченка', 'Соборна', 'Миру'];
  for (const name of list) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quick-chip';
    btn.textContent = name;
    btn.addEventListener('click', () => {
      $('streetSearchInput').value = name;
      triggerStreetSearch(name);
      $('streetSearchInput').focus();
    });
    box.append(btn);
  }
}

let cityTimer = null;
function triggerCitySearch(query) {
  clearTimeout(cityTimer);
  cityTimer = setTimeout(async () => {
    const items = await searchCities(query);
    finder.cityItems = items;
    finder.cityHighlight = -1;
    renderCitySuggestions();
  }, 150);
}

function renderCitySuggestions() {
  const list = $('citySuggestions');
  const input = $('citySearchInput');
  list.innerHTML = '';
  if (!finder.cityItems.length) {
    list.innerHTML = '<li class="field-hint" style="padding:10px 12px">Населений пункт не знайдено. Перевір назву українською.</li>';
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    return;
  }

  finder.cityItems.slice(0, 25).forEach((item, idx) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'combobox-opt';
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', String(idx === finder.cityHighlight));
    const hasCek = Array.isArray(item.dso303Ids) && item.dso303Ids.length > 0;
    btn.innerHTML =
      `<span>${escapeHtml(item.value)}</span>` +
      `<span class="dso-tag is-dtek">${hasCek ? 'ДТЕК / ЦЕК' : 'ДТЕК ДнЕМ'}</span>`;
    btn.addEventListener('click', () => selectCity(item));
    li.append(btn);
    list.append(li);
  });

  list.hidden = false;
  input.setAttribute('aria-expanded', 'true');
}

function selectCity(cityObj) {
  finder.city = cityObj;
  finder.street = null;
  finder.house = null;
  finder.resolved = null;
  $('citySearchInput').value = cityObj.value;
  $('citySuggestions').hidden = true;
  $('citySearchInput').setAttribute('aria-expanded', 'false');
  $('streetSearchInput').value = '';
  $('streetSuggestions').hidden = true;
  $('houseSearchInput').value = '';
  $('houseSearchInput').disabled = true;
  $('houseSuggestions').hidden = true;
  $('addressResultCard').hidden = true;
  renderPopularCities();
  renderPopularStreets();
  $('streetSearchInput').focus();
}

let streetTimer = null;
function triggerStreetSearch(query) {
  clearTimeout(streetTimer);
  const clean = query.trim();
  if (clean.length < 2) {
    $('streetSuggestions').hidden = true;
    finder.streetItems = [];
    return;
  }
  streetTimer = setTimeout(async () => {
    const res = await searchStreets(finder.city, clean);
    finder.streetItems = res.items || [];
    finder.streetHighlight = -1;
    renderStreetSuggestions(res.mode);
  }, 220);
}

function renderStreetSuggestions(mode = getApiMode()) {
  const list = $('streetSuggestions');
  const input = $('streetSearchInput');
  list.innerHTML = '';
  if (!finder.streetItems.length) {
    const msg =
      mode === 'static'
        ? 'Цієї вулиці немає в офлайн-знімку для цього населеного пункту. Скористайтесь кнопкою «Обрати чергу вручну» або підключіть живий API-проксі.'
        : 'Вулицю не знайдено. Спробуй інше написання (напр. прізвище без «вул.») або обери чергу вручну.';
    list.innerHTML = `<li class="field-hint" style="padding:10px 12px">${msg}</li>`;
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    return;
  }

  finder.streetItems.slice(0, 24).forEach((item, idx) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'combobox-opt';
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', String(idx === finder.streetHighlight));
    btn.innerHTML =
      `<span>${escapeHtml(item.value)}</span>` +
      `<span class="dso-tag ${item.dsoId === 301 ? 'is-dtek' : ''}">${escapeHtml(item.dsoShort)}</span>`;
    btn.addEventListener('click', () => selectStreet(item));
    li.append(btn);
    list.append(li);
  });

  list.hidden = false;
  input.setAttribute('aria-expanded', 'true');
}

async function selectStreet(street) {
  finder.street = street;
  finder.house = null;
  finder.resolved = null;
  $('streetSearchInput').value = street.value;
  $('streetSuggestions').hidden = true;
  $('streetSearchInput').setAttribute('aria-expanded', 'false');
  $('addressResultCard').hidden = true;

  const hInput = $('houseSearchInput');
  hInput.disabled = false;
  hInput.value = '';
  hInput.placeholder = 'Введи номер будинку (напр. 10, 42А)…';

  const effectiveCityId = street.cityId || finder.city.id || 6;
  const houses = await searchHouses(effectiveCityId, street.dsoId, street.id, '');
  finder.houseItems = houses;
  finder.houseHighlight = -1;
  renderHouseSuggestions();
  hInput.focus();
}

let houseTimer = null;
function triggerHouseSearch(query) {
  if (!finder.street) return;
  clearTimeout(houseTimer);
  houseTimer = setTimeout(async () => {
    const effectiveCityId = finder.street.cityId || finder.city.id || 6;
    const houses = await searchHouses(effectiveCityId, finder.street.dsoId, finder.street.id, query);
    finder.houseItems = houses;
    finder.houseHighlight = -1;
    renderHouseSuggestions();
  }, 180);
}

function renderHouseSuggestions() {
  const list = $('houseSuggestions');
  const input = $('houseSearchInput');
  const hint = $('houseLimitHint');
  list.innerHTML = '';

  hint.hidden = finder.houseItems.length < 20;

  if (!finder.houseItems.length) {
    list.innerHTML = '<li class="field-hint" style="padding:10px 12px">Будинок не знайдено в базі ОСР. Перевір написання або обери чергу вручну.</li>';
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    return;
  }

  finder.houseItems.forEach((item, idx) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'combobox-opt';
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', String(idx === finder.houseHighlight));
    btn.textContent = item.value;
    btn.addEventListener('click', () => selectHouse(item));
    li.append(btn);
    list.append(li);
  });

  list.hidden = false;
  input.setAttribute('aria-expanded', 'true');
}

async function selectHouse(house) {
  finder.house = house;
  $('houseSearchInput').value = house.value;
  $('houseSuggestions').hidden = true;
  $('houseSearchInput').setAttribute('aria-expanded', 'false');

  const effectiveCityId = finder.street.cityId || finder.city.id || 6;
  const res = await resolveGroup(effectiveCityId, finder.street.dsoId, finder.street.id, house.id);
  finder.resolved = res;

  const card = $('addressResultCard');
  card.hidden = false;

  if (res.notFound || !res.queue) {
    $('resultOperatorBadge').textContent = finder.street.dsoShort;
    $('resultQueueBadge').textContent = 'Чергу не визначено';
    $('resultNowStatus').textContent = 'Поза графіком';
    $('resultNowStatus').className = 'badge';
    $('resultTodayIntervals').textContent = 'Для цього будинку черга відключень не закріплена або адреса відсутня в офлайн-довіднику. Обери чергу вручну, якщо знаєш її.';
    $('btnSaveAddress').disabled = true;
    return;
  }

  $('btnSaveAddress').disabled = false;
  const now = kyivNow();
  const todayRes = resolveDaySlots(schedule, finder.street.dsoId, res.queue, now.dateKey);
  const seqInfo = buildMultiDaySequence(schedule, finder.street.dsoId, res.queue, now.dateKey, 2);
  const stInfo = getCurrentStatus(seqInfo.slots, now.mins, todayRes.status);

  $('resultOperatorBadge').textContent = finder.street.dsoName || finder.street.dsoShort;
  $('resultQueueBadge').textContent = `Черга ${res.queue}`;

  const badge = $('resultNowStatus');
  badge.textContent = stInfo.stateName;
  badge.className = 'badge ' + (stInfo.stateVal === 0 ? 'is-fact' : stInfo.stateVal === 2 ? 'is-probable' : 'is-emergency');

  $('resultTodayIntervals').textContent = `Сьогодні відключення: ${formatOutageIntervalsText(todayRes.slots)}`;

  if (!$('locationLabelInput').value.trim()) {
    $('locationLabelInput').value = 'Дім';
  }
}

// ---------- Панель 3: Усі графіки ----------
function renderSchedulesPanel(now) {
  $('opDtek301').setAttribute('aria-pressed', String(matrixDso === 301));
  $('opCek303').setAttribute('aria-pressed', String(matrixDso === 303));
  $('matrixDayToday').setAttribute('aria-pressed', String(matrixDayMode === 'today'));
  $('matrixDayTomorrow').setAttribute('aria-pressed', String(matrixDayMode === 'tomorrow'));
  $('matrixDayWeekday').setAttribute('aria-pressed', String(matrixDayMode === 'weekday'));
  $('matrixWeekdaySelect').hidden = matrixDayMode !== 'weekday';
  $('matrixWeekdaySelect').value = String(matrixWeekday);

  $('matrixFilterAll').setAttribute('aria-pressed', String(matrixFilter === 'all'));
  $('matrixFilterOnNow').setAttribute('aria-pressed', String(matrixFilter === 'on_now'));
  $('matrixFilterSaved').setAttribute('aria-pressed', String(matrixFilter === 'saved'));

  const pulse = computeCityPulse(schedule, matrixDso, now.dateKey, now.mins);
  $('pulseActiveQueues').textContent = pulse ? `${pulse.onNow} / ${pulse.total}` : '—';
  $('pulseAvgLight').textContent = pulse ? pulse.avgOnHours : '—';
  $('pulseBestQueue').textContent = pulse ? pulse.bestQueue : '—';
  $('pulseUpdatedTime').textContent = pulse ? pulse.updated : '—';

  const op = getOperatorData(schedule, matrixDso);
  const queues = sortQueueList(op?.queues || []);
  const savedSet = new Set(state.locations.filter((l) => l.dsoId === matrixDso).map((l) => l.queue));
  const slotNow = Math.min(SLOTS - 1, Math.floor(now.mins / 30));

  const table = $('matrixTable');
  table.innerHTML = '';

  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  headRow.innerHTML = '<th class="col-q">Черга</th>';
  for (let h = 0; h < 24; h++) {
    const th = document.createElement('th');
    th.colSpan = 2;
    th.textContent = String(h).padStart(2, '0');
    if (matrixDayMode === 'today' && Math.floor(slotNow / 2) === h) {
      th.classList.add('is-now-col');
    }
    headRow.append(th);
  }
  const sumTh = document.createElement('th');
  sumTh.textContent = 'Без світла';
  sumTh.style.padding = '0 10px';
  headRow.append(sumTh);
  thead.append(headRow);
  table.append(thead);

  const tbody = document.createElement('tbody');
  const targetDateKey = matrixDayMode === 'tomorrow' ? addDays(now.dateKey, 1) : now.dateKey;

  for (const q of queues) {
    let slots = null;
    if (matrixDayMode === 'weekday') {
      slots = op?.probable?.[q]?.[String(matrixWeekday)] || null;
    } else {
      slots = resolveDaySlots(schedule, matrixDso, q, targetDateKey).slots;
    }
    if (!slots) continue;

    const todaySlots = resolveDaySlots(schedule, matrixDso, q, now.dateKey).slots;
    const isOnNow = todaySlots ? todaySlots[slotNow] === 0 : false;
    if (matrixFilter === 'on_now' && !isOnNow) continue;
    if (matrixFilter === 'saved' && !savedSet.has(q)) continue;

    const tr = document.createElement('tr');
    tr.className = 'matrix-row' + (savedSet.has(q) ? ' is-saved' : '');
    tr.title = `Натисніть, щоб переглянути графік черги ${q}`;

    const qTd = document.createElement('td');
    qTd.className = 'col-q mono';
    qTd.textContent = `${q}${savedSet.has(q) ? ' ★' : ''}`;
    tr.append(qTd);

    for (let s = 0; s < SLOTS; s++) {
      const td = document.createElement('td');
      if (matrixDayMode === 'today' && s === slotNow) td.classList.add('is-now-col');
      const cell = document.createElement('span');
      cell.className = 'matrix-cell';
      cell.dataset.v = String(slots[s]);
      cell.title = `${q} · ${slotRangeText(s, s + 1)} · ${(STATE_META[slots[s]] || STATE_META[0]).name}`;
      td.append(cell);
      tr.append(td);
    }

    const offCount = slots.filter((v) => v === 1 || v === 2).length;
    const sumTd = document.createElement('td');
    sumTd.className = 'mono';
    sumTd.style.padding = '0 10px';
    sumTd.style.color = 'var(--muted)';
    sumTd.textContent = formatHours(offCount);
    tr.append(sumTd);

    tr.addEventListener('click', () => {
      const existing = state.locations.find((l) => l.dsoId === matrixDso && l.queue === q);
      if (existing) {
        state = setActiveLocation(state, existing.id);
      } else {
        state = upsertLocation(state, {
          label: `Черга ${q}`,
          cityId: finder.city.id,
          cityName: finder.city.value,
          dsoId: matrixDso,
          dsoShort: matrixDso === 303 ? 'ЦЕК' : 'ДТЕК ДнЕМ',
          queue: q,
        });
      }
      showToast(`Обрано чергу ${q}`);
      switchTab('my');
    });

    tbody.append(tr);
  }

  if (!tbody.children.length) {
    const emptyTr = document.createElement('tr');
    emptyTr.innerHTML = `<td colspan="50" style="padding:20px;color:var(--muted)">Немає черг за обраним фільтром.</td>`;
    tbody.append(emptyTr);
  }
  table.append(tbody);
}

// ---------- Сповіщення ----------
async function checkNotifications(now) {
  if ((!state.notifyOutage && !state.notifyRestore) || !('Notification' in window) || Notification.permission !== 'granted') {
    return;
  }

  const targets = state.locations.length ? state.locations : [getActiveLocation(state)];
  let updatedNotified = [...state.notified];
  let changed = false;

  for (const loc of targets) {
    const seqInfo = buildMultiDaySequence(schedule, loc.dsoId, loc.queue, now.dateKey, 2);
    const seq = seqInfo.slots;
    if (!seq.length) continue;

    const startSlot = Math.floor(now.mins / 30) + 1;
    for (let j = startSlot; j < seq.length; j++) {
      const until = j * 30 - now.mins;
      if (until > state.lead) break;

      const isOutageStart = state.notifyOutage && seq[j] === 1 && seq[j - 1] !== 1;
      const isRestoreStart = state.notifyRestore && seq[j] === 0 && seq[j - 1] === 1;
      if (!isOutageStart && !isRestoreStart) continue;

      const dayKey = addDays(now.dateKey, Math.floor(j / SLOTS));
      const tag = `${dayKey}#${j % SLOTS}#${loc.dsoId}#${loc.queue}#${isOutageStart ? 'off' : 'on'}`;
      if (updatedNotified.includes(tag)) continue;

      updatedNotified = [...updatedNotified.filter((x) => x.slice(0, 10) >= addDays(now.dateKey, -1)), tag];
      changed = true;

      const title = isOutageStart ? `⚡ Відключення через ${formatDuration(until)}` : `💡 Світло повернеться через ${formatDuration(until)}`;
      const body = `${loc.label} (${loc.dsoShort}, черга ${loc.queue}) о ${slotToTime(j)}`;

      try {
        const reg = await navigator.serviceWorker?.getRegistration();
        if (reg) await reg.showNotification(title, { body, icon: 'icon-192.png', tag });
        else new Notification(title, { body, icon: 'icon-192.png', tag });
      } catch {
        /* ignore */
      }
    }
  }

  if (changed) {
    state = { ...state, notified: updatedNotified };
    saveState(state);
  }
}

function render() {
  const now = kyivNow();
  const active = getActiveLocation(state);
  renderHeader(now);
  renderLocationsBar(now);

  if (activeTab === 'my') renderMyPanel(now, active);
  else if (activeTab === 'addresses') renderAddressesPanel(now);
  else if (activeTab === 'schedules') renderSchedulesPanel(now);

  checkNotifications(now);
}

function openShareModal() {
  const now = kyivNow();
  const active = getActiveLocation(state);
  const todayRes = resolveDaySlots(schedule, active.dsoId, active.queue, now.dateKey);
  const tomRes = resolveDaySlots(schedule, active.dsoId, active.queue, addDays(now.dateKey, 1));
  const seqInfo = buildMultiDaySequence(schedule, active.dsoId, active.queue, now.dateKey, 2);
  const stInfo = getCurrentStatus(seqInfo.slots, now.mins, todayRes.status);

  $('sharePreviewText').value = buildShareText(active, stInfo, todayRes, tomRes, now.dateKey);
  $('btnNativeShare').hidden = !navigator.share;
  $('shareDialog').showModal();
}

function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeHtml(str) {
  return String(str || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function wireComboboxKeyboard(inputEl, listEl, getItems, getHighlight, setHighlight, onSelect) {
  inputEl.addEventListener('keydown', (e) => {
    if (listEl.hidden) return;
    const items = getItems();
    if (!items.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight((getHighlight() + 1) % items.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((getHighlight() - 1 + items.length) % items.length);
    } else if (e.key === 'Enter') {
      const idx = getHighlight() >= 0 ? getHighlight() : 0;
      if (items[idx]) {
        e.preventDefault();
        onSelect(items[idx]);
      }
    } else if (e.key === 'Escape') {
      listEl.hidden = true;
      inputEl.setAttribute('aria-expanded', 'false');
    }
  });
}

function initEvents() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('btnOnboardingGo').addEventListener('click', () => switchTab('addresses'));
  $('btnQuickAddLocation').addEventListener('click', () => switchTab('addresses'));
  $('btnPassportEdit').addEventListener('click', () => switchTab('addresses'));

  $('btnCheckDtekDirect').addEventListener('click', async () => {
    const active = getActiveLocation(state);
    const addrText = active.streetName
      ? `${active.cityName}, ${active.streetName}${active.houseName ? `, ${active.houseName}` : ''}`
      : active.cityName;
    try {
      await navigator.clipboard.writeText(addrText);
      showToast(`Адресу «${addrText}» скопійовано — відкриваю ДТЕК`);
    } catch {
      /* ignore clipboard deny */
    }
    window.open('https://www.dtek-dnem.com.ua/ua/shutdowns', '_blank', 'noopener');
  });

  $('btnThemeToggle').addEventListener('click', () => {
    state = { ...state, theme: state.theme === 'dark' ? 'light' : 'dark' };
    saveState(state);
    applyTheme(state.theme);
  });

  $('btnRefresh').addEventListener('click', () => refreshSchedule(true));

  document.querySelectorAll('[data-day]').forEach((btn) => {
    btn.addEventListener('click', () => {
      dayTab = btn.dataset.day;
      render();
    });
  });

  document.querySelectorAll('[data-dur]').forEach((btn) => {
    btn.addEventListener('click', () => {
      plannerDuration = Number(btn.dataset.dur) || 120;
      render();
    });
  });

  // Пошук міста
  $('citySearchInput').addEventListener('focus', () => {
    triggerCitySearch($('citySearchInput').value === finder.city.value ? '' : $('citySearchInput').value);
  });
  $('citySearchInput').addEventListener('input', (e) => triggerCitySearch(e.target.value));
  wireComboboxKeyboard(
    $('citySearchInput'),
    $('citySuggestions'),
    () => finder.cityItems,
    () => finder.cityHighlight,
    (v) => {
      finder.cityHighlight = v;
      renderCitySuggestions();
    },
    selectCity,
  );

  // Пошук вулиці та будинку
  $('streetSearchInput').addEventListener('input', (e) => triggerStreetSearch(e.target.value));
  $('houseSearchInput').addEventListener('input', (e) => triggerHouseSearch(e.target.value));
  $('houseSearchInput').addEventListener('focus', () => {
    if (finder.street && finder.houseItems.length) $('houseSuggestions').hidden = false;
  });

  wireComboboxKeyboard(
    $('streetSearchInput'),
    $('streetSuggestions'),
    () => finder.streetItems,
    () => finder.streetHighlight,
    (v) => {
      finder.streetHighlight = v;
      renderStreetSuggestions();
    },
    selectStreet,
  );
  wireComboboxKeyboard(
    $('houseSearchInput'),
    $('houseSuggestions'),
    () => finder.houseItems,
    () => finder.houseHighlight,
    (v) => {
      finder.houseHighlight = v;
      renderHouseSuggestions();
    },
    selectHouse,
  );

  document.addEventListener('click', (e) => {
    if (!e.target.closest('#citySearchInput') && !e.target.closest('#citySuggestions')) {
      $('citySuggestions').hidden = true;
    }
    if (!e.target.closest('#streetSearchInput') && !e.target.closest('#streetSuggestions')) {
      $('streetSuggestions').hidden = true;
    }
    if (!e.target.closest('#houseSearchInput') && !e.target.closest('#houseSuggestions')) {
      $('houseSuggestions').hidden = true;
    }
  });

  $('labelPresetChips').querySelectorAll('[data-label]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('locationLabelInput').value = btn.dataset.label;
    });
  });

  $('btnSaveAddress').addEventListener('click', () => {
    if (!finder.street || !finder.house || !finder.resolved?.queue) return;
    const label = $('locationLabelInput').value.trim() || 'Дім';
    state = upsertLocation(state, {
      label,
      cityId: finder.street.cityId || finder.city.id,
      cityName: finder.city.value,
      streetId: finder.street.id,
      streetName: finder.street.value,
      houseId: finder.house.id,
      houseName: finder.house.value,
      dsoId: finder.street.dsoId,
      dsoShort: finder.street.dsoShort,
      queue: finder.resolved.queue,
    });
    showToast(`Збережено: ${label} · Черга ${finder.resolved.queue}`);
    switchTab('my');
  });

  $('btnManualQueueMode').addEventListener('click', () => {
    manualMode = !manualMode;
    $('addressLookupFlow').hidden = manualMode;
    $('manualQueuePicker').hidden = !manualMode;
    $('btnManualQueueMode').textContent = manualMode ? 'Пошук за адресою' : 'Обрати чергу вручну';
    if (manualMode && !$('manualCityInput').value.trim()) {
      $('manualCityInput').value = finder.city.value;
    }
  });

  $('manualDsoSelect').addEventListener('change', renderManualQueueGrid);
  $('btnSaveManualQueue').addEventListener('click', () => {
    const dsoId = Number($('manualDsoSelect').value) === 303 ? 303 : 301;
    const cityName = $('manualCityInput').value.trim() || finder.city.value || 'м. Дніпро';
    const streetName = $('manualStreetInput').value.trim();
    const houseName = $('manualHouseInput').value.trim();
    const label = $('manualLabelInput').value.trim() || (streetName ? streetName : `Черга ${manualQueueSelected}`);
    state = upsertLocation(state, {
      label,
      cityId: finder.city.id,
      cityName,
      streetName,
      houseName,
      dsoId,
      dsoShort: dsoId === 303 ? 'ЦЕК' : 'ДТЕК ДнЕМ',
      queue: manualQueueSelected,
    });
    showToast(`Збережено: ${label} (${manualQueueSelected})`);
    switchTab('my');
  });

  // Матриця черг (Панель 3)
  document.querySelectorAll('[data-dso]').forEach((btn) => {
    btn.addEventListener('click', () => {
      matrixDso = Number(btn.dataset.dso) || 301;
      render();
    });
  });
  document.querySelectorAll('[data-mday]').forEach((btn) => {
    btn.addEventListener('click', () => {
      matrixDayMode = btn.dataset.mday;
      render();
    });
  });
  $('matrixWeekdaySelect').addEventListener('change', (e) => {
    matrixWeekday = Number(e.target.value) || 0;
    render();
  });
  document.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      matrixFilter = btn.dataset.filter;
      render();
    });
  });

  // Модальне вікно поширення / .ics
  $('btnOpenShare').addEventListener('click', openShareModal);
  $('btnPassportShare').addEventListener('click', openShareModal);
  $('btnCloseShare').addEventListener('click', () => $('shareDialog').close());
  $('shareDialog').addEventListener('click', (e) => {
    if (e.target === $('shareDialog')) $('shareDialog').close();
  });
  $('btnCopyShareText').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('sharePreviewText').value);
      showToast('Текст графіка скопійовано');
    } catch {
      $('sharePreviewText').select();
      showToast('Виділено текст для копіювання');
    }
  });
  $('btnNativeShare').addEventListener('click', async () => {
    if (!navigator.share) return;
    try {
      await navigator.share({ title: 'Моє світло · Дніпро та область', text: $('sharePreviewText').value });
    } catch {
      /* cancelled */
    }
  });

  const exportIcs = () => {
    const active = getActiveLocation(state);
    const ics = buildIcsCalendar(active, schedule, kyivNow().dateKey, state.lead);
    downloadFile(`svitlo-${active.queue}.ics`, ics, 'text/calendar;charset=utf-8');
    showToast('Файл календаря .ics завантажено');
  };
  $('btnDownloadIcs').addEventListener('click', exportIcs);
  $('btnPassportIcs').addEventListener('click', exportIcs);

  // Налаштування сповіщень, API та бекапу
  const syncSettingsUi = () => {
    $('notifyToggle').checked = state.notifyOutage;
    $('notifyRestoreToggle').checked = state.notifyRestore;
    $('apiBaseUrlInput').value = state.apiBaseUrl || '';
    $('notifyLeadGroup').querySelectorAll('[data-lead]').forEach((b) => {
      b.setAttribute('aria-pressed', String(Number(b.dataset.lead) === state.lead));
    });
  };
  const openSettings = () => {
    syncSettingsUi();
    $('settingsDialog').showModal();
  };
  $('btnOpenSettings').addEventListener('click', openSettings);
  $('btnOpenApiSettings').addEventListener('click', openSettings);
  $('btnCloseSettings').addEventListener('click', () => $('settingsDialog').close());
  $('settingsDialog').addEventListener('click', (e) => {
    if (e.target === $('settingsDialog')) $('settingsDialog').close();
  });

  $('btnSaveApiUrl').addEventListener('click', async () => {
    const clean = $('apiBaseUrlInput').value.trim().replace(/\/+$/, '');
    state = { ...state, apiBaseUrl: clean };
    saveState(state);
    setApiBaseUrl(clean);
    await refreshSchedule(true);
    $('settingsDialog').close();
  });

  $('btnClearApiUrl').addEventListener('click', async () => {
    $('apiBaseUrlInput').value = '';
    state = { ...state, apiBaseUrl: '' };
    saveState(state);
    setApiBaseUrl('');
    await refreshSchedule(true);
  });

  const ensureNotifyPerm = async () => {
    if (!('Notification' in window)) {
      showToast('Браузер не підтримує сповіщення');
      return false;
    }
    if (Notification.permission === 'granted') return true;
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      showToast('Доступ до сповіщень заборонено в налаштуваннях браузера');
      return false;
    }
    return true;
  };

  $('notifyToggle').addEventListener('change', async (e) => {
    if (e.target.checked && !(await ensureNotifyPerm())) {
      e.target.checked = false;
      return;
    }
    state = { ...state, notifyOutage: e.target.checked };
    saveState(state);
  });

  $('notifyRestoreToggle').addEventListener('change', async (e) => {
    if (e.target.checked && !(await ensureNotifyPerm())) {
      e.target.checked = false;
      return;
    }
    state = { ...state, notifyRestore: e.target.checked };
    saveState(state);
  });

  $('notifyLeadGroup').querySelectorAll('[data-lead]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state = { ...state, lead: Number(btn.dataset.lead) || 15 };
      saveState(state);
      syncSettingsUi();
    });
  });

  $('btnTestNotification').addEventListener('click', async () => {
    if (!(await ensureNotifyPerm())) return;
    const active = getActiveLocation(state);
    new Notification('Моє світло · Дніпро та область', {
      body: `Тестове сповіщення для «${active.label}» (Черга ${active.queue})`,
      icon: 'icon-192.png',
    });
    showToast('Тестове сповіщення надіслано');
  });

  $('btnExportBackup').addEventListener('click', () => {
    downloadFile('moye-svitlo-backup.json', exportBackupJson(state), 'application/json;charset=utf-8');
    showToast('Резервну копію збережено');
  });

  $('importBackupInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      state = importBackupJson(state, text);
      setApiBaseUrl(state.apiBaseUrl);
      applyTheme(state.theme);
      syncSettingsUi();
      render();
      showToast(`Імпортовано локацій: ${state.locations.length}`);
    } catch (err) {
      showToast(err.message || 'Помилка імпорту файлу');
    } finally {
      e.target.value = '';
    }
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    $('installAppBtn').hidden = false;
  });
  $('installAppBtn').addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    $('installAppBtn').hidden = true;
  });
}

async function boot() {
  applyTheme(state.theme);
  renderPopularCities();
  renderPopularStreets();
  initEvents();

  const params = new URLSearchParams(location.search);
  const urlQueue = params.get('queue');
  if (urlQueue && !state.locations.some((l) => l.queue === urlQueue)) {
    state = upsertLocation(state, { label: `Черга ${urlQueue}`, dsoId: 301, dsoShort: 'ДТЕК ДнЕМ', queue: urlQueue });
  }
  const urlTab = params.get('tab');
  switchTab(urlTab || 'my', false);

  await refreshSchedule(false);

  let lastMin = kyivNow().mins;
  setInterval(() => {
    const m = kyivNow().mins;
    if (m !== lastMin) {
      lastMin = m;
      render();
    }
  }, 10000);

  setInterval(() => {
    if (!document.hidden) refreshSchedule(false);
  }, 5 * 60 * 1000);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      render();
      refreshSchedule(false);
    }
  });

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

boot();
