// Per-ctx dependencies of the Google Chat app (fetch, work queue, Chat API client, token verifier).
import type { Ctx } from "../../context";
import type { GoogleChatAuth } from "../chat/jwt";
import type { ChatQueue } from "../chat/queue";
import { type GChatApi, parseServiceAccount } from "./api";

export interface GChatDeps { fetch: typeof fetch; queue: ChatQueue; api: GChatApi | null; auth: GoogleChatAuth | null }
const registry = new WeakMap<object, GChatDeps>();
export function setGChatDeps(ctx: Ctx, d: GChatDeps) { registry.set(ctx, d); }
export function gdeps(ctx: Ctx): GChatDeps {
  const d = registry.get(ctx);
  if (!d) throw new Error("gchat integration not initialised");
  return d;
}
export const gchatConfigured = (ctx: Ctx) => !!(ctx.env.GCHAT_PROJECT_NUMBER && parseServiceAccount(ctx.env.GCHAT_SERVICE_ACCOUNT_JSON));
export const marketplaceUrl = (ctx: Ctx) => ctx.env.GCHAT_MARKETPLACE_URL ?? `https://workspace.google.com/marketplace/app/tavix_for_work/${ctx.env.GCHAT_PROJECT_NUMBER ?? ""}`;
