// Widgets that compare DXC with Clang: compiler-comparison, compiler-counters and
// compiler-trend.
import { legend, lineChart } from "./chart.js";
import { counterChart, counterTotals } from "./counters.js";
import { loadCompilers, loadIndex, loadRun } from "./data.js";
import { currentRange, followRange, rangePicker, since } from "./overview.js";
import { compareURL, formatTime, formatValue, h, suiteColor, suiteName } from "./ui.js";

const APIS = { d3d12: "DirectX", vk: "Vulkan" };
const SAME = 0.005;

// "52% longer", or "26× as long" once a percentage would be hard to picture.
function describe(ratio, unit) {
  const change = ratio - 1;
  if (Math.abs(change) < SAME) return "about the same";
  if (ratio >= 2) return `${ratio.toFixed(ratio < 10 ? 1 : 0)}× as ${unit === "ms" ? "long" : "many"}`;
  const size = Math.abs(change) * 100;
  const [more, less] = unit === "ms" ? ["longer", "less time"] : ["higher", "lower"];
  return `${size.toFixed(size < 10 ? 1 : 0)}% ${change > 0 ? more : less}`;
}
function findMetric(index, metric) {
  const info = index.metrics[metric];
  if (!info) throw new Error(`there is no metric called "${metric}"`);
  return info;
}
const compareCompilers = (run, api, metric) =>
  compareURL(`${run.id}/dxc-${api}`, `${run.id}/clang-${api}`, { metric });

export async function compilerComparison(element) {
  const [index, compilers] = await Promise.all([loadIndex(), loadCompilers()]);
  const metrics = element.dataset.metrics.split(",").map((metric) => metric.trim());

  function tile(metric, api) {
    const { label, unit } = findMetric(index, metric);
    const data = compilers[api]?.[metric];
    const run = index.runs.filter((other) => data?.tests[other.position]).pop();
    const title = h("h3", null, `${label}, ${APIS[api]}`);
    if (!run) return h("section", { class: "panel tile" }, title, h("p", { class: "note" }, "No tests to compare yet."));
    const values = { dxc: data.dxc[run.position], clang: data.clang[run.position] };
    const ratio = values.clang / values.dxc, largest = Math.max(values.dxc, values.clang);
    const same = Math.abs(ratio - 1) < SAME;
    const bar = (compiler, name) => [
      h("span", null, name),
      h("span", { class: "track" }, h("span", {
        class: "bar",
        style: `width:${(values[compiler] / largest) * 100}%;background:${suiteColor(index, `${compiler}-${api}`)}`,
      })),
      h("span", { class: "n" }, formatValue(values[compiler], unit)),
    ];
    return h("section", { class: "panel tile" }, title,
      h("p", { class: "headline" },
        h("span", { class: same ? "same" : ratio > 1 ? "worse" : "better" }, describe(ratio, unit)),
        " with Clang"),
      h("div", { class: "bars" }, bar("dxc", "DXC"), bar("clang", "Clang")),
      h("p", { class: "note" }, `Typical test, from ${data.tests[run.position]} passed by both. `,
        h("a", { href: compareCompilers(run, api, metric) }, "See every test")),
      // Only worth saying if this API was missing from the newest run.
      run !== index.runs[index.runs.length - 1] ? h("p", { class: "note" }, `From the run on ${formatTime(run.ms)}.`) : null);
  }
  element.replaceChildren(...metrics.flatMap((metric) => Object.keys(APIS).map((api) => tile(metric, api))));
}

export async function compilerCounters(element) {
  const index = await loadIndex();
  const series = (await Promise.all(Object.entries(APIS).map(async ([api, label]) => {
    const suites = [`dxc-${api}`, `clang-${api}`];
    const run = index.runs.filter((other) => suites.every((suite) => suite in other.suites)).pop();
    if (!run) return null;
    const totals = counterTotals(index, ...await Promise.all(suites.map((suite) => loadRun(run.id, suite))));
    return { api, label, run, totals, color: suiteColor(index, suites[1]) };
  }))).filter(Boolean);
  const title = h("h3", null, "Shader counters");
  if (!series.length) {
    element.replaceChildren(title, h("p", { class: "note" }, "No run has results from both compilers yet."));
    return;
  }
  element.replaceChildren(title,
    h("p", { class: "note" },
      "Clang's totals against DXC's in the latest run, adding up every test that both passed. Larger shaders count for more. See every test for ",
      series.flatMap(({ api, label, run }, i) => [i ? " or " : "", h("a", { href: compareCompilers(run, api, "instruction_count") }, label)]), "."),
    counterChart(index, series));
}

export async function compilerTrend(element) {
  const [index, compilers] = await Promise.all([loadIndex(), loadCompilers()]);
  const { metric, title } = element.dataset;
  const { label, unit } = findMetric(index, metric);

  followRange(() => {
    const start = since(index, currentRange());
    const lines = Object.entries(APIS).map(([api, name]) => {
      const data = compilers[api]?.[metric];
      return {
        api, label: name, color: suiteColor(index, `clang-${api}`),
        points: index.runs
          .filter((run) => run.ms >= start && data?.tests[run.position])
          .map((run) => {
            const dxc = data.dxc[run.position], clang = data.clang[run.position];
            return {
              run, value: clang / dxc,
              note: `${formatValue(clang, unit)} against ${formatValue(dxc, unit)}, ${data.tests[run.position]} tests`,
            };
          }),
      };
    });
    // With the compilers far apart, keeping 1× in view would flatten the lines.
    const close = lines.some((line) => line.points.some(({ value }) => value > 0.5 && value < 2));
    const reference = close ? { value: 1, label: "Same as DXC" } : null;
    element.replaceChildren(
      h("div", { class: "head" },
        h("div", null, h("h3", null, title || label),
          h("p", { class: "note" }, `Clang's ${label.toLowerCase()} as a multiple of DXC's, across tests that both passed. Below 1× means Clang is ahead.`)),
        rangePicker()),
      legend(lines, reference),
      lineChart(lines, {
        format: (value) => `${value.toFixed(value < 10 ? 3 : 2)}×`,
        formatAxis: (value) => `${Number(value.toFixed(3))}×`,
        reference,
        onPick: (run, { api }) => { location.href = compareCompilers(run, api, metric); },
      }));
  });
}
