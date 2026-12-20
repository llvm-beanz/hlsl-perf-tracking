import { site } from "./data.js";

// Text is only ever added as text nodes, so names in the data can't add markup.
function build(element, attributes, children) {
  for (const [name, value] of Object.entries(attributes ?? {})) {
    if (value == null || value === false) continue;
    if (name.startsWith("on")) element.addEventListener(name.slice(2), value);
    else element.setAttribute(name, value === true ? "" : value);
  }
  element.append(...children.flat().filter((child) => child != null));
  return element;
}
export const h = (tag, attributes, ...children) =>
  build(document.createElement(tag), attributes, children);
export const s = (tag, attributes, ...children) =>
  build(document.createElementNS("http://www.w3.org/2000/svg", tag), attributes, children);

// An option is [value, text], or [heading, [options]] for a group.
export function select(label, options, value, onchange, extra) {
  const build = ([id, text]) => Array.isArray(text)
    ? h("optgroup", { label: id }, text.map(build))
    : h("option", { value: id, selected: id === value }, text);
  return h("label", null, label,
    h("select", { ...extra, onchange: (event) => onchange(event.target.value) }, options.map(build)));
}

export const suiteColor = (index, suite) => `var(--series-${index.suites.indexOf(suite) + 1})`;
const SUITE_NAMES = { d3d12: "DirectX", vk: "Vulkan", dxc: "DXC", clang: "Clang" };
export const suiteName = (suite) => suite.split("-").map((part) => SUITE_NAMES[part] ?? part).join(" ");

const number = (digits) => new Intl.NumberFormat("en-US", { maximumFractionDigits: digits });
export function formatNumber(value) {
  const size = Math.abs(value);
  if (size < 1e-9) return "0"; // Rounding errors would otherwise show as "-0".
  return number(size >= 1000 ? 0 : size >= 100 ? 1 : size >= 1 ? 2 : 4).format(value);
}
export const formatValue = (value, unit) =>
  value == null ? "–" : formatNumber(value) + (unit ? ` ${unit}` : "");
export function formatChange(change, digits = 2) {
  if (change == null) return "–";
  if (!Number.isFinite(change)) return "was 0";
  if (change >= 10) return `+${number(0).format(change * 100)}%`;
  const text = (Math.abs(change) * 100).toFixed(digits);
  return (Number(text) === 0 ? "" : change > 0 ? "+" : "−") + text + "%";
}
// Lower is better for every metric.
export function changeCell(change, threshold = 0) {
  if (change == null || Math.abs(change) <= threshold) {
    return h("span", { class: "same" }, formatChange(change));
  }
  const worse = change > 0;
  return h("span", { class: worse ? "worse" : "better" },
    `${worse ? "▲" : "▼"} ${formatChange(change)}`,
    h("span", { class: "small optional" }, worse ? " worse" : " better"));
}

export const formatTime = (ms) => new Date(ms).toLocaleString(undefined, {
  year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
});
export const formatDay = (ms) =>
  new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });

export const COMPILER_SOURCE = { dxc: "dxc", clang: "llvm" };
export const sourceFor = (run, suite) => run.sources[COMPILER_SOURCE[suite.split("-")[0]]];
// The branch, if this compiler was built from one for an experiment.
export const branchFor = (run, suite) => run.experiment?.[COMPILER_SOURCE[suite.split("-")[0]]];
export const shortSha = (source) => source?.sha?.slice(0, 9) ?? "unknown";
export function commitLink(source) {
  const url = source?.url?.replace(/\.git$/, "");
  return url?.startsWith("https://github.com/")
    ? h("a", { href: `${url}/commit/${source.sha}` }, shortSha(source))
    : shortSha(source);
}

export const compareURL = (a, b, extra) => `${site.compare}?${new URLSearchParams({ a, b, ...extra })}`;
export const testURL = (name, metric, extra) => `${site.test}?${new URLSearchParams({ name, metric, ...extra })}`;

// Keep a widget's state in the address, so that it can be shared.
export function readState() {
  return Object.fromEntries(new URLSearchParams(location.search));
}
export function writeState(state) {
  const entries = Object.entries(state).filter(([, value]) => value != null && value !== "");
  history.replaceState(null, "", `?${new URLSearchParams(entries)}`);
}
