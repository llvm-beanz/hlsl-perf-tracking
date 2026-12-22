// Choosing two sides to compare, where a side is one suite of one run. It's written as
// "<run id>/<suite>" in the "a" (baseline) and "b" (compared) parts of the address.
import { branchFor, commitLink, formatTime, h, select, shortSha, sourceFor, suiteName } from "./ui.js";

const DAY = 86400000;
export const sideId = ({ run, suite }) => `${run.id}/${suite}`;
const hasSuite = (run, suite) => suite in run.suites;
const otherCompiler = (suite) => suite.startsWith("clang") ? suite.replace("clang", "dxc") : suite.replace("dxc", "clang");

// Works out both sides from the state, and puts the defaults it used back there.
// usable(run, suite) says which sides can be chosen. Returns null if there are none.
export function resolvePair(index, state, usable = hasSuite) {
  const parse = (text) => {
    const at = text?.lastIndexOf("/") ?? -1;
    const run = index.byId.get(text?.slice(0, at)), suite = text?.slice(at + 1);
    return run && hasSuite(run, suite) && usable(run, suite) ? { run, suite } : null;
  };
  const regular = (suite) => index.runs.filter((run) => usable(run, suite));
  const fallback = () => {
    const suites = [...index.suites].sort((x, y) => y.startsWith("clang") - x.startsWith("clang"));
    const run = index.runs.filter((other) => suites.some((suite) => usable(other, suite))).pop();
    return run && { run, suite: suites.find((suite) => usable(run, suite)) };
  };
  const b = parse(state.b) ?? fallback();
  if (!b) return null;

  // Machines differ a little, so an experiment is compared with the last regular run
  // on the same one.
  const runs = regular(b.suite);
  const before = runs.filter((run) => run !== b.run && run.ms <= b.run.ms);
  const previous = !b.run.experiment ? before.pop()
    : before.filter((run) => run.host === b.run.host).pop() ?? before.pop() ?? runs[0];
  const other = otherCompiler(b.suite);
  const shortcuts = [
    [b.run.experiment ? "Main branch" : "Previous run", previous, b.suite],
    ...[7, 30].map((days) => [`${days} days earlier`, runs.filter((run) => run.ms <= b.run.ms - days * DAY).pop(), b.suite]),
    [`${suiteName(other)}, same run`, usable(b.run, other) ? b.run : null, other],
  ].filter(([, run]) => run).map(([text, run, suite]) => [text, { run, suite }]);

  // A first run has nothing before it, so compare it with the other compiler.
  const a = parse(state.a) ?? shortcuts[0]?.[1] ?? b;
  const stale = [state.a, state.b].some((text) => text && !parse(text));
  Object.assign(state, { a: sideId(a), b: sideId(b) });
  return { a, b, stale, shortcuts };
}

// The controls for changing a pair. update() is given the parts of the state to change.
export function pairPicker(index, { a, b, shortcuts }, update, usable = hasSuite) {
  // Until another baseline is chosen, it follows the run that it's compared with.
  const followed = shortcuts.length && sideId(a) === sideId(shortcuts[0][1]);
  function side(title, key, current) {
    const options = (runs) => runs.filter((run) => usable(run, current.suite)).reverse().map((run) =>
      [run.id, [formatTime(run.ms), run.host, branchFor(run, current.suite), shortSha(sourceFor(run, current.suite)),
        run.filter && `only ${run.filter}`].filter(Boolean).join(" · ")]);
    const runs = options(index.runs), experiments = options(index.experiments);
    const suites = index.suites.filter((suite) => index.runs.some((run) => usable(run, suite)) || suite === current.suite);
    return h("fieldset", null, h("legend", { class: "small" }, title),
      select("Suite", suites.map((suite) => [suite, suiteName(suite)]), current.suite, (suite) => {
        // Stay on the same run if it has that suite.
        const run = usable(current.run, suite) ? current.run : index.runs.filter((other) => usable(other, suite)).pop();
        update({ [key]: sideId({ run, suite }) });
      }, { id: `${key}-suite` }),
      select("Run", experiments.length ? [["Experiments", experiments], ["Main branches", runs]] : runs,
        current.run.id, (run) => update({ ...(key === "b" && followed ? { a: null } : {}), [key]: `${run}/${current.suite}` }),
        { id: `${key}-run` }));
  }
  return [
    h("div", { class: "pair" }, side("Baseline", "a", a), side("Compared with", "b", b)),
    h("div", { class: "controls" },
      shortcuts.map(([text, baseline]) => h("button", { class: "action", onclick: () => update({ a: sideId(baseline) }) }, text)),
      h("button", { class: "action", onclick: () => update({ a: sideId(b), b: sideId(a) }) }, "Swap")),
  ];
}

// Redraws part of a page without losing the keyboard focus.
export function keepFocus(draw) {
  const focused = document.activeElement?.id;
  draw();
  if (focused) document.getElementById(focused)?.focus();
}

export const describeSide = ({ run, suite }) => [suiteName(suite), " ", commitLink(sourceFor(run, suite)),
  branchFor(run, suite) ? ` (${branchFor(run, suite)})` : ""];
export const apisOf = ({ a, b }) => new Set([a.suite, b.suite].map((suite) => suite.split("-").pop()));
export const readThreshold = (state) => Math.max(0, Number(state.threshold ?? 2) || 0);
export const thresholdInput = (percent, update) => h("label", null, "Ignore changes under (%)", h("input", {
  type: "number", min: 0, step: 0.5, value: percent, id: "threshold",
  onchange: (event) => update({ threshold: event.target.value }),
}));
