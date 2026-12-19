import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { applyChanges, diff, planInstall, planUninstall, type InstallTarget } from "./install.ts";
import { main } from "./main.ts";

const temps: Array<string> = [];
afterEach(() => {
  for (const dir of temps.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

const fakeHome = () => {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "memory-install-"));
  temps.push(home);
  return home;
};

const write = (path: string, text: string) => {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, text);
};
const readJson = (path: string) => JSON.parse(NodeFS.readFileSync(path, "utf8")) as Config;

interface Config {
  readonly numStartups?: number;
  readonly mcpServers: Record<string, { readonly command: string }>;
  readonly hooks: {
    readonly SessionStart: ReadonlyArray<{
      readonly hooks: ReadonlyArray<{ readonly command: string }>;
    }>;
  };
}

const target = (home: string): InstallTarget => ({
  home,
  node: "/usr/local/bin/node",
  cli: "/opt/memory/dist/cli.mjs",
});

describe("install", () => {
  it("previews without writing, then merges Claude entries once and uninstalls only ours", async () => {
    const home = fakeHome();
    const claudeJson = NodePath.join(home, ".claude.json");
    const settings = NodePath.join(home, ".claude", "settings.json");
    write(
      claudeJson,
      JSON.stringify({ numStartups: 3, mcpServers: { other: { command: "other" } } }, null, 2),
    );
    const otherHook = { hooks: [{ type: "command", command: "echo hi" }] };
    write(
      settings,
      JSON.stringify({ model: "opus", hooks: { SessionStart: [otherHook] } }, null, 2),
    );
    const before = [NodeFS.readFileSync(claudeJson, "utf8"), NodeFS.readFileSync(settings, "utf8")];

    const code = await main([
      "install",
      "--client",
      "claude",
      "--home",
      home,
      "--node",
      "/usr/local/bin/node",
      "--cli",
      "/opt/memory/dist/cli.mjs",
    ]);
    expect(code).toBe(0);
    expect([
      NodeFS.readFileSync(claudeJson, "utf8"),
      NodeFS.readFileSync(settings, "utf8"),
    ]).toEqual(before);

    const changes = planInstall("claude", target(home));
    expect(changes).toHaveLength(2);
    const backups = applyChanges(changes);
    expect(backups).toHaveLength(2);

    const config = readJson(claudeJson);
    expect(config.numStartups).toBe(3);
    expect(config.mcpServers.other).toEqual({ command: "other" });
    expect(config.mcpServers["personal-memory"]).toEqual({
      type: "stdio",
      command: "/usr/local/bin/node",
      args: ["/opt/memory/dist/cli.mjs", "mcp", "--client", "claude"],
      env: {},
    });
    const hooks = readJson(settings).hooks.SessionStart;
    expect(hooks[0]).toEqual(otherHook);
    expect(hooks).toHaveLength(2);
    expect(hooks[1]?.hooks[0]?.command).toBe(
      "/usr/local/bin/node /opt/memory/dist/cli.mjs primer --hook",
    );

    expect(planInstall("claude", target(home))).toEqual([]);

    applyChanges(planUninstall("claude", home));
    expect(readJson(claudeJson).mcpServers).toEqual({ other: { command: "other" } });
    expect(readJson(settings)).toEqual({ model: "opus", hooks: { SessionStart: [otherHook] } });
    expect(planUninstall("claude", home)).toEqual([]);
  });

  it("updates a stale personal-memory entry in place instead of adding another", () => {
    const home = fakeHome();
    const mcp = NodePath.join(home, ".cursor", "mcp.json");
    write(
      mcp,
      JSON.stringify({ mcpServers: { "personal-memory": { command: "old" }, keep: { url: "x" } } }),
    );
    applyChanges(planInstall("cursor", target(home)));
    const servers = readJson(mcp).mcpServers;
    expect(Object.keys(servers)).toEqual(["personal-memory", "keep"]);
    expect(servers["personal-memory"]?.command).toBe("/usr/local/bin/node");
  });

  it("names the changed keys when re-serializing a large config would bury the entry", () => {
    const home = fakeHome();
    const claudeJson = NodePath.join(home, ".claude.json");
    // Escaped non-ASCII, as Claude Code writes it, re-serializes on every line that holds it.
    const notes = Object.fromEntries(
      Array.from({ length: 200 }, (_, index) => [`note${index}`, "a \u2014 b"]),
    );
    write(claudeJson, JSON.stringify({ notes }, null, 2).replaceAll("\u2014", "\\u2014"));
    const [change] = planInstall("claude", target(home));
    const preview = diff(change!);
    expect(preview).toContain("~ mcpServers added");
    expect(preview).not.toContain("notes");
  });

  it("merges the Codex TOML table and removes only it", () => {
    const home = fakeHome();
    const toml = NodePath.join(home, ".codex", "config.toml");
    const original = [
      'model = "gpt-5"',
      "",
      "[mcp_servers.other]",
      'command = "other"',
      "",
      "[profiles.fast]",
      'model = "mini"',
      "",
    ].join("\n");
    write(toml, original);
    applyChanges(planInstall("codex", target(home)));
    const installed = NodeFS.readFileSync(toml, "utf8");
    expect(installed.startsWith(original.trimEnd())).toBe(true);
    expect(installed).toContain(
      '[mcp_servers.personal-memory]\ncommand = "/usr/local/bin/node"\nargs = ["/opt/memory/dist/cli.mjs", "mcp", "--client", "codex"]\n',
    );
    expect(planInstall("codex", target(home))).toEqual([]);

    applyChanges(planInstall("codex", { ...target(home), node: "/opt/node" }));
    const updated = NodeFS.readFileSync(toml, "utf8");
    expect(updated.match(/\[mcp_servers\.personal-memory\]/g)).toHaveLength(1);
    expect(updated).toContain('command = "/opt/node"');

    applyChanges(planUninstall("codex", home));
    expect(NodeFS.readFileSync(toml, "utf8")).toBe(original);
  });
});
