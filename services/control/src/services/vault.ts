// Vault (W3.5): AES-256-GCM envelope. VAULT_MASTER_KEY wraps a random per-user data key; the data key seals items.
// Values never leave this module except to the user's own instance (internal endpoint) and are never logged.
import { randomBytes } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db";
import { vaultItems, vaultKeys } from "../db/schema";
import { open, seal } from "../lib/crypto";
import { notFound } from "../lib/errors";

export type VaultValues = Record<string, string>;
/** The database handle the vault uses: the pool, or a transaction (Vault.over). */
type VaultDb = Pick<Db, "select" | "insert" | "update" | "delete">;

export class Vault {
  private master: Buffer;
  constructor(private db: VaultDb, masterKey: string | Buffer) {
    this.master = typeof masterKey === "string" ? Buffer.from(masterKey, "base64") : masterKey;
    if (this.master.length !== 32) throw new Error("VAULT_MASTER_KEY must be 32 bytes");
  }

  /** The same vault over another handle, e.g. a transaction that holds a lock (litellm.ts withKeyLock). */
  over(db: VaultDb): Vault {
    return new Vault(db, this.master);
  }

  private async dataKey(userId: string): Promise<Buffer> {
    const [row] = await this.db.select().from(vaultKeys).where(eq(vaultKeys.userId, userId));
    if (row) return open(this.master, row.wrappedKey, `dk:${userId}`);
    const key = randomBytes(32);
    await this.db.insert(vaultKeys).values({ userId, wrappedKey: seal(this.master, key, `dk:${userId}`) }).onConflictDoNothing();
    // Another writer may have won the race; read back whatever is stored.
    const [stored] = await this.db.select().from(vaultKeys).where(eq(vaultKeys.userId, userId));
    return open(this.master, stored!.wrappedKey, `dk:${userId}`);
  }

  async put(userId: string, item: { service: string; name: string; origin?: string | null; kind?: "user" | "system"; values: VaultValues }): Promise<string> {
    const key = await this.dataKey(userId);
    const [row] = await this.db.insert(vaultItems).values({
      userId, service: item.service, name: item.name, origin: item.origin ?? null, kind: item.kind ?? "user", ciphertext: "pending",
    }).returning({ id: vaultItems.id });
    const id = row!.id;
    await this.db.update(vaultItems).set({ ciphertext: seal(key, Buffer.from(JSON.stringify(item.values)), `item:${userId}:${id}`) }).where(eq(vaultItems.id, id));
    return id;
  }

  async replace(userId: string, id: string, values: VaultValues) {
    const key = await this.dataKey(userId);
    const r = await this.db.update(vaultItems)
      .set({ ciphertext: seal(key, Buffer.from(JSON.stringify(values)), `item:${userId}:${id}`), updatedAt: new Date() })
      .where(and(eq(vaultItems.id, id), eq(vaultItems.userId, userId))).returning({ id: vaultItems.id });
    if (!r.length) throw notFound("Vault item not found");
  }

  /** Decrypts an item. `kinds` restricts which item classes may be read (instances may only read `user` items). */
  async get(userId: string, id: string, opts: { kinds?: Array<"user" | "system">; touch?: boolean } = {}): Promise<{ service: string; name: string; origin: string | null; values: VaultValues }> {
    const [row] = await this.db.select().from(vaultItems).where(and(eq(vaultItems.id, id), eq(vaultItems.userId, userId)));
    if (!row || (opts.kinds && !opts.kinds.includes(row.kind))) throw notFound("Vault item not found");
    const key = await this.dataKey(userId);
    const values = JSON.parse(open(key, row.ciphertext, `item:${userId}:${id}`).toString("utf8")) as VaultValues;
    if (opts.touch) await this.db.update(vaultItems).set({ lastUsedAt: new Date() }).where(eq(vaultItems.id, id));
    return { service: row.service, name: row.name, origin: row.origin, values };
  }

  async list(userId: string) {
    const rows = await this.db.select({
      id: vaultItems.id, service: vaultItems.service, name: vaultItems.name, origin: vaultItems.origin, createdAt: vaultItems.createdAt, lastUsedAt: vaultItems.lastUsedAt,
    }).from(vaultItems).where(and(eq(vaultItems.userId, userId), eq(vaultItems.kind, "user"))).orderBy(desc(vaultItems.createdAt));
    return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), lastUsedAt: r.lastUsedAt?.toISOString() ?? null }));
  }

  /** Hidden (`system`) items of one service, newest first (names only; never the values). */
  async listSystem(userId: string, service: string) {
    return this.db.select({ id: vaultItems.id, name: vaultItems.name }).from(vaultItems)
      .where(and(eq(vaultItems.userId, userId), eq(vaultItems.kind, "system"), eq(vaultItems.service, service))).orderBy(desc(vaultItems.createdAt));
  }

  async findSystem(userId: string, service: string) {
    const [row] = await this.db.select({ id: vaultItems.id }).from(vaultItems)
      .where(and(eq(vaultItems.userId, userId), eq(vaultItems.service, service), eq(vaultItems.kind, "system")));
    return row ? this.get(userId, row.id, { kinds: ["system"] }) : null;
  }

  async delete(userId: string, id: string, kinds: Array<"user" | "system"> = ["user"]) {
    const [row] = await this.db.select({ kind: vaultItems.kind }).from(vaultItems).where(and(eq(vaultItems.id, id), eq(vaultItems.userId, userId)));
    if (!row || !kinds.includes(row.kind)) throw notFound("Vault item not found");
    await this.db.delete(vaultItems).where(eq(vaultItems.id, id));
  }
}
