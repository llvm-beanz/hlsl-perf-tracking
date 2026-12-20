import { legend, lineChart } from "./chart.js";
import { openInExplorer } from "./compiler-explorer.js";
import { counterChart, counterTotals } from "./counters.js";
import { loadIndex, loadRun, loadTest, loadTests, site } from "./data.js";
import { RANGES, since } from "./overview.js";
import { apisOf, describeSide, keepFocus, pairPicker, readThreshold, resolvePair, sideId, thresholdInput } from "./pair.js";
import {
  changeCell, compareURL, formatNumber, formatValue, h, readState, select, shortSha, sourceFor, suiteColor, suiteName,
  writeState,
} from "./ui.js";

const APIS = { d3d12: "DirectX", vk: "Vulkan" };
const rawSource = site.testSource.replace("//github.com/", "//raw.githubusercontent.com/").replace("/blob/", "/");
const sourceURL = (name) => `${site.testSource}/${name.split("/").map(encodeURIComponent).join("/")}`;

export async function testHistory(element) {
  const [index, tests] = await Promise.all([loadIndex(), loadTests()]);
  const state = readState();
  const results = h("div"), comparison = h("section", { id: "compare", "aria-label": "Compare two runs" });
  const details = h("div");
  let ticket = 0, comparing = 0;

  function choose(name) {
    state.name = name;
    writeState(state);
    render().catch((error) => results.replaceChildren(
      h("p", { class: "error", role: "alert" }, `Couldn't load this test: ${error.message}.`)));
  }
  element.replaceChildren(
    h("div", { class: "controls" }, h("label", { class: "wide" }, `Find one of ${tests.length} tests`,
      h("input", {
        type: "search", list: "tests", value: state.name ?? "", placeholder: "Start typing a test name",
        oninput: (event) => tests.includes(event.target.value) && choose(event.target.value),
      }),
      h("datalist", { id: "tests" }, tests.map((name) => h("option", { value: name }))))),
    results);

  async function render() {
    if (!state.name) return;
    if (!tests.includes(state.name)) throw new Error(`there is no test called "${state.name}"`);
    const mine = ++ticket;
    const history = await loadTest(state.name);
    if (mine !== ticket) return;
    show(history);
    compare(history);
  }

  // Two runs of this test, side by side.
  async function compare(history) {
    const measured = (run, suite) => run.experiment ? suite in run.suites
      : Object.values(history[suite] ?? {}).some((series) => series[run.position] != null);
    const mine = ++comparing, name = state.name;
    const pair = resolvePair(index, state, measured);
    if (!pair) return comparison.replaceChildren();
    writeState(state);
    const { a, b } = pair;
    const update = (change) => {
      Object.assign(state, change);
      compare(history);
    };
    keepFocus(() => comparison.replaceChildren(h("h2", null, "Compare two runs"),
      pair.stale ? h("p", { class: "panel", role: "alert" }, "This test has no results in a run that was chosen, so a default is shown instead.") : "",
      ...pairPicker(index, pair, update, measured), details));

    try {
      const [before, after] = await Promise.all([a, b].map(({ run, suite }) => loadRun(run.id, suite)));
      if (mine === comparing) keepFocus(() => details.replaceChildren(...differences(pair, name, before, after, history, update)));
    } catch (error) {
      if (mine === comparing) details.replaceChildren(h("p", { class: "error", role: "alert" }, `Couldn't load this comparison: ${error.message}.`));
    }
  }
  function differences({ a, b }, name, before, after, history, update) {
    const missing = [[a, before], [b, after]].filter(([, results]) => !(name in results.tests));
    if (missing.length) {
      return [h("p", { class: "panel" }, "This test didn't run, or didn't pass, in ", missing.flatMap(([side], i) => [i ? " or " : "", ...describeSide(side)]), ".")];
    }
    const value = (results, metric) => results.tests[name][results.metrics.indexOf(metric)];
    const percent = readThreshold(state), across = apisOf({ a, b }).size > 1;
    const rows = Object.keys(index.metrics)
      .map((metric) => ({ metric, from: value(before, metric), to: value(after, metric) }))
      .filter(({ from, to }) => from != null || to != null);
    const only = (results) => ({ metrics: results.metrics, tests: { [name]: results.tests[name] } });
    return [
      h("section", { class: "panel" },
        h("div", { class: "head" },
          h("div", null, h("h3", null, "Measurements"),
            h("p", { class: "note" }, ...describeSide(a), " to ", ...describeSide(b), ". Lower is better. One test's timings vary from run to run, so check the chart above before trusting a small change."),
            across ? h("p", { class: "note" }, "DirectX and Vulkan use different instruction sets, so don't compare their instruction counts.") : null,
            h("p", { class: "note" }, h("a", { href: compareURL(sideId(a), sideId(b), { metric: state.metric }) }, "Compare every test in these runs"))),
          thresholdInput(percent, update)),
        h("div", { class: "scroll" }, h("table", null,
          h("thead", null, h("tr", null, h("th", null, "Metric"), h("th", { class: "n" }, "Baseline"), h("th", { class: "n" }, "Compared"), h("th", { class: "n" }, "Change"))),
          h("tbody", null, rows.map(({ metric, from, to }) => {
            const { label, unit } = index.metrics[metric];
            const change = from == null || to == null ? null : from === to ? 0 : from ? to / from - 1 : Infinity;
            return h("tr", { class: metric === state.metric ? "selected" : null },
              h("td", null, h("button", { class: "link", onclick: () => set(history, { metric }) }, label)),
              h("td", { class: "n" }, formatValue(from, unit)), h("td", { class: "n" }, formatValue(to, unit)),
              h("td", { class: "n" }, changeCell(change, percent / 100)));
          }))))),
      across ? "" : h("section", { class: "panel" }, h("h3", null, "Shader counters"),
        h("p", { class: "note" }, "Change in each count for this test's shaders."),
        counterChart(index, [{ totals: counterTotals(index, only(before), only(after)) }])),
    ];
  }

  // Change the metric or range, which the comparison follows.
  function set(history, change) {
    Object.assign(state, change);
    writeState(state);
    show(history);
    compare(history);
  }

  function show(history) {
    const metrics = Object.keys(index.metrics).filter((metric) => index.suites.some((suite) => history[suite]?.[metric]));
    const metric = metrics.includes(state.metric) ? state.metric : metrics[0];
    state.metric = metric;
    const range = state.range ?? "90", start = since(index, range);
    const { label, unit } = index.metrics[metric];
    const points = (suite, name, from = 0) => index.runs
      .filter((run) => run.ms >= from && history[suite]?.[name]?.[run.position] != null)
      .map((run) => ({ run, value: history[suite][name][run.position], note: shortSha(sourceFor(run, suite)) }));
    const lines = index.suites
      .map((suite) => ({ suite, label: suiteName(suite), color: suiteColor(index, suite), points: points(suite, metric, start) }))
      .filter((line) => line.points.length);
    const problem = h("p", { class: "note error", role: "alert", hidden: true });
    const explore = (api) => h("button", {
      class: "link",
      onclick: async () => {
        problem.hidden = true;
        try {
          await openInExplorer(state.name, api, rawSource);
        } catch (error) {
          problem.textContent = `Couldn't open Compiler Explorer: ${error.message}.`;
          problem.hidden = false;
        }
      },
    }, APIS[api]);
    const apis = Object.keys(APIS).filter((api) => Object.keys(history).some((suite) => suite.endsWith(`-${api}`)));
    results.replaceChildren(
      h("section", { class: "panel" },
        h("div", { class: "head" },
          h("div", null, h("h3", null, state.name),
            h("p", { class: "note" }, `${label}${unit ? ` in ${unit}` : ""}. Lower is better.`),
            h("p", { class: "note" }, h("a", { href: sourceURL(state.name) }, "View test on GitHub"),
              ". Open in Compiler Explorer for ", explore(apis[0]), apis.slice(1).map((api) => [" or ", explore(api)]).flat(), "."),
            problem),
          h("div", { class: "head" },
            select("Metric", metrics.map((name) => [name, index.metrics[name].label]), metric, (value) => set(history, { metric: value })),
            select("Range", RANGES, range, (value) => set(history, { range: value })))),
        legend(lines),
        lineChart(lines, {
          format: (value) => formatValue(value, unit), formatAxis: formatNumber,
          onPick: (run, { suite }) => {
            Object.assign(state, { a: null, b: sideId({ run, suite }) });
            compare(history);
            comparison.scrollIntoView({ behavior: "smooth" });
          },
        }),
        h("p", { class: "note" }, "Select a point to compare that run with the one before it.")),
      comparison,
      h("section", { class: "panel" }, h("h3", null, "Latest measurements"),
        h("div", { class: "scroll" }, h("table", { class: "metrics" },
          h("thead", null, h("tr", null, h("th", null, "Metric"), index.suites.map((suite) => h("th", { class: "n" }, suiteName(suite))))),
          h("tbody", null, metrics.map((name) => h("tr", { class: name === metric ? "selected" : null },
            h("td", null, h("button", { class: "link", onclick: () => set(history, { metric: name }) }, index.metrics[name].label)),
            index.suites.map((suite) => h("td", { class: "n" }, formatValue(points(suite, name).pop()?.value, index.metrics[name].unit))))))))));
  }
  if (state.name) choose(state.name);
  else results.replaceChildren(h("p", { class: "note" }, "Pick a test to see how it has changed. Comparisons also link here."));
}
