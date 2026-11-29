// Bundles the service (and the workspace TS packages it imports) into dist/server.mjs.
// argon2, sharp and the Typst compiler are native, pdfium ships a wasm file next to its module, libheif-js is a 2 MB wasm bundle loaded
// lazily on the first HEIC upload, mathjax-full + @resvg/resvg-wasm typeset math in feedback PDFs (lazy, wasm file):
// all stay external and the Dockerfile installs them next to the bundle.
import { existsSync } from "node:fs";
import { build } from "esbuild";

// The Docker policy proxy (own image, Dockerfile target docker-proxy): no native dependencies.
await build({
  entryPoints: ["src/docker-proxy-main.ts"], outfile: "dist/docker-proxy.mjs", bundle: true, platform: "node", target: "node22", format: "esm", logLevel: "info",
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }, // undici (via drivers/docker) requires node: builtins
});

// The self-hosting kit's test listener for its sandbox firewall.
await build({ entryPoints: ["src/sandbox-canary-main.ts"], outfile: "dist/sandbox-canary.mjs", bundle: true, platform: "node", target: "node22", format: "esm", logLevel: "info" });

await build({
  entryPoints: ["src/server.ts"],
  outfile: "dist/server.mjs",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  // Map kept for decoding stacks offline, without sources (the repo has them); not loaded at runtime (Dockerfile CMD).
  sourcemap: true,
  sourcesContent: false,
  external: ["argon2", "sharp", "@hyzyla/pdfium", "@myriaddreamin/typst-ts-node-compiler", "libheif-js", "mathjax-full", "@resvg/resvg-wasm"],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: "info",
});

// Operator CLI (src/cli/ops.ts, docs/OPS.md): `docker exec <control> node dist/ops.mjs ...` builds the server's context.
// Part of the hosted service only (public-exclude.txt).
if (existsSync("src/cli/ops.ts")) await build({
  entryPoints: ["src/cli/ops.ts"], outfile: "dist/ops.mjs", bundle: true, platform: "node", target: "node22", format: "esm", logLevel: "info",
  external: ["argon2", "sharp", "@hyzyla/pdfium", "@myriaddreamin/typst-ts-node-compiler", "libheif-js", "mathjax-full", "@resvg/resvg-wasm"],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
