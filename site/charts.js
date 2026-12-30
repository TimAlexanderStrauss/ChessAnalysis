// Small SVG charts. Colours come from CSS variables so both themes work.

const NS = 'http://www.w3.org/2000/svg';

export function svg(tag, attributes = {}, ...children) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.append(...children);
  return node;
}

const tip = () => document.getElementById('tip');

export function showTip(text, x, y) {
  const node = tip();
  node.textContent = text;
  node.hidden = false;
  const { width, height } = node.getBoundingClientRect();
  node.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, x + 14))}px`;
  node.style.top = `${y - height - 12 < 8 ? y + 18 : y - height - 12}px`;
}
export const hideTip = () => { tip().hidden = true; };

const text = (x, y, value, attributes = {}) => {
  const node = svg('text', { x, y, ...attributes });
  node.textContent = value;
  return node;
};

function ticks(low, high, count = 4) {
  if (low === high) { low -= 10; high += 10; } // a single value still needs a scale
  const raw = (high - low) / count || 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw);
  const first = Math.floor(low / step) * step;
  const result = [];
  for (let v = first; v < high; v += step) result.push(+v.toFixed(6));
  result.push(+(first + result.length * step).toFixed(6));
  return result;
}

const date = (seconds, options) =>
  new Date(seconds * 1000).toLocaleDateString('de-DE', { timeZone: 'UTC', ...options });
const fullDate = (s) => date(s, { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * Time series on one axis. series: [{ name, color, points: [{x, y, note?}] }]
 */
export function lineChart(series, { width, label, format, dots = false }) {
  const height = 240;
  const box = { left: 44, right: 52, top: 12, bottom: 26 };
  const all = series.flatMap((s) => s.points);
  const xs = all.map((p) => p.x);
  let [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  if (x0 === x1) { x0 -= 43200; x1 += 43200; }
  const marks = ticks(Math.min(...all.map((p) => p.y)), Math.max(...all.map((p) => p.y)));
  const [y0, y1] = [marks[0], marks.at(-1)];
  const x = (v) => box.left + ((v - x0) / (x1 - x0)) * (width - box.left - box.right);
  const y = (v) => height - box.bottom - ((v - y0) / (y1 - y0)) * (height - box.top - box.bottom);

  const root = svg('svg', { class: 'chart', viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': label });
  for (const mark of marks) {
    root.append(
      svg('line', { x1: box.left, x2: width - box.right, y1: y(mark), y2: y(mark), stroke: 'var(--line)' }),
      text(box.left - 8, y(mark) + 4, mark.toLocaleString('de-DE'), { 'text-anchor': 'end' }),
    );
  }
  const long = x1 - x0 > 200 * 86400;
  const steps = Math.max(2, Math.min(6, Math.floor(width / 110)));
  let previous = '';
  for (let i = 0; i < steps; i += 1) {
    const at = x0 + ((x1 - x0) * i) / (steps - 1);
    const name = date(at, long ? { month: 'short', year: '2-digit' } : { day: 'numeric', month: 'short' });
    if (name !== previous) {
      root.append(text(x(at), height - 6, name, { 'text-anchor': i === 0 ? 'start' : i === steps - 1 ? 'end' : 'middle' }));
    }
    previous = name;
  }

  const ends = [];
  for (const s of series) {
    const path = s.points.map((p, i) => `${i ? 'L' : 'M'}${x(p.x).toFixed(1)} ${y(p.y).toFixed(1)}`).join('');
    root.append(svg('path', { d: path, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    const visible = dots ? s.points : s.points.slice(-1);
    for (const p of visible) {
      root.append(svg('circle', { cx: x(p.x), cy: y(p.y), r: 4, fill: s.color, stroke: 'var(--surface)', 'stroke-width': 2 }));
    }
    const last = s.points.at(-1);
    ends.push({ x: x(last.x), y: y(last.y), value: format(last.y) });
  }
  // End labels only where they do not collide; legend and tooltip carry the rest.
  for (const end of ends) {
    if (end.x > width - box.right - 60 && ends.every((other) => other === end || Math.abs(other.y - end.y) > 14 || Math.abs(other.x - end.x) > 60)) {
      root.append(text(end.x + 9, end.y + 4, end.value, { class: 'strong' }));
    }
  }

  const cross = svg('line', { y1: box.top, y2: height - box.bottom, stroke: 'var(--ink-2)', visibility: 'hidden' });
  const hit = svg('rect', { x: 0, y: 0, width, height, fill: 'transparent' });
  const days = [...new Set(xs)].sort((a, b) => a - b);
  hit.addEventListener('pointermove', (event) => {
    const bounds = root.getBoundingClientRect();
    const at = ((event.clientX - bounds.left) / bounds.width) * width;
    const day = days.reduce((best, d) => (Math.abs(x(d) - at) < Math.abs(x(best) - at) ? d : best));
    cross.setAttribute('x1', x(day));
    cross.setAttribute('x2', x(day));
    cross.setAttribute('visibility', 'visible');
    const lines = series.flatMap((s) => s.points.filter((p) => p.x === day)
      .map((p) => `${s.name}: ${format(p.y)}${p.note ? ` (${p.note})` : ''}`));
    showTip([fullDate(day), ...lines].join('\n'), event.clientX, event.clientY);
  });
  hit.addEventListener('pointerleave', () => { cross.setAttribute('visibility', 'hidden'); hideTip(); });
  root.append(cross, hit);
  return root;
}

/**
 * Horizontal grouped bars. rows: [{ name, bars: [{ value, color, tip }] }]
 */
export function barChart(rows, { width, label, format, labelWidth = 104 }) {
  const thick = 16;
  const gap = 2;
  const pad = 14;
  const rowHeight = (row) => row.bars.length * (thick + gap) + pad;
  const height = rows.reduce((total, row) => total + rowHeight(row), 0);
  const max = Math.max(...rows.flatMap((r) => r.bars.map((b) => b.value ?? 0))) || 1;
  const span = width - labelWidth - 48;
  const root = svg('svg', { class: 'chart', viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': label });
  let top = pad / 2;
  for (const row of rows) {
    const middle = top + (row.bars.length * (thick + gap) - gap) / 2;
    root.append(text(0, middle + 4, row.name, { class: 'strong' }));
    row.bars.forEach((bar, i) => {
      const y = top + i * (thick + gap);
      const w = bar.value === null ? 0 : (bar.value / max) * span;
      const r = Math.min(4, w);
      const group = svg('g');
      if (w > 0) {
        group.append(svg('path', {
          d: `M${labelWidth} ${y}h${w - r}a${r} ${r} 0 0 1 ${r} ${r}v${thick - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${r - w}z`,
          fill: bar.color,
        }));
      }
      group.append(
        text(labelWidth + w + 7, y + thick / 2 + 4, bar.value === null ? 'keine Daten' : format(bar.value)),
        svg('rect', { x: labelWidth, y, width: width - labelWidth, height: thick + gap, fill: 'transparent' }),
      );
      group.addEventListener('pointermove', (event) => showTip(bar.tip, event.clientX, event.clientY));
      group.addEventListener('pointerleave', hideTip);
      root.append(group);
    });
    top += rowHeight(row);
  }
  root.append(svg('line', { x1: labelWidth, x2: labelWidth, y1: 0, y2: height, stroke: 'var(--line)' }));
  return root;
}

/** Win probability over a game, white's view; click or drag to jump to a move. */
export function evalChart(wins, grades, { width, onSelect, describe }) {
  const height = 120;
  const x = (i) => (i / Math.max(1, wins.length - 1)) * width;
  const y = (v) => height - (v / 100) * height;
  const root = svg('svg', { class: 'chart', viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': 'Gewinnchance von Weiß im Partieverlauf' });
  const line = wins.map((v, i) => `L${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('');
  root.append(
    svg('rect', { width, height, rx: 4, fill: 'var(--eval-black)' }),
    svg('path', { d: `M0 ${height}${line}L${width} ${height}Z`, fill: 'var(--eval-white)' }),
    svg('line', { x1: 0, x2: width, y1: height / 2, y2: height / 2, stroke: 'var(--neutral)' }),
    svg('rect', { x: .5, y: .5, width: width - 1, height: height - 1, rx: 4, fill: 'none', stroke: 'var(--line)' }),
  );
  const colors = { m: 'var(--mistake)', x: 'var(--blunder)', B: 'var(--brilliant)', G: 'var(--great)' };
  [...grades].forEach((grade, ply) => {
    if (colors[grade]) {
      root.append(svg('circle', { cx: x(ply + 1), cy: y(wins[ply + 1]), r: 4.5, fill: colors[grade], stroke: 'var(--surface)', 'stroke-width': 2 }));
    }
  });
  const cursor = svg('line', { y1: 0, y2: height, stroke: 'var(--accent)', 'stroke-width': 2 });
  const hit = svg('rect', { width, height, fill: 'transparent', style: 'cursor:pointer;touch-action:pan-y' });
  const index = (event) => {
    const bounds = root.getBoundingClientRect();
    const share = (event.clientX - bounds.left) / bounds.width;
    return Math.max(0, Math.min(wins.length - 1, Math.round(share * (wins.length - 1))));
  };
  hit.addEventListener('pointerdown', (event) => onSelect(index(event)));
  hit.addEventListener('pointermove', (event) => {
    if (event.buttons) onSelect(index(event));
    showTip(describe(index(event)), event.clientX, event.clientY);
  });
  hit.addEventListener('pointerleave', hideTip);
  root.append(cursor, hit);
  root.select = (i) => { cursor.setAttribute('x1', x(i)); cursor.setAttribute('x2', x(i)); };
  return root;
}
