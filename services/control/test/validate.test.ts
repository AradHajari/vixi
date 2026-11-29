import { describe, expect, it } from "vitest";
import { z } from "zod";
import { HttpError } from "../src/lib/errors";
import { fieldInvalid, parse, schemaInvalid } from "../src/lib/validate";
import { patchSettings } from "../src/services/settings";
import type { Db } from "../src/db";

describe("parse", () => {
  it("throws a 400 invalid with the old message and structured field details", () => {
    let err: unknown;
    try { parse(z.object({ email: z.string().email() }), { email: "a@b" }); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(HttpError);
    const e = err as HttpError;
    expect(e.status).toBe(400);
    expect(e.code).toBe("invalid");
    expect(e.message).toBe("email: Invalid email address");
    expect(e.details).toEqual({ fields: [{ path: "email", code: "invalid_string" }] });
  });

  it("lists every issue in order and names a body-level issue 'body'", () => {
    let err: unknown;
    try { parse(z.object({ email: z.string().email(), password: z.string().min(8) }), { email: "x", password: "1" }); } catch (e) { err = e; }
    expect((err as HttpError).details?.fields).toEqual([{ path: "email", code: "invalid_string" }, { path: "password", code: "too_small" }]);
    try { parse(z.string(), 3); } catch (e) { err = e; }
    expect((err as HttpError).details?.fields).toEqual([{ path: "body", code: "invalid_type" }]);
  });

  it("returns the parsed data on success", () => {
    expect(parse(z.object({ n: z.coerce.number() }), { n: "2" })).toEqual({ n: 2 });
  });
});

// Routes that safeParse on their own (settings, Shopify agents) must tag their 400s the same way, or the apps would show
// "spendCapMonthly: Number must be ..." as is (packages/ui errorMessage only hides tagged schema rejections).
describe("schemaInvalid / fieldInvalid", () => {
  it("tags a safeParse failure like parse()", () => {
    const r = z.object({ name: z.string().max(3) }).safeParse({ name: "long" });
    const e = schemaInvalid(r.error!);
    expect([e.status, e.code]).toEqual([400, "invalid"]);
    expect(e.message).toMatch(/^name: /);
    expect(e.details).toEqual({ fields: [{ path: "name", code: "too_big" }] });
  });

  it("tags a hand-written field rejection", () => {
    const e = fieldInvalid("currency", "must be an ISO 4217 code");
    expect(e.message).toBe("currency: must be an ISO 4217 code");
    expect(e.details).toEqual({ fields: [{ path: "currency", code: "custom" }] });
  });

  it("patchSettings rejections carry details.fields (checked before any database access)", async () => {
    const db = null as unknown as Db;
    for (const [patch, path] of [[{ spendCapMonthly: 2_000_000 }, "spendCapMonthly"], [{ spendCapPerTxn: 1.234 }, "spendCapPerTxn"], [{ nope: 1 }, "body"], [{ currency: "ZZZ" }, "currency"]] as const) {
      const err = await patchSettings(db, "u1", patch).then(() => null, (e: unknown) => e);
      expect(err, JSON.stringify(patch)).toBeInstanceOf(HttpError);
      const fields = (err as HttpError).details?.fields as Array<{ path: string }>;
      expect(fields.map((f) => f.path)).toContain(path);
    }
  });
});
