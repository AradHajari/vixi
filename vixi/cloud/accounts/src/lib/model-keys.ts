import { eq, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { modelKey } from "@/db/schema/app";
import { seal, unseal } from "./crypto";
import { LiteLLMAdmin, type KeySettings, type ModelKeyAdmin } from "./litellm";
import type { EffectivePlan } from "./plans";

/**
 * The per-user LiteLLM virtual key, shared by the cloud agent and a local desktop agent. Every
 * function takes a per-user advisory lock, so a desktop request and a provisioner sync for the same
 * person never mint two keys or interleave an update with a rotation.
 */

export function keyAlias(userId: string): string {
  return `vixi-user-${userId}`;
}

/** What a key's budget and model list were computed from; a change means `/key/update`. */
export function keySignature(plan: EffectivePlan): string {
  return `${plan.id}:${plan.dailyUsd}:${plan.models.join("|")}`;
}

function settings(userId: string, plan: EffectivePlan): KeySettings {
  return { alias: keyAlias(userId), userId, plan: plan.id, models: plan.models, dailyUsd: plan.dailyUsd };
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

async function lock(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`model-key:${userId}`}))`);
}

export interface EnsuredKey {
  key: string;
  /** True when a new key was minted (first use, or the stored one was gone from LiteLLM). */
  minted: boolean;
}

/** The user's key, created on first use and kept in line with the plan. Idempotent. */
export async function ensureModelKey(db: Db, admin: ModelKeyAdmin, userId: string, plan: EffectivePlan): Promise<EnsuredKey> {
  return db.transaction(async (tx) => {
    await lock(tx, userId);
    const [row] = await tx.select().from(modelKey).where(eq(modelKey.userId, userId)).limit(1);
    const signature = keySignature(plan);
    if (row) {
      const key = unseal(row.keyEncrypted, userId);
      if (await admin.exists(key)) {
        if (row.signature !== signature) {
          await admin.update(key, settings(userId, plan));
          await tx.update(modelKey).set({ signature }).where(eq(modelKey.userId, userId));
        }
        return { key, minted: false };
      }
    }
    // First use, or LiteLLM lost the key: clear any stale alias and mint a fresh one.
    await admin.deleteByAlias(keyAlias(userId));
    const key = await admin.generate(settings(userId, plan));
    const values = { userId, alias: keyAlias(userId), keyEncrypted: seal(key, userId), signature };
    await tx
      .insert(modelKey)
      .values(values)
      .onConflictDoUpdate({ target: modelKey.userId, set: { keyEncrypted: values.keyEncrypted, signature, rotatedAt: row ? new Date() : null } });
    return { key, minted: true };
  });
}

/** Revoke the current key and issue a new one with the same plan settings. */
export async function rotateModelKey(db: Db, admin: ModelKeyAdmin, userId: string, plan: EffectivePlan): Promise<string> {
  return db.transaction(async (tx) => {
    await lock(tx, userId);
    await admin.deleteByAlias(keyAlias(userId));
    const key = await admin.generate(settings(userId, plan));
    const values = { userId, alias: keyAlias(userId), keyEncrypted: seal(key, userId), signature: keySignature(plan) };
    await tx
      .insert(modelKey)
      .values(values)
      .onConflictDoUpdate({
        target: modelKey.userId,
        set: { keyEncrypted: values.keyEncrypted, signature: values.signature, rotatedAt: new Date() },
      });
    return key;
  });
}

/** Revoke the key at LiteLLM and forget it (account deletion). */
export async function revokeModelKey(db: Db, admin: ModelKeyAdmin, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lock(tx, userId);
    await admin.deleteByAlias(keyAlias(userId));
    await tx.delete(modelKey).where(eq(modelKey.userId, userId));
  });
}

/** The stored key, without contacting LiteLLM (usage lookups). */
export async function readModelKey(db: Db, userId: string): Promise<string | null> {
  const [row] = await db.select().from(modelKey).where(eq(modelKey.userId, userId)).limit(1);
  return row ? unseal(row.keyEncrypted, userId) : null;
}

let admin: ModelKeyAdmin | undefined;

/** The LiteLLM admin client from LITELLM_URL / LITELLM_MASTER_KEY (server-side only). */
export function getModelKeyAdmin(): ModelKeyAdmin {
  if (!admin) {
    const master = process.env.LITELLM_MASTER_KEY?.trim();
    if (!master) throw new Error("LITELLM_MASTER_KEY is not set");
    admin = new LiteLLMAdmin(process.env.LITELLM_URL ?? "http://litellm:4000", master);
  }
  return admin;
}

export function setModelKeyAdminForTests(a: ModelKeyAdmin | undefined): void {
  admin = a;
}
