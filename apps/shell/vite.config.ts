import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { pdfjsAssets } from "../../packages/ui/scripts/pdfjs-assets.mjs";
import { hooksLint } from "../../packages/ui/scripts/hooks-lint-plugin.mjs";
import { localProxy, localStack } from "./local-stack.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.resolve(here, "../app-assets");

/** Static files the UI links by absolute path (/brand/mascot/…, icons) come from the website's public folder. */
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
        cpSync(path.join(site, "public", d), path.join(out, d), { recursive: true }); // .avif too: <picture> offers it first and does not fall back on a 404
      }
    },
  };
}

// VITE_CHANNEL=local: the local dev stack (scripts/dev up; local-stack.mjs, VIXI_LOCAL_HOST). Otherwise staging.
const local = process.env.VITE_CHANNEL === "local";

// VIXI_API_TARGET / VIXI_EDGE_TARGET point the harness at a local mock-api (e.g. http://127.0.0.1:4710 / :4711).
function stagingProxy() {
  if (local) return localProxy();
  const origin = "https://www-staging.vixi.example";
  return {
    "/__api": { target: process.env.VIXI_API_TARGET ?? "https://api-staging.vixi.example", changeOrigin: true, headers: { origin }, rewrite: (p: string) => p.replace(/^\/__api/, "") },
    "/__edge": { target: process.env.VIXI_EDGE_TARGET ?? "https://edge-staging.vixi.example", changeOrigin: true, ws: true, headers: { origin }, rewrite: (p: string) => p.replace(/^\/__edge/, "") },
  };
}

export default defineConfig(({ command }) => ({
  plugins: [hooksLint(["apps/shell/src", "packages/ui/src"]), sitePublic(), pdfjsAssets()],
  // Dev serves the website's public folder as is; the build copies only what the app uses (sitePublic).
  publicDir: command === "serve" ? path.join(site, "public") : false,
  resolve: { alias: { "@vixi/ui": path.resolve(here, "../../packages/ui/src") }, dedupe: ["react", "react-dom"] },
  esbuild: { jsx: "automatic" },
  // Dev/preview only: the staging API allows the website's origin, so the harness reaches it through same-origin proxies.
  server: { fs: { allow: [path.resolve(here, "../..")] }, proxy: stagingProxy() },
  preview: { proxy: stagingProxy() },
  build: {
    target: "es2022", chunkSizeWarningLimit: 900,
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
  define: { "process.env": "{}", ...(local && !process.env.VITE_WEB_URL ? { "import.meta.env.VITE_WEB_URL": JSON.stringify(localStack().web) } : {}) },
}));
