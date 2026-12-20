// Loads the files written by utils/publish_profiles.py, which describes them.
const SCHEMA = 1;
export const site = document.documentElement.dataset;
const cache = new Map();

// The website can be a little ahead of the data after an update.
export class NotPublished extends Error {
  constructor(path) {
    super(`${path} hasn't been published yet`);
  }
}

function load(path, options) {
  if (!cache.has(path)) {
    const url = `${site.source}/${path.split("/").map(encodeURIComponent).join("/")}`;
    const request = fetch(url, options).then((response) => {
      if (response.status === 404) throw new NotPublished(path);
      if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
      return response.json();
    });
    request.catch(() => cache.delete(path));
    cache.set(path, request);
  }
  return cache.get(path);
}

let index;
export function loadIndex() {
  index ??= load("index.json", { cache: "no-cache" }).then((data) => {
    if (data.schema !== SCHEMA) {
      throw new Error(`the data uses format ${data.schema}, but this site reads ${SCHEMA}`);
    }
    if (!data.runs.length) throw new Error("no runs have been published yet");
    // Series follow publishing order, so remember it before sorting by date.
    data.runs.forEach((run, position) => Object.assign(run, { position, ms: Date.parse(run.time) }));
    data.runs.sort((a, b) => a.ms - b.ms);
    // Runs of other branches. Only the comparison page should use these.
    data.experiments ??= [];
    for (const run of data.experiments) run.ms = Date.parse(run.time);
    data.experiments.sort((a, b) => a.ms - b.ms);
    data.byId = new Map([...data.runs, ...data.experiments].map((run) => [run.id, run]));
    return data;
  });
  return index;
}
export const loadOverview = () => load("overview.json");
export const loadCompilers = () => load("compilers.json");
export const loadTests = () => load("tests.json");
export const loadTest = (name) => load(`tests/${name}.json`);
export const loadRun = (run, suite) => load(`runs/${run}/${suite}.json`);
