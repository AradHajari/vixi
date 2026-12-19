// personal-memory CLI: the stdio MCP server, the local UI, client installers and maintenance commands.
// One SQLite file at resolveMemoryPaths() is shared with Vixi and every other agent on the machine.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";
import * as NodeSqlite from "node:sqlite";

import { resolveMemoryPaths, type MemoryPaths } from "../core/paths.ts";
import { buildPrimer, memoryContextBlock } from "../core/primer.ts";
import { scopeChain } from "../core/scope.ts";
import type { SqlRow, SqlValue, StorageAdapter } from "../core/storage.ts";
import { isMemoryKind, MemoryInputError, type MemoryStore } from "../core/store.ts";
import type { MemoryState } from "../core/views.ts";
import type { MemorySyncConfig } from "../sync/types.ts";
import { runMcpServer } from "../mcp/serve.ts";
import { DEFAULT_UI_PORT, startUiServer } from "../server/uiServer.ts";
import {
  applyChanges,
  CLIENTS,
  codexBlock,
  configPaths,
  detectInstalled,
  diff,
  hookCommand,
  isInstallClient,
  planInstall,
  planUninstall,
  SERVER_NAME,
  serverArgs,
  serverEntry,
  type InstallClient,
  type InstallTarget,
} from "./install.ts";
import { cwdContext, openInBrowser, openStore, startSync, VERSION } from "./runtime.ts";

type Values = Record<string, string | boolean | Array<string | boolean> | undefined>;

interface Command {
  readonly usage: string;
  readonly summary: string;
  readonly options?: NodeUtil.ParseArgsOptionsConfig;
  readonly run: (values: Values, positionals: ReadonlyArray<string>) => Promise<number | void>;
}

const out = (text: string) => process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
const err = (text: string) => process.stderr.write(text.endsWith("\n") ? text : `${text}\n`);
const str = (value: Values[string]) => (typeof value === "string" ? value : undefined);
const strs = (value: Values[string]) =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];

const paths = () => resolveMemoryPaths();
const self = () => NodeURL.fileURLToPath(import.meta.url);
export const toolsDir = (env = process.env) =>
  env.VIXI_TOOLS_DIR?.trim()
    ? NodePath.join(env.VIXI_TOOLS_DIR.trim(), "memory")
    : NodePath.join(NodeOS.homedir(), ".vixi", "tools", "memory");

/** The bundled CLI registers itself; a source checkout registers the installed bundle. */
const defaultCliPath = () =>
  self().endsWith(".mjs") ? self() : NodePath.join(toolsDir(), "dist", "cli.mjs");

const withStore = async <T>(run: (store: MemoryStore, paths: MemoryPaths) => T | Promise<T>) => {
  const memoryPaths = paths();
  const store = openStore(memoryPaths);
  try {
    return await run(store, memoryPaths);
  } finally {
    store.close();
  }
};

/** Opens the database without writing anything (MemoryStore.open migrates and takes a write lock). */
const openReadOnly = (path: string): StorageAdapter => {
  const db = new NodeSqlite.DatabaseSync(path, { readOnly: true });
  db.exec("PRAGMA busy_timeout = 1000;");
  return {
    exec: (sql) => db.exec(sql),
    prepare: (sql) => {
      const statement = db.prepare(sql);
      return {
        run: (...params) => statement.run(...(params as Array<SqlValue>)),
        get: (...params) => statement.get(...(params as Array<SqlValue>)) as SqlRow | undefined,
        all: (...params) => statement.all(...(params as Array<SqlValue>)) as ReadonlyArray<SqlRow>,
      };
    },
    close: () => db.close(),
  };
};

const waitForSignal = () =>
  new Promise<void>((resolve) => {
    process.once("SIGINT", () => resolve());
    process.once("SIGTERM", () => resolve());
  });

const commands: Record<string, Command> = {
  mcp: {
    usage: "mcp [--client <name>] [--compat openmemory]",
    summary: "Run the stdio MCP server (register this with Claude Code, Codex, Cursor, ...).",
    options: { client: { type: "string" }, compat: { type: "string" } },
    run: async (values) => {
      const compat = str(values.compat);
      if (compat !== undefined && compat !== "openmemory") {
        err(`Unknown --compat ${compat}; only "openmemory" is supported.`);
        return 2;
      }
      await runMcpServer({ paths: paths(), client: str(values.client), compat });
    },
  },

  ui: {
    usage: `ui [--port ${DEFAULT_UI_PORT}] [--no-open]`,
    summary: "Serve the memory map on 127.0.0.1 and open it in the browser.",
    options: { port: { type: "string" }, open: { type: "boolean", default: true } },
    run: async (values) => {
      const port = Number(str(values.port) ?? DEFAULT_UI_PORT);
      if (!Number.isInteger(port) || port < 0 || port > 65_535) {
        err("--port must be a port number.");
        return 2;
      }
      const memoryPaths = paths();
      const store = openStore(memoryPaths);
      let notify = () => {};
      const sync = await startSync(store, memoryPaths, () => notify(), err);
      const server = await startUiServer({
        store,
        paths: memoryPaths,
        sync,
        port,
        context: cwdContext(),
      });
      notify = server.notify;
      const url = `${server.url}#token=${server.token}`;
      out(url);
      if (values.open !== false) openInBrowser(url);
      err("Press Ctrl+C to stop.");
      await waitForSignal();
      await Promise.allSettled([server.close(), sync?.stop()]);
      store.close();
    },
  },

  primer: {
    usage: "primer [--hook]",
    summary:
      "Print the memory primer for this directory. --hook prints Claude Code SessionStart JSON.",
    options: { hook: { type: "boolean" } },
    run: async (values) => {
      const memoryPaths = paths();
      if (values.hook === true) {
        // Never fail a session start: no output and exit 0 on any problem.
        try {
          if (!NodeFS.existsSync(memoryPaths.db)) return 0;
          const db = openReadOnly(memoryPaths.db);
          const primer = buildPrimer(db, scopeChain(cwdContext()), Date.now());
          db.close();
          const block = memoryContextBlock({ primer: primer.text });
          if (block !== "") {
            out(
              JSON.stringify({
                hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: block },
              }),
            );
          }
        } catch (error) {
          err(`personal-memory primer: ${error instanceof Error ? error.message : String(error)}`);
        }
        return 0;
      }
      if (!NodeFS.existsSync(memoryPaths.db)) {
        err("No memories yet.");
        return 0;
      }
      const db = openReadOnly(memoryPaths.db);
      try {
        const primer = buildPrimer(db, scopeChain(cwdContext()), Date.now());
        if (primer.text === "") err("Nothing in the primer for this scope yet.");
        else out(primer.text);
      } finally {
        db.close();
      }
    },
  },

  install: {
    usage: `install --client ${CLIENTS.join("|")} [--apply] [--home <dir>] [--node <path>] [--cli <path>]`,
    summary: "Register the MCP server with a client. Previews the change unless --apply.",
    options: {
      client: { type: "string" },
      apply: { type: "boolean" },
      home: { type: "string" },
      node: { type: "string" },
      cli: { type: "string" },
    },
    run: async (values) => {
      const client = str(values.client);
      if (client === undefined || !isInstallClient(client)) {
        err(`--client must be one of ${CLIENTS.join(", ")}.`);
        return 2;
      }
      const target: InstallTarget = {
        home: NodePath.resolve(str(values.home) ?? NodeOS.homedir()),
        node: NodePath.resolve(str(values.node) ?? process.execPath),
        cli: NodePath.resolve(str(values.cli) ?? defaultCliPath()),
      };
      if (!NodeFS.existsSync(target.cli)) {
        err(
          `warning: ${target.cli} does not exist yet. Build and install it first: node packages/vixi-memory/scripts/build.mjs --install`,
        );
      }
      if (client === "t3code") return printT3(target);
      out(describeEntries(client, target));
      return review(planInstall(client, target), values.apply === true);
    },
  },

  uninstall: {
    usage: `uninstall --client ${CLIENTS.join("|")} [--apply] [--home <dir>]`,
    summary: "Remove only our entries from a client's config. Previews unless --apply.",
    options: { client: { type: "string" }, apply: { type: "boolean" }, home: { type: "string" } },
    run: async (values) => {
      const client = str(values.client);
      if (client === undefined || !isInstallClient(client)) {
        err(`--client must be one of ${CLIENTS.join(", ")}.`);
        return 2;
      }
      if (client === "t3code") {
        out(
          `In T3 Code, remove the "${SERVER_NAME}" MCP server in Settings, or call t3_mcp_server_update with {"name":"${SERVER_NAME}","server":null}.`,
        );
        return 0;
      }
      return review(
        planUninstall(client, NodePath.resolve(str(values.home) ?? NodeOS.homedir())),
        values.apply === true,
      );
    },
  },

  import: {
    usage:
      "import [--source claude-md|agents-md|cursor-rules|mem0|chatgpt|all] [--path <file>] [--dry-run]",
    summary: "Import rules and memories from other tools. No flags: list what was found.",
    options: {
      source: { type: "string" },
      path: { type: "string" },
      "dry-run": { type: "boolean" },
    },
    run: async (values) => {
      const importers = await import("../importers/index.ts");
      const source = str(values.source);
      const path = str(values.path);
      const detected = importers.detectImportSources({
        home: NodeOS.homedir(),
        cwd: process.cwd(),
      });
      const SOURCES = ["claude-md", "agents-md", "cursor-rules", "mem0", "chatgpt"] as const;
      type Source = (typeof SOURCES)[number];
      const isSource = (value: string): value is Source =>
        (SOURCES as ReadonlyArray<string>).includes(value);
      if (source === undefined) {
        if (detected.length === 0) {
          out("No import sources found. Use --source mem0|chatgpt --path <export.json>.");
          return 0;
        }
        for (const entry of detected) {
          const candidates = await importers.parseImportFile(entry.source, entry.path);
          out(`${entry.source.padEnd(13)} ${String(candidates.length).padStart(4)}  ${entry.path}`);
        }
        out("\nImport with: import --source <source|all> [--dry-run]");
        return 0;
      }
      if (source !== "all" && !isSource(source)) {
        err(`Unknown --source ${source}.`);
        return 2;
      }
      const files =
        path !== undefined
          ? source === "all"
            ? []
            : [{ source, path: NodePath.resolve(path) }]
          : detected.filter((entry) => source === "all" || entry.source === source);
      if (files.length === 0) {
        err(path !== undefined ? "--path needs a specific --source." : `No ${source} files found.`);
        return 2;
      }
      const candidates = (
        await Promise.all(files.map((file) => importers.parseImportFile(file.source, file.path)))
      ).flat();
      const dryRun = values["dry-run"] === true;
      const counts = await withStore((store) =>
        importers.importCandidates(store, candidates, { dryRun }),
      );
      out(
        `${dryRun ? "Would import" : "Imported"}: ${counts.added} new, ${counts.reinforced} reinforced, ${counts.skipped} skipped (from ${files.length} file${files.length === 1 ? "" : "s"}).`,
      );
    },
  },

  export: {
    usage: "export --vault [dir] | --json",
    summary: "Mirror memories to an Obsidian vault (one-way), or print everything as JSON.",
    options: { vault: { type: "boolean" }, json: { type: "boolean" } },
    run: async (values, positionals) => {
      if (values.json === true) {
        await withStore((store) =>
          out(
            JSON.stringify(
              {
                ops: store.ops(),
                memories: store.list({
                  states: ["active", "superseded", "archived"],
                  limit: Number.MAX_SAFE_INTEGER,
                }).items,
              },
              null,
              2,
            ),
          ),
        );
        return 0;
      }
      if (values.vault !== true) {
        err("Pass --vault [dir] or --json.");
        return 2;
      }
      const { mirrorVault } = await import("../importers/index.ts");
      await withStore((store, memoryPaths) => {
        const dir = NodePath.resolve(positionals[0] ?? memoryPaths.vault);
        const result = mirrorVault(store, dir);
        out(`Vault ${dir}: ${result.written} written, ${result.removed} removed.`);
      });
    },
  },

  sync: {
    usage:
      "sync status | now | setup (--folder <dir> | --icloud | --http <url> [--token <t>] | --s3 --endpoint <url> --bucket <b> [--region <r>] [--prefix <p>] [--access-key-id <id> --secret-access-key <s>]) | off | key | join <key> [--force]",
    summary: "Encrypted sync between your devices through a folder, HTTP blob store or S3.",
    options: {
      folder: { type: "string" },
      icloud: { type: "boolean" },
      http: { type: "string" },
      token: { type: "string" },
      s3: { type: "boolean" },
      endpoint: { type: "string" },
      bucket: { type: "string" },
      region: { type: "string" },
      prefix: { type: "string" },
      "access-key-id": { type: "string" },
      "secret-access-key": { type: "string" },
      force: { type: "boolean" },
    },
    run: async (values, positionals) => {
      const sync = await import("../sync/index.ts");
      const memoryPaths = paths();
      switch (positionals[0] ?? "status") {
        case "status":
        case "now": {
          const config = sync.loadSyncConfig(memoryPaths);
          if (config === null) {
            out(
              "Sync is off. Set it up with: sync setup --folder <dir> | --icloud | --http <url> | --s3 ...",
            );
            return 0;
          }
          return withStore(async (store) => {
            const engine = sync.SyncEngine.start({ store, paths: memoryPaths, config });
            const status = await engine.syncNow();
            await engine.stop();
            out(JSON.stringify(status, null, 2));
            return status.lastError === null ? 0 : 1;
          });
        }
        case "setup": {
          const config = syncConfigFrom(values, sync.resolveSyncDir);
          if (typeof config === "string") {
            err(config);
            return 2;
          }
          sync.saveSyncConfig(memoryPaths, config);
          sync.ensureKey(memoryPaths);
          out(`Sync configured (${config.transport}).`);
          out(
            "On each other device run the same setup, then `sync join <key>` with the key from `sync key` on this one.",
          );
          return 0;
        }
        case "off":
          sync.saveSyncConfig(memoryPaths, null);
          out("Sync is off. Your memories and the sync key stay on this device.");
          return 0;
        case "key":
          err(
            "This is your sync encryption key. Treat it like a password: anyone with it and your sync storage can read your memories.",
          );
          out(sync.exportKey(memoryPaths));
          return 0;
        case "join": {
          const key = positionals[1];
          if (key === undefined) {
            err("Usage: sync join <key> [--force]");
            return 2;
          }
          sync.joinKey(memoryPaths, key, { force: values.force === true });
          out("Joined. This device now reads and writes the shared encrypted sync.");
          return 0;
        }
        default:
          err(`Unknown sync command ${positionals[0]}.`);
          return 2;
      }
    },
  },

  consolidate: {
    usage: "consolidate",
    summary: "Merge duplicates, flag contradictions, archive dormant memories, rebuild the primer.",
    run: async () =>
      withStore((store) => {
        const report = store.consolidate({ owner: "cli" });
        if (report === null) {
          out("Another process is consolidating right now; try again later.");
          return 0;
        }
        out(JSON.stringify(report, null, 2));
        return 0;
      }),
  },

  doctor: {
    usage: "doctor [--download-model]",
    summary: "Check paths, database health, sync, embeddings and client installs.",
    options: { "download-model": { type: "boolean" } },
    run: async (values) => (values["download-model"] === true ? downloadModel() : doctor()),
  },

  remember: {
    usage: "remember <statement...> [--kind <kind>] [--scope <scope>] [--pin]",
    summary: "Save one memory as you (origin user).",
    options: { kind: { type: "string" }, scope: { type: "string" }, pin: { type: "boolean" } },
    run: async (values, positionals) => {
      const statement = positionals.join(" ").trim();
      const kind = str(values.kind);
      if (statement === "") {
        err("Usage: remember <statement...>");
        return 2;
      }
      if (kind !== undefined && !isMemoryKind(kind)) {
        err(`Unknown --kind ${kind}.`);
        return 2;
      }
      return withStore((store) => {
        const result = store.remember(
          { statement, origin: "user", kind, scope: str(values.scope), pin: values.pin === true },
          cwdContext(),
        );
        out(`${result.status} ${result.memory.id} [${result.memory.scope}] ${result.memory.text}`);
        for (const old of result.superseded) out(`  superseded ${old.id} ${old.text}`);
        return 0;
      });
    },
  },

  recall: {
    usage: "recall <query...> [--budget <tokens>]",
    summary: "Show what an agent would recall here for a query (read-only).",
    options: { budget: { type: "string" } },
    run: async (values, positionals) => {
      const query = positionals.join(" ").trim();
      if (query === "") {
        err("Usage: recall <query...>");
        return 2;
      }
      return withStore((store) => {
        const result = store.recall({
          query,
          context: cwdContext(),
          budget: Number(str(values.budget) ?? 400),
        });
        if (result.included.length === 0) err("Nothing recalled.");
        for (const candidate of result.included) out(`${candidate.memory.id}  ${candidate.line}`);
        return 0;
      });
    },
  },

  list: {
    usage:
      "list [--query <text>] [--state active|superseded|archived ...] [--kind <kind> ...] [--limit 50]",
    summary: "List memories, strongest first.",
    options: {
      query: { type: "string" },
      state: { type: "string", multiple: true },
      kind: { type: "string", multiple: true },
      limit: { type: "string" },
    },
    run: async (values) =>
      withStore((store) => {
        const states = strs(values.state).filter((state): state is MemoryState =>
          ["active", "superseded", "archived"].includes(state),
        );
        const result = store.list({
          query: str(values.query),
          states: states.length > 0 ? states : undefined,
          kinds: strs(values.kind).filter(isMemoryKind),
          limit: Number(str(values.limit) ?? 50),
        });
        for (const memory of result.items) {
          out(
            `${memory.id}  ${memory.kind.padEnd(10)} ${memory.weight.toFixed(2)} ${memory.pinned ? "📌" : "  "} [${memory.scope}] ${memory.text}`,
          );
        }
        err(`${result.items.length} of ${result.total}`);
        return 0;
      }),
  },
};

const syncConfigFrom = (
  values: Values,
  resolveSyncDir: (dir: string) => string,
): MemorySyncConfig | string => {
  const folder = str(values.folder);
  const http = str(values.http);
  const picked = [
    folder !== undefined,
    values.icloud === true,
    http !== undefined,
    values.s3 === true,
  ];
  if (picked.filter(Boolean).length !== 1) {
    return "Pick exactly one of --folder <dir>, --icloud, --http <url>, --s3.";
  }
  if (folder !== undefined) return { transport: "folder", dir: resolveSyncDir(folder) };
  if (values.icloud === true) {
    if (process.platform !== "darwin") return "--icloud needs macOS; use --folder <dir>.";
    return { transport: "folder", dir: resolveSyncDir("icloud") };
  }
  if (http !== undefined) {
    if (!/^https?:\/\//.test(http)) return "--http needs an http(s) URL.";
    return { transport: "http", url: http, token: str(values.token) };
  }
  const endpoint = str(values.endpoint);
  const bucket = str(values.bucket);
  const accessKeyId = str(values["access-key-id"]) ?? process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = str(values["secret-access-key"]) ?? process.env.AWS_SECRET_ACCESS_KEY;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    return "--s3 needs --endpoint, --bucket, and --access-key-id/--secret-access-key (or AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY).";
  }
  return {
    transport: "s3",
    endpoint,
    bucket,
    region: str(values.region),
    prefix: str(values.prefix),
    accessKeyId,
    secretAccessKey,
  };
};

const describeEntries = (client: InstallClient, target: InstallTarget) => {
  const lines = [`${SERVER_NAME} for ${client}:`];
  if (client === "codex") lines.push(codexBlock(target));
  else lines.push(JSON.stringify({ [SERVER_NAME]: serverEntry(target, client) }, null, 2));
  if (client === "claude") lines.push(`SessionStart hook: ${hookCommand(target)}`);
  return `${lines.join("\n")}\n`;
};

const review = (changes: ReturnType<typeof planInstall>, apply: boolean) => {
  if (changes.length === 0) {
    out("Already up to date; nothing to change.");
    return 0;
  }
  for (const change of changes) out(`${diff(change)}\n`);
  if (!apply) {
    out("Preview only. Re-run with --apply to write these changes (each file is backed up first).");
    return 0;
  }
  const backups = applyChanges(changes);
  for (const change of changes) out(`wrote ${change.path}`);
  for (const backup of backups) out(`backup ${backup}`);
  out("Restart the client to pick up the change.");
  return 0;
};

const printT3 = (target: InstallTarget) => {
  out(
    [
      "T3 Code (Vixi) has memory built in; you don't need this server there.",
      "To give T3 Code agents this standalone server anyway, call t3_mcp_server_update with:",
      JSON.stringify(
        {
          name: SERVER_NAME,
          server: { command: target.node, args: serverArgs(target, "t3code") },
        },
        null,
        2,
      ),
    ].join("\n"),
  );
  return 0;
};

const fileMode = (path: string) => {
  const stat = NodeFS.statSync(path, { throwIfNoEntry: false });
  return stat === undefined ? null : (stat.mode & 0o777).toString(8).padStart(4, "0");
};

const doctor = async () => {
  const memoryPaths = paths();
  const row = (label: string, value: string) => out(`${label.padEnd(18)} ${value}`);
  let problems = 0;
  const warn = (label: string, value: string) => {
    problems += 1;
    row(label, `⚠ ${value}`);
  };
  row("version", VERSION);
  row("memory dir", `${memoryPaths.dir} (mode ${fileMode(memoryPaths.dir) ?? "missing"})`);
  row("database", memoryPaths.db);
  if (NodeFS.existsSync(memoryPaths.db)) {
    const db = openReadOnly(memoryPaths.db);
    try {
      const value = (sql: string) => {
        const first = db.prepare(sql).get();
        return first === undefined ? null : Object.values(first)[0];
      };
      const integrity = String(value("PRAGMA quick_check"));
      if (integrity === "ok") row("integrity", "ok");
      else warn("integrity", integrity);
      const journal = String(value("PRAGMA journal_mode"));
      if (journal === "wal") row("journal mode", journal);
      else warn("journal mode", `${journal} (expected wal)`);
      row(
        "schema version",
        String(value("SELECT value FROM kv_meta WHERE key = 'schema_version'")),
      );
      row("device id", String(value("SELECT value FROM kv_meta WHERE key = 'device_id'")));
      row("ops", String(value("SELECT COUNT(*) FROM op")));
      const states = db
        .prepare("SELECT state, COUNT(*) AS n FROM memory GROUP BY state")
        .all()
        .map((entry) => `${String(entry.n)} ${String(entry.state)}`);
      row("memories", states.join(", ") || "0");
      row("entities", String(value("SELECT COUNT(*) FROM entity WHERE state = 'active'")));
    } catch (error) {
      warn("database", error instanceof Error ? error.message : String(error));
    } finally {
      db.close();
    }
  } else {
    row("database", "not created yet (first write creates it)");
  }

  try {
    const { loadSyncConfig } = await import("../sync/index.ts");
    const config = loadSyncConfig(memoryPaths);
    row(
      "sync",
      config === null
        ? "off"
        : `${config.transport} → ${config.transport === "folder" ? config.dir : config.transport === "http" ? new URL(config.url).host : `${config.endpoint}/${config.bucket}`}`,
    );
  } catch (error) {
    warn("sync", error instanceof Error ? error.message : String(error));
  }
  const keyMode = fileMode(memoryPaths.vaultKey);
  if (keyMode === null) row("sync key", "none");
  else if ((Number.parseInt(keyMode, 8) & 0o077) !== 0)
    warn("sync key", `mode ${keyMode} (expected 0600)`);
  else row("sync key", `mode ${keyMode}`);

  try {
    const { BGE_SMALL } = await import("../embed-onnx/index.ts");
    const dir = NodePath.join(memoryPaths.models, BGE_SMALL.dirName);
    const present = BGE_SMALL.files.every((file) =>
      NodeFS.existsSync(NodePath.join(dir, file.name)),
    );
    row(
      "embedding model",
      present ? `${BGE_SMALL.model} (${dir})` : "absent (doctor --download-model)",
    );
  } catch (error) {
    warn("embedding model", error instanceof Error ? error.message : String(error));
  }

  const installed = detectInstalled(NodeOS.homedir());
  row(
    "clients",
    installed.length === 0
      ? "none registered (install --client ...)"
      : [...new Set(installed.map((entry) => entry.client))].join(", "),
  );
  for (const client of CLIENTS) {
    for (const path of configPaths(client, NodeOS.homedir())) {
      if (installed.some((entry) => entry.path === path)) row("", `${client}: ${path}`);
    }
  }

  const installedCli = NodePath.join(toolsDir(), "dist", "cli.mjs");
  if (!NodeFS.existsSync(installedCli)) {
    row("installed cli", `not installed (${installedCli})`);
  } else {
    const head = NodeFS.readFileSync(installedCli, "utf8").slice(0, 400);
    const version = /personal-memory-cli (\S+)/.exec(head)?.[1] ?? "unknown";
    if (version === VERSION || VERSION === "dev")
      row("installed cli", `${version} (${installedCli})`);
    else warn("installed cli", `${version} differs from this build ${VERSION} (${installedCli})`);
  }
  return problems === 0 ? 0 : 1;
};

const downloadModel = async () => {
  const { backfillEmbeddings, createOnnxEmbedder } = await import("../embed-onnx/index.ts");
  const memoryPaths = paths();
  let last = -1;
  const embedder = await createOnnxEmbedder({
    modelsDir: memoryPaths.models,
    download: true,
    onProgress: (done, total) => {
      const percent = total > 0 ? Math.floor((done / total) * 100) : 0;
      if (percent !== last && percent % 10 === 0) err(`downloading model ${percent}%`);
      last = percent;
    },
  });
  if (embedder === null) {
    err(
      "onnxruntime-node is not installed, so embeddings are unavailable. Memory works without them.",
    );
    return 1;
  }
  const count = await withStore((store) => backfillEmbeddings(store, embedder));
  out(`Model ready (${embedder.model}); embedded ${count} items.`);
  return 0;
};

const help = () => {
  const lines = [
    `personal-memory ${VERSION}: one local memory for every coding agent.`,
    "",
    "Usage: cli.mjs <command> [options]   (cli.mjs <command> --help for details)",
    "",
    ...Object.entries(commands).map(([name, command]) => `  ${name.padEnd(12)} ${command.summary}`),
    "",
    `Data: ${paths().dir} (MEMORY_DIR or VIXI_MEMORY_DIR to override)`,
  ];
  out(lines.join("\n"));
};

export async function main(argv: ReadonlyArray<string>): Promise<number> {
  const [name, ...rest] = argv;
  if (name === undefined || name === "help" || name === "--help" || name === "-h") {
    help();
    return 0;
  }
  if (name === "--version" || name === "-v") {
    out(VERSION);
    return 0;
  }
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (command === undefined) {
    err(`Unknown command "${name}". Run with --help.`);
    return 2;
  }
  let parsed: { values: Values; positionals: Array<string> };
  try {
    parsed = NodeUtil.parseArgs({
      args: [...rest],
      options: { ...command.options, help: { type: "boolean", short: "h" } },
      allowPositionals: true,
      allowNegative: true,
      strict: true,
    }) as { values: Values; positionals: Array<string> };
  } catch (error) {
    err(
      `${error instanceof Error ? error.message : String(error)}\nUsage: cli.mjs ${command.usage}`,
    );
    return 2;
  }
  if (parsed.values.help === true) {
    out(`Usage: cli.mjs ${command.usage}\n\n${command.summary}`);
    return 0;
  }
  try {
    return (await command.run(parsed.values, parsed.positionals)) ?? 0;
  } catch (error) {
    if (name === "primer" && parsed.values.hook === true) return 0;
    err(
      error instanceof MemoryInputError || error instanceof Error ? error.message : String(error),
    );
    return 1;
  }
}

const isEntry = (() => {
  try {
    return NodeFS.realpathSync(process.argv[1] ?? "") === NodeFS.realpathSync(self());
  } catch {
    return false;
  }
})();

if (isEntry) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
