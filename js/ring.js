import { SLOTS, extractRuns, formatDuration, slotRangeText } from './time.js';
import { STATE_META } from './planner.js';

const NS = 'http://www.w3.org/2000/svg';
const R = 118;
const C = 160;
const SW = 24;

function polar(deg, r = R) {
  const rad = ((deg - 90) * Math.PI) / 180;
  return [C + r * Math.cos(rad), C + r * Math.sin(rad)];
}

const f = (n) => n.toFixed(2);

function arcPath(a0, a1) {
  const [x0, y0] = polar(a0);
  const [x1, y1] = polar(a1);
  return `M${f(x0)} ${f(y0)}A${R} ${R} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${f(x1)} ${f(y1)}`;
}

function svgEl(tag, attrs) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

export function drawDialRing(svg, slots, mins, onInspect) {
  svg.innerHTML = '';

  svg.append(
    svgEl('circle', {
      cx: C,
      cy: C,
      r: R,
      fill: 'none',
      stroke: 'var(--ring-track)',
      'stroke-width': SW,
    }),
  );

  if (Array.isArray(slots) && slots.length === SLOTS) {
    const nowDeg = (mins / 1440) * 360;
    const futureGroup = svgEl('g', { fill: 'none', 'stroke-width': SW, class: 'seg' });
    const gap = 0.65;

    for (const r of extractRuns(slots)) {
      const a0 = (r.a / SLOTS) * 360 + gap;
      const a1 = (r.b / SLOTS) * 360 - gap;
      const meta = STATE_META[r.v] || STATE_META[0];
      const range = slotRangeText(r.a, r.b);
      const duration = formatDuration((r.b - r.a) * 30);

      const path = svgEl('path', {
        d: arcPath(a0, a1),
        class: `seg-run seg-${meta.cls}`,
        'stroke-linecap': 'butt',
        tabindex: '0',
        role: 'button',
        'aria-label': `${range} · ${meta.name} · ${duration}`,
      });

      const report = () => {
        if (onInspect) onInspect(`${range} · <strong>${meta.name}</strong> · ${duration}`);
      };
      path.addEventListener('mouseenter', report);
      path.addEventListener('focus', report);
      path.addEventListener('click', report);
      futureGroup.append(path);
    }

    // Приглушена копія для минулого часу доби
    const pastGroup = futureGroup.cloneNode(true);
    pastGroup.setAttribute('opacity', '0.30');
    pastGroup.style.pointerEvents = 'none';

    const pts = [`${C},${C}`];
    for (let deg = nowDeg; deg <= 360; deg += 5) {
      pts.push(polar(deg, 200).map(f).join(','));
    }
    pts.push(polar(360, 200).map(f).join(','));

    const clipId = 'ring-future-clip';
    const clip = svgEl('clipPath', { id: clipId });
    clip.append(svgEl('polygon', { points: pts.join(' ') }));

    svg.append(clip, pastGroup);
    futureGroup.setAttribute('clip-path', `url(#${clipId})`);
    svg.append(futureGroup);

    const [nx, ny] = polar(nowDeg);
    svg.append(
      svgEl('circle', {
        cx: f(nx),
        cy: f(ny),
        r: 10.5,
        class: 'needle',
      }),
    );
  }

  for (const [hour, label] of [
    [0, '00'],
    [3, '03'],
    [6, '06'],
    [9, '09'],
    [12, '12'],
    [15, '15'],
    [18, '18'],
    [21, '21'],
  ]) {
    const [x, y] = polar((hour / 24) * 360, R + 25);
    const lbl = svgEl('text', { x: f(x), y: f(y), class: 'lbl' });
    lbl.textContent = label;
    svg.append(lbl);
  }
}
