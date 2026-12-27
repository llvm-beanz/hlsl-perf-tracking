// What each side of a comparison ran on and was built from, side by side.
import { site } from "./data.js";
import { COMPILER_SOURCE, branchFor, commitLink, formatTime, h, sourceFor } from "./ui.js";

const API = { d3d12: "DirectX", vk: "Vulkan" };
const COMPILER = { dxc: "DXC", clang: "Clang" };
// DirectX always lists the software renderer as well, which no suite runs on.
const SOFTWARE = "Microsoft Basic Render Driver";

function device({ run, suite }) {
  const api = API[suite.split("-").pop()];
  const devices = (run.environment?.devices ?? []).filter((device) => device.api === api);
  return devices.find((device) => device.description !== SOFTWARE) ?? devices[0];
}

const lines = (text) => text.split("\n").map((line) => line.trim()).filter(Boolean);

// Each row gives, for one side, what to show and what to compare.
const ROWS = [
  ["Run", ({ run }) => {
    const id = run.github_run_id;
    const link = id && site.repository
      ? h("a", { href: `${site.repository}/actions/runs/${id}` }, `workflow run ${id}`) : null;
    return { show: [formatTime(run.ms), link ? h("div", { class: "small" }, link) : null], key: run.id };
  }],
  ["Host", ({ run }) => ({ show: run.host, key: run.host }), true],
  ["Operating system", ({ run }) => ({ show: run.environment?.os, key: run.environment?.os }), true],
  ["GPU", (side) => ({ show: device(side)?.description, key: device(side)?.description }), true],
  ["Driver", (side) => {
    const found = device(side);
    if (!found?.driver_version) return {};
    const name = found.driver !== found.api ? found.driver : null;
    return {
      show: [name ? h("div", { class: "small" }, name) : null,
        ...lines(found.driver_version).map((line) => h("div", null, line))],
      key: found.driver_version,
    };
  }, true],
  ["Compiler", ({ run, suite }) => {
    const source = sourceFor(run, suite), branch = branchFor(run, suite);
    return {
      show: [`${COMPILER[suite.split("-")[0]]} `, commitLink(source), branch ? ` (${branch})` : ""],
      key: source?.sha,
    };
  }],
  ["Compiler binary", ({ run, suite }) => {
    const files = run.environment?.compiler_binaries?.[COMPILER_SOURCE[suite.split("-")[0]]];
    if (!files) return {};
    const entries = Object.entries(files);
    return {
      show: entries.map(([name, file]) => h("div", null,
        h("code", { title: file.sha256 }, file.sha256.slice(0, 12)), ` ${name}`)),
      key: entries.map(([name, file]) => `${name}:${file.sha256}`).join(" "),
    };
  }],
  ["Compiler built with", ({ run, suite }) => {
    const built = run.environment?.cxx_compilers?.[COMPILER_SOURCE[suite.split("-")[0]]];
    const text = built && [built.name, built.version].filter(Boolean).join(" ");
    return { show: text, key: text };
  }],
  ["Test suite", ({ run }) => ({ show: commitLink(run.sources["offload-test-suite"]), key: run.sources["offload-test-suite"]?.sha })],
  ["Shader analyzer", ({ run }) => ({ show: commitLink(run.sources["dxil-tools"]), key: run.sources["dxil-tools"]?.sha })],
  ["Tests run", ({ run }) => {
    const text = [run.tests === "all" ? "every test" : `tests in ${run.tests}`,
      `${run.repeats ?? 1} times each`, run.filter && `matching ${run.filter}`].filter(Boolean).join(", ");
    return { show: text, key: text };
  }],
];

export function machineTable(a, b) {
  let machineDiffers = false;
  const keys = {};
  const body = h("tbody", null, ROWS.map(([label, describe, machine]) => {
    const [before, after] = [describe(a), describe(b)];
    const differs = (before.key ?? null) !== (after.key ?? null);
    keys[label] = { differs, known: before.key != null && after.key != null };
    if (differs && machine) machineDiffers = true;
    const cell = (value) => h("td", null, value.show ?? h("span", { class: "same" }, "–"));
    return h("tr", { class: differs && label !== "Run" ? "differs" : null },
      h("th", { scope: "row" }, label, differs && label !== "Run" ? h("span", { class: "small" }, " · differs") : null),
      cell(before), cell(after));
  }));
  // The same source built into a different binary can still run at a different
  // speed, from how the code is laid out.
  const rebuilt = !keys.Compiler.differs && keys["Compiler binary"].differs && keys["Compiler binary"].known;
  const note = machineDiffers
    ? " The machine or driver differs, which can change timings as much as a compiler change."
    : rebuilt ? " The compiler source is the same, but its binary differs." : null;
  return h("details", { class: "panel machines", open: machineDiffers || rebuilt },
    h("summary", null, h("h3", null, "Machines and builds"),
      note ? h("span", { class: "small" }, note) : null),
    h("div", { class: "scroll" }, h("table", null,
      h("thead", null, h("tr", null, h("th", null, ""), h("th", null, "Baseline"), h("th", null, "Compared"))),
      body)));
}
