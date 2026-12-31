// Widgets built from the suite-wide trends: trend, summary-table and latest-run.
import { seriesChart } from "./chart.js";
import { loadIndex, loadOverview, site } from "./data.js";
import {
  changeCell, commitLink, compareURL, formatChange, formatDay, formatTime, h, select, shortSha, sourceFor,
  suiteColor, suiteName,
} from "./ui.js";

const DAY = 86400000;
export const RANGES = [["30", "30 days"], ["90", "90 days"], ["365", "1 year"], ["all", "All time"]];
export const since = (index, range) =>
  range === "all" ? 0 : index.runs[index.runs.length - 1].ms - Number(range) * DAY;

// The run before this one in the same suite, or the run itself if it's the first.
export function previousRun(index, run, suite) {
  const runs = index.runs.filter((other) => suite in other.suites);
  return runs[Math.max(0, runs.indexOf(run) - 1)] ?? run;
}
export const openComparison = (index, metric) => (run, { suite }) => {
  const before = previousRun(index, run, suite);
  location.href = compareURL(`${before.id}/${suite}`, `${run.id}/${suite}`, { metric });
};

let range = "90";
const redraw = new Set(); // Changing the range applies to every trend on the page.
export function followRange(draw) {
  redraw.add(draw);
  draw();
}
export const currentRange = () => range;
export const rangePicker = () => select("Range", RANGES, range, (value) => {
  range = value;
  redraw.forEach((draw) => draw());
});

export async function trend(element) {
  const [index, overview] = await Promise.all([loadIndex(), loadOverview()]);
  const { metric, title } = element.dataset;
  const info = index.metrics[metric];
  if (!info) throw new Error(`there is no metric called "${metric}"`);
  const suites = element.dataset.suites ? element.dataset.suites.split(",").map((x) => x.trim()) : index.suites;
  const unknown = suites.find((suite) => !index.suites.includes(suite));
  if (unknown) throw new Error(`there is no suite called "${unknown}"`);

  function render() {
    const start = since(index, range);
    const lines = suites.map((suite) => {
      const data = overview[suite]?.[metric];
      const points = !data ? [] : index.runs
        .filter((run) => run.ms >= start && data.index[run.position] != null)
        .map((run) => ({
          run,
          value: data.index[run.position],
          note: `${shortSha(sourceFor(run, suite))} · ${data.tests[run.position]} tests`,
        }));
      const first = points[0]?.value;
      for (const point of points) point.value = point.value / first - 1;
      return { suite, label: suiteName(suite), color: suiteColor(index, suite), points };
    });
    const shown = lines.filter((line) => line.points.length);
    const single = shown.length && shown.every((line) => line.points.length === 1);
    element.replaceChildren(
      h("div", { class: "head" },
        h("div", null, h("h3", null, title || info.label),
          h("p", { class: "note" }, `${info.label}: change since the start of the range, across all passing tests. Lower is better.`)),
        rangePicker()),
      ...(single ? [h("p", null, "There's only one run in this range, so there's no change to show yet.")] : [
        seriesChart(shown, {
          format: (value) => formatChange(value),
          formatAxis: (value) => formatChange(value, 1),
          onPick: openComparison(index, metric),
        }, { key: `trend:${metric}:${suites.join(",")}` }),
      ]));
  }
  followRange(render);
}

export async function summaryTable(element) {
  const [index, overview] = await Promise.all([loadIndex(), loadOverview()]);
  const days = Number(element.dataset.days);
  function change(suite, metric) {
    const series = overview[suite]?.[metric]?.index;
    if (!series) return null;
    const runs = index.runs.filter((run) => series[run.position] != null);
    const latest = runs[runs.length - 1];
    const earlier = runs.filter((run) => run.ms <= latest.ms - days * DAY).pop();
    return earlier ? series[latest.position] / series[earlier.position] - 1 : null;
  }
  const metrics = Object.keys(index.metrics).filter((metric) =>
    index.suites.some((suite) => overview[suite]?.[metric]));
  const changes = metrics.map((metric) => index.suites.map((suite) => change(suite, metric)));
  if (changes.flat().every((value) => value == null)) {
    element.replaceChildren(
      h("h3", null, `Change over ${days} days`),
      h("p", { class: "note" }, `This needs runs at least ${days} days apart. The first was on ${formatDay(index.runs[0].ms)}.`));
    return;
  }
  element.replaceChildren(
    h("h3", null, `Change over ${days} days`),
    h("p", { class: "note" }, "Latest run against the last one before that period, across all passing tests. Lower is better."),
    h("div", { class: "scroll" }, h("table", { class: "metrics" },
      h("thead", null, h("tr", null, h("th", null, "Metric"),
        index.suites.map((suite) => h("th", { class: "n" }, suiteName(suite))))),
      h("tbody", null, metrics.map((metric, i) => h("tr", null,
        h("td", null, index.metrics[metric].label),
        changes[i].map((value) => h("td", { class: "n" }, changeCell(value, 0.002)))))))));
}

export async function latestRun(element) {
  const index = await loadIndex();
  const run = index.runs[index.runs.length - 1];
  const workflow = run.github_run_id && `${site.repository}/actions/runs/${run.github_run_id}`;
  element.replaceChildren(
    h("div", { class: "head" }, h("h3", null, "Latest run"),
      workflow ? h("a", { href: workflow }, "Workflow run") : null),
    h("p", { class: "note" }, formatTime(run.ms), run.host ? ` on ${run.host}` : "", ". Clang ",
      commitLink(run.sources.llvm), ", DXC ", commitLink(run.sources.dxc), "."),
    h("div", { class: "scroll" }, h("table", null,
      h("thead", null, h("tr", null, h("th", null, "Suite"), h("th", { class: "n" }, "Passed"),
        h("th", { class: "n" }, "Failed"), h("th"))),
      h("tbody", null, index.suites.map((suite) => {
        const result = run.suites[suite];
        const before = previousRun(index, run, suite);
        return h("tr", null, h("td", null, suiteName(suite)),
          h("td", { class: "n" }, result?.passed ?? "–"),
          h("td", { class: "n" }, result?.failed ?? "–"),
          h("td", { class: "n" }, !result ? "No data" : before === run ? "First run"
            : h("a", { href: compareURL(`${before.id}/${suite}`, `${run.id}/${suite}`) }, "Compare with previous")));
      })))));
}
