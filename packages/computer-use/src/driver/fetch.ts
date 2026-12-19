import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { computerHome } from "../paths.ts";
import { CUA_DRIVER_ASSETS, CUA_DRIVER_URL_BASE, CUA_DRIVER_VERSION, platformKey } from "./pin.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

export function driverInstallDir(version = CUA_DRIVER_VERSION): string {
  return NodePath.join(computerHome(), "driver", version);
}

/** Download the pinned archive, verify its sha256, unpack it into ~/.vixi-computer/driver/<version>/. */
export async function fetchDriver(key = platformKey()): Promise<string> {
  const asset = CUA_DRIVER_ASSETS[key];
  if (!asset) throw new Error(`cua-driver has no build for ${key}`);
  const target = driverInstallDir();
  if (NodeFS.existsSync(target)) return target;
  const response = await fetch(`${CUA_DRIVER_URL_BASE}/${asset.file}`);
  if (!response.ok) throw new Error(`download failed: HTTP ${response.status} for ${asset.file}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const sum = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
  if (sum !== asset.sha256) throw new Error(`${asset.file}: sha256 ${sum} does not match the pin`);

  const staging = `${target}.partial-${process.pid}`;
  NodeFS.rmSync(staging, { recursive: true, force: true });
  NodeFS.mkdirSync(staging, { recursive: true });
  const archive = NodePath.join(staging, asset.file);
  NodeFS.writeFileSync(archive, bytes);
  // bsdtar (macOS, Windows 10+) also unpacks zip.
  await execFile("tar", [asset.file.endsWith(".zip") ? "-xf" : "-xzf", archive, "-C", staging]);
  NodeFS.rmSync(archive);
  if (process.platform === "darwin") {
    await execFile("xattr", ["-dr", "com.apple.quarantine", staging]).catch(() => undefined);
  }
  NodeFS.renameSync(staging, target);
  return target;
}

export interface DriverCommand {
  readonly command: string;
  /** macOS: the vendor-signed app bundle to start the driver daemon from, so TCC credits CuaDriver, not the terminal. */
  readonly appBundle?: string;
  readonly env: Record<string, string>;
}

function unpackedRoot(dir: string): string | undefined {
  if (!NodeFS.existsSync(dir)) return undefined;
  const sub = NodeFS.readdirSync(dir).find((name) => name.startsWith("cua-driver-rs-"));
  return sub ? NodePath.join(dir, sub) : undefined;
}

function isExecutable(path: string): boolean {
  try {
    NodeFS.accessSync(path, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Where cua-driver is: VIXI_CUA_DRIVER, then the fetched pin, then a system install. */
export function resolveDriverCommand(): DriverCommand | undefined {
  const env: Record<string, string> = {
    CUA_DRIVER_RS_TELEMETRY_ENABLED: "0",
    CUA_DRIVER_RS_UPDATE_CHECK: "0",
  };
  const override = process.env.VIXI_CUA_DRIVER;
  if (override) return { command: override, env };
  const root = unpackedRoot(driverInstallDir());
  if (process.platform === "darwin") {
    const bundles = [
      ...(root ? [NodePath.join(root, "CuaDriver.app")] : []),
      "/Applications/CuaDriver.app",
    ];
    for (const appBundle of bundles) {
      const command = NodePath.join(appBundle, "Contents", "MacOS", "cua-driver");
      if (isExecutable(command)) return { command, appBundle, env };
    }
    return undefined;
  }
  const exe = process.platform === "win32" ? "cua-driver.exe" : "cua-driver";
  if (root && NodeFS.existsSync(NodePath.join(root, exe))) {
    return { command: NodePath.join(root, exe), env };
  }
  return undefined;
}

/**
 * macOS: start the driver daemon through LaunchServices from its signed bundle (`open -a`). The daemon is then its own
 * responsible process, so Accessibility / Screen Recording are asked for and listed once, as CuaDriver. `cua-driver mcp`
 * started afterwards proxies to that daemon.
 */
export async function ensureMacDaemon(cmd: DriverCommand): Promise<void> {
  if (process.platform !== "darwin" || !cmd.appBundle) return;
  await execFile("open", ["-g", "-j", "-a", cmd.appBundle, "--args", "serve"]).catch(
    () => undefined,
  );
  // LaunchServices returns before the app finishes binding its socket; wait briefly for readiness.
  for (let attempt = 0; attempt < 10; attempt++) {
    const ready = await execFile(cmd.command, ["status"], { env: { ...process.env, ...cmd.env } })
      .then(() => true)
      .catch(() => false);
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}
