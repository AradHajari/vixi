import type { GraphQLResolveInfo } from "graphql";
import { searchItems, sortItems, type Accessors } from "../connection.js";
import type { Ctx } from "../registry.js";
import { userError, type Rec } from "../util.js";

export const ue = userError;
export const has = (o: Rec | null | undefined, k: string) => !!o && Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;
export const blank = (v: unknown) => v == null || String(v).trim() === "";
export const numId = (id: string) => id.split("/").pop()!.split("?")[0]!;

/** Filter (search syntax) + sort a list for a root connection. `reverse`/pagination happen in the generic connection layer. */
export function listRoot<T extends Rec>(
  ctx: Ctx, info: GraphQLResolveInfo, args: Rec, items: T[], acc: Accessors<T>, text: (r: T) => string[],
  sorts: Record<string, (r: T) => number | string>, fallbackSort = "ID",
): T[] {
  const warnings: Array<{ field: string; message: string }> = [];
  const filtered = searchItems(items, args.query, { id: (r: T) => numId(r.id), ...acc }, text, { now: ctx.now, warn: (w) => { if (!warnings.some((x) => x.field === w.field)) warnings.push(w); } });
  if (warnings.length) ctx.searchWarnings.push({ path: [info.fieldName], query: args.query, parsed: { field: "", match_all: args.query }, warnings });
  const withId = { ID: (r: T) => Number(numId(r.id)), ...sorts };
  return sortItems(filtered, args.sortKey, withId, fallbackSort);
}

export function count(n: number, args: Rec) {
  const limit = args.limit ?? 10000;
  return { __typename: "Count", count: Math.min(n, limit), precision: n > limit ? "AT_LEAST" : "EXACT" };
}

export function payload(extra: Rec, userErrors: Rec[] = []) {
  return { ...extra, userErrors };
}

export function normTags(tags: string[] | null | undefined): string[] {
  return [...new Set((tags ?? []).map((t) => t.trim()).filter(Boolean))].sort();
}

export const dateKey = (v: unknown) => (v ? String(v) : "");

import { createHash } from "node:crypto";
import type { MockStore } from "../store.js";

export function setMetafield(store: MockStore, ownerId: string, namespace: string, key: string, value: string, type?: string | null): Rec {
  const existing = store.metafieldsOf(ownerId).find((m) => m.namespace === namespace && m.key === key);
  const at = store.stamp();
  const def = store.list("metafieldDefinitions").find((d) => d.namespace === namespace && d.key === key);
  const t = type ?? existing?.type ?? def?.type?.name ?? "single_line_text_field";
  const digest = createHash("md5").update(value).digest("hex");
  const jsonValue = (() => { if (/^(json|list\.)/.test(t) || t === "number_integer" || t === "number_decimal" || t === "boolean") { try { return JSON.parse(value); } catch { return value; } } return value; })();
  if (existing) { Object.assign(existing, { value, type: t, jsonValue, compareDigest: digest, updatedAt: at }); return existing; }
  const id = store.newId("Metafield");
  const ownerType = store.typeOf(ownerId) ?? "Product";
  return store.put("metafields", { __typename: "Metafield", id, legacyResourceId: id.split("/").pop(), ownerId, ownerType: ownerType.replace(/^ProductVariant$/, "PRODUCTVARIANT").toUpperCase(), namespace, key, value, type: t, jsonValue, compareDigest: digest, createdAt: at, updatedAt: at });
}

export function validateMetafieldValue(type: string, value: string): string | null {
  switch (type) {
    case "number_integer": return /^-?\d+$/.test(value) ? null : "Value must be an integer.";
    case "number_decimal": return Number.isFinite(Number(value)) && value.trim() !== "" ? null : "Value must be a decimal.";
    case "boolean": return value === "true" || value === "false" ? null : "Value must be true or false.";
    case "date": return /^\d{4}-\d{2}-\d{2}$/.test(value) ? null : "Value must be in YYYY-MM-DD format.";
    case "json": try { JSON.parse(value); return null; } catch { return "Value is invalid JSON."; }
    default: return null;
  }
}

const COUNTRIES: Record<string, string> = { US: "United States", CA: "Canada", GB: "United Kingdom", AU: "Australia", DE: "Germany", FR: "France" };
/** MailingAddressInput -> MailingAddress record. */
export function mailing(inp: Rec): Rec {
  const code = inp.countryCode ?? inp.countryCodeV2 ?? null;
  const name = [inp.firstName, inp.lastName].filter(Boolean).join(" ") || inp.name || null;
  return { __typename: "MailingAddress", ...inp, countryCodeV2: code, country: inp.country ?? (code ? COUNTRIES[code] ?? code : null), name, formatted: [name, inp.address1, [inp.city, inp.provinceCode, inp.zip].filter(Boolean).join(" ")].filter(Boolean) };
}
