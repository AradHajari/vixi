/**
 * Sync moves encrypted op-log segments between devices through a dumb blob store. Transports
 * only list, read and write opaque objects; ordering and merging stay in the core's HLC fold.
 */
export interface SyncTransport {
  readonly kind: "folder" | "http" | "s3" | "peer";
  /** Human label for status, e.g. the folder path or bucket host. Never contains secrets. */
  readonly label: string;
  /** Keys under `prefix`, e.g. `ops/<deviceId>/`. */
  list(prefix: string): Promise<ReadonlyArray<SyncObjectInfo>>;
  get(key: string): Promise<Uint8Array | null>;
  put(key: string, body: Uint8Array): Promise<void>;
}

export interface SyncObjectInfo {
  readonly key: string;
  readonly size: number;
  readonly modifiedAt: number | null;
}

/** `~/.memory/config.json` `sync` section. Env (`MEMORY_SYNC_DIR`, ...) wins over the file. */
export type MemorySyncConfig =
  | { readonly transport: "folder"; readonly dir: string }
  | {
      readonly transport: "http";
      readonly url: string;
      readonly token?: string | undefined;
    }
  | {
      readonly transport: "s3";
      readonly endpoint: string;
      readonly bucket: string;
      readonly region?: string | undefined;
      readonly prefix?: string | undefined;
      readonly accessKeyId: string;
      readonly secretAccessKey: string;
    };

export interface MemorySyncDevice {
  readonly deviceId: string;
  readonly name: string | null;
  readonly lastSeenAt: number | null;
}

export interface MemorySyncStatus {
  readonly enabled: boolean;
  readonly transport: string | null;
  /** Folder path or host, for display. */
  readonly target: string | null;
  readonly deviceId: string;
  readonly devices: ReadonlyArray<MemorySyncDevice>;
  readonly lastSyncedAt: number | null;
  readonly lastError: string | null;
  /** Local ops not yet pushed. */
  readonly pendingOps: number;
  readonly syncing: boolean;
}
