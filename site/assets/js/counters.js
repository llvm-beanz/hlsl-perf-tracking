// The change in every shader counter between two sets of results, after the chart of
// static counter totals in compare_traces.ipynb.
import { formatChange, formatNumber, h } from "./ui.js";

// Adds up each counter over the tests that both sides have it for.
export function counterTotals(index, before, after) {
  return Object.keys(index.metrics).filter((metric) => !index.metrics[metric].unit).map((metric) => {
    const i = before.metrics.indexOf(metric), j = after.metrics.indexOf(metric);
    const total = { metric, from: 0, to: 0, tests: 0 };
    if (i < 0 || j < 0) return total;
    for (const [test, values] of Object.entries(after.tests)) {
      const from = before.tests[test]?.[i], to = values[j];
      if (from == null || to == null) continue;
      total.from += from;
      total.to += to;
      total.tests++;
    }
    return total;
  });
}

// Each series is { label, color, totals }. Labels are only needed to tell several
// apart. Without a color, bars show whether the counter got better or worse.
export function counterChart(index, series) {
  const rows = series[0].totals.map(({ metric }, i) => ({
    metric,
    bars: series.map(({ label, color, totals }) => {
      const { from, to, tests } = totals[i];
      return { label, color, from, to, tests, change: from ? to / from - 1 : to ? Infinity : 0 };
    }).filter(({ from, to }) => from || to),
  })).filter(({ bars }) => bars.length);
  if (!rows.length) return h("p", { class: "note" }, "There are no shader counters to compare.");

  const changes = rows.flatMap(({ bars }) => bars.map(({ change }) => change)).filter(Number.isFinite);
  if (rows.every(({ bars }) => bars.every(({ change }) => change === 0))) {
    return h("p", { class: "note" }, "Every counter is the same in both.");
  }
  const low = Math.min(0, ...changes), high = Math.max(0, ...changes), range = high - low || 1;
  const at = (change) => ((change - low) / range) * 100;
  const several = series.length > 1;
  return h("table", { class: "counters" },
    h("thead", null, h("tr", null, h("th", null, "Counter"), several ? h("th", null, "API") : null,
      h("th", null, h("span", { class: "small" }, "Fewer ← → More")), h("th", { class: "n" }, "Change"),
      h("th", { class: "n optional" }, "Total"))),
    rows.map(({ metric, bars }) => h("tbody", null, bars.map(({ label, color, from, to, change }, i) => h("tr", null,
      i ? null : h("th", { scope: "rowgroup", rowspan: bars.length }, index.metrics[metric].label),
      several ? h("td", null, label) : null,
      h("td", { class: "track" }, h("span", { class: "delta", style: `--zero:${at(0)}%` },
        Number.isFinite(change) && change ? h("span", {
          class: change > 0 ? "up" : "down",
          style: `left:${at(Math.min(0, change))}%;width:${(Math.abs(change) / range) * 100}%${color ? `;background:${color}` : ""}`,
        }) : null)),
      h("td", { class: "n" }, formatChange(change, 1)),
      h("td", { class: "n optional" }, `${formatNumber(from)} to ${formatNumber(to)}`))))));
}
