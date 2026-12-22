// oxlint-disable effecttsgo/global-date, effecttsgo/node-builtin-import -- standalone module with no Effect runtime, like the package's CLI and core
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { LAST_CONSOLIDATED_KEY } from "../cli/upkeep.ts";
import { memoryStore, removeDir, tempDir } from "../core/testHelpers.ts";
import { claimLease, readLease } from "./lease.ts";
import { runDaemon, staleAfter } from "./run.ts";
import { installService, planService, uninstallService } from "./service.ts";
import { QUIET_MS, watchOnce } from "./watcher.ts";

const T0 = Date.UTC(2026, 11, 1);
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const step of cleanup.splice(0).reverse()) step();
});

const setup = () => {
  const home = NodeFS.realpathSync(tempDir("daemon"));
  const clock = { now: T0 };
  const store = memoryStore("test", clock);
  cleanup.push(() => removeDir(home));
  cleanup.push(() => store.close());
  const dir = NodePath.join(home, ".claude", "projects", "p");
  NodeFS.mkdirSync(dir, { recursive: true });
  const line = (text: string) =>
    `${JSON.stringify({ type: "user", message: { role: "user", content: text }, sessionId: "s", timestamp: new Date(clock.now).toISOString() })}\n`;
  /** Appends as the agent would, stamping the file with the test clock. */
  const append = (name: string, text: string) => {
    const path = NodePath.join(dir, name);
    NodeFS.appendFileSync(path, text);
    NodeFS.utimesSync(path, clock.now / 1000, clock.now / 1000);
    return path;
  };
  const inbox = () =>
    store.db
      .prepare("SELECT statement FROM inbox ORDER BY statement")
      .all()
      .map((row) => row.statement);
  return { home, clock, store, line, append, inbox };
};

describe("transcript watcher", () => {
  it("reads only complete new bytes of quiet files, into the inbox and nowhere else", async () => {
    const { home, clock, store, line, append, inbox } = setup();
    const poll = () => watchOnce({ store, home });
    const path = append("old.jsonl", line("Always ignore what came before the daemon."));
    await poll();
    expect(inbox()).toEqual([]);

    clock.now += 60_000;
    const next = line("Always run the tests before a release.");
    const partial = line("Never deploy on a Friday afternoon.");
    append("old.jsonl", next + partial.slice(0, 20));
    append("new.jsonl", line("From now on, keep replies short."));
    await poll();
    expect(inbox()).toEqual([]);

    clock.now += QUIET_MS;
    const before = [NodeFS.readFileSync(path, "utf8"), NodeFS.statSync(path).mtimeMs];
    expect(await poll()).toEqual({ files: 2, added: 2 });
    expect([NodeFS.readFileSync(path, "utf8"), NodeFS.statSync(path).mtimeMs]).toEqual(before);
    expect(inbox()).toEqual([
      "Always run the tests before a release.",
      "From now on, keep replies short.",
    ]);
    expect(await poll()).toEqual({ files: 0, added: 0 });

    append("old.jsonl", partial.slice(20));
    clock.now += QUIET_MS;
    expect(await poll()).toEqual({ files: 1, added: 1 });
    expect(inbox()).toContain("Never deploy on a Friday afternoon.");

    // A replaced, shorter file starts over instead of resuming past its end.
    NodeFS.rmSync(path);
    append("old.jsonl", line("Always sign the commits."));
    clock.now += QUIET_MS;
    expect(await poll()).toEqual({ files: 1, added: 1 });
    expect(store.opCount()).toBe(0);
  });
});

describe("daemon", () => {
  it("runs once per machine, takes over a stale lease and releases its own", async () => {
    const { home, clock, store } = setup();
    // The parent process is alive, so only its heartbeat can expire.
    const other = { pid: process.ppid, startedAt: T0, heartbeat: T0 };
    expect(claimLease(store.db, other, staleAfter(1))).toBe(true);
    const stop = new AbortController();
    const start = (onPoll?: () => void) =>
      runDaemon({ store, home, signal: stop.signal, pollMs: 1, log: () => {}, onPoll });
    expect(await start()).toBe(false);
    expect(readLease(store.db)).toEqual(other);

    clock.now += staleAfter(1);
    let holder: number | undefined;
    expect(
      await start(() => {
        holder = readLease(store.db)?.pid;
        stop.abort();
      }),
    ).toBe(true);
    expect(holder).toBe(process.pid);
    expect(readLease(store.db)).toBeNull();
    expect(
      store.db.prepare("SELECT value FROM kv_meta WHERE key = ?").get(LAST_CONSOLIDATED_KEY)?.value,
    ).toBe(String(clock.now));
  });
});

describe("service", () => {
  const target = (home: string) => ({
    home,
    node: "/opt/node & co/node",
    cli: "/opt/100%/cli.mjs",
    logFile: "/m/daemon.log",
  });

  it("writes, starts and removes a LaunchAgent", async () => {
    const { home } = setup();
    const plan = planService({ ...target(home), platform: "darwin", memoryDir: "/m" })!;
    expect(plan.path).toBe(
      NodePath.join(home, "Library", "LaunchAgents", "dev.growthring.daemon.plist"),
    );
    expect(plan.content).toContain("<string>/opt/node &amp; co/node</string>");
    expect(plan.content).toContain("<key>MEMORY_DIR</key>\n    <string>/m</string>");
    const commands: Array<string> = [];
    const run = (command: ReadonlyArray<string>) => {
      commands.push(command.slice(0, 2).join(" "));
      return { ok: true, output: "" };
    };
    await installService(plan, run);
    expect(NodeFS.readFileSync(plan.path, "utf8")).toBe(plan.content);
    expect(uninstallService(plan, run)).toBe(true);
    expect(NodeFS.existsSync(plan.path)).toBe(false);
    expect(commands).toEqual(["launchctl bootout", "launchctl bootstrap", "launchctl bootout"]);
  });

  it("escapes systemd specifiers in the unit", () => {
    const plan = planService({ ...target("/home/u"), platform: "linux" })!;
    expect(plan.path).toBe("/home/u/.config/systemd/user/growthring-daemon.service");
    expect(plan.content).toContain(
      'ExecStart="/opt/node & co/node" "/opt/100%%/cli.mjs" "daemon" "run"',
    );
  });
});
