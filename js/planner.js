import {
  SLOTS,
  addDays,
  extractRuns,
  formatDuration,
  formatHours,
  formatShortDate,
  pad2,
  slotRangeText,
  slotToTime,
  sortQueueList,
  weekdayOf,
} from './time.js';

export const STATE_META = {
  0: { cls: 'on', name: 'Світло є', nextTitle: 'Світло з’явиться', untilLabel: 'до відключення' },
  1: { cls: 'off', name: 'Світла немає', nextTitle: 'Відключення', untilLabel: 'до появи світла' },
  2: { cls: 'maybe', name: 'Можливе відключення', nextTitle: 'Прогноз відключення', untilLabel: 'прогноз до' },
};

export function getOperatorData(schedule, dsoId) {
  if (!schedule) return null;
  const key = String(dsoId || 301);
  return schedule.operators?.[key] || schedule.operators?.['301'] || schedule;
}

export function resolveDaySlots(schedule, dsoId, queue, dateKey) {
  const op = getOperatorData(schedule, dsoId);
  if (!op || !queue) return { slots: null, source: 'none', status: '' };
  const status = op.statuses?.[dateKey] || schedule?.statuses?.[dateKey] || '';
  const factSlots = op.days?.[dateKey]?.[queue];
  if (Array.isArray(factSlots) && factSlots.length === SLOTS) {
    return { slots: factSlots, source: 'fact', status };
  }
  const wd = String(weekdayOf(dateKey));
  const probSlots = op.probable?.[queue]?.[wd];
  if (Array.isArray(probSlots) && probSlots.length === SLOTS) {
    return { slots: probSlots, source: 'probable', status };
  }
  return { slots: null, source: 'none', status };
}

export function buildMultiDaySequence(schedule, dsoId, queue, todayKey, horizonDays = 3) {
  const slots = [];
  const daySources = [];
  for (let d = 0; d < horizonDays; d++) {
    const dk = addDays(todayKey, d);
    const res = resolveDaySlots(schedule, dsoId, queue, dk);
    if (!res.slots) break;
    slots.push(...res.slots);
    daySources.push(res.source);
  }
  return { slots, daySources };
}

export function getCurrentStatus(seqSlots, nowMins, todayStatus = '') {
  if (!seqSlots.length) {
    return {
      hasData: false,
      stateCls: 'none',
      stateVal: -1,
      stateName: 'Графіка немає',
      untilLabel: 'ДТЕК ще не опублікував графік',
      countdownText: '',
      progressPct: 0,
      progressText: '0%',
      nextChangeSlot: seqSlots.length,
    };
  }

  const i0 = Math.min(SLOTS - 1, Math.floor(nowMins / 30));
  const cur = seqSlots[i0];
  const meta = STATE_META[cur] || STATE_META[0];

  let prev = i0;
  while (prev > 0 && seqSlots[prev - 1] === cur) prev--;
  let next = i0 + 1;
  while (next < seqSlots.length && seqSlots[next] === cur) next++;

  const startMins = prev * 30;
  const endMins = next * 30;
  const totalSpan = Math.max(30, endMins - startMins);
  const elapsed = Math.max(0, nowMins - startMins);
  const pct = Math.min(100, Math.max(0, Math.round((elapsed / totalSpan) * 100)));

  const isEmergency = todayStatus === 'EmergencyShutdowns';
  const stateCls = isEmergency && cur !== 1 ? 'emergency' : meta.cls;

  if (next >= seqSlots.length) {
    return {
      hasData: true,
      stateCls,
      stateVal: cur,
      stateName: isEmergency ? 'Аварійні відключення' : meta.name,
      untilLabel: 'без змін до кінця графіка',
      countdownText: '',
      progressPct: pct,
      progressText: `${slotRangeText(prev, Math.min(SLOTS, next))} · ${pct}%`,
      nextChangeSlot: next,
    };
  }

  const remaining = endMins - nowMins;
  const endClock = slotToTime(next);
  const dayDiff = Math.floor(next / SLOTS);
  const dayTag = dayDiff === 1 ? ' завтра' : dayDiff > 1 ? ` (+${dayDiff} дн.)` : '';

  return {
    hasData: true,
    stateCls,
    stateVal: cur,
    stateName: isEmergency ? 'Екстрені відключення' : meta.name,
    untilLabel: `${meta.untilLabel} (о ${endClock}${dayTag})`,
    countdownText: formatDuration(remaining),
    progressPct: pct,
    progressText: `${slotToTime(prev)}–${endClock} · ${pct}%`,
    nextChangeSlot: next,
  };
}

export function findPowerWindows(seqSlots, nowMins, minDurationMins, todayKey) {
  if (!seqSlots.length) return [];
  const i0 = Math.min(SLOTS - 1, Math.floor(nowMins / 30));
  const runs = extractRuns(seqSlots, i0);
  const windows = [];

  const dayLabelForSlot = (slotIdx) => {
    const d = Math.floor(slotIdx / SLOTS);
    if (d === 0) return 'Сьогодні';
    if (d === 1) return `Завтра (${formatShortDate(addDays(todayKey, 1))})`;
    return formatShortDate(addDays(todayKey, d));
  };

  for (const r of runs) {
    if (r.v !== 0) continue;
    const isNow = r.a === i0 && i0 * 30 <= nowMins;
    const effectiveStartMins = isNow ? nowMins : r.a * 30;
    const durationMins = r.b * 30 - effectiveStartMins;
    if (durationMins < minDurationMins) continue;

    windows.push({
      isNow,
      startText: isNow ? 'Зараз' : slotToTime(r.a),
      endText: slotToTime(r.b),
      dayLabel: dayLabelForSlot(r.a),
      durationMins,
      startsInMins: Math.max(0, effectiveStartMins - nowMins),
      openEnded: r.b >= seqSlots.length,
    });
    if (windows.length >= 5) break;
  }

  return windows;
}

export function computeCityPulse(schedule, dsoId, todayKey, nowMins) {
  const op = getOperatorData(schedule, dsoId);
  if (!op) return null;
  const queues = sortQueueList(op.queues || Object.keys(op.days?.[todayKey] || {}));
  if (!queues.length) return null;

  const slotNow = Math.min(SLOTS - 1, Math.floor(nowMins / 30));
  let onNow = 0;
  let totalOnSlots = 0;
  let counted = 0;
  let best = null;

  for (const q of queues) {
    const res = resolveDaySlots(schedule, dsoId, q, todayKey);
    if (!res.slots) continue;
    counted++;
    if (res.slots[slotNow] === 0) onNow++;
    const qOn = res.slots.filter((v) => v === 0).length;
    totalOnSlots += qOn;
    if (!best || qOn > best.onSlots) {
      best = { queue: q, onSlots: qOn };
    }
  }

  return {
    onNow,
    total: counted || queues.length,
    avgOnHours: counted ? formatHours(Math.round(totalOnSlots / counted)) : '—',
    bestQueue: best ? `${best.queue} (${formatHours(best.onSlots)})` : '—',
    updated: (op.updated || schedule.dtek_updated || '—').replace(/\.\d{4}/, ''),
  };
}

export function formatOutageIntervalsText(slots) {
  if (!Array.isArray(slots)) return 'немає даних';
  const offRuns = extractRuns(slots).filter((r) => r.v === 1 || r.v === 2);
  if (!offRuns.length) return 'відключень не заплановано';
  return offRuns
    .map((r) => `${slotRangeText(r.a, r.b)}${r.v === 2 ? ' (прогноз)' : ''}`)
    .join(', ');
}

export function buildShareText(location, statusInfo, todayRes, tomorrowRes, todayKey) {
  const addr = location.streetName
    ? `${location.cityName}, ${location.streetName}, буд. ${location.houseName}`
    : `${location.cityName} · ${location.label}`;
  const lines = [
    `⚡ Моє світло · ${location.dsoShort} · Черга ${location.queue}`,
    `📍 ${addr}`,
    `Статус зараз: ${statusInfo.stateName}${statusInfo.countdownText ? ` — ${statusInfo.untilLabel}, залишилось ${statusInfo.countdownText}` : ''}`,
    `Сьогодні (${formatShortDate(todayKey)}): ${formatOutageIntervalsText(todayRes?.slots)}`,
  ];
  if (tomorrowRes?.slots) {
    const tomKey = addDays(todayKey, 1);
    const tag = tomorrowRes.source === 'probable' ? ' (тижневий прогноз)' : '';
    lines.push(`Завтра (${formatShortDate(tomKey)})${tag}: ${formatOutageIntervalsText(tomorrowRes.slots)}`);
  }
  return lines.join('\n');
}

function toIcsUtcStamp(dateKey, mins) {
  const [y, m, d] = dateKey.split('-').map(Number);
  // Розраховуємо точний зсув для Europe/Kyiv для конкретної дати
  const probe = new Date(Date.UTC(y, m - 1, d, Math.floor(mins / 60), mins % 60));
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Kyiv',
    timeZoneName: 'shortOffset',
  }).formatToParts(probe);
  const tzPart = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT+2';
  const offsetHours = Number(tzPart.replace('GMT', '').replace('+', '')) || 2;
  const utc = new Date(Date.UTC(y, m - 1, d, Math.floor(mins / 60) - offsetHours, mins % 60));
  return `${utc.getUTCFullYear()}${pad2(utc.getUTCMonth() + 1)}${pad2(utc.getUTCDate())}T${pad2(utc.getUTCHours())}${pad2(utc.getUTCMinutes())}00Z`;
}

export function buildIcsCalendar(location, schedule, todayKey, leadMins = 15) {
  const events = [];
  const nowStamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const addr = location.streetName
    ? `${location.cityName}, ${location.streetName}, ${location.houseName}`
    : `${location.cityName}, черга ${location.queue}`;

  for (let d = 0; d < 2; d++) {
    const dk = addDays(todayKey, d);
    const res = resolveDaySlots(schedule, location.dsoId, location.queue, dk);
    if (!res.slots) continue;
    for (const r of extractRuns(res.slots)) {
      if (r.v !== 1) continue;
      const dtStart = toIcsUtcStamp(dk, r.a * 30);
      const dtEnd = toIcsUtcStamp(dk, r.b * 30);
      const uid = `moye-svitlo-${location.dsoId}-${location.queue}-${dk}-${r.a}@dnipro`;
      const summary = `⚡ Відключення світла · Черга ${location.queue}`;
      const desc = `${location.dsoShort} · ${addr} (${slotRangeText(r.a, r.b)})`;
      events.push(
        [
          'BEGIN:VEVENT',
          `UID:${uid}`,
          `DTSTAMP:${nowStamp}`,
          `DTSTART:${dtStart}`,
          `DTEND:${dtEnd}`,
          `SUMMARY:${summary}`,
          `DESCRIPTION:${desc}`,
          `LOCATION:${addr}`,
          'BEGIN:VALARM',
          'ACTION:DISPLAY',
          `DESCRIPTION:Через ${leadMins} хв планове відключення світла (черга ${location.queue})`,
          `TRIGGER:-PT${leadMins}M`,
          'END:VALARM',
          'END:VEVENT',
        ].join('\r\n'),
      );
    }
  }

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Moye Svitlo Dnipro//DTEK Schedule//UK',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    ...events,
    'END:VCALENDAR',
  ].join('\r\n');
}
