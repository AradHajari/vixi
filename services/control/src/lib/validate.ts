import type { z } from "zod";
import { HttpError } from "./errors";

/**
 * A 400 `invalid` for a zod rejection. The message stays "path: message; ..." (API consumers and tests read it);
 * `details.fields` lists each rejected field path + zod issue code so clients show their own wording instead
 * (packages/client invalidFields, packages/ui errorMessage). Every schema rejection goes through here or parse().
 */
export function schemaInvalid(error: z.ZodError): HttpError {
  const issues = error.issues;
  const message = issues.map((i) => `${i.path.map(String).join(".") || "body"}: ${i.message}`).join("; ");
  // zod 4 renamed this code; the wire value stays the one API consumers already know.
  const fields = issues.map((i) => ({ path: i.path.map(String).join(".") || "body", code: i.code === "invalid_format" ? "invalid_string" : i.code }));
  return new HttpError(400, "invalid", message, { fields });
}

/** A hand-written per-field rejection in the same "path: reason" shape, tagged like a schema rejection. */
export function fieldInvalid(path: string, reason: string): HttpError {
  return new HttpError(400, "invalid", `${path}: ${reason}`, { fields: [{ path, code: "custom" }] });
}

/** Parses `data` with `schema` or throws schemaInvalid(). */
export function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data ?? {});
  if (!r.success) throw schemaInvalid(r.error);
  return r.data;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Is `v` shaped like a uuid? Postgres throws (500) when a non-uuid string meets a uuid column, so lookups by an id the client typed check this first and answer 404. */
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);
