// RLIMIT_NPROC override for local runc instances (env.ts INSTANCE_NPROC_LIMIT -> instance HERMES_NPROC_LIMIT, s6 gateway/run
// and hermes-cloud-agent/run, docs/perf/user-limits.md #2). Unset (prod, staging) keeps the image's 1024: no variable at all.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnv } from "../src/env";
import { TEST_SECRETS, edgeHeaders, instanceToken, json, makeApp, signup, type TestApp } from "./helpers";

const base = { ...TEST_SECRETS, DATABASE_URL: "postgres://x", REDIS_URL: "redis://x" };
const modelProxy = { MODEL_PROXY_URL: "http://litellm.internal:4000", HERMES_MODEL_PROXY_URL: "https://models.test", LITELLM_MASTER_KEY: "sk-master-test" };
const litellm = (url: string) => url === "http://litellm.internal:4000/key/generate" ? json(200, { key: "sk-virtual-1" }) : json(404, {});

describe("INSTANCE_NPROC_LIMIT", () => {
  it("parses: unset or empty = undefined (the image default), numbers as given, nonsense refused", () => {
    expect(loadEnv(base).INSTANCE_NPROC_LIMIT).toBeUndefined();
    expect(loadEnv({ ...base, INSTANCE_NPROC_LIMIT: "" }).INSTANCE_NPROC_LIMIT).toBeUndefined();
    expect(loadEnv({ ...base, INSTANCE_NPROC_LIMIT: "0" }).INSTANCE_NPROC_LIMIT).toBe(0);
    expect(loadEnv({ ...base, INSTANCE_NPROC_LIMIT: "8192" }).INSTANCE_NPROC_LIMIT).toBe(8192);
    expect(() => loadEnv({ ...base, INSTANCE_NPROC_LIMIT: "-1" })).toThrow(/INSTANCE_NPROC_LIMIT/);
    expect(() => loadEnv({ ...base, INSTANCE_NPROC_LIMIT: "lots" })).toThrow(/INSTANCE_NPROC_LIMIT/);
  });
});

describe.each<{ name: string; env: Record<string, string>; want: string | undefined }>([
  { name: "unset (prod, staging)", env: {}, want: undefined },
  { name: "0 (scripts/dev, runc)", env: { INSTANCE_NPROC_LIMIT: "0" }, want: "0" },
])("instance env with INSTANCE_NPROC_LIMIT $name", ({ env, want }) => {
  let t: TestApp;
  beforeAll(async () => { t = await makeApp({ env: { ...modelProxy, ...env }, fetch: litellm }); });
  afterAll(async () => { await t?.close(); });

  it(want === undefined ? "passes no HERMES_NPROC_LIMIT, on create and on wake" : `passes HERMES_NPROC_LIMIT=${want}, on create and on wake`, async () => {
    const s = await signup(t);
    const svc = [...t.driver.services.values()].find((x) => x.spec.userId === s.auth.user.id)!;
    expect(svc.spec.env.HERMES_NPROC_LIMIT).toBe(want);
    expect(svc.env.HERMES_NPROC_LIMIT).toBe(want);
    // A restart (sleep + wake through the driver's start) sends the same.
    const started: Array<Record<string, string>> = [];
    const start = t.driver.start.bind(t.driver);
    t.driver.start = (name, env, ...rest) => { started.push(env); return start(name, env, ...rest); };
    await t.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: edgeHeaders, payload: { token: instanceToken(t, s.auth.user.id) } });
    await t.ctx.orchestrator.restart(s.auth.user.id, "admin:test");
    expect(started.length).toBeGreaterThan(0);
    expect(started.at(-1)!.HERMES_NPROC_LIMIT).toBe(want);
    expect(svc.env.HERMES_NPROC_LIMIT).toBe(want);
  });
});
