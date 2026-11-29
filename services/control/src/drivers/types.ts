// InstanceDriver (HANDOFF B2.7). v1 runs user instances as Docker Swarm services (DockerDriver); ContainerDriver
// (INSTANCE_DRIVER=container) runs them as plain containers and can hibernate them (gVisor checkpoint/restore,
// docs/runbooks/hibernate.md).

export interface InstanceSpec {
  userId: string;
  instanceId: string;
  serviceName: string;
  volumeName: string;
  image: string;
  /** Environment injected into the container (contains the instance token; never log it). */
  env: Record<string, string>;
}

export type DriverState = "running" | "starting" | "stopping" | "stopped" | "failed" | "missing";
export interface DriverStatus { state: DriverState; node: string | null; image: string | null; message?: string }

export interface InstanceDriver {
  readonly name: string;
  /** An instance that exited on its own (a crash, a dockerd restart) still holds something until stop() is called on it
   *  (the container driver's netns holder, a leftover snapshot). Control then calls stop() once it marks the row asleep. */
  readonly stopAfterExit?: boolean;
  /** Create the service (replicas 1). Idempotent: an existing service is updated and scaled to 1 instead. */
  create(spec: InstanceSpec): Promise<void | StartResult>;
  /** Merge `env` into the service env (token rotation) and scale to 1. */
  /** `image`, when given, replaces the service image (pinned to its current registry digest). */
  /** Drivers that can hibernate say how the instance came up (restored from a snapshot, or booted cold). */
  start(serviceName: string, env: Record<string, string>, image?: string, opts?: StartOptions): Promise<void | StartResult>;
  /** Scale to 0. The agent flushes on SIGTERM. `hibernate`: a driver that can, snapshots the sandbox instead (falls back to the stop). */
  stop(serviceName: string, opts?: { hibernate?: boolean }): Promise<void>;
  /** Drop the instance's hibernation snapshot, so its next start is a cold boot (restart, volume restored from a backup). */
  discardSnapshot?(serviceName: string): Promise<void>;
  /** Hibernation counters and snapshot disk use (admin capacity report). */
  hibernateStats?(): Promise<HibernateStats | null>;
  /** Remove the service. The named volume (user data) is kept. */
  destroy(serviceName: string): Promise<void>;
  /**
   * Delete the user's named volume (account deletion). Resolves only when the volume is gone, or (where a worker's
   * Docker socket cannot be reached) verified empty; throws otherwise, and the caller raises the purge alert. Call it
   * only once the instance's container has exited. Optional: without it the deletion raises an operator alert instead.
   */
  removeVolume?(volumeName: string, opts?: { attempts?: number; pollMs?: number }): Promise<void>;
  /** Worker memory: total RAM across schedulable workers and what running instances (of every environment) have reserved. null = unknown. */
  capacity?(): Promise<{ totalBytes: number; reservedBytes: number; holders?: Array<{ instanceId: string; state: string; bytes: number }> } | null>;
  /** Environment of the service spec as variable name -> value length (never the values), and how many times each name appears. null = unknown. */
  envShape?(serviceName: string): Promise<{ lengths: Record<string, number>; duplicates: string[] } | null>;
  /** Every service labelled as created by this environment (null = the driver cannot tell, so nothing may be swept). */
  listOwned?(): Promise<OwnedService[] | null>;
  /** Per-user data volumes on the workers that are not labelled as another environment's (null = the driver cannot tell, so nothing may be swept). */
  listOwnedVolumes?(): Promise<OwnedVolume[] | null>;
  /** Disk used by the given per-user volumes (bytes, by name) and the workers' filesystem (total/free bytes, smallest free).
   *  null = unknown. Docker on ext4 overlay2 has no per-volume quota, so the disk guard (services/disk-guard.ts) polls this. */
  volumeUsage?(volumeNames: string[]): Promise<{ bytes: Record<string, number>; fsTotalBytes: number; fsFreeBytes: number } | null>;
  status(serviceName: string): Promise<DriverStatus>;
  logs(serviceName: string, tail: number): Promise<string[]>;
  exec?(serviceName: string, cmd: string[]): Promise<{ exitCode: number; output: string }>;
}

/** A service this control instance's environment created (labelled `hermes.env=<its id>`); prod and staging share one swarm, so only these may ever be swept. */
export interface OwnedService { name: string; instanceId: string | null; userId: string | null; volume: string | null; replicas: number; updatedAt: number }

/** A per-user data volume on a worker. `labelled`: it carries this environment's `hermes.env` label; false = the label could not be read (never another environment's). */
export interface OwnedVolume { name: string; labelled: boolean }

export class DriverNotFound extends Error {}

export interface StartOptions {
  /** Never restore a snapshot: boot cold (restore watchdog, restart). */
  cold?: boolean;
}
/** How a start went: `restore` = resumed from a hibernation snapshot; `cold` = a boot, with the reason a restore was not used. */
export interface StartResult { mode: "cold" | "restore"; fallback?: string; restoreMs?: number }

export interface HibernateStats {
  enabled: boolean;
  /** Wakes since this control process started, by how they came up, and why a restore was not used. */
  wakes: { restore: number; cold: number; fallback: Record<string, number> };
  /** Sleeps: snapshotted, or stopped the normal way (with why). */
  sleeps: { hibernated: number; stopped: number; skipped: Record<string, number> };
  /** Driver-side latency samples (ms): docker start --checkpoint + rekey, cold start, checkpoint. p50/p95 of the last 200. */
  latencyMs: Record<string, { n: number; p50: number; p95: number }>;
  /** Snapshots on the box for this environment (sizes are estimates: container memory at checkpoint time). */
  snapshots: { count: number; estBytes: number; budgetBytes: number } | null;
}
