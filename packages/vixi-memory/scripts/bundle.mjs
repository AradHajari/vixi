// esbuild steps shared by build.mjs (local install) and release.mjs (the npm package).
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as esbuild from "esbuild";

export const root = NodePath.join(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
export const pkg = JSON.parse(await NodeFSP.readFile(NodePath.join(root, "package.json"), "utf8"));

/** Runs on Node 22.13 and newer, the first with `node:sqlite` unflagged. */
export const nodeOptions = {
  absWorkingDir: root,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  // Optional native runtime for embeddings; loaded with a dynamic import that falls back to null.
  external: ["onnxruntime-node"],
  metafile: true,
  legalComments: "none",
  logLevel: "warning",
};

/** CommonJS dependencies call `require` for Node builtins. */
export const requireShim = `import { createRequire as __memoryCreateRequire } from "node:module";\nconst require = __memoryCreateRequire(import.meta.url);`;

/** `doctor` reads the version of an installed copy from the banner's second line. */
export const buildCli = async ({ outfile, version, plugins = [] }) => {
  const { metafile } = await esbuild.build({
    ...nodeOptions,
    entryPoints: ["src/cli/main.ts"],
    outfile,
    plugins,
    banner: { js: `#!/usr/bin/env node\n// growthring-cli ${version}\n${requireShim}` },
    define: { __MEMORY_CLI_VERSION__: JSON.stringify(version) },
  });
  await NodeFSP.chmod(outfile, 0o755);
  return metafile;
};

export const browserOptions = {
  absWorkingDir: root,
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2022",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  metafile: true,
  legalComments: "none",
  logLevel: "warning",
};

/** The standalone browser app: index.html plus assets/app.js and assets/app.css. */
export const buildUi = async (outDir) => {
  await NodeFSP.rm(outDir, { recursive: true, force: true });
  const { metafile } = await esbuild.build({
    ...browserOptions,
    // The components import no CSS, since a host app loads styles.css itself.
    entryPoints: [
      { in: "src/ui/standalone/main.tsx", out: "app" },
      { in: "src/ui/styles.css", out: "app" },
    ],
    outdir: NodePath.join(outDir, "assets"),
    minify: true,
    loader: { ".woff2": "file", ".woff": "file", ".png": "file", ".svg": "file" },
    assetNames: "[name]-[hash]",
  });
  await NodeFSP.cp(
    NodePath.join(root, "src/ui/standalone/index.html"),
    NodePath.join(outDir, "index.html"),
  );
  return metafile;
};
