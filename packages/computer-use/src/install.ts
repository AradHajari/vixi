// `vixi-computer install`: register the stdio MCP server with agents that read a user MCP config.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export const MCP_ENTRY = { command: "npx", args: ["-y", "@vixi/computer-use", "mcp"] } as const;
const NAME = "vixi-computer";

/** Add the server under `mcpServers` in a T3 Code / Vixi settings.json, keeping everything else. */
export function addToSettings(path: string): boolean {
  let settings: Record<string, unknown> = {};
  try {
    settings = JSON.parse(NodeFS.readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
  }
  const servers = { ...(settings.mcpServers as Record<string, unknown> | undefined) };
  if (servers[NAME]) return true;
  servers[NAME] = MCP_ENTRY;
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, `${JSON.stringify({ ...settings, mcpServers: servers }, null, 2)}\n`);
  return true;
}

export function install(options: { readonly write?: boolean } = {}): string {
  const lines: string[] = [];
  if (options.write) {
    const home = NodeOS.homedir();
    for (const dir of [".t3", ".vixi"]) {
      const userdata = NodePath.join(home, dir, "userdata");
      if (!NodeFS.existsSync(userdata)) continue;
      const settings = NodePath.join(userdata, "settings.json");
      lines.push(
        addToSettings(settings)
          ? `Added ${NAME} to ${settings} (restart T3 Code / Vixi if it was running)`
          : `Skipped ${settings}: not valid JSON`,
      );
    }
    lines.push("");
  } else {
    lines.push(
      "Register in T3 Code via Settings → Tools or `t3_mcp_server_update` (or pass --write while T3 Code is closed).",
      "",
    );
  }
  const args = MCP_ENTRY.args.join(" ");
  lines.push(
    "CLI registration:",
    `  claude mcp add --scope user ${NAME} -- ${MCP_ENTRY.command} ${args}`,
    `  codex mcp add ${NAME} -- ${MCP_ENTRY.command} ${args}`,
    "",
    "Any MCP client (JSON):",
    JSON.stringify({ mcpServers: { [NAME]: MCP_ENTRY } }, null, 2),
  );
  return lines.join("\n");
}
