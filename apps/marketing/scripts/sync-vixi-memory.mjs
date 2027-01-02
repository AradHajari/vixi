// Brings what the page of Vixi Memory shows from https://github.com/AradHajari/vixi-memory: numbers, film, pictures and window.
//   (cd <checkout>/web && npm ci && npm run build) && node scripts/sync-vixi-memory.mjs <checkout>
// It stops when something is not where it was, so that no old number stays on the page.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

const [checkout] = process.argv.slice(2);
if (!checkout) throw new Error("Which checkout of Vixi Memory?");

const SITE = NodePath.dirname(import.meta.dirname);
const MEDIA = NodePath.join(SITE, "public/vixi-memory");
const from = (path) => NodePath.resolve(checkout, path);
const readme = NodeFS.readFileSync(from("README.md"), "utf8");
const prose = readme.replaceAll(/\s+/g, " ");

function found(text, pattern, what) {
  const match = pattern.exec(text);
  if (!match) throw new Error(`${what} is not where it was`);
  return match.slice(1);
}
const numbers = (pattern, what) =>
  found(prose, pattern, what).map((n) => Number(n.replaceAll(",", "")));

const [answerTokens] = numbers(
  /takes about (\d+) tokens and a third of a second/,
  "What an answer costs",
);
const mattering = numbers(
  /the searches that Claude wrote found (\d+) of (\d+) memories that mattered/,
  "How much of what matters is found",
);
const [atOnce] = numbers(
  /it gets (\d+) memories or more, and most of them may not matter for it/,
  "How many memories an app gets",
);
const [mustKnow] = numbers(
  /comes with every answer, up to (\d+) memories/,
  "How many memories come with every answer",
);
const [startTokens, startWithTools] = numbers(
  /in at most (\d+) tokens\. With the descriptions of the tools that is about ([\d,]+)\./,
  "What the start of a chat costs",
);
const [modelsMb] = numbers(/two small models \((\d+) MB\)/, "The size of the models");
found(
  prose,
  /on the other computer within about a minute over GitHub, and within about 20 seconds over Tailscale/,
  "How long sharing takes",
);

// The table in the README, word for word
const [asked, table] = found(
  readme,
  /## Benchmark\n\n[^|]*?(\d+) questions about long coding sessions[^|]*\n(\|[\s\S]*?)\n\n/,
  "The comparison",
);
const [heads, , ...tools] = table.split("\n").map((line) =>
  line
    .split("|")
    .slice(1, -1)
    .map((cell) => cell.trim()),
);

/** What the README says is in a picture. */
const inPicture = (path) =>
  found(
    readme,
    new RegExp(`!\\[([^\\]]+)\\]\\(${RegExp.escape(path)}\\)`),
    `What is in ${path}`,
  )[0];
const shows = {
  film: inPicture("films/out/one-map.gif"),
  card: inPicture("docs/pictures/card.png"),
};

// This page of Vixi's docs is written here, and not copied.
const guide = NodeFS.readFileSync(NodePath.join(SITE, "../../docs/user/memory.md"), "utf8");
const inGuide = `at most ${startTokens} tokens. With the descriptions of the tools that is about ${startWithTools.toLocaleString("en")}.`;
if (!guide.includes(inGuide)) throw new Error(`docs/user/memory.md should say "${inGuide}"`);

NodeFS.rmSync(MEDIA, { recursive: true, force: true });
NodeFS.mkdirSync(MEDIA, { recursive: true });
/** Browsers keep a file they have, so a new one needs another address. */
const version = (file) => NodeCrypto.hash("sha256", file).slice(0, 8);
const versions = {};
/** Width and height of each card, which stand at the start of a PNG. */
const sizes = {};
for (const [name, source] of Object.entries({
  "one-map.mp4": "films/out/one-map.mp4",
  "one-map.jpg": "films/out/one-map.jpg",
  "card.png": "docs/pictures/card.png",
  // The same card in a chat on a phone.
  "card-phone.png": "docs/pictures/card-phone.png",
  // The window as one file, as Vixi and T3 Code show it in a frame.
  "window.html": "web/dist/embedded.html",
})) {
  const file = NodeFS.readFileSync(from(source));
  NodeFS.writeFileSync(NodePath.join(MEDIA, name), file);
  versions[name] = version(file);
  if (name.endsWith(".png"))
    sizes[name] = { width: file.readUInt32BE(16), height: file.readUInt32BE(20) };
}

// The made-up program behind it runs in the browser here, and not in a server.
const require = NodeModule.createRequire(from("web/package.json"));
const { build } = require("rolldown");
const CRYPTO = `
  const hex = () => Math.floor(Math.random() * 2 ** 32).toString(16).padStart(8, "0");
  export const randomBytes = (length) => ({
    toString: () => (hex() + hex() + hex() + hex()).slice(0, 2 * length),
    readUInt16BE: () => Math.floor(Math.random() * 2 ** 16),
  });
  export const createHash = () => {
    let text = "";
    const hash = {
      update: (more) => ((text += more), hash),
      // Only has to be another one for each text.
      digest: () =>
        [1, 2, 3, 4]
          .map((seed) => {
            let state = 2166136261 ^ seed;
            for (let i = 0; i < text.length; i++) state = Math.imul(state ^ text.charCodeAt(i), 16777619);
            return (state >>> 0).toString(16).padStart(8, "0");
          })
          .join(""),
    };
    return hash;
  };`;
const { output } = await build({
  input: "made-up-program",
  platform: "browser",
  write: false,
  transform: { define: { "process.env.VIXI_MEMORY_CLOCK": "undefined" } },
  plugins: [
    {
      name: "without-node",
      resolveId: (id) => (id === "made-up-program" || id === "node:crypto" ? `\0${id}` : undefined),
      load: (id) =>
        ({
          "\0made-up-program": `export { World } from ${JSON.stringify(from("web/mock/world.ts"))};`,
          "\0node:crypto": CRYPTO,
        })[id],
      // A timer of the browser is a number.
      transform: (code, id) =>
        id.endsWith("world.ts") ? code.replaceAll(".unref()", "") : undefined,
    },
  ],
});
const world = output[0].code
  // The bundler names each file by its path from here, which is another one in every checkout.
  .replaceAll(/^\/\/ (\.\.\/|\\0).*\n/gm, "");
NodeFS.writeFileSync(
  NodePath.join(SITE, "src/lib/vixi-memory-world.js"),
  `/* oxlint-disable */\n// Made by scripts/sync-vixi-memory.mjs from web/mock in Vixi Memory (MIT). Change it there.\n${world}`,
);

const commit = NodeChildProcess.execFileSync(
  "git",
  ["-C", checkout, "rev-parse", "--short", "HEAD"],
  { encoding: "utf8" },
).trim();
NodeFS.writeFileSync(
  NodePath.join(SITE, "src/data/vixi-memory.json"),
  `${JSON.stringify(
    {
      commit,
      cost: { answerTokens, startTokens, startWithTools, modelsMb },
      finds: { mattering, atOnce, mustKnow },
      compare: { questions: Number(asked), heads: heads.slice(1), tools },
      versions,
      sizes,
      shows,
    },
    null,
    2,
  )}\n`,
);
NodeChildProcess.execFileSync(
  NodePath.join(SITE, "../../node_modules/.bin/vp"),
  ["fmt", "src/lib/vixi-memory-world.js", "src/data/vixi-memory.json"],
  { cwd: SITE, stdio: ["ignore", "ignore", "inherit"] },
);
console.log(`The page shows Vixi Memory ${commit}`);
