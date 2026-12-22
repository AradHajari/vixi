// Registers the stdio MCP server (and a session-start primer hook where the client has one) in each
// client's user config. Edits only our own entries; everything else in the file is kept.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const SERVER_NAME = "growthring";
/** What earlier versions registered; installing replaces it, uninstalling removes it. */
export const LEGACY_SERVER_NAME = "personal-memory";
const SERVER_NAMES: ReadonlyArray<string> = [SERVER_NAME, LEGACY_SERVER_NAME];

export const CLIENTS = [
  "claude",
  "claude-desktop",
  "codex",
  "cursor",
  "windsurf",
  "antigravity",
  "t3code",
] as const;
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

/** These get the primer from a hook or from the app itself, so the server must not add a second. */
const PRIMED_ELSEWHERE: ReadonlyArray<InstallClient> = ["claude", "cursor", "t3code"];

export const serverArgs = (target: InstallTarget, client: InstallClient) => [
  target.cli,
  "mcp",
  "--client",
  client,
  ...(PRIMED_ELSEWHERE.includes(client) ? ["--no-auto-primer"] : []),
];

const shellQuote = (value: string) =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

export type HookClient = Extract<InstallClient, "claude" | "cursor">;

export const hookCommand = (target: InstallTarget, client: HookClient) =>
  `${shellQuote(target.node)} ${shellQuote(target.cli)} primer --hook${client === "claude" ? "" : ` --client ${client}`}`;

/** Any earlier install of our hook, wherever the CLI lived then. */
const isOurHook = (command: unknown) =>
  typeof command === "string" && /cli\.mjs'? primer --hook(?: --client \w+)?$/.test(command);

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

/** Replaces our entry where it stands, under whichever name, keeping settings the user added to it. */
const setServer = (config: Json, entry: Json): boolean => {
  const servers = isRecord(config.mcpServers) ? config.mcpServers : {};
  const current = SERVER_NAMES.map((name) => servers[name]).find(isRecord) ?? {};
  const { command: _command, args: _args, type: _type, url: _url, ...extras } = current;
  const env = {
    ...(isRecord(entry.env) ? entry.env : {}),
    ...(isRecord(extras.env) ? extras.env : {}),
  };
  const next: Json = {
    ...entry,
    ...extras,
    ...(entry.env === undefined && extras.env === undefined ? {} : { env }),
  };
  const kept = Object.entries(servers);
  const at = kept.findIndex(([name]) => SERVER_NAMES.includes(name));
  const others = kept.filter(([name]) => !SERVER_NAMES.includes(name));
  others.splice(at < 0 ? others.length : at, 0, [SERVER_NAME, next]);
  const updated = Object.fromEntries(others);
  if (same(updated, servers)) return false;
  config.mcpServers = updated;
  return true;
};

const removeServer = (config: Json): boolean => {
  const { mcpServers } = config;
  if (!isRecord(mcpServers) || !SERVER_NAMES.some((name) => name in mcpServers)) return false;
  config.mcpServers = Object.fromEntries(
    Object.entries(mcpServers).filter(([name]) => !SERVER_NAMES.includes(name)),
  );
  return true;
};

const LEGACY_TOOL = new RegExp(`^mcp__${LEGACY_SERVER_NAME}(?=__|$)`);

/** Claude Code names tools after the server, so its permission rules have to follow the rename. */
const renamePermissions = (config: Json): boolean => {
  if (!isRecord(config.permissions)) return false;
  const renamed = Object.fromEntries(
    Object.entries(config.permissions).map(([key, rules]) => [
      key,
      Array.isArray(rules)
        ? rules.map((rule: unknown) =>
            typeof rule === "string" ? rule.replace(LEGACY_TOOL, `mcp__${SERVER_NAME}`) : rule,
          )
        : rules,
    ]),
  );
  if (same(renamed, config.permissions)) return false;
  config.permissions = renamed;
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

/** Cursor's `hooks.json` lists commands directly, under a schema version. */
const editCursorHooks = (config: Json, command: string | null): boolean => {
  const hooks = isRecord(config.hooks) ? config.hooks : {};
  const current = Array.isArray(hooks.sessionStart) ? hooks.sessionStart : [];
  const others = current.filter((hook) => !(isRecord(hook) && isOurHook(hook.command)));
  const next = command === null ? others : [...others, { command }];
  if (same(next, current)) return false;
  const { sessionStart: _old, ...rest } = hooks;
  config.version ??= 1;
  config.hooks = next.length === 0 ? rest : { ...rest, sessionStart: next };
  return true;
};

const tomlString = (value: string) => JSON.stringify(value);
const TABLE_HEADER = new RegExp(
  String.raw`^(\s*\[\s*mcp_servers\s*\.\s*)(?:${SERVER_NAMES.map((name) => `${name}|"${name}"`).join("|")})(?=\s*(?:\.|\]))`,
);
const ANY_HEADER = /^\s*\[/;
const OPEN_ARRAY = /=\s*\[[^\]]*$/;

/** Line range of the first `[mcp_servers.<ours>]` at or after `from` with its sub-tables, or null. */
const tomlBlock = (
  lines: ReadonlyArray<string>,
  from = 0,
): { start: number; end: number } | null => {
  const start = lines.findIndex((line, index) => index >= from && TABLE_HEADER.test(line));
  if (start < 0) return null;
  let end = start + 1;
  let inArray = false;
  while (end < lines.length) {
    const line = lines[end]!;
    if (!inArray && ANY_HEADER.test(line) && !TABLE_HEADER.test(line)) break;
    // The items of a multi-line array may look like headers.
    if (OPEN_ARRAY.test(line)) inArray = true;
    else if (line.includes("]")) inArray = false;
    end += 1;
  }
  while (end > start + 1 && lines[end - 1]!.trim() === "") end -= 1;
  return { start, end };
};

/** What the user added to our table (timeouts, `env`, tool approvals), without the lines we write. */
const tomlExtras = (block: ReadonlyArray<string>): ReadonlyArray<string> => {
  const extras: Array<string> = [];
  const headers = new Set([block[0]!.replace(TABLE_HEADER, `$1${SERVER_NAME}`).trim()]);
  let inMain = true;
  // Both names registered: the second table would repeat a header, which TOML rejects.
  let repeated = false;
  for (let index = 1; index < block.length; index += 1) {
    const line = block[index]!;
    if (TABLE_HEADER.test(line)) {
      const header = line.replace(TABLE_HEADER, `$1${SERVER_NAME}`);
      inMain = false;
      repeated = headers.has(header.trim());
      headers.add(header.trim());
      if (!repeated) extras.push(header);
      continue;
    }
    if (repeated) continue;
    if (inMain && /^\s*(?:command|args)\s*=/.test(line)) {
      if (OPEN_ARRAY.test(line)) while (!block[index]?.includes("]")) index += 1;
      continue;
    }
    extras.push(line);
  }
  while (extras.at(-1)?.trim() === "") extras.pop();
  return extras;
};

const codexChange = (path: string, block: string | null): FileChange | null => {
  const before = readText(path);
  const lines = (before ?? "").split("\n");
  const first = tomlBlock(lines);
  if (first === null) {
    if (block === null) return null;
    const head = (before ?? "").replace(/\s*$/, "");
    return { path, before, after: `${head === "" ? "" : `${head}\n\n`}${block}\n` };
  }
  const extras = tomlExtras(lines.slice(first.start, first.end));
  if (block !== null) {
    lines.splice(first.start, first.end - first.start, ...block.split("\n"), ...extras);
  }
  // Drop what is left: all of ours when uninstalling, a second registration when installing.
  let from = block === null ? 0 : tomlBlock(lines)!.end;
  for (let extra = tomlBlock(lines, from); extra !== null; extra = tomlBlock(lines, from)) {
    let { start } = extra;
    while (start > 0 && lines[start - 1]!.trim() === "") start -= 1;
    lines.splice(start, extra.end - start);
    from = Math.min(from, lines.length);
  }
  let after = lines.join("\n");
  if (!after.endsWith("\n")) after += "\n";
  return after === before ? null : { path, before, after };
};

const claudeDesktopConfig = (home: string, platform: NodeJS.Platform) =>
  NodePath.join(
    home,
    ...(platform === "darwin"
      ? ["Library", "Application Support"]
      : platform === "win32"
        ? ["AppData", "Roaming"]
        : [".config"]),
    "Claude",
    "claude_desktop_config.json",
  );

export const configPaths = (client: InstallClient, home: string): ReadonlyArray<string> => {
  switch (client) {
    case "claude":
      return [NodePath.join(home, ".claude.json"), NodePath.join(home, ".claude", "settings.json")];
    case "claude-desktop":
      return [claudeDesktopConfig(home, process.platform)];
    case "codex":
      return [NodePath.join(home, ".codex", "config.toml")];
    case "cursor":
      return [
        NodePath.join(home, ".cursor", "mcp.json"),
        NodePath.join(home, ".cursor", "hooks.json"),
      ];
    case "windsurf":
      return [NodePath.join(home, ".codeium", "windsurf", "mcp_config.json")];
    case "antigravity":
      return [NodePath.join(home, ".gemini", "config", "mcp_config.json")];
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
          jsonChange(second!, (config) => {
            const hooked = setHook(config, hookCommand(target, client));
            return renamePermissions(config) || hooked;
          }),
        ];
      case "codex":
        return [codexChange(first!, codexBlock(target))];
      case "cursor":
        return [
          jsonChange(first!, (config) => setServer(config, serverEntry(target, client))),
          jsonChange(second!, (config) => editCursorHooks(config, hookCommand(target, client))),
        ];
      case "claude-desktop":
      case "windsurf":
      case "antigravity":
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
        return [
          jsonChange(first!, removeServer),
          jsonChange(second!, (config) => editCursorHooks(config, null)),
        ];
      case "claude-desktop":
      case "windsurf":
      case "antigravity":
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

const jsonServers = (text: string): Json => {
  try {
    const config: unknown = JSON.parse(text);
    return isRecord(config) && isRecord(config.mcpServers) ? config.mcpServers : {};
  } catch {
    return {};
  }
};

/** Read-only: which clients already have our entry. `legacy` ones still use the old server name. */
export const detectInstalled = (
  home: string,
): ReadonlyArray<{ client: InstallClient; path: string; legacy: boolean }> =>
  CLIENTS.flatMap((client) =>
    configPaths(client, home).flatMap((path) => {
      const text = readText(path);
      if (text === null) return [];
      if (/(?:settings|hooks)\.json$/.test(path)) {
        return text.includes("primer --hook") ? [{ client, path, legacy: false }] : [];
      }
      const names =
        client === "codex"
          ? text.split("\n").flatMap((line) => TABLE_HEADER.exec(line)?.[0] ?? [])
          : Object.keys(jsonServers(text)).filter((name) => SERVER_NAMES.includes(name));
      if (names.length === 0) return [];
      return [{ client, path, legacy: names.some((name) => name.includes(LEGACY_SERVER_NAME)) }];
    }),
  );
