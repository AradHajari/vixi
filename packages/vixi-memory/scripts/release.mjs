// Builds the standalone `growthring` npm package into dist-pkg/ (gitignored). Publishes nothing.
//   node scripts/release.mjs            build
//   node scripts/release.mjs --verify   build, then pack it, install the tarball elsewhere and run it
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as esbuild from "esbuild";

import {
  browserOptions,
  buildCli,
  buildUi,
  nodeOptions,
  pkg,
  requireShim,
  root,
} from "./bundle.mjs";

const NAME = "growthring";
const REACT = ["react", "react-dom"];
const EXTERNAL = ["onnxruntime-node", ...REACT];

/** Public entry points, each re-exporting modules under src/. src/effect stays out. */
const NODE_ENTRIES = {
  index: ["core/index.ts", "core/adapters/nodeSqlite.ts"],
  core: ["core/index.ts"],
  mcp: ["mcp/serve.ts", "mcp/tools.ts", "mcp/protocol.ts"],
  sync: ["sync/index.ts"],
  "embed-onnx": ["embed-onnx/index.ts"],
  importers: ["importers/index.ts"],
  history: ["history/index.ts"],
  daemon: ["daemon/run.ts", "daemon/lease.ts", "daemon/service.ts", "daemon/watcher.ts"],
};
const UI_MODULES = ["ui/index.ts"];
// Labels are gt-i18n messages, and gt-i18n is bundled, so a host needs a resolver from in here.
const UI_ENGLISH = {
  js: `import { initializeGT, mSource } from "gt-i18n";
export const loadEnglish = async () => {
  await initializeGT({ defaultLocale: "en", locales: ["en"] });
  return mSource;
};`,
  types: `import type { Translate } from "./ui/labels.js";
/** Resolves every label to English: pass the result to \`MemoryApp\` as \`t\`. */
export declare const loadEnglish: () => Promise<Translate>;`,
};

const outDir = NodePath.join(root, "dist-pkg");
const dist = NodePath.join(outDir, "dist");
const inPackage = (path) => NodePath.relative(outDir, path);

const fail = (message) => {
  throw new Error(`release: ${message}`);
};

const run = (command, args, options = {}) => {
  const result = NodeChildProcess.spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.error) throw result.error;
  return result;
};

const filesUnder = async (dir) =>
  (await NodeFSP.readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => NodePath.join(entry.parentPath, entry.name))
    .sort();

/** Modules made of `export *` lines, named `entry:<name>`. */
const entryPlugin = (contents) => ({
  name: "entries",
  setup(build) {
    build.onResolve({ filter: /^entry:/ }, ({ path }) => ({
      path: path.slice("entry:".length),
      namespace: "entry",
    }));
    build.onLoad({ filter: /.*/, namespace: "entry" }, ({ path }) => ({
      contents: contents[path],
      resolveDir: NodePath.join(root, "src"),
    }));
  },
});

/** The package keeps the browser app in dist/ui: beside cli.mjs, and next to dist/lib. */
const uiDirPlugin = {
  name: "ui-dir",
  setup(build) {
    build.onLoad({ filter: /[\\/]server[\\/]uiServer\.ts$/ }, async ({ path }) => {
      const source = await NodeFSP.readFile(path, "utf8");
      const contents = source.replace('"../dist-ui"', '"ui"').replace('"../../dist-ui"', '"../ui"');
      if (contents.includes('dist-ui")') || !contents.includes('"../ui"')) {
        fail("uiServer.ts looks for the browser app somewhere new; update uiDirPlugin");
      }
      return { contents, loader: "ts" };
    });
  },
};

const exportLines = (modules, rename = (path) => path) =>
  modules.map((path) => `export * from "./${rename(path)}";`).join("\n");

const buildLibrary = async () => {
  const contents = Object.fromEntries(
    Object.entries(NODE_ENTRIES).map(([name, modules]) => [name, exportLines(modules)]),
  );
  const lib = NodePath.join(dist, "lib");
  const node = await esbuild.build({
    ...nodeOptions,
    entryPoints: Object.keys(NODE_ENTRIES).map((name) => ({ in: `entry:${name}`, out: name })),
    outdir: lib,
    splitting: true,
    chunkNames: "chunk-[hash]",
    plugins: [entryPlugin(contents), uiDirPlugin],
    banner: { js: requireShim },
    define: { __MEMORY_CLI_VERSION__: JSON.stringify(pkg.version) },
  });
  const ui = await esbuild.build({
    ...browserOptions,
    entryPoints: [{ in: "entry:ui", out: "ui" }],
    outdir: lib,
    external: REACT,
    plugins: [entryPlugin({ ui: `${exportLines(UI_MODULES)}\n${UI_ENGLISH.js}` })],
  });
  return [node.metafile, ui.metafile];
};

const buildTypes = async () => {
  const src = NodePath.join(root, "src");
  const types = NodePath.join(dist, "types");
  const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "growthring-types-"));
  try {
    const config = NodePath.join(temp, "tsconfig.json");
    await NodeFSP.writeFile(
      config,
      JSON.stringify({
        extends: NodePath.join(root, "tsconfig.json"),
        compilerOptions: {
          noEmit: false,
          declaration: true,
          emitDeclarationOnly: true,
          rootDir: src,
          outDir: types,
          typeRoots: [NodePath.join(root, "node_modules/@types")],
        },
        files: [...Object.values(NODE_ENTRIES).flat(), ...UI_MODULES].map((path) =>
          NodePath.join(src, path),
        ),
        include: [],
      }),
    );
    const tsc = run(NodePath.join(root, "../../node_modules/.bin/effect-tsgo"), [
      "tsc",
      "-p",
      config,
    ]);
    if (tsc.status !== 0) fail(`declarations failed\n${tsc.stdout}${tsc.stderr}`);
  } finally {
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }

  for (const file of await filesUnder(types)) {
    const text = (await NodeFSP.readFile(file, "utf8"))
      .replace(/((?:from |import\()"\.[^"]*)\.tsx?"/g, '$1.js"')
      // Hosts only hand labels back to `t`, so the bundled library's own type stays out.
      .replace('import { type Msg } from "gt-i18n";', "export type Msg = object;");
    await NodeFSP.writeFile(file, text);
  }
  const toJs = (path) => path.replace(/\.ts$/, ".js");
  for (const [name, modules] of Object.entries(NODE_ENTRIES)) {
    await NodeFSP.writeFile(
      NodePath.join(types, `${name}.d.ts`),
      `${exportLines(modules, toJs)}\n`,
    );
  }
  await NodeFSP.writeFile(
    NodePath.join(types, "ui.d.ts"),
    `${exportLines(UI_MODULES, toJs)}\n${UI_ENGLISH.types}\n`,
  );
};

/** The bundles carry their dependencies, whose licenses ask for their notices to come along. */
const writeNotices = async (metafiles) => {
  const packages = new Map();
  for (const input of metafiles.flatMap(({ inputs }) => Object.keys(inputs))) {
    const dir = /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/.exec(input)?.[1];
    if (dir !== undefined) packages.set(NodePath.resolve(root, dir), null);
  }
  const sections = new Map();
  for (const dir of packages.keys()) {
    const { name, version, license } = JSON.parse(
      await NodeFSP.readFile(NodePath.join(dir, "package.json"), "utf8"),
    );
    const file = (await NodeFSP.readdir(dir)).find((entry) => /^licen[cs]e/i.test(entry));
    const text =
      file === undefined ? "" : (await NodeFSP.readFile(NodePath.join(dir, file), "utf8")).trim();
    sections.set(`${name}@${version}`, `${name}@${version} (${license})\n\n${text}`.trim());
  }
  await NodeFSP.writeFile(
    NodePath.join(outDir, "THIRD_PARTY_LICENSES"),
    `${[...sections]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([, section]) => section)
      .join(`\n\n${"-".repeat(72)}\n\n`)}\n`,
  );
};

const manifest = () => {
  const entry = (name) => ({
    types: `./dist/types/${name}.d.ts`,
    import: `./dist/lib/${name}.js`,
  });
  return {
    name: NAME,
    version: pkg.version,
    description: pkg.description,
    license: pkg.license,
    type: "module",
    engines: { node: ">=22.13.0" },
    bin: { [NAME]: "dist/cli.mjs" },
    exports: {
      ".": entry("index"),
      ...Object.fromEntries(
        [...Object.keys(NODE_ENTRIES).filter((name) => name !== "index"), "ui"].map((name) => [
          `./${name}`,
          entry(name),
        ]),
      ),
      "./styles.css": "./dist/ui/assets/app.css",
    },
    files: ["dist", "THIRD_PARTY_LICENSES"],
    // React is only for `./ui`: a component must share its host's copy.
    peerDependencies: { "onnxruntime-node": ">=1.20.0", react: ">=19", "react-dom": ">=19" },
    peerDependenciesMeta: Object.fromEntries(EXTERNAL.map((name) => [name, { optional: true }])),
  };
};

const build = async () => {
  await NodeFSP.rm(outDir, { recursive: true, force: true });
  const [cli, ui, library] = await Promise.all([
    buildCli({
      outfile: NodePath.join(dist, "cli.mjs"),
      version: pkg.version,
      plugins: [uiDirPlugin],
    }),
    buildUi(NodePath.join(dist, "ui")),
    buildLibrary(),
    buildTypes(),
  ]);
  const metafiles = [cli, ui, ...library];
  const unexpected = metafiles
    .flatMap(({ outputs }) => Object.values(outputs))
    .flatMap(({ imports }) => imports)
    .filter(({ external, path }) => external && !path.startsWith("node:"))
    .map(({ path }) => path)
    .filter((path) => !EXTERNAL.includes(/^(?:@[^/]+\/)?[^/]+/.exec(path)[0]));
  if (unexpected.length > 0) fail(`imports nothing provides: ${[...new Set(unexpected)]}`);
  await writeNotices(metafiles);
  await NodeFSP.writeFile(
    NodePath.join(outDir, "package.json"),
    `${JSON.stringify(manifest(), null, 2)}\n`,
  );
  await NodeFSP.cp(NodePath.join(root, "README.md"), NodePath.join(outDir, "README.md"));
  await NodeFSP.cp(NodePath.join(root, "../../LICENSE"), NodePath.join(outDir, "LICENSE"));
  console.log(`built ${outDir} (${NAME} ${pkg.version})`);
};

const VIXI = /vixi/i;

const checkBranding = async () => {
  const branded = [];
  for (const file of await filesUnder(outDir)) {
    if (VIXI.test(await NodeFSP.readFile(file, "utf8"))) branded.push(inPackage(file));
  }
  const ui = `${inPackage(NodePath.join(dist, "ui"))}${NodePath.sep}`;
  const forbidden = branded.filter((file) => file === "package.json" || file.startsWith(ui));
  if (forbidden.length > 0) fail(`"vixi" in ${forbidden.join(", ")}`);
  const banner = (await NodeFSP.readFile(NodePath.join(dist, "cli.mjs"), "utf8")).split("\n", 2);
  if (VIXI.test(banner.join("\n"))) fail('"vixi" in the CLI banner');
  console.log("ok  no vixi branding in package.json, dist/ui or the CLI banner");
  // The chat scanner's `.vixi` path and the VIXI_* fallbacks are functional; prose is not.
  if (branded.length > 0) console.log(`note  "vixi" also appears in ${branded.join(", ")}`);
};

/** Starts the installed UI server and loads its page and script. */
const checkUi = async (cli, options) => {
  const server = NodeChildProcess.spawn(process.execPath, [cli, "ui", "--port", "0", "--no-open"], {
    ...options,
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const lines = NodeReadline.createInterface({ input: server.stdout });
    const { value: url } = await lines[Symbol.asyncIterator]().next();
    if (url === undefined) fail("the UI server exited without a URL");
    for (const path of ["/", "/assets/app.js", "/assets/app.css"]) {
      const response = await fetch(new URL(path, url));
      if (!response.ok) fail(`the UI server answered ${response.status} for ${path}`);
      await response.arrayBuffer();
    }
  } finally {
    server.kill("SIGTERM");
  }
  console.log("ok  the installed UI server serves the map");
};

const verify = async () => {
  await checkBranding();
  const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "growthring-verify-"));
  try {
    const home = NodePath.join(temp, "home");
    const app = NodePath.join(temp, "app");
    const memory = NodePath.join(temp, "memory");
    await NodeFSP.mkdir(home);
    await NodeFSP.mkdir(app);
    await NodeFSP.writeFile(NodePath.join(app, "package.json"), '{"private":true}\n');
    // Its own home, so nothing reads or writes the real memory, agent configs or npm cache.
    const env = {
      PATH: `${NodePath.dirname(process.execPath)}${NodePath.delimiter}${process.env.PATH}`,
      HOME: home,
      USERPROFILE: home,
      MEMORY_DIR: memory,
    };
    const step = (command, args, cwd = app) => {
      const result = run(command, args, { cwd, env });
      const output = `${result.stdout}${result.stderr}`;
      if (result.status !== 0) fail(`${command} ${args.join(" ")} failed\n${output}`);
      return result;
    };

    step("npm", ["pack", "--pack-destination", temp], outDir);
    const tarball = NodePath.join(temp, `${NAME}-${pkg.version}.tgz`);
    const { size } = await NodeFSP.stat(tarball);
    // Offline proves there is nothing to download: every dependency is bundled.
    step("npm", ["install", "--offline", "--no-audit", "--no-fund", tarball]);
    const installed = (await NodeFSP.readdir(NodePath.join(app, "node_modules"))).filter(
      (name) => !name.startsWith("."),
    );
    if (installed.join() !== NAME) fail(`installing also brought ${installed}`);
    console.log(`ok  packed (${Math.round(size / 1024)} KB) and installed with no dependencies`);

    /** Runs the installed CLI; a warning, a stray message or our app's name in it fails. */
    const growthring = (...args) => {
      const { stdout, stderr } = step("npx", ["--offline", NAME, ...args]);
      // Node 22 announces its built-in SQLite as experimental.
      const noise = stderr
        .split("\n")
        .filter((line) => line !== "" && !/ExperimentalWarning|--trace-warnings/.test(line));
      if (noise.length > 0) fail(`${NAME} ${args.join(" ")} complained:\n${noise.join("\n")}`);
      if (stdout.includes("⚠")) fail(`${NAME} ${args.join(" ")} warned:\n${stdout}`);
      if (VIXI.test(stdout)) fail(`"vixi" in ${NAME} ${args.join(" ")}:\n${stdout}`);
      return stdout;
    };
    const help = growthring("--help");
    const commands = [...help.matchAll(/^ {2}([a-z]+) +\S/gm)].map(([, name]) => name);
    if (!commands.includes("doctor")) fail(`--help lists no commands:\n${help}`);
    for (const command of commands) growthring(command, "--help");
    if (growthring("--version").trim() !== pkg.version) fail("--version is wrong");
    growthring("doctor");
    growthring("remember", "Prefers pnpm over npm");
    if (!growthring("recall", "package manager pnpm").includes("pnpm"))
      fail("recall found nothing");
    const doctor = growthring("doctor");
    if (!/^integrity +ok$/m.test(doctor)) fail(`doctor found no healthy database:\n${doctor}`);
    console.log(`ok  doctor, remember, recall and --help for ${commands.length} commands`);

    const entries = Object.keys(manifest().exports).filter(
      // React is the host's to install, and Node cannot import a stylesheet.
      (path) => path !== "./ui" && path !== "./styles.css",
    );
    step(process.execPath, [
      "--input-type=module",
      "-e",
      `for (const path of ${JSON.stringify(entries)}) {
        const module = await import(${JSON.stringify(NAME)} + path.slice(1));
        if (Object.keys(module).length === 0) throw new Error(path + " exports nothing");
      }`,
    ]);
    for (const { types, import: file } of Object.values(manifest().exports).filter(
      (target) => typeof target === "object",
    )) {
      for (const path of [types, file]) {
        await NodeFSP.access(NodePath.join(app, "node_modules", NAME, path));
      }
    }
    console.log(`ok  ${entries.length} entry points import`);

    await checkUi(NodePath.join(app, "node_modules", NAME, "dist/cli.mjs"), { cwd: app, env });
  } finally {
    await NodeFSP.rm(temp, { recursive: true, force: true, maxRetries: 5 });
  }
};

await build();
if (process.argv.includes("--verify")) await verify();
