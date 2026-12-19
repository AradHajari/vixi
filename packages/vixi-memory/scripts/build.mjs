// Bundles the standalone memory tool: dist/cli.mjs (MCP server, UI server, CLI) and dist-ui/ (the browser app).
//   node scripts/build.mjs [--cli-only]     build into packages/vixi-memory/{dist,dist-ui}
//   node scripts/build.mjs --install [dir]  build, then copy both to dir (default $VIXI_TOOLS_DIR/memory or ~/.vixi/tools/memory)
// Register the installed CLI with any MCP client as {command: "<node>", args: ["<dir>/dist/cli.mjs", "mcp", "--client", "<name>"]}.
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as esbuild from "esbuild";

const root = NodePath.join(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(await NodeFSP.readFile(NodePath.join(root, "package.json"), "utf8"));
const version = `${pkg.version}+${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}`;
const exists = (path) =>
  NodeFSP.stat(path).then(
    () => true,
    () => false,
  );

const args = process.argv.slice(2);
const installIndex = args.indexOf("--install");

const cliOut = NodePath.join(root, "dist/cli.mjs");
await NodeFSP.rm(NodePath.join(root, "dist"), { recursive: true, force: true });
await esbuild.build({
  absWorkingDir: root,
  entryPoints: ["src/cli/main.ts"],
  outfile: cliOut,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  // Optional native runtime for embeddings; loaded with a dynamic import that falls back to null.
  external: ["onnxruntime-node"],
  banner: {
    js: `#!/usr/bin/env node\n// personal-memory-cli ${version}\nimport { createRequire as __memoryCreateRequire } from "node:module";\nconst require = __memoryCreateRequire(import.meta.url);`,
  },
  define: { __MEMORY_CLI_VERSION__: JSON.stringify(version) },
  legalComments: "none",
  logLevel: "warning",
});
await NodeFSP.chmod(cliOut, 0o755);
console.log(`built ${cliOut} (${version})`);

const uiEntry = NodePath.join(root, "src/ui/standalone/main.tsx");
const uiHtml = NodePath.join(root, "src/ui/standalone/index.html");
const uiStyles = NodePath.join(root, "src/ui/styles.css");
const uiOut = NodePath.join(root, "dist-ui");
if (args.includes("--cli-only")) {
  console.log("skipped UI (--cli-only)");
} else if ((await exists(uiEntry)) && (await exists(uiHtml))) {
  await NodeFSP.rm(uiOut, { recursive: true, force: true });
  const assets = NodePath.join(uiOut, "assets");
  const loader = { ".woff2": "file", ".woff": "file", ".png": "file", ".svg": "file" };
  const result = await esbuild.build({
    absWorkingDir: root,
    entryPoints: [uiEntry],
    outfile: NodePath.join(assets, "app.js"),
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    jsx: "automatic",
    minify: true,
    loader,
    assetNames: "[name]-[hash]",
    define: { "process.env.NODE_ENV": '"production"' },
    metafile: true,
    legalComments: "none",
    logLevel: "warning",
  });
  const cssOut = NodePath.join(assets, "app.css");
  if (!Object.keys(result.metafile.outputs).some((out) => NodePath.resolve(root, out) === cssOut)) {
    if (await exists(uiStyles)) {
      await esbuild.build({
        absWorkingDir: root,
        entryPoints: [uiStyles],
        outfile: cssOut,
        bundle: true,
        minify: true,
        loader,
        assetNames: "[name]-[hash]",
        logLevel: "warning",
      });
    }
  }
  await NodeFSP.cp(uiHtml, NodePath.join(uiOut, "index.html"));
  console.log(`built ${uiOut}`);
} else {
  console.warn(`skipped UI: ${uiEntry} or ${uiHtml} is missing`);
}

if (installIndex >= 0) {
  const given = args[installIndex + 1];
  const target = NodePath.resolve(
    given !== undefined && !given.startsWith("--")
      ? given
      : process.env.VIXI_TOOLS_DIR?.trim()
        ? NodePath.join(process.env.VIXI_TOOLS_DIR.trim(), "memory")
        : NodePath.join(NodeOS.homedir(), ".vixi", "tools", "memory"),
  );
  await NodeFSP.mkdir(target, { recursive: true });
  for (const dir of ["dist", "dist-ui"]) {
    await NodeFSP.rm(NodePath.join(target, dir), { recursive: true, force: true });
    if (await exists(NodePath.join(root, dir)))
      await NodeFSP.cp(NodePath.join(root, dir), NodePath.join(target, dir), { recursive: true });
  }
  await installOnnxRuntime(target);
  console.log(`installed to ${target}`);
  console.log(
    `register: ${JSON.stringify({ command: process.execPath, args: [NodePath.join(target, "dist/cli.mjs"), "mcp", "--client", "<client>"] })}`,
  );
}

// cli.mjs loads onnxruntime-node lazily (it stays external), so the install needs its own copy.
// Only this platform's native binaries are copied; the npm package ships every platform (~300 MB).
async function installOnnxRuntime(target) {
  const modules = NodePath.join(target, "node_modules");
  // Resolve the entry, not package.json: onnxruntime-common's exports hide its package.json.
  const resolveDir = (from, name) => {
    let dir;
    try {
      dir = NodePath.dirname(NodeModule.createRequire(from).resolve(name));
    } catch {
      return null;
    }
    while (NodePath.basename(dir) !== name && NodePath.dirname(dir) !== dir)
      dir = NodePath.dirname(dir);
    return NodePath.basename(dir) === name ? dir : null;
  };
  const ort = resolveDir(NodePath.join(root, "package.json"), "onnxruntime-node");
  const common = ort && resolveDir(NodePath.join(ort, "package.json"), "onnxruntime-common");
  const binaries = ort && NodePath.join(ort, "bin/napi-v6", process.platform, process.arch);
  if (!ort || !common || !(await exists(binaries))) {
    console.warn(
      "skipped onnxruntime-node: not installed for this platform; embeddings fall back to keyword search",
    );
    return;
  }
  const copy = (from, to) => NodeFSP.cp(from, to, { recursive: true, dereference: true });
  for (const name of ["onnxruntime-node", "onnxruntime-common"])
    await NodeFSP.rm(NodePath.join(modules, name), { recursive: true, force: true });
  const ortOut = NodePath.join(modules, "onnxruntime-node");
  await copy(NodePath.join(ort, "package.json"), NodePath.join(ortOut, "package.json"));
  await copy(NodePath.join(ort, "dist"), NodePath.join(ortOut, "dist"));
  await copy(binaries, NodePath.join(ortOut, "bin/napi-v6", process.platform, process.arch));
  await copy(common, NodePath.join(modules, "onnxruntime-common"));
  console.log(`installed onnxruntime-node (${process.platform}-${process.arch})`);
}
