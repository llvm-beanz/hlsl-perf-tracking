// Fills in the placeholders that the shortcodes in layouts/_shortcodes create.
// To add one, write a function that takes the element and list it here.
import { compare } from "./compare.js";
import { compilerComparison, compilerCounters, compilerTrend } from "./compilers.js";
import { NotPublished } from "./data.js";
import { latestRun, summaryTable, trend } from "./overview.js";
import { testHistory } from "./test-history.js";
import { h } from "./ui.js";

const WIDGETS = {
  compare,
  "compiler-comparison": compilerComparison,
  "compiler-counters": compilerCounters,
  "compiler-trend": compilerTrend,
  "latest-run": latestRun,
  "summary-table": summaryTable,
  "test-history": testHistory,
  trend,
};

for (const element of document.querySelectorAll("[data-widget]")) {
  element.replaceChildren(h("p", { class: "note" }, "Loading…"));
  WIDGETS[element.dataset.widget](element).catch((error) => {
    console.error(error);
    element.replaceChildren(error instanceof NotPublished
      ? h("p", { class: "note" }, "The data for this hasn't been published yet. Check back in a few minutes.")
      : h("p", { class: "error", role: "alert" }, `Couldn't show this: ${error.message}.`));
  });
}
