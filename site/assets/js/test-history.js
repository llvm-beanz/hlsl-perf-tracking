import { legend, lineChart } from "./chart.js";
import { loadIndex, loadTest, loadTests, site } from "./data.js";
import { openComparison, RANGES, since } from "./overview.js";
import {
  formatNumber, formatValue, h, readState, select, shortSha, sourceFor, suiteColor, suiteName, writeState,
} from "./ui.js";

const sourceURL = (name) => `${site.testSource}/${name.split("/").map(encodeURIComponent).join("/")}`;

export async function testHistory(element) {
  const [index, tests] = await Promise.all([loadIndex(), loadTests()]);
  const state = readState();
  const results = h("div");
  let ticket = 0;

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
    if (mine === ticket) show(history);
  }

  function show(history) {
    const metrics = Object.keys(index.metrics).filter((metric) => index.suites.some((suite) => history[suite]?.[metric]));
    const metric = metrics.includes(state.metric) ? state.metric : metrics[0];
    const range = state.range ?? "90", start = since(index, range);
    const { label, unit } = index.metrics[metric];
    const points = (suite, name, from = 0) => index.runs
      .filter((run) => run.ms >= from && history[suite]?.[name]?.[run.position] != null)
      .map((run) => ({ run, value: history[suite][name][run.position], note: shortSha(sourceFor(run, suite)) }));
    const lines = index.suites
      .map((suite) => ({ suite, label: suiteName(suite), color: suiteColor(index, suite), points: points(suite, metric, start) }))
      .filter((line) => line.points.length);
    const set = (change) => {
      Object.assign(state, change);
      writeState(state);
      show(history);
    };
    results.replaceChildren(
      h("section", { class: "panel" },
        h("div", { class: "head" },
          h("div", null, h("h3", null, state.name),
            h("p", { class: "note" }, `${label}${unit ? ` in ${unit}` : ""}. Lower is better. `,
              h("a", { href: sourceURL(state.name) }, "View test on GitHub"))),
          h("div", { class: "head" },
            select("Metric", metrics.map((name) => [name, index.metrics[name].label]), metric, (value) => set({ metric: value })),
            select("Range", RANGES, range, (value) => set({ range: value })))),
        legend(lines),
        lineChart(lines, {
          format: (value) => formatValue(value, unit), formatAxis: formatNumber, onPick: openComparison(index, metric),
        })),
      h("section", { class: "panel" }, h("h3", null, "Latest measurements"),
        h("div", { class: "scroll" }, h("table", { class: "metrics" },
          h("thead", null, h("tr", null, h("th", null, "Metric"), index.suites.map((suite) => h("th", { class: "n" }, suiteName(suite))))),
          h("tbody", null, metrics.map((name) => h("tr", { class: name === metric ? "selected" : null },
            h("td", null, h("button", { class: "link", onclick: () => set({ metric: name }) }, index.metrics[name].label)),
            index.suites.map((suite) => h("td", { class: "n" }, formatValue(points(suite, name).pop()?.value, index.metrics[name].unit))))))))));
  }
  if (state.name) choose(state.name);
  else results.replaceChildren(h("p", { class: "note" }, "Pick a test to see how it has changed. Comparisons also link here."));
}
