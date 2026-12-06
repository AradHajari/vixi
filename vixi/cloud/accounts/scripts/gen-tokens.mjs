// Generate src/app/tokens.css from vixi/brand/tokens.json, the one source of Vixi colours, type and
// radii (CONTRACT.md, Brand). Run after the brand tokens change: `node scripts/gen-tokens.mjs`.
// tests/unit/tokens.test.ts fails when the committed file is out of date.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const TOKENS_PATH = path.resolve(root, "../../brand/tokens.json");
export const CSS_PATH = path.join(root, "src/app/tokens.css");

export function renderTokensCss(tokens) {
  const { color, type, radius } = tokens;
  const palette = (mode) =>
    Object.entries(color[mode])
      .map(([k, v]) => `  --vx-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}: ${v};`)
      .join("\n");
  const semantic = Object.entries(color.semantic)
    .map(([k, v]) => `  --vx-${k}: ${v};`)
    .join("\n");
  const prism = color.prism.map((v, i) => `  --vx-prism-${i + 1}: ${v};`).join("\n");
  return `/* Generated from vixi/brand/tokens.json by scripts/gen-tokens.mjs. Do not edit by hand. */
:root {
${palette("light")}
${semantic}
${prism}
  --vx-logo-ink: ${color.logoInk};
  --vx-logo-star: ${color.logoStar};
  --vx-display-tracking: ${type.display.tracking};
  --vx-display-weight: ${type.display.weight};
  --vx-font-mono: ${type.mono};
  --vx-radius-card: ${radius.card}px;
  --vx-radius-control: ${radius.control}px;
  color-scheme: light;
}

:root[data-theme="dark"] {
${palette("dark")}
  color-scheme: dark;
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
${palette("dark").replace(/^/gm, "  ")}
    color-scheme: dark;
  }
}
`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const tokens = JSON.parse(readFileSync(TOKENS_PATH, "utf8"));
  writeFileSync(CSS_PATH, renderTokensCss(tokens));
  console.log(`wrote ${path.relative(root, CSS_PATH)}`);
}
