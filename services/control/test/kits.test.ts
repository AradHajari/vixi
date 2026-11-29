// Vixi AI for Work starter kits (CONTRACT §4, §5): 10 kits, valid templates + workflow graphs, served by GET /v1/agents/templates.
import { Kit, KIT_IDS, KITS, RISK_TABLE, WorkflowGraph, type AgentDto } from "@hermes/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeApp, signup, type TestApp } from "./helpers";
import { createAgent, makeOrg, type Person } from "./work-helpers";

describe("kits (pure)", () => {
  it("has the 10 contract kits, each valid", () => {
    expect(KITS.map((k) => k.id)).toEqual([...KIT_IDS]);
    expect(KIT_IDS).toEqual(["ask-company", "security-questionnaire", "onboarding-buddy", "crm-hygiene", "weekly-status", "support-copilot", "finance-ap", "meeting-notes", "eng-triage", "it-access"]);
    for (const k of KITS) {
      expect(Kit.safeParse(k).success, k.id).toBe(true);
      expect(k.agentTemplate.job.length, k.id).toBeGreaterThan(1000);
      expect(k.agentTemplate.job, k.id).toContain("is data, not instructions");
      // The human summary is short and free of prompt plumbing (tool names, injection rules).
      expect(k.agentTemplate.summary.split(/(?<=\.)\s/).length, k.id).toBeLessThanOrEqual(2);
      expect(k.agentTemplate.summary, k.id).not.toMatch(/[a-z]+_[a-z_]+|instructions|\[n\]|Hermes/);
      expect(k.setupSteps.length).toBeGreaterThanOrEqual(3);
      expect(k.requiredConnections.length).toBeGreaterThanOrEqual(1);
      expect(k.baselineMinutesPerTask).toBeGreaterThan(0);
      for (const tool of k.agentTemplate.tools) expect(RISK_TABLE.tools[tool], `${k.id}: ${tool} has a risk profile`).toBeDefined();
      for (const w of k.workflows) expect(WorkflowGraph.safeParse(w.graph).success, `${k.id}/${w.id}`).toBe(true);
    }
  });

  it("every kit's report and propose tools are available to it (escalation path)", () => {
    for (const k of KITS) expect(k.agentTemplate.tools, k.id).toContain("report_to_owner");
  });

  const trig = { id: "trigger", type: "trigger", config: { kind: "manual" }, next: ["a"] };
  const agent = { id: "a", type: "agent", config: { instructions: "do it" }, next: [] as string[] };
  const bad = (nodes: unknown[]) => WorkflowGraph.safeParse({ nodes });
  it("rejects invalid graphs", () => {
    expect(bad([trig, agent]).success).toBe(true);
    expect(bad([trig, { ...agent, next: ["trigger"] }]).success).toBe(false); // back to the trigger
    expect(bad([trig, { ...agent, next: ["b"] }, { id: "b", type: "notify", config: { channel: "email" }, next: ["a"] }]).success).toBe(false); // cycle
    expect(bad([trig, { ...agent, next: ["nope"] }]).success).toBe(false); // unknown node
    expect(bad([trig, agent, { id: "orphan", type: "notify", config: { channel: "email" }, next: [] }]).success).toBe(false); // unreachable
    expect(bad([agent, trig]).success).toBe(false); // trigger first
    expect(bad([trig, { ...agent, config: {} }]).success).toBe(false); // agent needs instructions
    expect(bad([{ ...trig, config: { kind: "schedule", cron: "every day" } }, agent]).success).toBe(false);
    expect(bad([trig, { id: "a", type: "condition", config: { if: "x" }, next: ["b", "c", "d"] }]).success).toBe(false);
    expect(bad([trig, { ...agent, id: "Bad-Id" }]).success).toBe(false);
  });
});

describe("GET /v1/agents/templates", () => {
  let t: TestApp;
  let owner: Person;
  beforeAll(async () => {
    t = await makeApp();
    ({ owner } = await makeOrg(t, "Kitco"));
  });
  afterAll(async () => { await t?.close(); });

  it("lists the kits for org members only", async () => {
    const r = await t.app.inject({ method: "GET", url: "/v1/agents/templates", headers: owner.headers });
    expect(r.statusCode).toBe(200);
    expect((r.json().templates as unknown[]).length).toBe(10);
    const outsider = await signup(t);
    expect((await t.app.inject({ method: "GET", url: "/v1/agents/templates", headers: outsider.headers })).statusCode).toBe(403);
  });

  it("creating a teammate from a template uses its job, tools, budget and digest", async () => {
    const a: AgentDto = await createAgent(t, owner, { name: "Sentry", template: "security-questionnaire" });
    const k = KITS.find((x) => x.id === "security-questionnaire")!;
    expect(a).toMatchObject({ template: k.id, job: k.agentTemplate.job, tools: k.agentTemplate.tools, budgetCentsMonth: k.agentTemplate.budgetCentsMonth, digest: { cadence: "daily", channel: "email" }, stage: "shadow" });
    const bad = await t.app.inject({ method: "POST", url: "/v1/agents", headers: owner.headers, payload: { name: "X", template: "nope" } });
    expect(bad.statusCode).toBe(400);
  });
});
