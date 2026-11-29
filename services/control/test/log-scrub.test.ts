// TST-api-p2-215: a failed SQL statement's error text carries its bound parameters (emails, password hashes); they must not reach the logs.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scrubLogObject, scrubSqlParams } from "../src/app";
import { makeApp, type TestApp } from "./helpers";

const MSG = 'Failed query: insert into "users" ("email", "password_hash") values ($1, $2)\nparams: victim@example.com,$argon2id$v=19$m=65536,t=3,p=4$abc';

describe("scrubSqlParams", () => {
  it("keeps the statement, drops the values", () => {
    const s = scrubSqlParams(MSG);
    expect(s).toContain('insert into "users"');
    expect(s).not.toContain("victim@example.com");
    expect(s).not.toContain("argon2id");
    expect(scrubSqlParams("plain error")).toBe("plain error");
  });
  it("scrubs strings and err.message in a log object", () => {
    const o = scrubLogObject({ err: new Error(MSG), detail: MSG, n: 3 });
    expect(JSON.stringify(o)).not.toContain("victim@example.com");
    expect((o.err as { message: string }).message).toContain("Failed query");
    expect(o.n).toBe(3);
  });
});

describe("app logger", () => {
  let t: TestApp;
  beforeAll(async () => { t = await makeApp(); });
  afterAll(async () => { await t?.close(); });
  it("never writes the parameters", () => {
    t.app.log.error({ err: MSG }, "db failed");
    t.app.log.error({ err: new Error(MSG) }, "db failed again");
    const out = t.logs.join("");
    expect(out).toContain("db failed");
    expect(out).not.toContain("victim@example.com");
    expect(out).not.toContain("argon2id");
  });
});
