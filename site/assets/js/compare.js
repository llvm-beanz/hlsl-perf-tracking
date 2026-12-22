import { loadIndex, loadRun } from "./data.js";
import { legend } from "./chart.js";
import { counterChart, counterTotals } from "./counters.js";
import { histogram, largestChanges, scatter } from "./distribution.js";
import { machineTable } from "./machines.js";
import { apisOf, describeSide, keepFocus, pairPicker, readThreshold, resolvePair, thresholdInput } from "./pair.js";
import {
  branchFor, changeCell, formatValue, h, readState, select, shortSha, sourceFor,
  suiteColor, suiteName, testURL, writeState,
} from "./ui.js";

const PAGE = 100;

export async function compare(element) {
  const index = await loadIndex();
  const state = readState();
  let limit = PAGE;

  const results = h("div");
  let ticket = 0;
  function update(change) {
    Object.assign(state, change);
    limit = PAGE;
    render().catch(fail);
  }
  function fail(error) {
    results.replaceChildren(h("p", { class: "error", role: "alert" }, `Couldn't load this comparison: ${error.message}.`));
  }

  async function render() {
    const pair = resolvePair(index, state);
    if (!pair) throw new Error("no run has any measurements yet");
    const { a, b } = pair;
    writeState(state);
    keepFocus(() => element.replaceChildren(
      pair.stale ? h("p", { class: "panel", role: "alert" }, "This link names a run that isn't in the data, so a default is shown instead.") : "",
      ...pairPicker(index, pair, update),
      results));

    const mine = ++ticket;
    const [before, after] = await Promise.all([loadRun(a.run.id, a.suite), loadRun(b.run.id, b.suite)]);
    if (mine === ticket) show(a, b, before, after, readThreshold(state));
  }

  function show(a, b, before, after, percent) {
    const metrics = after.metrics.filter((metric) => before.metrics.includes(metric) && index.metrics[metric]);
    const threshold = percent / 100;
    const rows = [], summary = [];
    for (const metric of metrics) {
      const i = before.metrics.indexOf(metric), j = after.metrics.indexOf(metric);
      const total = { metric, count: 0, logs: 0, ratios: 0, worse: 0, better: 0 };
      for (const [test, values] of Object.entries(after.tests)) {
        const from = before.tests[test]?.[i], to = values[j];
        if (from == null || to == null) continue;
        const change = from === to ? 0 : from ? to / from - 1 : Infinity;
        rows.push({ test, metric, from, to, change });
        total.count++;
        if (from > 0 && to > 0) {
          total.logs += Math.log(to / from);
          total.ratios++;
        }
        if (change > threshold) total.worse++;
        if (change < -threshold) total.better++;
      }
      summary.push(total);
    }
    rows.sort((x, y) => Math.abs(y.change) - Math.abs(x.change) || x.test.localeCompare(y.test));
    const only = (one, two) => Object.keys(one.tests).filter((test) => !(test in two.tests)).sort();
    const added = only(after, before), removed = only(before, after);
    const apis = apisOf({ a, b });

    if (!metrics.length) {
      results.replaceChildren(h("p", { class: "panel" }, "These runs have no measurements in common."));
      return;
    }
    if (!metrics.includes(state.metric)) state.metric = metrics[0];
    const same = a.suite === b.suite;
    const names = [a, b].map(({ run, suite }, i) =>
      same ? `${i ? "Compared" : "Baseline"} ${branchFor(run, suite) ?? shortSha(sourceFor(run, suite))}` : suiteName(suite));
    // The baseline is gray, since both sides can be the same suite.
    const colors = ["var(--ink-2)", suiteColor(index, b.suite)];

    const charts = h("div"), summaryRows = h("tbody");
    function drawCharts() {
      const { label, unit } = index.metrics[state.metric];
      const log = state.scale !== "linear";
      const query = (state.q ?? "").toLowerCase();
      const matching = rows.filter((row) => row.metric === state.metric && row.test.toLowerCase().includes(query));
      const shown = log ? matching.filter((row) => row.from > 0 && row.to > 0) : matching;
      const hidden = matching.length - shown.length;
      const options = { names, colors, metric: state.metric, unit, log, threshold, pair: { a: state.a, b: state.b } };
      const left = hidden ? ` ${hidden} with a value of zero can't be drawn on a log scale.` : "";
      charts.replaceChildren(...(!shown.length ? [h("section", { class: "panel" }, h("p", { class: "note" }, `No tests to draw.${left}`))] : [
        h("div", { class: "tiles" },
          h("section", { class: "panel tile" }, h("h3", null, `${label} of each test`),
            h("p", { class: "note" }, `Tests above the dashed line went up. Select one to see its history.${left}`),
            scatter(shown, options)),
          h("section", { class: "panel tile" }, h("h3", null, `Distribution of ${label.toLowerCase()}`),
            legend(names.map((name, i) => ({ label: name, color: colors[i] }))),
            histogram(shown, options))),
        h("section", { class: "panel" }, h("h3", null, "Largest changes"),
          h("p", { class: "note" }, `By difference in ${label.toLowerCase()}, rather than percentage.`),
          largestChanges(matching, options)),
      ]));
    }
    function drawSummary() {
      summaryRows.replaceChildren(...summary.map((total) => h("tr", { class: total.metric === state.metric ? "selected" : null },
        h("td", null, h("button", { class: "link", onclick: () => filter({ metric: total.metric }) }, index.metrics[total.metric].label)),
        h("td", { class: "n" }, changeCell(total.ratios ? Math.exp(total.logs / total.ratios) - 1 : null, 0.001)),
        h("td", { class: "n" }, total.worse), h("td", { class: "n" }, total.better),
        h("td", { class: "n optional" }, total.count))));
    }

    const body = h("tbody"), count = h("p", { class: "note", role: "status" });
    const more = h("button", { class: "action", onclick: () => { limit += PAGE; fill(); } });
    function fill() {
      const query = (state.q ?? "").toLowerCase(), show = state.show ?? "changed";
      const measured = rows.filter((row) => row.metric === state.metric);
      const shown = measured.filter((row) => row.test.toLowerCase().includes(query) &&
        (show === "all" || (show === "worse" ? row.change > threshold
          : show === "better" ? row.change < -threshold : Math.abs(row.change) > threshold)));
      count.textContent = `${shown.length} of ${measured.length} tests`;
      more.hidden = shown.length <= limit;
      more.textContent = `Show more (${shown.length - limit} left)`;
      body.replaceChildren(...shown.slice(0, limit).map((row) => {
        const { unit } = index.metrics[row.metric];
        return h("tr", null,
          h("td", null, h("a", { href: testURL(row.test, row.metric, { a: state.a, b: state.b }) }, row.test)),
          h("td", { class: "n" }, formatValue(row.from, unit)),
          h("td", { class: "n" }, formatValue(row.to, unit)),
          h("td", { class: "n" }, changeCell(row.change, threshold)));
      }));
    }
    const filter = (change) => {
      Object.assign(state, change);
      limit = PAGE;
      writeState(state);
      metricPicker.querySelector("select").value = state.metric;
      drawSummary();
      drawCharts();
      fill();
    };
    const metricPicker = select("Metric", metrics.map((metric) => [metric, index.metrics[metric].label]), state.metric, (metric) => filter({ metric }));
    results.replaceChildren(
      machineTable(a, b),
      h("section", { class: "panel" },
        h("div", { class: "head" },
          h("div", null, h("h3", null, "Summary"),
            h("p", { class: "note" }, ...describeSide(a), " to ", ...describeSide(b), ". Overall change is the geometric mean across tests that passed in both. Lower is better.")),
          thresholdInput(percent, update)),
        apis.size > 1 ? h("p", { class: "note" }, "DirectX and Vulkan use different instruction sets, so don't compare their instruction counts.") : null,
        h("div", { class: "scroll" }, h("table", null,
          h("thead", null, h("tr", null, h("th", null, "Metric"), h("th", { class: "n" }, "Overall"),
            h("th", { class: "n" }, "Worse"), h("th", { class: "n" }, "Better"), h("th", { class: "n optional" }, "Tests"))),
          summaryRows))),
      // Counts of different instruction sets can't be compared.
      apis.size > 1 ? "" : h("section", { class: "panel" }, h("h3", null, "Shader counters"),
        h("p", { class: "note" }, "Change in the total over every test that passed in both. Larger shaders count for more here, while the summary counts every test equally."),
        counterChart(index, [{ totals: counterTotals(index, before, after) }])),
      h("div", { class: "controls" }, metricPicker,
        select("Chart scale", [["log", "Log"], ["linear", "Linear"]], state.scale ?? "log", (scale) => filter({ scale })),
        h("label", { class: "wide" }, "Find a test", h("input", { type: "search", value: state.q ?? "", oninput: (event) => filter({ q: event.target.value }) }))),
      charts,
      h("section", { class: "panel" }, h("h3", null, "Tests"),
        h("div", { class: "controls" },
          select("Show", [["changed", "Changed"], ["worse", "Worse"], ["better", "Better"], ["all", "Everything"]], state.show ?? "changed", (show) => filter({ show }))),
        count,
        h("div", { class: "scroll" }, h("table", null,
          h("thead", null, h("tr", null, h("th", null, "Test"), h("th", { class: "n" }, "Baseline"), h("th", { class: "n" }, "Compared"), h("th", { class: "n" }, "Change"))),
          body)), more),
      added.length || removed.length ? h("section", { class: "panel" }, h("h3", null, "Passed in only one of them"),
        [["Only in the baseline", removed], ["Only in the one compared", added]].filter(([, tests]) => tests.length).map(([title, tests]) =>
          h("details", null, h("summary", null, `${title} (${tests.length})`), h("ul", null, tests.map((test) => h("li", null, test)))))) : "");
    drawSummary();
    drawCharts();
    fill();
  }
  await render();
}
