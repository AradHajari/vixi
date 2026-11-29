// PDF.js data files the in-app document preview needs at runtime (file-preview -> pdf-pages.tsx):
//   wasm/            JBIG2 + JPEG 2000 decoders (most scanned PDFs) and their no-WASM fallbacks, the ICC (qcms) module
//   cmaps/           predefined CMaps (CJK text)
//   standard_fonts/  the 14 standard fonts for PDFs that don't embed them
//   iccs/            the CMYK profile
// They are served next to the app at /pdfjs/<pdfjs version>/ (pdf-assets.ts builds the same URL), so each version is
// immutable and an upgrade never mixes files. Every host gets them without a manual step:
//   - Vite builds (apps/shell, apps/desktop, apps/mobile-cap): the `pdfjsAssets()` plugin serves them in dev and copies
//     them into the build output.
//   - Next (apps/website): `node ../../packages/ui/scripts/pdfjs-assets.mjs public/pdfjs` runs before dev/build
//     (public/pdfjs is git-ignored).
import { cpSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PDFJS_ASSET_DIRS = ["wasm", "cmaps", "standard_fonts", "iccs"];

/** The installed pdfjs-dist: its folder and version. */
export function pdfjsDist() {
  const require = createRequire(import.meta.url);
  const pkg = require.resolve("pdfjs-dist/package.json");
  return { root: path.dirname(pkg), version: JSON.parse(readFileSync(pkg, "utf8")).version };
}

/** Copies the asset folders into `<destRoot>/<version>/` and removes other versions there. Returns the version dir. */
export function copyPdfjsAssets(destRoot) {
  const { root, version } = pdfjsDist();
  const dest = path.join(destRoot, version);
  mkdirSync(destRoot, { recursive: true });
  for (const old of readdirSync(destRoot)) if (old !== version) rmSync(path.join(destRoot, old), { recursive: true, force: true });
  for (const d of PDFJS_ASSET_DIRS) {
    cpSync(path.join(root, d), path.join(dest, d), { recursive: true });
  }
  return dest;
}

const TYPES = { ".wasm": "application/wasm", ".js": "text/javascript", ".mjs": "text/javascript", ".bcmap": "application/octet-stream", ".icc": "application/octet-stream", ".pfb": "application/octet-stream", ".ttf": "font/ttf" };

/** Vite plugin: serves /pdfjs/<version>/… in dev, and copies the files into `<outDir>/pdfjs/` after a build. */
export function pdfjsAssets() {
  let outDir = "dist";
  return {
    name: "pdfjs-assets",
    configResolved(config) { outDir = path.resolve(config.root, config.build.outDir); },
    configureServer(server) {
      const { root, version } = pdfjsDist();
      const prefix = `/pdfjs/${version}/`;
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? "").split("?")[0];
        if (!url.startsWith(prefix)) return next();
        const rel = path.normalize(decodeURIComponent(url.slice(prefix.length)));
        const top = rel.split(path.sep)[0];
        const file = path.join(root, rel);
        if (!PDFJS_ASSET_DIRS.includes(top) || rel.startsWith("..") || !existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader("content-type", TYPES[path.extname(file)] ?? "application/octet-stream");
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() { copyPdfjsAssets(path.join(outDir, "pdfjs")); },
  };
}

// CLI: node pdfjs-assets.mjs <destRoot>
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const dest = process.argv[2];
  if (!dest) { console.error("usage: node pdfjs-assets.mjs <dest-dir>"); process.exit(2); }
  console.log(`[pdfjs-assets] ${copyPdfjsAssets(path.resolve(dest))}`);
}
