import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { openNodeSqlite } from "../core/adapters/nodeSqlite.ts";
import { MemoryStore } from "../core/store.ts";
import { distinctStatement } from "../core/testHelpers.ts";
import { memoryTools } from "./tools.ts";

const PACKAGE = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "../..");

const temps: Array<string> = [];
const tempDir = () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "memory-mcp-"));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of temps.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

type Response = { id: number; result?: Record<string, unknown>; error?: { message: string } };

/** Spawns the stdio server against temp HOME and MEMORY_DIR; `call` sends one request and awaits its answer. */
const spawnServer = (
  entry: string,
  extraArgs: ReadonlyArray<string> = [],
  home: string = tempDir(),
) => {
  const child = NodeChildProcess.spawn(
    process.execPath,
    [entry, "mcp", "--client", "test", ...extraArgs],
    {
      cwd: home,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        MEMORY_DIR: NodePath.join(home, "memory"),
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const pending = new Map<
    number,
    { resolve: (response: Response) => void; reject: (error: Error) => void }
  >();
  let buffer = "";
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    let index: number;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const response = JSON.parse(buffer.slice(0, index)) as Response;
      buffer = buffer.slice(index + 1);
      pending.get(response.id)?.resolve(response);
      pending.delete(response.id);
    }
  });
  child.on("exit", (code) => {
    for (const waiter of pending.values()) waiter.reject(new Error(`exited ${code}: ${stderr}`));
  });
  let nextId = 1;
  const call = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Response>((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const tool = async (name: string, args: Record<string, unknown>) => {
    const response = await call("tools/call", { name, arguments: args });
    const result = response.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
    };
    return result;
  };
  const close = () =>
    new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      child.stdin.end();
    });
  return {
    call,
    tool,
    close,
    home,
    notify: (method: string) =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`),
  };
};

const MEMORY_TOOLS = [
  "memory_recall",
  "memory_remember",
  "memory_correct",
  "memory_forget",
  "memory_explain",
  "memory_primer",
  "memory_open_ui",
];

const MAIN = NodePath.join(PACKAGE, "src/cli/main.ts");

const initialize = async (server: ReturnType<typeof spawnServer>, client = "test") => {
  const { result } = await server.call("initialize", { clientInfo: { name: client } });
  return result?.instructions as string;
};

describe("auto-primer", () => {
  /** A home whose memory holds a pinned secret, a repo rule and more pins than a primer fits. */
  const seededHome = () => {
    const home = tempDir();
    const repo = NodePath.join(home, "widgets");
    NodeFS.mkdirSync(NodePath.join(repo, ".git"), { recursive: true });
    const store = MemoryStore.open({
      storage: openNodeSqlite(NodePath.join(home, "memory", "memory.db")),
    });
    const pin = { origin: "user", pin: true } as const;
    store.remember({ ...pin, statement: "Private diagnosis nobody may see", sensitivity: 2 }, {});
    store.remember(
      { ...pin, statement: "Widgets ships from the release branch", scope: "repo" },
      { cwd: repo },
    );
    for (let index = 0; index < 9; index += 1) {
      const filler = distinctStatement(index).repeat(8).slice(0, 180);
      store.remember({ ...pin, statement: filler, scope: "personal" }, {});
    }
    store.close();
    return { home, repo };
  };

  it("freezes instructions of at most 2,000 characters for the process lifetime", async () => {
    const { home, repo } = seededHome();
    const server = spawnServer(MAIN, ["--cwd", repo], home);
    try {
      const first = await initialize(server);
      expect(first.length).toBeLessThanOrEqual(2_000);
      expect(first.length).toBeGreaterThan(1_000);
      // Codex keeps the first 512 characters: the whole guidance has to be in them.
      expect(first.slice(0, 512)).toContain("the user's current words win.");
      expect(first).toContain("Widgets ships from the release branch");
      expect(first).toMatch(/<\/memory_context>$/);
      expect(first).not.toContain("diagnosis");
      await server.tool("memory_remember", {
        statement: "Name the user prefers is Zed",
        pin: true,
      });
      expect(await initialize(server)).toBe(first);
    } finally {
      await server.close();
    }
  });

  it("gives personal memory only when started in the home directory", async () => {
    const { home } = seededHome();
    const server = spawnServer(MAIN, ["--cwd", home], home);
    try {
      const instructions = await initialize(server);
      expect(instructions).toContain("<memory_context>");
      expect(instructions).not.toContain("Widgets");
    } finally {
      await server.close();
    }
  });

  it("adds the primer to the first tool result only for clients that may ignore instructions", async () => {
    const { home, repo } = seededHome();
    const primers = async (client: string, args: ReadonlyArray<string>) => {
      const server = spawnServer(MAIN, ["--cwd", repo, ...args], home);
      try {
        const instructions = await initialize(server, client);
        const results = [
          await server.tool("memory_forget", { targetIdOrQuery: "nothing like this" }),
          await server.tool("memory_recall", { query: "release" }),
          await server.tool("memory_recall", { query: "release" }),
        ];
        return {
          instructions: instructions.includes("<memory_context>"),
          results: results.map((result) => result.structuredContent?.sessionPrimer !== undefined),
        };
      } finally {
        await server.close();
      }
    };
    const [unknown, codex, off] = await Promise.all([
      primers("windsurf", []),
      primers("codex-mcp-client", []),
      primers("windsurf", ["--no-auto-primer"]),
    ]);
    expect(unknown).toEqual({ instructions: true, results: [false, true, false] });
    expect(codex).toEqual({ instructions: true, results: [false, false, false] });
    expect(off).toEqual({ instructions: false, results: [false, false, false] });
  });
});

describe("memory_remember", () => {
  it("reports a rejected statement as an answer, not an error to retry", async () => {
    const seen: Array<unknown> = [];
    const store = {
      remember: (input: unknown) => {
        seen.push(input);
        return { status: "rejected", reason: "transient_task" };
      },
    } as unknown as MemoryStore;
    const tools = memoryTools({
      store,
      context: {},
      onWrite: () => {},
      openUi: async () => ({ url: "", opened: false }),
    });
    const result = await tools
      .find((tool) => tool.name === "memory_remember")!
      .run({ statement: "Currently fixing PR #12", explicit: true });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      status: "rejected",
      reason: "transient_task",
      message: expect.stringContaining("Do not retry"),
    });
    expect(seen).toMatchObject([{ explicit: true }]);
  });
});

describe("stdio MCP server", () => {
  it("remembers, recalls, explains without writing, and serves the primer", async () => {
    const server = spawnServer(NodePath.join(PACKAGE, "src/cli/main.ts"));
    try {
      const init = await server.call("initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "test", version: "0" },
      });
      expect(init.result?.protocolVersion).toBe("2025-03-26");
      server.notify("notifications/initialized");

      const list = await server.call("tools/list");
      const names = (list.result!.tools as Array<{ name: string }>).map((tool) => tool.name);
      expect(names).toEqual(MEMORY_TOOLS);

      const saved = await server.tool("memory_remember", {
        statement: "The user prefers pnpm over npm for every project",
        pin: true,
      });
      expect(saved.isError).toBeUndefined();
      const memory = (saved.structuredContent as { memory: { id: string; text: string } }).memory;

      const recalled = await server.tool("memory_recall", { query: "which package manager pnpm" });
      const ids = (recalled.structuredContent as { memories: Array<{ id: string }> }).memories.map(
        (item) => item.id,
      );
      expect(ids).toContain(memory.id);

      const opsBefore = await opCount(server.home);
      const explained = await server.tool("memory_explain", {
        query: "pnpm",
        whyNot: memory.id,
      });
      expect((explained.structuredContent as { dryRun: boolean }).dryRun).toBe(true);
      expect(await opCount(server.home)).toBe(opsBefore);

      const primer = await server.call("resources/read", { uri: "memory://primer" });
      const contents = primer.result?.contents as Array<{ text: string }>;
      expect(contents[0]?.text).toContain("pnpm");

      const ui = await server.tool("memory_open_ui", { open: false });
      const link = (ui.structuredContent as { url: string }).url;
      expect(link).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/exchange\?code=[\w-]+$/);
      expect(JSON.stringify(ui)).not.toMatch(/token/i);
      const first = await fetch(link, { redirect: "manual" });
      expect(first.status).toBe(303);
      expect(first.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Strict/);
      expect((await fetch(link, { redirect: "manual" })).status).toBe(403);

      const bad = await server.tool("memory_forget", { targetIdOrQuery: "nothing like this" });
      expect(bad.isError).toBe(true);
      const unknown = await server.call("tools/call", { name: "nope", arguments: {} });
      expect(unknown.error?.message).toMatch(/Unknown tool/);
    } finally {
      await server.close();
    }
  });

  it("adds OpenMemory-compatible tools that never delete without confirmation", async () => {
    const server = spawnServer(NodePath.join(PACKAGE, "src/cli/main.ts"), [
      "--compat",
      "openmemory",
    ]);
    try {
      await server.call("initialize", { protocolVersion: "2025-06-18" });
      const list = await server.call("tools/list");
      const names = (list.result!.tools as Array<{ name: string }>).map((tool) => tool.name);
      expect(names).toEqual([
        ...MEMORY_TOOLS,
        "add_memories",
        "search_memory",
        "list_memories",
        "delete_all_memories",
      ]);
      await server.tool("add_memories", { text: "Always run the linter before committing" });
      const refused = await server.tool("delete_all_memories", {});
      expect(refused.isError).toBe(true);
      const listed = await server.tool("list_memories", {});
      expect((listed.structuredContent as { results: Array<unknown> }).results).toHaveLength(1);
      const archived = await server.tool("delete_all_memories", { confirm: true });
      expect(archived.content[0]?.text).toMatch(/Archived 1 /);
      const after = await server.tool("list_memories", {});
      expect((after.structuredContent as { results: Array<unknown> }).results).toHaveLength(0);
    } finally {
      await server.close();
    }
  });
});

const opCount = async (home: string) => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(NodePath.join(home, "memory", "memory.db"), { readOnly: true });
  const row = db.prepare("SELECT COUNT(*) AS n FROM op").get() as { n: number };
  db.close();
  return Number(row.n);
};

describe("bundled CLI", () => {
  it("builds dist/cli.mjs that answers initialize and tools/list, and installs into a dir", async () => {
    const target = tempDir();
    NodeChildProcess.execFileSync(
      process.execPath,
      ["scripts/build.mjs", "--cli-only", "--install", target],
      { cwd: PACKAGE, env: { PATH: process.env.PATH, HOME: tempDir() }, stdio: "pipe" },
    );
    const installed = NodePath.join(target, "dist", "cli.mjs");
    expect(NodeFS.readFileSync(installed, "utf8")).toMatch(
      /^#!\/usr\/bin\/env node\n\/\/ (?:growthring|personal-memory)-cli /,
    );
    const server = spawnServer(installed);
    try {
      const init = await server.call("initialize", { protocolVersion: "2024-11-05" });
      expect(init.result?.serverInfo).toMatchObject({ name: "growthring" });
      const list = await server.call("tools/list");
      expect((list.result!.tools as Array<unknown>).length).toBe(MEMORY_TOOLS.length);
    } finally {
      await server.close();
    }
  });
});
