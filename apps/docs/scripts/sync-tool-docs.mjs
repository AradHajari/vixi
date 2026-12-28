// Copies the docs of Vixi's separate open-source tools into docs/user, so tavix.dev/docs has them too.
// The tools' own repositories stay the source: change a page there, then run this again.
// Give the names of repositories to copy only those, e.g. `vixi-chrome`, or `nightbook=/its/checkout` to copy from there.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { COMPLETE } from "../../marketing/src/lib/nightbook-complete.ts";
import { posterFile } from "../../marketing/src/lib/posters.ts";

import { toolGuide } from "./tool-guide.mjs";

const OUT = NodePath.resolve(import.meta.dirname, "../../../docs/user");
const MEDIA = NodePath.resolve(import.meta.dirname, "../../marketing/public");
const OWNER = "https://github.com/AradHajari";
const RAW = "https://raw.githubusercontent.com/AradHajari";

const TOOLS = [
  {
    repo: "nightbook",
    name: "Nightbook",
    page: "https://tavix.dev/memory",
    install: "#quick-start",
    videos: {
      "films/out/tell-one-ask-another.gif": ["tell-one-ask-another", 1440, 900],
      "films/out/two-computers.gif": ["two-computers", 1440, 900],
      "films/out/whole-story.jpg": ["whole-story", 1440, 900],
      "films/out/a-fact-changes.gif": ["a-fact-changes", 1440, 900],
      "films/out/approves-itself.gif": ["approves-itself", 1440, 900],
      "films/out/the-window.gif": ["the-window", 1440, 900],
    },
    pages: {
      "README.md": ["nightbook", "Guide"],
      "docs/DESIGN.md": ["nightbook-design", "How it works"],
      "docs/SHARING.md": ["nightbook-sharing", "Sharing"],
      "SECURITY.md": ["nightbook-security", "Security"],
      "bench/compare/README.md": ["nightbook-comparison", "Benchmarks"],
      "docs/PAPER.md": ["nightbook-paper", "Paper"],
    },
  },
  {
    repo: "vixi-chrome",
    name: "Vixi for Chrome",
    page: "https://tavix.dev/chrome",
    install: "#quick-start",
    videos: {
      "https://github.com/user-attachments/assets/a8e94b28-70b2-4972-b219-7a86649c6a1f": [
        "sheets",
        1440,
        900,
        "Gemini Helium builds a Google Sheet from five Wikipedia pages",
      ],
      "docs/media/live-demo.gif": ["live", 1920, 1080],
      "docs/media/sheets-demo.gif": ["sheets", 1440, 900],
      "docs/media/paint-demo.gif": ["starry-night", 1440, 900],
      "docs/media/cpu-demo.gif": ["cpu6502", 1440, 900],
    },
    pages: {
      "README.md": ["vixi-chrome", "Guide"],
      "docs/ARCHITECTURE.md": ["vixi-chrome-architecture", "How it works"],
      "docs/PREVIEW.md": ["vixi-chrome-live-preview", "Live preview"],
      "SECURITY.md": ["vixi-chrome-security", "Security"],
      "docs/COMPARISON.md": ["vixi-chrome-comparison", "Benchmarks"],
      "docs/PROTOCOL.md": ["vixi-chrome-protocol", "Protocol"],
    },
  },
  {
    repo: "vixi-computer",
    name: "Vixi Computer Use",
    page: "https://tavix.dev/computer",
    install: "#quick-start",
    videos: {
      "https://github.com/user-attachments/assets/7d2ff36f-e967-49ca-ae2c-0f8dd500d739": [
        "sheet",
        1440,
        900,
        "Gemini Helium turns a report and a whiteboard into one spreadsheet",
      ],
      "docs/media/sheet-demo.gif": ["sheet", 1440, 900],
      "docs/media/painting-demo.gif": ["painting", 1440, 900],
      "docs/media/housing-demo.gif": ["housing", 1440, 900],
    },
    pages: {
      "README.md": ["vixi-computer", "Guide"],
      "docs/ARCHITECTURE.md": ["vixi-computer-architecture", "How it works"],
      "SECURITY.md": ["vixi-computer-security", "Security"],
      "docs/COMPARISON.md": ["vixi-computer-comparison", "Benchmarks"],
      "docs/PROTOCOL.md": ["vixi-computer-protocol", "Protocol"],
    },
  },
];

/** A link in `file` as it must read in docs/user: another copied page, or the file on GitHub. */
function rewrite(target, file, { repo, pages }) {
  if (/^([a-z]+:|#|\/)/i.test(target)) return target;
  const [path, hash] = target.split("#");
  const inRepo = NodePath.posix.join(NodePath.posix.dirname(file), path).replace(/\/$/, "");
  const anchor = hash ? `#${hash}` : "";
  if (pages[inRepo]) return `./${pages[inRepo][0]}.md${anchor}`;
  if (/\.(gif|png|jpe?g|webp|svg)$/.test(inRepo)) return `${RAW}/${repo}/main/${inRepo}`;
  return `${OWNER}/${repo}/blob/main/${inRepo}${anchor}`;
}

/** GitHub shows the demos as GIFs or as films of its own. The site has the videos, so the docs play those. */
function withVideos(text, { repo, page, videos }) {
  return text
    .replace(/^https:\/\/github\.com\/user-attachments\/\S+$/gm, (film) => {
      if (!videos[film]) throw new Error(`${repo}: which film is ${film}?`);
      return `![${videos[film][3]}](${film})`;
    })
    .replace(/\[?!\[([^\]]*)\]\(([^)\s]+)\)(?:\]\([^)\s]+\))?/g, (image, alt, target) => {
      if (!videos[target]) return image;
      const [file, width, height] = videos[target];
      const media = `https://tavix.dev/${repo}/${file}`;
      const poster = `https://tavix.dev/${repo}/${posterFile(file, 1440, "webp")}`;
      // Browsers keep a film they have; a replaced one needs another address.
      const film = NodeFS.readFileSync(NodePath.join(MEDIA, repo, `${file}.mp4`));
      const version = NodeCrypto.hash("sha256", film).slice(0, 8);
      const label = alt.replaceAll('"', "&quot;");
      return `<video data-demo controls muted playsinline preload="none" width="${width}" height="${height}" poster="${poster}?v=${version}" src="${media}.mp4?v=${version}" aria-label="${label}"><a href="${page}">${alt}</a></video>`;
    })
    .replace(/\((?:preview\s+)?(above|below),\s+at \d+×\)/g, "($1)")
    .replace(/preview\s+(above|below) at \d+×/g, "video $1")
    .replace(
      /at \d+× speed \((\d+ seconds) in real time\)\. \[Watch it at normal speed\]\([^)]*\)/g,
      "$1 long",
    )
    .replace(/_\*\*\d+× speed\*\*, ([^[]+) \[Full video[^\]]*\]\([^)]*\)\._/g, "_Real time. $1_")
    .replace(/_\*\*\d+× speed\.\*\* \[Full video[^\]]*\]\([^)]*\)\._/g, "_Real time._");
}

const asked = new Map(process.argv.slice(2).map((arg) => arg.split("=")));
for (const tool of TOOLS.filter(({ repo }) => asked.size === 0 || asked.has(repo))) {
  const checkout = asked.get(tool.repo);
  // By commit, because GitHub serves files of a branch from a cache that can be minutes old.
  const [commit] = checkout
    ? []
    : NodeChildProcess.execFileSync(
        "git",
        ["ls-remote", "--exit-code", `${OWNER}/${tool.repo}`, "refs/heads/main"],
        { encoding: "utf8" },
      ).split("\t");
  const read = async (file) => {
    if (checkout) return NodeFS.readFileSync(NodePath.join(checkout, file), "utf8");
    const response = await fetch(`${RAW}/${tool.repo}/${commit}/${file}`);
    if (!response.ok) throw new Error(`${tool.repo}/${file}: HTTP ${response.status}`);
    return response.text();
  };
  for (const [file, [slug, label]] of Object.entries(tool.pages)) {
    const source = await read(file);
    const gaps = source.split("PENDING").length - 1;
    if (gaps && COMPLETE && tool.repo === "nightbook")
      throw new Error(`${tool.repo}/${file} still has ${gaps} × PENDING, and COMPLETE is on`);
    const [, title, body] = /^# (.+)\n([\s\S]*)$/.exec(source) ?? [];
    if (!title) throw new Error(`${tool.repo}/${file} does not start with a heading`);
    const text = withVideos(body, tool).replace(
      /\]\(([^)\s]+)\)/g,
      (_, target) => `](${rewrite(target, file, tool)})`,
    );
    // "Security" alone does not say whose, in a search result or a browser tab.
    const bare = title.replace(/^The /, "");
    const isWhole =
      /Vixi|Nightbook/.test(title) || file.endsWith("PAPER.md") || bare.split(" ").length > 2;
    const heading = isWhole ? title : `${tool.name} ${bare.toLowerCase()}`;
    const repository = `${OWNER}/${tool.repo}`;
    const isGuide = file === "README.md";
    const front = `---\nsidebar:\n  label: ${label}\n${isGuide ? "mode: wide\n" : ""}---\n\n# ${heading}\n\n`;
    NodeFS.writeFileSync(
      NodePath.join(OUT, `${slug}.md`),
      isGuide
        ? front + toolGuide(text, { ...tool, repository })
        : `${front}> From the [${tool.repo} repository](${repository}/blob/main/${file}).\n${text}`,
    );
    console.log(
      `${tool.repo}/${file} -> docs/user/${slug}.md${gaps ? `, with ${gaps} × PENDING` : ""}`,
    );
  }
}
