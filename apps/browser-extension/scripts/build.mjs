// Builds the unpacked extension into dist/ (load it from chrome://extensions → "Load unpacked").
//   node scripts/build.mjs            production build
//   node scripts/build.mjs --watch    rebuild on change
//   node scripts/build.mjs --store    Chrome Web Store package (`pnpm zip`): Options offers the production server only
//   --outdir=<dir>                    build somewhere other than dist/ (tests)
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { ICON_SIZES, drawIcon } from "./icons.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outArg = process.argv.find((a) => a.startsWith("--outdir="));
const dist = outArg ? resolve(outArg.slice("--outdir=".length)) : join(root, "dist");
const watch = process.argv.includes("--watch");
const store = process.argv.includes("--store");
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));

async function statics() {
  await mkdir(join(dist, "page"), { recursive: true });
  await mkdir(join(dist, "icons"), { recursive: true });
  const manifest = JSON.parse(await readFile(join(root, "src/manifest.json"), "utf8"));
  manifest.version = pkg.version;
  await writeFile(join(dist, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  // The page agent ships verbatim from the single canonical source (src/page/agent.js).
  // When python/hermes_node is present in the monorepo, verify parity so the two copies never drift.
  const agentSrc = join(root, "src/page/agent.js");
  await copyFile(agentSrc, join(dist, "page/agent.js"));
  const nodeCopy = resolve(root, "../../python/hermes_node/src/hermes_node/tools/page_agent.js");
  try {
    const [a, b] = await Promise.all([readFile(agentSrc, "utf8"), readFile(nodeCopy, "utf8")]);
    if (a !== b) {
      if (process.argv.includes("--sync-node")) {
        await copyFile(agentSrc, nodeCopy);
      } else {
        throw new Error("page/agent.js drifted from python/hermes_node/src/hermes_node/tools/page_agent.js; run build.mjs --sync-node");
      }
    }
  } catch (e) {
    if (e && e.code !== "ENOENT") throw e;
  }
  await copyFile(join(root, "src/popup/popup.html"), join(dist, "popup.html"));
  await copyFile(join(root, "src/options/options.html"), join(dist, "options.html"));
  await copyFile(join(root, "src/shared/ui.css"), join(dist, "ui.css"));
  // Vixi poses for the popup and options page (from apps/app-assets/public/brand/mascot/192).
  await mkdir(join(dist, "assets"), { recursive: true });
  for (const f of await readdir(join(root, "src/assets"))) if (f.endsWith(".webp")) await copyFile(join(root, "src/assets", f), join(dist, "assets", f));
  for (const s of ICON_SIZES) await writeFile(join(dist, `icons/icon-${s}.png`), drawIcon(s));
}

const options = {
  absWorkingDir: root,
  entryPoints: {
    background: "src/background/index.ts",
    popup: "src/popup/popup.ts",
    options: "src/options/options.ts",
  },
  outdir: dist,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["chrome116"],
  minify: false,
  sourcemap: watch ? "inline" : false,
  legalComments: "none",
  logLevel: "info",
  define: { "process.env.NODE_ENV": '"production"', __VIXI_STORE_BUILD__: JSON.stringify(store) },
};

// The in-page indicator is a classic script (injected with chrome.scripting, no module loader in the page).
const overlay = { ...options, entryPoints: { "page/overlay": "src/page/overlay.ts" }, format: "iife" };

await rm(dist, { recursive: true, force: true });
await statics();
if (watch) {
  const ctx = await esbuild.context({ ...options, plugins: [{ name: "statics", setup: (b) => b.onEnd(() => statics()) }] });
  await ctx.watch();
  await (await esbuild.context(overlay)).watch();
} else {
  await esbuild.build(options);
  await esbuild.build(overlay);
  console.log(`built ${pkg.name}@${pkg.version}${store ? " (Chrome Web Store: production server only)" : ""} → ${outArg ? dist : "dist/"}`);
}
