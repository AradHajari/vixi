// Brings what the Nightbook page shows from https://github.com/AradHajari/nightbook: numbers, map and films.
//   node scripts/sync-nightbook.mjs <checkout> [<checkout of its branch `films`>]
// What has not been measured or filmed yet is null. `COMPLETE` in src/lib/nightbook-complete.ts makes the build refuse that.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const [checkout, films = checkout] = process.argv.slice(2);
if (!checkout) throw new Error("Which checkout of Nightbook?");

const SITE = NodePath.dirname(import.meta.dirname);
const from = (path) => NodePath.resolve(checkout, path);
const read = (path) => NodeFS.readFileSync(from(path), "utf8");
const readme = read("README.md");
const paper = read("docs/PAPER.md");
const writeJson = (path, value) =>
  NodeFS.writeFileSync(NodePath.join(SITE, path), `${JSON.stringify(value, null, 2)}\n`);
const round = (n, digits = 1) => Number(n.toFixed(digits));

function found(text, pattern, what) {
  const match = pattern.exec(text);
  if (!match) throw new Error(`${what} is not where it was`);
  return match;
}
const numberIn = (text, pattern, what) =>
  Number(found(text, pattern, what)[1].replaceAll(/[,_]/g, ""));

/** The cells of the first row that starts with `name`, after `heading`. */
function row(text, heading, name, skip = 0) {
  const start = text.indexOf(heading);
  if (start < 0) throw new Error(`No "${heading}"`);
  const rows = text
    .slice(start)
    .split("\n")
    .filter((line) => line.startsWith(`| ${name} |`));
  if (!rows[skip]) throw new Error(`No row "${name}" after "${heading}"`);
  return rows[skip]
    .split("|")
    .slice(1, -1)
    .map((cell) => cell.trim());
}

// The program's own rules
const recall = read("src/recall.rs");
const store = read("src/store.rs");
const constant = (text, name) =>
  numberIn(text, new RegExp(`const ${name}: \\w+ = (-?[\\d_.]+)`), name);
const limits = {
  answerTokens: constant(recall, "BUDGET"),
  readByReranker: constant(recall, "READ"),
  passageCharacters: constant(store, "PASSAGE"),
  dimensions: constant(store, "DIMENSIONS"),
  standingTokens: constant(read("src/mcp.rs"), "STANDING"),
  modelsMb: numberIn(readme, /two small models \((\d+) MB\)/, "The size of the models"),
};

// bench/retrieval
const lab = read("bench/retrieval/RESULTS.md");
/** hit@8 / MRR / … / gold in 1,000 tokens. The mean of the sets comes last. */
const means = (heading, name) => row(lab, heading, name).at(-1).split("/").map(Number);
const step = (name, values) => ({ name, inAnswer: round(values.at(-1) * 100) });
const EMBEDDER = "## 1. Embedder";
const RERANKER = "## 2. The reranker";
const share = (cell, digits = 0) => round(Number(cell) * 100, digits);
/** Of 100 questions without an answer here, how many bring something back, and how many without a warning. */
const silence = (pattern, what) => {
  const [, shown, unmarked] = found(lab, pattern, what);
  return { shown: share(shown), unmarked: share(unmarked) };
};
const sessions = row(lab, "## 6. LongMemEval-S", "rerank 24 alone").at(-1).split("/");
const search = {
  questions: numberIn(lab, /([\d,]+) questions on six public sets/, "The number of questions"),
  sets: 6,
  steps: [
    step("words", means(EMBEDDER, "700 words only")),
    step("meaning", means(EMBEDDER, "700 a8m +Q whole+dense")),
    step("reranker", means(RERANKER, "hs-rerank-1 +Q 24 alone")),
  ],
  /** The finished program on the same questions. */
  program: share(
    found(paper, /\| gold in 1,000 tokens \|.*\| ([\d.]+) \|\n/, "The program's result")[1],
    1,
  ),
  foreign: silence(
    /about something else ([\d.]+) now bring something back[^;]*; only ([\d.]+)\s+without the warning/,
    "Questions about something else",
  ),
  near: silence(
    /Near misses[^:]*: ([\d.]+) bring something back[^,]*, before [\d.]+, and ([\d.]+) without/,
    "Near misses",
  ),
  outside: {
    questions: numberIn(lab, /([\d,]+) answerable questions/, "LongMemEval's questions"),
    first5: share(sessions[0], 1),
  },
};

// bench/sharing
const between = read("bench/sharing/RESULTS.md").split("## Between two real computers")[1];
const [, onGit, onTailnet] = row(
  between,
  "| | GitHub",
  "A new note, 14 over GitHub and 12 over Tailscale",
);
const times = (cell) => {
  const [, least, most, middle] = found(
    cell,
    /^([\d.]+) to ([\d.]+) s, median ([\d.]+) s$/,
    "A new note",
  );
  return { least: Number(least), most: Number(most), middle: Number(middle) };
};
const [, arrives, leaves] = found(
  between,
  /took (\d+) s to reach the new computer, and (\d+) s to come from it/,
  "The first notes of a new computer",
);

// The table in the README, word for word
const [, asked, table] = found(
  readme,
  /## Benchmark\n\n(\d+) questions about long coding sessions[\s\S]*?\n(\|[\s\S]*?)\n\n/,
  "The comparison",
);
const cellsOf = (line) =>
  line
    .split("|")
    .slice(1, -1)
    .map((cell) => cell.trim());
const [heads, , ...tools] = table.split("\n").map(cellsOf);

// The study: docs/PAPER.md, section 5
const [, studied, projects] = found(
  paper,
  /preregistered study on ([\d,]+) questions about (\d+) public projects/,
  "The study",
);
const AT_EQUAL_TOKENS = "### 5.1 Accuracy";
const BY_PLACE = "### 5.3 Where";
const percent = (cell) => Number(found(cell, /([\d.]+)%/, "A share of the study")[1]);
const answered = (name) => percent(row(paper, AT_EQUAL_TOKENS, name)[1]);
const [, toolQuestions, toolConversation, toolEverything] = row(paper, BY_PLACE, "tool text only");
const study = {
  questions: Number(studied.replaceAll(",", "")),
  projects: Number(projects),
  onlyConversation: answered("**the conversation**"),
  everything: answered("everything"),
  everythingLessTools: answered("everything, tool text at most half"),
  /** The loss in points that we wanted to rule out, and could not. */
  allowedLoss: numberIn(paper, /lose less than (\d+) points/, "The limit of the study"),
  /** How large the loss can be, at the end of the 95% interval that is worse for us. */
  possibleLoss: Math.max(
    ...["everything", "everything, tool text at most half"].map((name) =>
      Number(found(row(paper, AT_EQUAL_TOKENS, name)[2], /\[−([\d.]+),/, "An interval")[1]),
    ),
  ),
  onlyInTools: {
    questions: Number(toolQuestions),
    onlyConversation: percent(toolConversation),
    everything: percent(toolEverything),
  },
  space: numberIn(paper, /takes (\d+)% of the space/, "The size of the conversation"),
};
found(paper, /\*\*By our rule this is inconclusive\.\*\*/, "The result of the study");
found(paper, /by our own rule the result is \*\*exploratory\*\*/, "What kind of result it is");

const [, restMb, linuxRestMb, workMb, linuxWorkMb, peakGb] = found(
  readme.replaceAll(/\s+/g, " "),
  /needs (\d+ to \d+) MB of memory at rest\*\* on a Mac.*? and (\d+ to \d+) on Linux\..*? about (\d+) MB on a Mac and (\d+) on Linux, and ([\d.]+) GB for a moment while they load/,
  "The memory",
);

const bench = {
  commit: NodeChildProcess.execFileSync("git", ["-C", checkout, "rev-parse", "--short", "HEAD"], {
    encoding: "utf8",
  }).trim(),
  limits,
  search,
  study,
  cost: {
    sessionTokens: numberIn(readme, /cost a session about (\d+) tokens/, "The tokens of a session"),
    question: found(
      readme,
      /typically\s+takes\s+(under half a second on a MacBook Air), and the first one a little over a second/,
      "The time",
    )[1],
    diskMb: numberIn(readme, /10,000 messages take about (\d+) MB/, "The size on the disk"),
    mac: { restMb, workMb: Number(workMb), peakGb: Number(peakGb) },
    linux: { restMb: linuxRestMb, workMb: Number(linuxWorkMb) },
  },
  sharing: {
    github: times(onGit),
    tailscale: times(onTailnet),
    arrives: Number(arrives),
    leaves: Number(leaves),
  },
  compare: { questions: Number(asked), heads: heads.slice(1), tools },
  films: {},
};

// The films
const MEDIA = NodePath.join(SITE, "public/nightbook");
NodeFS.mkdirSync(MEDIA, { recursive: true });
for (const film of [
  "tell-one-ask-another",
  "setup",
  "a-fact-changes",
  "approves-itself",
  "undo",
  "finds",
  "two-computers",
  "the-window",
  "whole-story",
]) {
  const source = (kind) => NodePath.resolve(films, "films/out", `${film}.${kind}`);
  const target = (kind) => NodePath.join(MEDIA, `${film}.${kind}`);
  if (["mp4", "jpg"].every((kind) => NodeFS.existsSync(source(kind))))
    for (const kind of ["mp4", "jpg"]) NodeFS.copyFileSync(source(kind), target(kind));
  // Browsers keep a film they have, so a new one needs another address.
  bench.films[film] = NodeFS.existsSync(target("mp4"))
    ? NodeCrypto.hash("sha256", NodeFS.readFileSync(target("mp4"))).slice(0, 8)
    : null;
}
writeJson("src/data/nightbook-bench.json", bench);

// The map: Nightbook's own code places the marks here, and draws them in the browser.
const require = NodeModule.createRequire(from("web/package.json"));
const { build } = require("rolldown");
const bundle = async (source, platform) => {
  const entry = from("web/.site-entry.ts");
  NodeFS.writeFileSync(entry, source);
  try {
    const { output } = await build({ input: entry, platform, write: false });
    return output[0].code;
  } finally {
    NodeFS.rmSync(entry);
  }
};
const memoryCode = await bundle(
  `export { World } from "./mock/world";
   export { graphOf } from "./src/sky/graph";
   export { place } from "./src/sky/places";`,
  "node",
);
const temporary = from("web/.site-memory.mjs");
NodeFS.writeFileSync(temporary, memoryCode);
let marks;
try {
  const { World, graphOf, place } = await import(NodeURL.pathToFileURL(temporary).href);
  const graph = graphOf(new World("demo").handle("GET", "/map", new URLSearchParams(), {}));
  const places = place(graph, {});
  const all = [...graph.large, ...graph.small];
  const numbers = new Map(all.map((mark, i) => [mark.id, String(i)]));
  // Every visitor loads this, so ids are short and what goes without saying is left out.
  marks = all.map((mark) => ({
    kind: mark.kind,
    at: places[mark.id].map(Math.round),
    name: mark.name,
    ...(mark.kind === "note"
      ? { hint: mark.hint, on: mark.on.map((id) => numbers.get(id)) }
      : // Not "Last used today.", which is true for a day.
        { hint: mark.hint.split(". ")[0].replace(/\.$/, ""), notes: mark.notes }),
    size: round(mark.size),
    bright: round(mark.bright, 2),
    ...(mark.shared && { shared: mark.shared }),
    ...(mark.needs && { needs: true }),
    ...(mark.twin && { twin: numbers.get(mark.twin) }),
  }));
} finally {
  NodeFS.rmSync(temporary);
}
NodeFS.writeFileSync(
  NodePath.join(SITE, "src/data/nightbook-map.json"),
  `${JSON.stringify(marks)}\n`,
);
const sky = (await bundle(`export { Sky } from "./src/sky/sky";`, "browser"))
  // The bundler names each file by its path from here, which is another one in every checkout.
  .replaceAll(/^\/\/ \.\.\/.*\n/gm, "");
NodeFS.writeFileSync(
  NodePath.join(SITE, "src/lib/nightbook-sky.js"),
  `/* oxlint-disable */\n// Made by scripts/sync-nightbook.mjs from web/src/sky in Nightbook (MIT). Change it there.\n${sky}`,
);

const missing = [];
const look = (value, path) => {
  if (value === null) missing.push(path);
  else if (typeof value === "object")
    for (const [key, inner] of Object.entries(value)) look(inner, path ? `${path}.${key}` : key);
};
look(bench, "");
console.log(`Nightbook ${bench.commit}. Still missing: ${missing.join(", ") || "nothing"}`);
