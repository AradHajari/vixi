import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { pdfjsAssets } from "../../packages/ui/scripts/pdfjs-assets.mjs";

// The bundled UI: `vite build` writes dist/, which Tauri embeds (tauri.conf.json frontendDist). No remote URL is ever loaded.
// Same build setup as apps/shell (aliases, website public assets, tailwind), with the Tauri host entry in src/main.tsx.
const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.resolve(here, "../app-assets");

function sitePublic() {
  return {
    name: "site-public",
    apply: "build" as const,
    closeBundle() {
      const out = path.resolve(here, "dist");
      for (const f of ["icon.svg", "favicon.ico", "icon-192.png", "icon-512.png", "apple-touch-icon.png"]) cpSync(path.join(site, "public", f), path.join(out, f));
      for (const d of ["brand/mascot", "brand/mascot-dark"]) {
        if (!existsSync(path.join(site, "public", d))) continue;
        mkdirSync(path.join(out, d), { recursive: true });
        cpSync(path.join(site, "public", d), path.join(out, d), { recursive: true });
      }
    },
  };
}

export default defineConfig(({ command }) => ({
  plugins: [sitePublic(), pdfjsAssets()],
  clearScreen: false,
  publicDir: command === "serve" ? path.join(site, "public") : false,
  resolve: { alias: { "@vixi/ui": path.resolve(here, "../../packages/ui/src") }, dedupe: ["react", "react-dom"] },
  esbuild: { jsx: "automatic" },
  server: { host: "127.0.0.1", port: 5190, strictPort: true, fs: { allow: [path.resolve(here, "../..")] } },
  build: {
    outDir: "dist", emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 900,
    rollupOptions: {
      onwarn(w, next) { if (w.code !== "MODULE_LEVEL_DIRECTIVE") next(w); },
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/mermaid") || id.includes("node_modules/cytoscape") || id.includes("node_modules/d3")) return "vendor-mermaid";
          if (id.includes("node_modules/pdfjs-dist")) return "vendor-pdfjs";
          if (id.includes("node_modules/katex")) return "vendor-katex";
          if (id.includes("node_modules/highlight.js")) return "vendor-hljs";
          if (id.includes("node_modules/@stripe")) return "vendor-stripe";
          if (id.includes("node_modules/react-markdown") || id.includes("node_modules/remark-") || id.includes("node_modules/rehype-")) return "vendor-markdown";
        },
      },
    },
  },
  define: { "process.env": "{}" },
}));
