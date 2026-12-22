// Copies the docs of Vixi's separate open-source tools into docs/user, so tavix.dev/docs has them too.
// The tools' own repositories stay the source: change a page there, then run this again.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const OUT = NodePath.resolve(import.meta.dirname, "../../../docs/user");
const OWNER = "https://github.com/AradHajari";
const RAW = "https://raw.githubusercontent.com/AradHajari";

const TOOLS = [
  {
    repo: "vixi-chrome",
    name: "Vixi for Chrome",
    pages: {
      "README.md": ["vixi-chrome", "Guide"],
      "docs/ARCHITECTURE.md": ["vixi-chrome-architecture", "How it works"],
      "SECURITY.md": ["vixi-chrome-security", "Security"],
      "docs/COMPARISON.md": ["vixi-chrome-comparison", "Comparison"],
      "docs/PROTOCOL.md": ["vixi-chrome-protocol", "Protocol"],
    },
  },
  {
    repo: "vixi-computer",
    name: "Vixi Computer Use",
    pages: {
      "README.md": ["vixi-computer", "Guide"],
      "docs/ARCHITECTURE.md": ["vixi-computer-architecture", "How it works"],
      "SECURITY.md": ["vixi-computer-security", "Security"],
      "docs/COMPARISON.md": ["vixi-computer-comparison", "Comparison"],
      "docs/PROTOCOL.md": ["vixi-computer-protocol", "Protocol"],
    },
  },
  {
    repo: "vixi-memory",
    name: "Vixi Memory",
    pages: {
      "README.md": ["vixi-memory", "Guide"],
      "docs/PAPER.md": ["vixi-memory-paper", "How it works"],
      "SECURITY.md": ["vixi-memory-security", "Security"],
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

for (const tool of TOOLS) {
  for (const [file, [slug, label]] of Object.entries(tool.pages)) {
    const response = await fetch(`${RAW}/${tool.repo}/main/${file}`);
    if (!response.ok) throw new Error(`${tool.repo}/${file}: HTTP ${response.status}`);
    const source = await response.text();
    const [, title, body] = /^# (.+)\n([\s\S]*)$/.exec(source) ?? [];
    if (!title) throw new Error(`${tool.repo}/${file} does not start with a heading`);
    const text = body.replace(
      /\]\(([^)\s]+)\)/g,
      (_, target) => `](${rewrite(target, file, tool)})`,
    );
    // "Security" alone does not say whose, in a search result or a browser tab.
    const heading =
      title.includes("Vixi") || file.endsWith("PAPER.md")
        ? title
        : `${tool.name} ${title.toLowerCase()}`;
    NodeFS.writeFileSync(
      NodePath.join(OUT, `${slug}.md`),
      `---\nsidebar:\n  label: ${label}\n---\n\n# ${heading}\n\n> From the [${tool.repo} repository](${OWNER}/${tool.repo}/blob/main/${file}).\n${text}`,
    );
    console.log(`${tool.repo}/${file} -> docs/user/${slug}.md`);
  }
}
