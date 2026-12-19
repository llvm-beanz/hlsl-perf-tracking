// Opens a test's shaders in Compiler Explorer, compiled the way the test does it.
//
// This follows just enough of lit and split-file to read the offload test suite:
// RUN lines with continuations, %if/%else, split-file sections, files shared
// through Inputs/, and includes between sections. Tests aren't executed.

const SITE = "https://godbolt.org";

// What %dxc_target stands for, from test/lit.cfg.py. Compiler Explorer offers the
// latest builds, so its output can differ from the run shown on the page.
const COMPILERS = [
  { feature: "DXC", id: "dxc_trunk", vulkan: [] },
  { feature: "Clang", id: "hlsl_clang_trunk", vulkan: ["-fspv-extension=DXC"] },
];
const VULKAN = ["-spirv", "-fspv-target-env=vulkan1.3"];

// A few tests compile one shader a dozen ways, which would open too many panes.
const MOST_VARIANTS = 4;

function runLines(text) {
  const lines = [];
  let continued = false;
  for (const line of text.split(/\r?\n/)) {
    const match = /\bRUN:(.*)$/.exec(line);
    if (!match) continue;
    const command = match[1].trim();
    const more = command.endsWith("\\");
    const part = more ? command.slice(0, -1).trim() : command;
    if (continued) lines[lines.length - 1] += ` ${part}`;
    else lines.push(part);
    continued = more;
  }
  return lines;
}

// Resolve "%if A && !B %{...%} %else %{...%}", which can be nested.
function expandConditions(text, features) {
  const holds = (condition) => condition.split("||").some((any) => any.split("&&").every((term) => {
    const name = term.trim();
    return name.startsWith("!") ? !features.has(name.slice(1).trim()) : features.has(name);
  }));
  function block(at) { // `at` is just after a "%{". Returns the end of its content.
    for (let depth = 1; at < text.length; at++) {
      if (text.startsWith("%{", at)) depth++;
      else if (text.startsWith("%}", at) && --depth === 0) return at;
    }
    throw new Error("a %if in the test has no end");
  }
  let result = "", at = 0;
  for (;;) {
    const match = /%if\s+([^%]*?)\s*%\{/g;
    match.lastIndex = at;
    const found = match.exec(text);
    if (!found) return result + text.slice(at);
    result += text.slice(at, found.index);
    const end = block(match.lastIndex);
    let chosen = holds(found[1]) ? text.slice(match.lastIndex, end) : "";
    at = end + 2;
    const other = /^\s*%else\s*%\{/.exec(text.slice(at));
    if (other) {
      const start = at + other[0].length, stop = block(start);
      if (!holds(found[1])) chosen = text.slice(start, stop);
      at = stop + 2;
    }
    result += expandConditions(chosen, features);
  }
}

const words = (text) =>
  (text.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? []).map((word) => word.replace(/["']/g, ""));

// Like LLVM's split-file: "#--- name" or "//--- name" starts each section.
export function splitFile(text) {
  const sections = new Map();
  let lines = null;
  for (const line of text.split(/\r?\n/)) {
    const match = /^(?:\/\/|.)--- (.*)$/.exec(line);
    if (match) sections.set(match[1].trim(), (lines = []));
    else lines?.push(line);
  }
  return new Map([...sections].map(([name, content]) => [name, `${content.join("\n").trim()}\n`]));
}

function resolve(path) {
  const parts = [];
  for (const part of path.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

// Returns [{ name, source, compilers: [{ id, options }] }] for one test.
// `read` fetches a file by its path in the suite, and `api` is "d3d12" or "vk".
export async function shadersOf(test, api, read) {
  const folder = test.split("/").slice(0, -1).join("/");
  const text = await read(test);
  const found = new Map();

  for (const compiler of COMPILERS) {
    const vulkan = api === "vk";
    const features = new Set([compiler.feature, vulkan ? "Vulkan" : "DirectX"]);
    // From test/Feature/HLSLLib/long-vector/lit.local.cfg.
    const longVectors = vulkan && compiler.feature === "Clang" ? "-fspv-extension=SPV_EXT_long_vector" : "";
    const files = new Map(); // What split-file has written, such as "%t/source.hlsl".
    const locate = (path) => resolve(path.replace(/^%s$/, test).replace(/^%S\//, folder ? `${folder}/` : ""));
    const open = async (path) => files.get(path) ?? (path.startsWith("%t") ? null : read(locate(path)));

    // Compiler Explorer gets a single file, so put included files in place.
    async function inline(path, parents = []) {
      const source = await open(path);
      if (source == null) throw new Error(`the test doesn't define ${path}`);
      if (parents.includes(path)) return "";
      const lines = await Promise.all(source.split("\n").map(async (line) => {
        const include = /^\s*#\s*include\s+"([^"]+)"/.exec(line);
        if (!include) return line;
        const target = `${path.slice(0, path.lastIndexOf("/"))}/${include[1]}`;
        return `// ${include[1]}\n${(await inline(target, [...parents, path])).trimEnd()}`;
      }));
      return lines.join("\n");
    }

    for (const run of runLines(text)) {
      const line = expandConditions(run, features).replaceAll("%long_vector_flags", longVectors);
      for (const command of line.split(/\s*(?:\|\||&&|\||;)\s*/)) {
        const args = words(command);
        while (args[0] === "not" || args[0]?.startsWith("--crash")) args.shift();
        const tool = args.shift();
        if (tool === "split-file") {
          const content = await open(args[0]);
          for (const [name, section] of splitFile(content)) files.set(`${args[1]}/${name}`, section);
        } else if (tool === "%dxc_target" || tool === "%dxc_target_lib") {
          const options = [];
          let path = null;
          for (let i = 0; i < args.length; i++) {
            // Compiler Explorer chooses the outputs.
            if (/^[-/]F[a-z]$/.test(args[i])) i++;
            else if (/^%[tsS]/.test(args[i])) path = args[i];
            else if (!/^[-/]F[a-z]/.test(args[i])) options.push(args[i]);
          }
          if (!path) continue;
          if (vulkan) options.push(...VULKAN, ...compiler.vulkan);
          if (!found.has(path)) {
            found.set(path, { name: path.split("/").pop(), source: await inline(path), compilers: [] });
          }
          const { compilers } = found.get(path), entry = { id: compiler.id, options: options.join(" ") };
          if (!compilers.some((other) => other.id === entry.id && other.options === entry.options)) compilers.push(entry);
        }
      }
    }
  }
  return [...found.values()];
}

// https://github.com/compiler-explorer/compiler-explorer/blob/main/docs/API.md
export async function explorerURL(test, shaders) {
  const state = {
    sessions: shaders.map(({ name, source, compilers }, i) => {
      const variants = COMPILERS.map(({ id }) => compilers.filter((compiler) => compiler.id === id));
      const total = Math.max(...variants.map((list) => list.length));
      const notes = [`// ${test}${shaders.length > 1 ? `, ${name}` : ""}`];
      if (total > MOST_VARIANTS) notes.push(`// The test compiles this ${total} ways. These are the first ${MOST_VARIANTS}.`);
      return {
        id: i + 1,
        language: "hlsl",
        source: [...notes, source].join("\n"),
        compilers: variants.flatMap((list) => list.slice(0, MOST_VARIANTS)).map((compiler) => ({ ...compiler, libs: [] })),
      };
    }),
  };
  // Compressed, because long tests would otherwise make very long addresses.
  const stream = new Blob([JSON.stringify(state)]).stream().pipeThrough(new CompressionStream("deflate"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `${SITE}/clientstate/${encodeURIComponent(btoa(binary))}`;
}

// Reads the test and opens it in a new tab. Call this directly from a click.
export async function openInExplorer(test, api, rawURL) {
  // Browsers only allow a new tab during the click, so open it before downloading.
  const tab = window.open("", "_blank");
  if (tab) {
    tab.opener = null;
    tab.document.title = "Opening Compiler Explorer…";
    tab.document.body.textContent = `Reading ${test}…`;
  }
  const files = new Map();
  const read = (path) => {
    if (!files.has(path)) {
      files.set(path, fetch(`${rawURL}/${path.split("/").map(encodeURIComponent).join("/")}`).then((response) => {
        if (response.status === 404) throw new Error(`${path} is no longer in the test suite`);
        if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status} for ${path}`);
        return response.text();
      }));
    }
    return files.get(path);
  };
  try {
    const shaders = await shadersOf(test, api, read);
    if (!shaders.length) throw new Error("this test doesn't compile a shader");
    const url = await explorerURL(test, shaders);
    if (tab) tab.location.replace(url);
    else location.href = url; // The browser blocked the new tab.
  } catch (error) {
    tab?.close();
    throw error;
  }
}
