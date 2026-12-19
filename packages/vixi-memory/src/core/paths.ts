import * as NodeOS from "node:os";
import * as NodePath from "node:path";

/** Where one person's memory lives on disk, shared by every app and agent on the machine. */
export interface MemoryPaths {
  readonly dir: string;
  readonly db: string;
  readonly ops: string;
  readonly vault: string;
  readonly models: string;
  readonly config: string;
  readonly vaultKey: string;
}

export const memoryPathsFor = (dir: string): MemoryPaths => ({
  dir,
  db: NodePath.join(dir, "memory.db"),
  ops: NodePath.join(dir, "ops"),
  vault: NodePath.join(dir, "vault"),
  models: NodePath.join(dir, "models"),
  config: NodePath.join(dir, "config.json"),
  vaultKey: NodePath.join(dir, "vault.key"),
});

/**
 * `MEMORY_DIR`, then `VIXI_MEMORY_DIR`, then `~/.memory`. Product-neutral on purpose: Vixi,
 * T3 Code, Claude Code, Codex and the rest all open the same database.
 */
export const resolveMemoryDir = (
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = NodeOS.homedir(),
): string => {
  const configured = env.MEMORY_DIR?.trim() || env.VIXI_MEMORY_DIR?.trim();
  if (configured) return NodePath.resolve(configured.replace(/^~(?=$|\/)/, home));
  return NodePath.join(home, ".memory");
};

export const resolveMemoryPaths = (
  env: Readonly<Record<string, string | undefined>> = process.env,
  home?: string,
): MemoryPaths => memoryPathsFor(resolveMemoryDir(env, home));
