import { str, transaction, type StorageAdapter } from "../core/storage.ts";

export const DAEMON_LEASE_KEY = "daemon_lease";

export interface DaemonLease {
  readonly pid: number;
  readonly startedAt: number;
  readonly heartbeat: number;
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

export const readLease = (db: StorageAdapter): DaemonLease | null => {
  const raw = str(
    db.prepare("SELECT value FROM kv_meta WHERE key = ?").get(DAEMON_LEASE_KEY)?.value,
  );
  if (raw === null) return null;
  try {
    const { pid, startedAt, heartbeat } = JSON.parse(raw) as Partial<DaemonLease>;
    return typeof pid === "number" && typeof startedAt === "number" && typeof heartbeat === "number"
      ? { pid, startedAt, heartbeat }
      : null;
  } catch {
    return null;
  }
};

export const isHeld = (lease: DaemonLease | null, now: number, staleMs: number): boolean =>
  lease !== null && now - lease.heartbeat < staleMs && isAlive(lease.pid);

const sameHolder = (a: DaemonLease | null, b: DaemonLease) =>
  a?.pid === b.pid && a.startedAt === b.startedAt;

/** Takes the lease, or renews our own. False when another live daemon holds it. */
export const claimLease = (db: StorageAdapter, lease: DaemonLease, staleMs: number): boolean =>
  transaction(db, () => {
    const held = readLease(db);
    if (!sameHolder(held, lease) && isHeld(held, lease.heartbeat, staleMs)) return false;
    db.prepare(
      "INSERT INTO kv_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(DAEMON_LEASE_KEY, JSON.stringify(lease));
    return true;
  });

export const releaseLease = (db: StorageAdapter, lease: DaemonLease): void =>
  transaction(db, () => {
    if (sameHolder(readLease(db), lease)) {
      db.prepare("DELETE FROM kv_meta WHERE key = ?").run(DAEMON_LEASE_KEY);
    }
  });
