// Charts of every test in a comparison, after the ones in compare_traces.ipynb.
// They take rows of { test, from, to, change }.
import { formatChange, formatNumber, formatValue, h, s, testURL } from "./ui.js";

const HEIGHT = 380;
const TOP = 12, RIGHT = 14, BOTTOM = 46, LEFT = 62;
const BINS = 50;

// Maps values to 0..1, with round tick values.
function makeScale(values, log) {
  let low = log ? Infinity : 0, high = 0;
  for (const value of values) {
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  if (!log) {
    high = high * 1.03 || 1;
    const rough = high / 3, magnitude = 10 ** Math.floor(Math.log10(rough));
    const step = [5, 2, 1].find((n) => n * magnitude <= rough) * magnitude;
    const ticks = [];
    for (let i = 0; i * step <= high; i++) ticks.push(i * step);
    return { to: (value) => value / high, from: (at) => at * high, ticks };
  }
  const a = Math.log10(low / 1.15), b = Math.log10(high * 1.15);
  let ticks = [];
  for (let power = Math.floor(a); power <= b; power++) {
    for (const n of [1, 2, 5]) ticks.push(n * 10 ** power);
  }
  ticks = ticks.filter((tick) => Math.log10(tick) >= a && Math.log10(tick) <= b);
  const powers = ticks.filter((tick) => Math.abs(Math.log10(tick) % 1) < 1e-9);
  if (ticks.length > 7 && powers.length > 1) ticks = powers;
  return { to: (value) => (Math.log10(value) - a) / (b - a), from: (at) => 10 ** (a + at * (b - a)), ticks };
}

// An SVG that is drawn again whenever its width changes, with a tooltip.
function chart(label, draw) {
  const box = h("div", { class: "chart tall" });
  let width = 0;
  new ResizeObserver(() => {
    const next = Math.max(box.clientWidth, 260);
    if (next === width) return;
    width = next;
    const svg = s("svg", { height: HEIGHT, viewBox: `0 0 ${width} ${HEIGHT}`, role: "img", "aria-label": label });
    const tip = h("div", { class: "tip", hidden: true });
    const place = (left, top, ...content) => {
      tip.replaceChildren(...content);
      tip.hidden = false;
      tip.style.left = `${left > width / 2 ? Math.max(0, left - 224) : Math.min(width - 210, left + 14)}px`;
      tip.style.top = `${Math.max(0, Math.min(HEIGHT - tip.offsetHeight, top - tip.offsetHeight / 2))}px`;
    };
    draw(svg, width, place, () => { tip.hidden = true; });
    box.replaceChildren(svg, tip);
  }).observe(box);
  return box;
}

function axes(svg, width, x, y, { xTicks, yTicks, xTitle, yTitle }) {
  const text = (attributes, value) => s("text", attributes, value);
  for (const tick of yTicks) {
    svg.append(
      s("line", { x1: LEFT, x2: width - RIGHT, y1: y(tick), y2: y(tick), stroke: "var(--grid)" }),
      text({ x: LEFT - 8, y: y(tick) + 4, "text-anchor": "end" }, formatNumber(tick)));
  }
  for (const tick of xTicks) {
    svg.append(text({ x: x(tick), y: HEIGHT - BOTTOM + 18, "text-anchor": "middle" }, formatNumber(tick)));
  }
  const middle = (TOP + HEIGHT - BOTTOM) / 2;
  svg.append(
    text({ x: (LEFT + width - RIGHT) / 2, y: HEIGHT - 6, "text-anchor": "middle" }, xTitle),
    text({ x: 12, y: middle, "text-anchor": "middle", transform: `rotate(-90 12 ${middle})` }, yTitle));
}

// Baseline time across, compared time up. Both axes cover the same range, so tests
// above the dashed line take longer than they did in the baseline.
export function scatter(rows, { names, metric, unit, log, threshold, pair }) {
  const scale = makeScale(rows.flatMap((row) => [row.from, row.to]), log);
  const color = (row) => Math.abs(row.change) <= threshold ? "var(--ink-2)" : row.change > 0 ? "var(--worse)" : "var(--better)";
  const suffix = unit ? ` (${unit})` : "";
  const label = `Scatter plot of ${rows.length} tests, ${names[0]} against ${names[1]}. The table below has the same values.`;
  return chart(label, (svg, width, place, hide) => {
    const x = (value) => LEFT + scale.to(value) * (width - LEFT - RIGHT);
    const y = (value) => HEIGHT - BOTTOM - scale.to(value) * (HEIGHT - TOP - BOTTOM);
    const few = scale.ticks.filter((_, i) => width > 480 || i % 2 === 0);
    axes(svg, width, x, y, { xTicks: few, yTicks: scale.ticks, xTitle: names[0] + suffix, yTitle: names[1] + suffix });
    svg.append(s("line", {
      x1: LEFT, y1: HEIGHT - BOTTOM, x2: width - RIGHT, y2: TOP, stroke: "var(--ink-2)", "stroke-dasharray": "4 4",
    }));
    const points = rows.map((row) => ({ row, x: x(row.from), y: y(row.to) }));
    svg.append(...points.map((p) => s("circle", { cx: p.x, cy: p.y, r: 4, fill: color(p.row), "fill-opacity": 0.45 })));
    const ring = s("circle", { r: 6, fill: "none", stroke: "var(--ink)", "stroke-width": 2, visibility: "hidden" });
    svg.append(ring);

    function nearest(event) {
      const area = svg.getBoundingClientRect();
      const left = event.clientX - area.left, top = event.clientY - area.top;
      let best = null, distance = 30 ** 2;
      for (const p of points) {
        const d = (p.x - left) ** 2 + (p.y - top) ** 2;
        if (d < distance) [best, distance] = [p, d];
      }
      return best;
    }
    function show(p) {
      svg.style.cursor = p ? "pointer" : "default";
      ring.setAttribute("visibility", p ? "visible" : "hidden");
      if (!p) return hide();
      ring.setAttribute("cx", p.x);
      ring.setAttribute("cy", p.y);
      place(p.x, p.y, h("b", null, p.row.test),
        h("div", null, `${names[0]}: ${formatValue(p.row.from, unit)}`),
        h("div", null, `${names[1]}: ${formatValue(p.row.to, unit)}`),
        h("div", null, formatChange(p.row.change)));
    }
    let pointer = "mouse", armed = null;
    svg.addEventListener("pointermove", (event) => show(nearest(event)));
    svg.addEventListener("pointerleave", (event) => event.pointerType === "mouse" && show(null));
    svg.addEventListener("pointerdown", (event) => { pointer = event.pointerType; });
    svg.addEventListener("click", (event) => {
      const p = nearest(event);
      // On a touch screen the first tap shows the test, and a second opens it.
      if (p && (pointer === "mouse" || armed === p)) location.href = testURL(p.row.test, metric, pair);
      armed = p;
      show(p);
    });
  });
}

// How many tests fall in each slice of time, as an outline for each run.
export function histogram(rows, { names, colors, unit, log }) {
  const scale = makeScale(rows.flatMap((row) => [row.from, row.to]), log);
  const counts = ["from", "to"].map((side) => {
    const bins = new Array(BINS).fill(0);
    for (const row of rows) bins[Math.min(BINS - 1, Math.floor(scale.to(row[side]) * BINS))]++;
    return bins;
  });
  const most = Math.max(...counts.flat());
  const label = `Histogram of ${rows.length} tests for ${names[0]} and ${names[1]}. The table below has the same values.`;
  return chart(label, (svg, width, place, hide) => {
    const x = (value) => LEFT + scale.to(value) * (width - LEFT - RIGHT);
    const edge = (bin) => LEFT + (bin / BINS) * (width - LEFT - RIGHT);
    const y = (count) => HEIGHT - BOTTOM - (count / (most * 1.05)) * (HEIGHT - TOP - BOTTOM);
    const yTicks = makeScale([most], false).ticks.filter(Number.isInteger);
    const few = scale.ticks.filter((_, i) => width > 480 || i % 2 === 0);
    axes(svg, width, x, y, { xTicks: few, yTicks, xTitle: unit ? `Per test (${unit})` : "Per test", yTitle: "Number of tests" });
    const band = s("rect", { y: TOP, height: HEIGHT - TOP - BOTTOM, width: edge(1) - edge(0), fill: "var(--wash)", visibility: "hidden" });
    svg.append(band);
    counts.forEach((bins, i) => {
      const steps = bins.map((count, bin) => `V${y(count).toFixed(1)}H${edge(bin + 1).toFixed(1)}`).join("");
      svg.append(s("path", {
        d: `M${edge(0)} ${y(0)}${steps}V${y(0)}`, fill: "none", stroke: colors[i], "stroke-width": 2, "stroke-linejoin": "round",
      }));
    });
    const show = (event) => {
      const left = event.clientX - svg.getBoundingClientRect().left;
      const bin = Math.floor(((left - LEFT) / (width - LEFT - RIGHT)) * BINS);
      const inside = bin >= 0 && bin < BINS;
      band.setAttribute("visibility", inside ? "visible" : "hidden");
      if (!inside) return hide();
      band.setAttribute("x", edge(bin));
      place(edge(bin + 0.5), 60,
        `${formatNumber(scale.from(bin / BINS))} to ${formatValue(scale.from((bin + 1) / BINS), unit)}`,
        ...names.map((name, i) => h("div", null,
          h("i", { class: "key", style: `background:${colors[i]}` }), h("b", null, counts[i][bin]), ` ${name}`)));
    };
    svg.style.cursor = "default";
    svg.addEventListener("pointermove", show);
    svg.addEventListener("click", show);
    svg.addEventListener("pointerleave", (event) => {
      if (event.pointerType !== "mouse") return;
      band.setAttribute("visibility", "hidden");
      hide();
    });
  });
}

// The biggest differences in absolute terms. Percentages exaggerate tiny timings.
export function largestChanges(rows, { metric, unit, pair, count = 15 }) {
  const largest = rows
    .map((row) => ({ ...row, delta: row.to - row.from }))
    .filter((row) => row.delta)
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
    .slice(0, count)
    .sort((a, b) => b.delta - a.delta);
  if (!largest.length) return h("p", { class: "note" }, "Nothing changed.");
  const most = Math.max(...largest.map((row) => Math.abs(row.delta)));
  // Leave out the empty half when every change goes the same way.
  const worse = largest.some((row) => row.delta > 0), better = largest.some((row) => row.delta < 0);
  const room = worse && better ? 50 : 100;
  return h("div", { class: "deltas" }, largest.flatMap((row) => {
    const size = (Math.abs(row.delta) / most) * room, up = row.delta > 0;
    const start = up ? (better ? 50 : 0) : room - size;
    return [
      h("a", { href: testURL(row.test, metric, pair) }, row.test),
      h("span", { class: "delta" }, h("span", {
        class: up ? "up" : "down", style: `left:${start}%;width:${size}%`,
      })),
      h("span", { class: "n" }, `${up ? "+" : "−"}${formatValue(Math.abs(row.delta), unit)}`),
    ];
  }));
}
