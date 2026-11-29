// Admission rule (services/capacity.ts): pure, no Docker or Postgres. CAP-1 regression with the 2026-10-29 incident numbers.
import { describe, expect, it } from "vitest";
import { TEST_ACCOUNT_EMAIL_RE_DEFAULT } from "../src/env";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { admitDecision, type CapacityEnv, type ClusterView, isTestAccount, liveAvailable } from "../src/services/capacity";

const GB = 1024 ** 3;
const base = { MAX_AWAKE_INSTANCES: 1000, PRIORITY_WAKE_RESERVE: 5, WORKER_MEMORY_HEADROOM_BYTES: 2 * GB, CAPACITY_ENV_MAX_BYTES: undefined, CAPACITY_YIELD_BYTES: 0 } satisfies CapacityEnv;
const staging: CapacityEnv = { ...base, MAX_AWAKE_INSTANCES: 10, CAPACITY_ENV_MAX_BYTES: 8 * GB, CAPACITY_YIELD_BYTES: 4 * GB };
const prod: CapacityEnv = { ...base, MAX_AWAKE_INSTANCES: 25 };
const view = (reserved: number, own: number, unplacedOwn = 0): ClusterView => ({ totalBytes: 15 * GB, reservedBytes: reserved * GB, ownReservedBytes: own * GB, unplacedOwn });
const admit = (env: CapacityEnv, v: ClusterView | null, ownAwake: number, priority = false) => admitDecision({ view: v, ownAwake, need: GB, priority, env });

describe("admitDecision", () => {
  it("live memory floor: no wake while MemAvailable < floor + need, paid or not (docs/perf/user-limits.md)", async () => {
    const at = (available: number | null, priority = false) => admitDecision({ view: view(2, 2), ownAwake: 2, need: GB, priority, env: prod, available, minAvailable: 2 * GB });
    expect(at(3.5 * GB)).toEqual({ ok: true });
    expect(at(2.5 * GB)).toEqual({ ok: false, reason: "worker_full" });
    expect(at(2.5 * GB, true)).toEqual({ ok: false, reason: "worker_full" });
    expect(at(null)).toEqual({ ok: true });   // unreadable: the reservation rules alone
    expect(admitDecision({ view: view(2, 2), ownAwake: 2, need: GB, priority: false, env: prod, available: 0.1 * GB, minAvailable: 0 })).toEqual({ ok: true });
    const f = join(mkdtempSync(join(tmpdir(), "mi-")), "meminfo");
    writeFileSync(f, "MemTotal:       16000000 kB\nMemFree:          100 kB\nMemAvailable:    2097152 kB\n");
    expect(await liveAvailable(f)).toBe(2 * GB);
    expect(await liveAvailable(f + "-missing")).toBeNull();
  });

  it("CAP-1: with 11 GiB held (staging 9, prod 2) staging refuses but prod still admits", () => {
    // Before: both environments admitted against 13 GiB usable, so staging could fill the worker and starve prod.
    expect(admit(staging, view(11, 9), 9)).toEqual({ ok: false, reason: "env_budget" });
    expect(admit(prod, view(11, 2), 2)).toEqual({ ok: true });
  });

  it("staging stops at the yield line (reserved = total - headroom - yield) even under its own budget", () => {
    // 15 - 2 - 4 = 9 GiB: staging holding 6 with prod holding 3 leaves no room for staging...
    expect(admit(staging, view(9, 6), 6)).toEqual({ ok: false, reason: "worker_full" });
    expect(admit(staging, view(8, 5), 5)).toEqual({ ok: true });
    // ...while prod, with no yield, admits at the same cluster numbers up to the headroom.
    expect(admit(prod, view(9, 3), 3)).toEqual({ ok: true });
    expect(admit(prod, view(12, 3), 3)).toEqual({ ok: true });
    expect(admit(prod, view(12.5, 3), 3)).toEqual({ ok: false, reason: "worker_full" });
  });

  it("env_budget refuses once own reserved + need exceeds the budget, even with free worker RAM", () => {
    const roomy = { ...staging, CAPACITY_YIELD_BYTES: 0 };
    expect(admit(roomy, view(7, 7), 7)).toEqual({ ok: true });
    expect(admit(roomy, view(8, 8), 8)).toEqual({ ok: false, reason: "env_budget" });
    expect(admit(roomy, view(8, 8), 8, true)).toEqual({ ok: false, reason: "env_budget" }); // priority does not lift it
  });

  it("unplaced own instances count against both the worker and the own budget", () => {
    expect(admit(prod, view(11, 2, 1), 3)).toEqual({ ok: true });
    expect(admit(prod, view(11, 2, 2), 4)).toEqual({ ok: false, reason: "worker_full" });
    expect(admit(staging, view(5, 5, 3), 8)).toEqual({ ok: false, reason: "env_budget" });
  });

  it("paid priority never crosses the yield, but may overdraw on an environment that yields nothing", () => {
    expect(admit(staging, view(9, 6), 6, true)).toEqual({ ok: false, reason: "worker_full" });
    expect(admit(prod, view(13, 3), 3, true)).toEqual({ ok: true });
    expect(admit(prod, view(13, 3), 3, false)).toEqual({ ok: false, reason: "worker_full" });
  });

  it("awake cap: paid plans get PRIORITY_WAKE_RESERVE extra slots", () => {
    expect(admit(staging, view(1, 1), 10)).toEqual({ ok: false, reason: "awake_cap" });
    expect(admit({ ...staging, CAPACITY_ENV_MAX_BYTES: undefined }, view(1, 1), 10, true)).toEqual({ ok: true });
  });

  it("blind driver: falls back to the count cap and still enforces the own budget from the count", () => {
    expect(admit(prod, null, 20)).toEqual({ ok: true });
    expect(admit(staging, null, 7)).toEqual({ ok: true });
    expect(admit(staging, null, 8)).toEqual({ ok: false, reason: "env_budget" });
    expect(admit(staging, null, 10)).toEqual({ ok: false, reason: "awake_cap" });
  });
});

describe("isTestAccount", () => {
  // The shipped default, so eval/probe throwaways on the reserved .test TLD are covered too.
  const env = { TEST_ACCOUNT_EMAIL_RE: TEST_ACCOUNT_EMAIL_RE_DEFAULT };
  it("matches QA and eval throwaways, not real people", () => {
    expect(isTestAccount(env, "qa-acc-1793288821-p1@example.com")).toBe(true);
    expect(isTestAccount(env, "knows-1793288821@example.com")).toBe(true);
    expect(isTestAccount(env, "someone@example.org")).toBe(true);
    expect(isTestAccount(env, "QA-Upper@vixi.example")).toBe(true);
    expect(isTestAccount(env, "conc3+1793288821@hermes.test")).toBe(true);
    expect(isTestAccount(env, "probe-cap-abc@hermes.test")).toBe(true);
    expect(isTestAccount(env, "w91-chat+1@example.test")).toBe(true);
    expect(isTestAccount(env, "someone@test.com")).toBe(false);
    expect(isTestAccount(env, "person@contest")).toBe(false);
    expect(isTestAccount(env, "alex@gmail.com")).toBe(false);
    expect(isTestAccount(env, "aqa-person@example.co")).toBe(false);
    expect(isTestAccount(env, null)).toBe(false);
  });
});
