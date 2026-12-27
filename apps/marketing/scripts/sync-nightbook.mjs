// Brings what the Nightbook page shows from https://github.com/AradHajari/nightbook: numbers, map and films.
//   node scripts/sync-nightbook.mjs <checkout> [<checkout of its branch `films`>]
// What has not been measured or filmed yet is null. `COMPLETE` in src/lib/nightbook.ts makes the build refuse that.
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
const readIf = (path) => (NodeFS.existsSync(from(path)) ? read(path) : null);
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
  mostTokens: constant(recall, "MOST"),
  readByReranker: constant(recall, "READ"),
  passageCharacters: constant(store, "PASSAGE"),
  questionCharacters: constant(store, "ASKED"),
  dimensions: constant(store, "DIMENSIONS"),
  standingTokens: constant(read("src/mcp.rs"), "STANDING"),
  modelsMb: numberIn(read("README.md"), /two small models \((\d+) MB\)/, "The size of the models"),
};

// bench/retrieval
const lab = read("bench/retrieval/RESULTS.md");
const speed = read("bench/retrieval/results/speed.log");
/** hit@8 / MRR / … / gold in 1,000 tokens. The mean of the sets comes last. */
const means = (heading, name) => row(lab, heading, name).at(-1).split("/").map(Number);
const step = (name, values) => ({
  name,
  first8: round(values[0] * 100),
  rank: values[1],
  inAnswer: round(values.at(-1) * 100),
});
const EMBEDDER = "## 1. Embedder";
const RERANKER = "## 2. The reranker";
const share = (cell, digits = 0) => round(Number(cell) * 100, digits);
const gate = (heading) => {
  const [refused, near, foreign] = row(
    lab,
    heading,
    heading.includes("-2") ? "refuse below -2" : "call it weak below 1",
    1,
  )
    .at(-1)
    .split("/");
  return { found: share(refused), near: share(near), foreign: share(foreign) };
};
const sessions = row(lab, "## 6. LongMemEval-S", "rerank 24 alone").at(-1).split("/");
const search = {
  questions: numberIn(lab, /([\d,]+) questions on six public sets/, "The number of questions"),
  sets: 6,
  steps: [
    step("words", means(EMBEDDER, "700 words only")),
    step("meaning alone", means(EMBEDDER, "700 a8m plain whole+dense")),
    step("meaning", means(EMBEDDER, "700 a8m +Q whole+dense")),
    step("reranker alone", means(RERANKER, "hs-rerank-1 24 alone")),
    step("reranker", means(RERANKER, "hs-rerank-1 +Q 24 alone")),
  ],
  /** At 30,000 passages: of 100 questions, how many get passages, and how many get them without a warning. */
  gate: { passes: gate("Below -2: found"), sure: gate("Below 1, the same three") },
  rerankMs: numberIn(speed, /: (\d+) ms to rerank 24 passages/, "The time to rerank"),
  outside: {
    questions: numberIn(lab, /([\d,]+) answerable questions/, "LongMemEval's questions"),
    first5: share(sessions[0], 1),
    first10: share(sessions[2], 1),
  },
};

// bench/sharing
const sharingText = read("bench/sharing/RESULTS.md");
const secondsOf = (name, place = 1) =>
  Number(found(row(sharingText, "| | GitHub", name)[place], /^([\d.]+) s/, name)[1]);
const sharing = {
  messages: numberIn(sharingText, /share ([\d,]+) made-up messages/, "The messages shared"),
  textMb: numberIn(sharingText, /messages \(([\d.]+) MB of text\)/, "The text shared"),
  sealedMb: Number(
    found(
      row(sharingText, "| | GitHub", "In the place after the first round")[1],
      /^([\d.]+) MB/,
      "The sealed size",
    )[1],
  ),
  files: numberIn(
    row(sharingText, "| | GitHub", "In the place after the first round")[1],
    /, (\d+) files/,
    "The sealed files",
  ),
  github: {
    send: secondsOf("A round that sends one new note"),
    receive: secondsOf("A round that gets it and says so"),
    join: secondsOf("Then, until the new computer has everything"),
    erase: secondsOf("Erasing one message, which writes all again"),
    recover: secondsOf("Recovery with the 24 words"),
  },
};

// bench/compare
const SETS = ["funes-memory", "sharegpt-en", "swe-chat-pt"];
const TOOLS = {
  nightbook: "Nightbook",
  funes: "Funes",
  mempalace: "MemPalace",
  agentmemory: "agentmemory",
  "ai-memory": "ai-memory",
  longhand: "Longhand",
  "rg-best": "ripgrep, no memory",
};
const result = (tool, set, what) => {
  const text = readIf(`bench/compare/results/${tool}.${set}.${what}.json`);
  return text && JSON.parse(text);
};
const middle = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const part = (list, test) => Math.round((100 * list.filter(test).length) / list.length);
const compared = Object.entries(TOOLS).map(([tool, name]) => {
  const asked = SETS.map((set) => result(tool, set, "ask"));
  const absent = SETS.map((set) => result(tool, set, "absent"));
  const all = asked.flatMap((set) => set?.questions ?? []);
  const strangers = absent.flatMap((set) => set?.questions ?? []);
  const whole = (sets) => sets.every(Boolean);
  const standing = asked.find(Boolean)?.standing;
  return {
    name,
    /** Of 100 questions, how many bring the evidence back: in one call, and after opening hits up to 4,000 tokens. */
    found: asked.map((set) => {
      if (!set) return null;
      const usable = set.questions.filter((question) => question.usable);
      return {
        once: part(usable, (question) => question.found),
        opened: part(usable, (question) => question.open_within["4000"]),
      };
    }),
    answerTokens: whole(asked) ? middle(all.map((question) => question.tokens)) : null,
    sessionTokens: standing ? standing.definitions + standing.instructions : null,
    /** Of 100 questions about something else, how many it answers with nothing. */
    silent: whole(absent) ? part(strangers, (question) => question.empty) : null,
  };
});
const isCompared = compared.every((tool) => tool.found.every(Boolean) && tool.silent !== null);
const timed = SETS.map((set) => result("nightbook", set, "time")).find(Boolean);
const run = timed && middle(timed.repeats.map((repeat) => repeat.ms_median));

const bench = {
  commit: NodeChildProcess.execFileSync("git", ["-C", checkout, "rev-parse", "--short", "HEAD"], {
    encoding: "utf8",
  }).trim(),
  limits,
  search,
  sharing,
  // Not in Nightbook's bench/ yet: how much of a log is conversation, and what a session takes on the disk.
  study: { conversationShare: null, onlyConversation: null, everything: null },
  cost: {
    sessionTokens:
      compared[0].sessionTokens ??
      numberIn(read("README.md"), /cost a session about (\d+) tokens/, "The tokens of a session"),
    answerTokens: compared[0].answerTokens,
    questionMs: run ? Math.round(run) : null,
    sessionKb: null,
  },
  compare: isCompared ? { sets: SETS, tools: compared } : null,
  films: {},
};

// The films
const MEDIA = NodePath.join(SITE, "public/nightbook");
NodeFS.mkdirSync(MEDIA, { recursive: true });
for (const film of ["tell-one-ask-another", "setup", "a-fact-changes"]) {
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
   export { scene } from "./src/sky/scene";`,
  "node",
);
const temporary = from("web/.site-memory.mjs");
NodeFS.writeFileSync(temporary, memoryCode);
let marks;
try {
  const { World, scene } = await import(NodeURL.pathToFileURL(temporary).href);
  const memory = new World("demo").handle("GET", "/map", new URLSearchParams(), {});
  const drawn = scene(memory, { open: null, sessions: [], also: new Set() });
  const numbers = new Map(drawn.marks.map((mark, i) => [mark.id, i]));
  const title = new Map(
    drawn.marks.filter((mark) => mark.kind === "project").map((mark) => [mark.id, mark.name]),
  );
  const projects = new Map(memory.projects.map((project) => [project.name, project]));
  const { x, y, w, h } = drawn.bounds;
  marks = {
    bounds: { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) },
    // Every visitor loads this, so ids are short and what goes without saying is left out.
    marks: drawn.marks.map((mark) => {
      const project = mark.kind === "project" ? projects.get(mark.id) : null;
      const thread = numbers.get(mark.thread);
      const twin = numbers.get(mark.twin);
      return {
        kind: mark.kind,
        x: mark.x,
        y: mark.y,
        size: round(mark.size),
        name: mark.name,
        hint: project ? `${project.sessions} sessions, ${project.notes} notes` : mark.hint,
        ...(mark.needs && { needs: true }),
        ...(project && mark.bright < 1 && { bright: round(mark.bright, 2) }),
        ...(thread !== undefined && { thread: String(thread) }),
        ...(twin !== undefined && { twin: String(twin) }),
        ...(!project && title.has(mark.project) && { project: title.get(mark.project) }),
      };
    }),
  };
} finally {
  NodeFS.rmSync(temporary);
}
NodeFS.writeFileSync(
  NodePath.join(SITE, "src/data/nightbook-map.json"),
  `${JSON.stringify(marks)}\n`,
);
const sky = await bundle(`export { Sky } from "./src/sky/sky";`, "browser");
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
