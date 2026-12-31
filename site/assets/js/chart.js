import { formatDay, formatTime, h, s } from "./ui.js";

const HEIGHT = 270;
const TOP = 12, RIGHT = 12, BOTTOM = 28, LEFT = 62;

function extent(values) {
  let low = Infinity, high = -Infinity;
  for (const value of values) {
    if (value < low) low = value;
    if (value > high) high = value;
  }
  return [low, high];
}

// lines: [{ label, color, points: [{ run, value, note }] }], oldest point first.
// onPick(run, line) is called when the reader chooses a point.
// reference: { value, label } keeps a dashed line at that value in view.
export function lineChart(lines, { format, formatAxis = format, onPick, reference }) {
  lines = lines.filter((line) => line.points.length);
  if (!lines.length) return h("p", { class: "note" }, "There is no data for this yet.");
  const points = lines.flatMap((line) => line.points);
  const times = [...new Set(points.map((point) => point.run.ms))].sort((a, b) => a - b);
  const box = h("div", { class: "chart" });
  let cursor = null;

  function draw(width) {
    let [x0, x1] = extent(times);
    if (x0 === x1) [x0, x1] = [x0 - 43200000, x1 + 43200000];
    let [y0, y1] = extent([...points.map((point) => point.value), ...(reference ? [reference.value] : [])]);
    const margin = (y1 - y0) * 0.08 || Math.abs(y1) * 0.02 || 0.01;
    [y0, y1] = [y0 - margin, y1 + margin];
    // The largest round step that still labels the axis at least twice.
    const rough = (y1 - y0) / 2.5, magnitude = 10 ** Math.floor(Math.log10(rough));
    const step = [5, 2, 1].find((n) => n * magnitude <= rough) * magnitude;
    const x = (ms) => LEFT + ((ms - x0) / (x1 - x0)) * (width - LEFT - RIGHT);
    const y = (value) => TOP + ((y1 - value) / (y1 - y0)) * (HEIGHT - TOP - BOTTOM);

    const svg = s("svg", {
      height: HEIGHT, viewBox: `0 0 ${width} ${HEIGHT}`, tabindex: 0, role: "img",
      "aria-label": "Line chart over time. Use the left and right arrow keys to move between runs, and Enter to open the comparison for a run.",
    });
    for (let i = Math.ceil(y0 / step); i * step <= y1; i++) {
      svg.append(
        s("line", { x1: LEFT, x2: width - RIGHT, y1: y(i * step), y2: y(i * step), stroke: "var(--grid)" }),
        s("text", { x: LEFT - 8, y: y(i * step) + 4, "text-anchor": "end" }, formatAxis(i * step)));
    }
    if (reference) {
      const at = y(reference.value);
      svg.append(s("line", { x1: LEFT, x2: width - RIGHT, y1: at, y2: at, stroke: "var(--ink-2)", "stroke-dasharray": "4 4" }));
    }
    const days = Math.floor((x1 - x0) / 86400000) + 1; // Don't repeat a date.
    const labels = Math.max(2, Math.min(7, days, Math.floor((width - LEFT - RIGHT) / 90)));
    for (let i = 0; i < labels; i++) {
      const ms = x0 + ((x1 - x0) * i) / (labels - 1);
      const anchor = i === 0 ? "start" : i === labels - 1 ? "end" : "middle";
      svg.append(s("text", { x: x(ms), y: HEIGHT - 8, "text-anchor": anchor }, formatDay(ms)));
    }
    for (const line of lines) {
      const path = line.points.map((p, i) => `${i ? "L" : "M"}${x(p.run.ms).toFixed(1)} ${y(p.value).toFixed(1)}`);
      svg.append(s("path", { d: path.join(""), fill: "none", stroke: line.color, "stroke-width": 2, "stroke-linejoin": "round" }));
      if (line.points.length < 4) {
        svg.append(...line.points.map((p) => s("circle", { cx: x(p.run.ms), cy: y(p.value), r: 4, fill: line.color })));
      }
    }
    const overlay = s("g");
    const tip = h("div", { class: "tip", hidden: true });
    svg.append(overlay);
    box.replaceChildren(svg, tip);

    function show(ms) {
      cursor = ms;
      const hits = lines
        .map((line) => ({ line, point: line.points.find((point) => point.run.ms === ms) }))
        .filter((hit) => hit.point);
      overlay.replaceChildren(
        s("line", { x1: x(ms), x2: x(ms), y1: TOP, y2: HEIGHT - BOTTOM, stroke: "var(--ink-2)" }),
        ...hits.map(({ line, point }) => s("circle", {
          cx: x(ms), cy: y(point.value), r: 5, fill: line.color, stroke: "var(--surface)", "stroke-width": 2,
        })));
      tip.replaceChildren(
        formatTime(ms),
        ...hits.map(({ line, point }) => h("div", null,
          h("i", { class: "key", style: `background:${line.color}` }),
          h("b", null, format(point.value)), ` ${line.label}`,
          point.note ? h("div", { class: "small" }, point.note) : null)));
      tip.hidden = false;
      tip.style.left = `${x(ms) > width / 2 ? Math.max(0, x(ms) - 222) : Math.min(width - 210, x(ms) + 12)}px`;
      return hits;
    }
    function clear() {
      cursor = null;
      overlay.replaceChildren();
      tip.hidden = true;
    }
    function nearest(event) {
      const left = svg.getBoundingClientRect().left;
      const ms = x0 + ((event.clientX - left - LEFT) / (width - LEFT - RIGHT)) * (x1 - x0);
      return times.reduce((a, b) => (Math.abs(b - ms) < Math.abs(a - ms) ? b : a));
    }
    function pick(ms, top) {
      const distance = (hit) => Math.abs(y(hit.point.value) - top);
      const [hit] = show(ms).sort((a, b) => distance(a) - distance(b));
      onPick?.(hit.point.run, hit.line);
    }
    let armed = null, pointer = "mouse";
    svg.addEventListener("pointermove", (event) => show(nearest(event)));
    svg.addEventListener("pointerleave", (event) => event.pointerType === "mouse" && clear());
    svg.addEventListener("blur", clear);
    svg.addEventListener("pointerdown", (event) => { pointer = event.pointerType; });
    svg.addEventListener("click", (event) => {
      const ms = nearest(event);
      // On a touch screen the first tap shows the values, and a second opens them.
      if (pointer !== "mouse" && armed !== ms) {
        armed = ms;
        show(ms);
      } else {
        pick(ms, event.clientY - svg.getBoundingClientRect().top);
      }
    });
    svg.addEventListener("keydown", (event) => {
      const at = times.indexOf(cursor);
      if (event.key === "ArrowLeft") show(times[at < 0 ? times.length - 1 : Math.max(0, at - 1)]);
      else if (event.key === "ArrowRight") show(times[at < 0 ? 0 : Math.min(times.length - 1, at + 1)]);
      else if (event.key === "Enter" && cursor != null) pick(cursor, 0);
      else return;
      event.preventDefault();
    });
  }

  let width = 0;
  new ResizeObserver(() => {
    const next = Math.max(box.clientWidth, 260);
    if (next !== width) draw((width = next));
  }).observe(box);
  return box;
}

// Which data sets the reader hid, by chart, so a chart redrawn for a new range
// or metric keeps them hidden.
const hiddenSets = new Map();
let openMenu = null;
document.addEventListener("click", (event) => {
  if (openMenu && !openMenu.contains(event.target)) openMenu.open = false;
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && openMenu?.open) {
    openMenu.open = false;
    openMenu.querySelector("summary").focus();
  }
});

// A line chart with its legend and a menu for showing and hiding data sets.
// key names the chart, so its hidden data sets survive a redraw.
export function seriesChart(lines, options, { key, reference } = {}) {
  lines = lines.filter((line) => line.points.length);
  const hidden = hiddenSets.get(key) ?? new Set();
  hiddenSets.set(key, hidden);
  const legendBox = h("div"), chartBox = h("div");
  const checks = lines.map((line) => h("input", {
    type: "checkbox", checked: !hidden.has(line.label),
    onchange: (event) => {
      if (event.target.checked) hidden.delete(line.label); else hidden.add(line.label);
      update();
    },
  }));
  const all = (show) => () => {
    for (const line of lines) if (show) hidden.delete(line.label); else hidden.add(line.label);
    checks.forEach((check) => { check.checked = show; });
    update();
  };
  const menu = h("details", { class: "series-menu" },
    h("summary", { class: "action" }, "Data sets"),
    h("div", { class: "series-list", role: "group", "aria-label": "Data sets to show" },
      lines.map((line, i) => h("label", null, checks[i],
        h("i", { class: "key", style: `background:${line.color}` }), line.label)),
      h("div", { class: "series-all" },
        h("button", { type: "button", class: "link", onclick: all(true) }, "Show all"),
        h("button", { type: "button", class: "link", onclick: all(false) }, "Hide all"))));
  menu.addEventListener("toggle", () => {
    if (menu.open) {
      if (openMenu && openMenu !== menu) openMenu.open = false;
      openMenu = menu;
    }
  });
  function update() {
    const shown = lines.filter((line) => !hidden.has(line.label));
    const count = lines.length - shown.length;
    menu.querySelector("summary").textContent = count ? `Data sets (${count} hidden)` : "Data sets";
    legendBox.replaceChildren(legend(shown, reference));
    chartBox.replaceChildren(shown.length
      ? lineChart(shown, { ...options, reference })
      : h("p", { class: "note chart-empty" }, "Every data set is hidden. Choose some under Data sets."));
  }
  update();
  return h("div", { class: "series-chart" },
    h("div", { class: "series-head" }, legendBox, lines.length > 1 ? menu : null),
    chartBox);
}

export const legend = (lines, reference) =>
  h("div", { class: "legend" },
    lines.map((line) => h("span", null, h("i", { class: "key", style: `background:${line.color}` }), line.label)),
    reference ? h("span", null, h("i", { class: "key dashed" }), reference.label) : null);
