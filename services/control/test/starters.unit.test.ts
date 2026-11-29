// Pure tests for the starters service (no DB): input hash, prompt, skip rules, and the stale-while-revalidate path
// with a fake ChatModel and an in-memory Redis.
import type { Connection } from "@hermes/protocol";
import { describe, expect, it } from "vitest";
import type { Ctx } from "../src/context";
import type { ChatModel, ChatRequest } from "../src/services/edu/llm";
import {
  cleanLocale, cleanTz, getStarters, languageName, skipRefresh, starterInputsHash, starterMessages, today, type StarterInputs,
} from "../src/services/starters";

const conn = (id: string, state: Connection["state"] = "not_connected", unlocks: string[] = []): Connection =>
  ({ id, name: id, kind: "oauth", icon: id, state, unlocks, configured: true });
const inputs = (over: Partial<StarterInputs> = {}): StarterInputs => ({
  connections: [conn("google"), conn("slack"), conn("github"), conn("microsoft")], interests: [], role: null, recent: [], ...over,
});

class FakeRedis {
  store = new Map<string, string>();
  async get(k: string) { return this.store.get(k) ?? null; }
  async set(k: string, v: string, ...args: unknown[]) {
    if (args.includes("NX") && this.store.has(k)) return null;
    this.store.set(k, v);
    return "OK";
  }
}
const flush = () => new Promise((r) => setTimeout(r, 0));

function fakeCtx(chat: ChatModel, env: Partial<Ctx["env"]> = {}) {
  const logs: unknown[][] = [];
  const redis = new FakeRedis();
  const ctx = {
    env: { STARTERS_MODEL: "gemini-3.8-flash", STARTERS_TIMEOUT_MS: 5000, ...env },
    redis, clock: { now: () => Date.parse("2026-10-29T15:00:00Z") },
    log: { info: (...a: unknown[]) => logs.push(a) }, edu: { chat },
  } as unknown as Ctx;
  return { ctx, redis, logs };
}

describe("starterInputsHash", () => {
  const base = starterInputsHash(inputs(), 100);
  it("is stable, and changes with connections, interests, role, recent chats or the day", () => {
    expect(starterInputsHash(inputs(), 100)).toBe(base);
    expect(starterInputsHash(inputs({ connections: [conn("google", "connected")] }), 100)).not.toBe(base);
    expect(starterInputsHash(inputs({ interests: ["travel"] }), 100)).not.toBe(base);
    expect(starterInputsHash(inputs({ recent: ["Lisbon"] }), 100)).not.toBe(base);
    expect(starterInputsHash(inputs(), 101)).not.toBe(base);
  });
});

describe("prompt", () => {
  it("lists only connected apps and names the language", () => {
    const i = inputs({ connections: [conn("google", "connected", ["Gmail", "Calendar"]), conn("slack")], interests: ["email"] });
    const [system, user] = starterMessages(i, { locale: "fr", date: "2026-10-29", seed: 3 });
    expect(system!.content).toContain("google: Gmail, Calendar");
    expect(system!.content).not.toContain("slack");
    expect(system!.content).toContain("Write title and prompt in French.");
    expect(JSON.parse(String(user!.content))).toEqual({ today: "2026-10-29", interests: ["email"], connected: ["google"], recentChats: [], seed: 3 });
    expect(starterMessages(inputs(), { locale: "en", date: "d", seed: 1 })[0]!.content).toContain("(only these): none.");
  });
  it("cleans locale and time zone", () => {
    expect(cleanLocale("pt-BR")).toBe("pt-BR");
    expect(cleanLocale("en; drop table")).toBe("en");
    expect(cleanTz("Europe/Lisbon")).toBe("Europe/Lisbon");
    expect(cleanTz("Mars/Olympus")).toBe("UTC");
    expect(languageName("zh-TW")).toMatch(/Chinese/);
    expect(today(Date.parse("2026-10-29T03:00:00Z"), "America/Toronto").date).toBe("2026-10-28");
  });
});

describe("skipRefresh", () => {
  const go = (over: Partial<Parameters<typeof skipRefresh>[0]> = {}) => skipRefresh({ model: "m", inputs: inputs({ interests: ["travel"] }), cached: null, hash: "h", nowMs: 1e12, ...over });
  it("skips without a model, for edu roles, with nothing to personalise, and while fresh", () => {
    expect(go()).toBeNull();
    expect(go({ model: "" })).toBe("disabled");
    expect(go({ inputs: inputs({ role: "teacher", interests: ["school"] }) })).toBe("edu_role");
    expect(go({ inputs: inputs() })).toBe("nothing_to_personalise");
    expect(go({ inputs: inputs({ recent: ["Taxes"] }) })).toBeNull();
    expect(go({ cached: { model: [], inputsHash: "h", at: 1e12 - 1000 } })).toBe("fresh");
    expect(go({ cached: { model: [], inputsHash: "other", at: 1e12 - 1000 } })).toBeNull();
    expect(go({ cached: { model: [], inputsHash: "h", at: 1e12 - 86_400_001 } })).toBeNull();
  });
});

describe("getStarters", () => {
  const reply = JSON.stringify({ starters: [
    { title: "Porto weekend", prompt: "Plan a rainy weekend in Porto with museums, food and a day trip", icon: "plane", uses: null },
    { title: "Pack light", prompt: "Make a carry-on packing list for four days of autumn city travel", icon: "file", uses: null },
  ] });

  it("answers from the catalog at once, refreshes in the background, then serves the model starters", async () => {
    const calls: ChatRequest[] = [];
    const { ctx } = fakeCtx({ chat: async (_u, r) => { calls.push(r); return reply; } });
    const i = inputs({ interests: ["travel"] });
    const first = await getStarters(ctx, "u1", { locale: "en", tz: "UTC" }, i);
    expect(first).toMatchObject({ source: "catalog", refreshing: true });
    expect(first.starters).toHaveLength(4);
    await flush();
    expect(calls).toHaveLength(1);
    // QA-OTHER-4: Haiku 5.5 thinks by default and spent all 600 tokens thinking (empty reply, kept 0): thinking off.
    expect(calls[0]).toMatchObject({ model: "gemini-3.8-flash", json: true, thinking: "off", maxTokens: 900, timeoutMs: 5000, feature: "starters" });
    const second = await getStarters(ctx, "u1", { locale: "en", tz: "UTC" }, i);
    expect(second.source).toBe("model");
    expect(second.refreshing).toBe(false);
    expect(second.starters[0]!.label).toBe("Porto weekend");
    // New interests → different hash: the cached model starters are not used.
    const third = await getStarters(ctx, "u1", { locale: "en", tz: "UTC" }, inputs({ interests: ["home"] }));
    expect(third.source).toBe("catalog");
    expect(third.refreshing).toBe(false); // the single-flight lock holds for 10 minutes
  });

  it("a throwing model leaves the catalog, logs once without prompt text, caches nothing", async () => {
    const { ctx, redis, logs } = fakeCtx({ chat: async () => { throw new Error("budget exhausted"); } });
    const r = await getStarters(ctx, "u2", {}, inputs({ interests: ["travel"] }));
    expect(r).toMatchObject({ source: "catalog", refreshing: true });
    await flush();
    expect([...redis.store.keys()].filter((k) => k.includes(":starters:v1:"))).toEqual([]);
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain("Vixi AI, a personal assistant");
  });

  it("no model, an edu role, or nothing to personalise: no call at all", async () => {
    let n = 0;
    const chat: ChatModel = { chat: async () => { n++; return reply; } };
    expect((await getStarters(fakeCtx(chat, { STARTERS_MODEL: "" }).ctx, "u3", {}, inputs({ interests: ["travel"] }))).refreshing).toBe(false);
    const teacher = await getStarters(fakeCtx(chat).ctx, "u3", {}, inputs({ role: "teacher" }));
    expect(teacher.refreshing).toBe(false);
    expect(teacher.starters.map((s) => s.key).slice(0, 3)).toEqual(["teacherQuiz", "teacherGrade", "teacherClassroom"]);
    expect((await getStarters(fakeCtx(chat).ctx, "u3", {}, inputs())).refreshing).toBe(false);
    await flush();
    expect(n).toBe(0);
  });
});
