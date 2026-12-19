// Registers the stdio MCP server (and Claude Code's SessionStart primer hook) in each client's user config.
// Edits only our own `personal-memory` entries; everything else in the file is kept.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const SERVER_NAME = "personal-memory";
export const CLIENTS = ["claude", "codex", "cursor", "windsurf", "t3code"] as const;
export type InstallClient = (typeof CLIENTS)[number];

export interface InstallTarget {
  readonly home: string;
  readonly node: string;
  readonly cli: string;
}

export interface FileChange {
  readonly path: string;
  readonly before: string | null;
  readonly after: string;
}

type Json = Record<string, unknown>;

export const isInstallClient = (value: string): value is InstallClient =>
  (CLIENTS as ReadonlyArray<string>).includes(value);

export const serverArgs = (target: InstallTarget, client: InstallClient) => [
  target.cli,
  "mcp",
  "--client",
  client,
];

const shellQuote = (value: string) =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

export const hookCommand = (target: InstallTarget) =>
  `${shellQuote(target.node)} ${shellQuote(target.cli)} primer --hook`;

/** Any earlier install of our hook, wherever the CLI lived then. */
const isOurHook = (command: unknown) =>
  typeof command === "string" && /cli\.mjs'? primer --hook$/.test(command);

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readText = (path: string): string | null => {
  try {
    return NodeFS.readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
};

const parseJson = (path: string, text: string | null): Json => {
  if (text === null || text.trim() === "") return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${path} is not valid JSON; fix it by hand first. Nothing was changed.`);
  }
  if (!isRecord(value)) throw new Error(`${path} is not a JSON object. Nothing was changed.`);
  return value;
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const jsonChange = (path: string, edit: (config: Json) => boolean): FileChange | null => {
  const before = readText(path);
  const config = parseJson(path, before);
  if (!edit(config)) return null;
  return { path, before, after: `${JSON.stringify(config, null, 2)}\n` };
};

const setServer = (config: Json, entry: Json): boolean => {
  const servers = isRecord(config.mcpServers) ? config.mcpServers : {};
  if (same(servers[SERVER_NAME], entry)) return false;
  config.mcpServers = { ...servers, [SERVER_NAME]: entry };
  return true;
};

const removeServer = (config: Json): boolean => {
  if (!isRecord(config.mcpServers) || !(SERVER_NAME in config.mcpServers)) return false;
  const { [SERVER_NAME]: _removed, ...rest } = config.mcpServers;
  config.mcpServers = rest;
  return true;
};

const hookGroups = (config: Json): Array<Json> => {
  const hooks = isRecord(config.hooks) ? config.hooks : {};
  return Array.isArray(hooks.SessionStart) ? hooks.SessionStart.filter(isRecord) : [];
};

const setHook = (config: Json, command: string): boolean => {
  const groups = hookGroups(config);
  const ours = groups.flatMap((group) =>
    Array.isArray(group.hooks)
      ? group.hooks.filter((hook) => isRecord(hook) && isOurHook(hook.command))
      : [],
  );
  if (ours.length === 1 && isRecord(ours[0]) && ours[0].command === command) return false;
  const kept = removeHooks(groups);
  const hooks = isRecord(config.hooks) ? config.hooks : {};
  config.hooks = {
    ...hooks,
    SessionStart: [...kept, { hooks: [{ type: "command", command, timeout: 10 }] }],
  };
  return true;
};

const removeHooks = (groups: ReadonlyArray<Json>): Array<Json> =>
  groups.flatMap((group) => {
    if (!Array.isArray(group.hooks)) return [group];
    const rest = group.hooks.filter((hook) => !(isRecord(hook) && isOurHook(hook.command)));
    if (rest.length === group.hooks.length) return [group];
    return rest.length === 0 ? [] : [{ ...group, hooks: rest }];
  });

const unsetHook = (config: Json): boolean => {
  const groups = hookGroups(config);
  const kept = removeHooks(groups);
  if (kept.length === groups.length && same(kept, groups)) return false;
  const { SessionStart: _old, ...otherHooks } = isRecord(config.hooks) ? config.hooks : {};
  const hooks = kept.length === 0 ? otherHooks : { ...otherHooks, SessionStart: kept };
  if (Object.keys(hooks).length === 0) delete config.hooks;
  else config.hooks = hooks;
  return true;
};

const tomlString = (value: string) => JSON.stringify(value);
const TABLE_HEADER =
  /^\s*\[\s*mcp_servers\s*\.\s*(?:personal-memory|"personal-memory")\s*(?:\.|\])/;

/** Line range of `[mcp_servers.personal-memory]` and its sub-tables, or null. */
const tomlBlock = (lines: ReadonlyArray<string>): { start: number; end: number } | null => {
  const start = lines.findIndex((line) => TABLE_HEADER.test(line));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !(/^\s*\[/.test(lines[end]!) && !TABLE_HEADER.test(lines[end]!))) {
    end += 1;
  }
  while (end > start + 1 && lines[end - 1]!.trim() === "") end -= 1;
  return { start, end };
};

const codexChange = (path: string, block: string | null): FileChange | null => {
  const before = readText(path);
  const lines = (before ?? "").split("\n");
  const found = tomlBlock(lines);
  let after: string;
  if (found === null) {
    if (block === null) return null;
    const head = (before ?? "").replace(/\s*$/, "");
    after = `${head === "" ? "" : `${head}\n\n`}${block}\n`;
  } else {
    const current = lines.slice(found.start, found.end).join("\n");
    if (current === block) return null;
    let start = found.start;
    if (block === null) while (start > 0 && lines[start - 1]!.trim() === "") start -= 1;
    const tail = lines.slice(found.end);
    after = [...lines.slice(0, start), ...(block === null ? [] : [block]), ...tail].join("\n");
    if (!after.endsWith("\n")) after += "\n";
  }
  return after === before ? null : { path, before, after };
};

export const configPaths = (client: InstallClient, home: string): ReadonlyArray<string> => {
  switch (client) {
    case "claude":
      return [NodePath.join(home, ".claude.json"), NodePath.join(home, ".claude", "settings.json")];
    case "codex":
      return [NodePath.join(home, ".codex", "config.toml")];
    case "cursor":
      return [NodePath.join(home, ".cursor", "mcp.json")];
    case "windsurf":
      return [NodePath.join(home, ".codeium", "windsurf", "mcp_config.json")];
    case "t3code":
      return [];
  }
};

export const serverEntry = (target: InstallTarget, client: InstallClient): Json =>
  client === "claude"
    ? { type: "stdio", command: target.node, args: serverArgs(target, client), env: {} }
    : { command: target.node, args: serverArgs(target, client) };

export const codexBlock = (target: InstallTarget) =>
  [
    `[mcp_servers.${SERVER_NAME}]`,
    `command = ${tomlString(target.node)}`,
    `args = [${serverArgs(target, "codex").map(tomlString).join(", ")}]`,
  ].join("\n");

/** What `install` would write. Empty when everything is already in place. */
export const planInstall = (
  client: InstallClient,
  target: InstallTarget,
): ReadonlyArray<FileChange> => {
  const [first, second] = configPaths(client, target.home);
  const changes = (() => {
    switch (client) {
      case "claude":
        return [
          jsonChange(first!, (config) => setServer(config, serverEntry(target, client))),
          jsonChange(second!, (config) => setHook(config, hookCommand(target))),
        ];
      case "codex":
        return [codexChange(first!, codexBlock(target))];
      case "cursor":
      case "windsurf":
        return [jsonChange(first!, (config) => setServer(config, serverEntry(target, client)))];
      case "t3code":
        return [];
    }
  })();
  return changes.filter((change) => change !== null);
};

export const planUninstall = (client: InstallClient, home: string): ReadonlyArray<FileChange> => {
  const [first, second] = configPaths(client, home);
  const changes = (() => {
    switch (client) {
      case "claude":
        return [jsonChange(first!, removeServer), jsonChange(second!, unsetHook)];
      case "codex":
        return [codexChange(first!, null)];
      case "cursor":
      case "windsurf":
        return [jsonChange(first!, removeServer)];
      case "t3code":
        return [];
    }
  })();
  return changes.filter((change) => change !== null);
};

/** Backs each existing file up to `<file>.bak-<timestamp>`, then replaces it atomically. */
export const applyChanges = (changes: ReadonlyArray<FileChange>, now = new Date()) => {
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const backups: Array<string> = [];
  for (const change of changes) {
    NodeFS.mkdirSync(NodePath.dirname(change.path), { recursive: true });
    const mode = NodeFS.statSync(change.path, { throwIfNoEntry: false })?.mode;
    if (change.before !== null) {
      const backup = `${change.path}.bak-${stamp}`;
      NodeFS.copyFileSync(change.path, backup);
      backups.push(backup);
    }
    const temp = `${change.path}.tmp-${process.pid}`;
    NodeFS.writeFileSync(temp, change.after, { mode: mode === undefined ? 0o600 : mode & 0o777 });
    NodeFS.renameSync(temp, change.path);
  }
  return backups;
};

/** Changed lines with three lines of context; enough to review an entry edit. */
export const diff = (change: FileChange, maxLines = 120): string => {
  const a = change.before === null ? [] : change.before.replace(/\n$/, "").split("\n");
  const b = change.after.replace(/\n$/, "").split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail += 1;
  }
  const context = 3;
  const from = Math.max(0, head - context);
  const out = [
    `--- ${change.before === null ? "/dev/null" : change.path}`,
    `+++ ${change.path}`,
    `@@ -${from + 1} +${from + 1} @@`,
    ...a.slice(from, head).map((line) => ` ${line}`),
    ...a.slice(head, a.length - tail).map((line) => `-${line}`),
    ...b.slice(head, b.length - tail).map((line) => `+${line}`),
    ...b.slice(b.length - tail, b.length - tail + context).map((line) => ` ${line}`),
  ];
  if (out.length <= maxLines) return out.join("\n");
  // Re-serializing a large JSON config (escapes, spacing) can widen the hunk to most of the
  // file and push the added entry past the cut, so name what changed instead.
  const paths = changedJsonPaths(change.before, change.after);
  if (paths !== null) {
    return [
      `--- ${change.path}`,
      `+++ ${change.path}`,
      ...paths.map((path) => `~ ${path}`),
      `(${out.length - 3} lines differ in formatting; only the keys above change)`,
    ].join("\n");
  }
  return [...out.slice(0, maxLines), `… ${out.length - maxLines} more lines`].join("\n");
};

const changedJsonPaths = (before: string | null, after: string): ReadonlyArray<string> | null => {
  let a: unknown;
  let b: unknown;
  try {
    a = before === null ? {} : JSON.parse(before);
    b = JSON.parse(after);
  } catch {
    return null;
  }
  const paths: Array<string> = [];
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  const walk = (x: unknown, y: unknown, path: string, depth: number) => {
    if (JSON.stringify(x) === JSON.stringify(y)) return;
    if (depth < 3 && isObject(x) && isObject(y)) {
      for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
        walk(x[key], y[key], `${path}.${key}`, depth + 1);
      }
      return;
    }
    paths.push(
      `${path.slice(1)} ${x === undefined ? "added" : y === undefined ? "removed" : "changed"}`,
    );
  };
  walk(a, b, "", 0);
  return paths;
};

/** Read-only: which clients already have our entry. */
export const detectInstalled = (
  home: string,
): ReadonlyArray<{ client: InstallClient; path: string }> =>
  CLIENTS.flatMap((client) =>
    configPaths(client, home).flatMap((path) => {
      const text = readText(path);
      if (text === null) return [];
      const found =
        client === "codex"
          ? tomlBlock(text.split("\n")) !== null
          : path.endsWith("settings.json")
            ? text.includes("primer --hook")
            : (() => {
                try {
                  const config = JSON.parse(text) as unknown;
                  return (
                    isRecord(config) &&
                    isRecord(config.mcpServers) &&
                    SERVER_NAME in config.mcpServers
                  );
                } catch {
                  return false;
                }
              })();
      return found ? [{ client, path }] : [];
    }),
  );
