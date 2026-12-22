// oxlint-disable effecttsgo/node-builtin-import -- standalone module with no Effect runtime, like the package's CLI and core
// The per-user service that keeps `daemon run` alive: a LaunchAgent on macOS, a systemd user unit on Linux.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";

export const SERVICE_LABEL = "dev.growthring.daemon";
const SYSTEMD_UNIT = "growthring-daemon.service";

export interface ServiceTarget {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly node: string;
  readonly cli: string;
  readonly logFile: string;
  /** Set when the memory directory is not the default, which the service would otherwise use. */
  readonly memoryDir?: string | undefined;
}

export interface ServicePlan {
  readonly path: string;
  readonly content: string;
  /** Run before the file changes; the service may not be loaded, so failure is fine. */
  readonly unload: ReadonlyArray<ReadonlyArray<string>>;
  readonly load: ReadonlyArray<ReadonlyArray<string>>;
}

export type RunCommand = (command: ReadonlyArray<string>) => {
  readonly ok: boolean;
  readonly output: string;
};

const xml = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const plist = (target: ServiceTarget) => {
  const strings = [target.node, target.cli, "daemon", "run"]
    .map((value) => `    <string>${xml(value)}</string>`)
    .join("\n");
  const environment =
    target.memoryDir === undefined
      ? ""
      : `  <key>EnvironmentVariables</key>
  <dict>
    <key>MEMORY_DIR</key>
    <string>${xml(target.memoryDir)}</string>
  </dict>
`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${SERVICE_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${strings}
  </array>
${environment}  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>60</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>LowPriorityIO</key>
  <true/>
  <key>StandardErrorPath</key>
  <string>${xml(target.logFile)}</string>
</dict>
</plist>
`;
};

/** systemd expands `%` specifiers and `$` variables inside quoted arguments too. */
const unitQuote = (value: string) =>
  `"${value.replace(/[\\"]/g, "\\$&").replaceAll("%", "%%").replaceAll("$", "$$$$")}"`;

const unit = (target: ServiceTarget) => `[Unit]
Description=GrowthRing memory daemon

[Service]
ExecStart=${[target.node, target.cli, "daemon", "run"].map(unitQuote).join(" ")}
${target.memoryDir === undefined ? "" : `Environment=${unitQuote(`MEMORY_DIR=${target.memoryDir}`)}\n`}Restart=on-failure
RestartSec=60
Nice=10

[Install]
WantedBy=default.target
`;

/** Null on platforms without a service manager we know; `daemon run` still works there. */
export const planService = (target: ServiceTarget): ServicePlan | null => {
  if (target.platform === "darwin") {
    const path = NodePath.join(target.home, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`);
    const domain = `gui/${process.getuid?.() ?? 0}`;
    return {
      path,
      content: plist(target),
      unload: [["launchctl", "bootout", `${domain}/${SERVICE_LABEL}`]],
      load: [["launchctl", "bootstrap", domain, path]],
    };
  }
  if (target.platform === "linux") {
    return {
      path: NodePath.join(target.home, ".config", "systemd", "user", SYSTEMD_UNIT),
      content: unit(target),
      unload: [["systemctl", "--user", "disable", "--now", SYSTEMD_UNIT]],
      load: [
        ["systemctl", "--user", "daemon-reload"],
        ["systemctl", "--user", "enable", "--now", SYSTEMD_UNIT],
      ],
    };
  }
  return null;
};

export const runCommand: RunCommand = ([command = "", ...args]) => {
  const result = NodeChildProcess.spawnSync(command, args, { encoding: "utf8" });
  return {
    ok: result.status === 0,
    output: result.error?.message ?? `${result.stdout}${result.stderr}`.trim(),
  };
};

const LOAD_ATTEMPTS = 4;

/** Writes and starts the service. Rejects when it does not start. */
export const installService = async (
  plan: ServicePlan,
  run: RunCommand = runCommand,
): Promise<void> => {
  for (const command of plan.unload) run(command);
  NodeFS.mkdirSync(NodePath.dirname(plan.path), { recursive: true });
  NodeFS.writeFileSync(plan.path, plan.content, { mode: 0o644 });
  for (const command of plan.load) {
    for (let attempt = 1; ; attempt += 1) {
      const { ok, output } = run(command);
      if (ok) break;
      if (attempt === LOAD_ATTEMPTS) throw new Error(`${command.join(" ")} failed: ${output}`);
      // launchd unloads the previous service in the background and refuses a new one until then.
      await NodeTimersPromises.setTimeout(1_000);
    }
  }
};

/** Stops the service and removes its file; false when there was none. */
export const uninstallService = (plan: ServicePlan, run: RunCommand = runCommand): boolean => {
  if (!NodeFS.existsSync(plan.path)) return false;
  for (const command of plan.unload) run(command);
  NodeFS.rmSync(plan.path);
  return true;
};
