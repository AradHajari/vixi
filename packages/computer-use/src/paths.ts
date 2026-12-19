import * as NodeOS from "node:os";
import * as NodePath from "node:path";

/** Root of everything the daemon keeps on disk (driver, grants, audit log, lock, socket). */
export function computerHome(): string {
  return process.env.VIXI_COMPUTER_HOME ?? NodePath.join(NodeOS.homedir(), ".vixi-computer");
}
