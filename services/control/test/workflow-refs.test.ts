// Pure checks (no DB): workflow references are checked when a graph is built, agent steps know which fields to
// report, and task delivery uses unique, short session titles and classifies start errors correctly.
import { KITS, type WorkflowGraph } from "@hermes/protocol";
import { describe, expect, it } from "vitest";
import { DeliveryError, isTransientDeliveryError, sessionTitle } from "../src/services/agents";
import { exprRoots, stripTemplates, templateExprs } from "../src/services/workflows/expr";
import { approvalCovers, expectedFields, graphIssues } from "../src/services/workflows/store";

type N = WorkflowGraph["nodes"][number];
const g = (nodes: Array<Partial<N> & Pick<N, "id" | "type">>): WorkflowGraph => ({ nodes: nodes.map((n) => ({ config: {}, next: [], ...n })) as N[] });

/** The graph QA compiled from "answer a customer's question from the playbook and email them" (run 88bf5e0e). */
const qaGraph = g([
  { id: "receive_question", type: "trigger", config: { kind: "webhook" }, next: ["search_playbook"] },
  { id: "search_playbook", type: "fetch", config: { source: "knowledge.search", query: "{{receive_question.question}}", spaces: ["QA Support Playbook"] }, next: ["draft_reply"] },
  { id: "draft_reply", type: "agent", config: { instructions: "Answer {{receive_question.question}} using {{search_playbook.results}}." }, next: ["approve_reply"] },
  { id: "approve_reply", type: "approval", config: { approver: "owner", show: ["receive_question.question", "draft_reply.reply"] }, next: ["email_customer"] },
  { id: "email_customer", type: "notify", config: { channel: "email", to: "{{receive_question.customer_email}}", subject: "Re: your question", body: "{{draft_reply.reply}}" }, next: [] },
]);

describe("expression helpers", () => {
  it("exprRoots lists each path root once, in order", () => {
    expect(exprRoots("a.b && c[0] contains 'x'")).toEqual(["a", "c"]);
    expect(exprRoots("a.b || a.c || 'lit' == 1")).toEqual(["a"]);
  });
  it("templateExprs collects every {{…}} in a config", () => {
    expect(templateExprs({ to: "{{ trigger.email }}", body: "Hi {{a.name}}, {{b.c}}", list: ["{{d}}"], n: 3 })).toEqual(["trigger.email", "a.name", "b.c", "d"]);
  });
});

describe("graphIssues: references", () => {
  it("accepts trigger.*, the trigger node's id and earlier steps", () => {
    expect(graphIssues(qaGraph)).toEqual([]);
    const viaTrigger = g([
      { id: "trigger", type: "trigger", config: { kind: "webhook" }, next: ["send"] },
      { id: "send", type: "notify", config: { channel: "email", to: "{{trigger.email}}", body: "{{trigger.text}} ({{run.id}}, {{workflow.name}})" } },
    ]);
    expect(graphIssues(viaTrigger)).toEqual([]);
  });

  it("flags unknown roots, siblings, bad show paths and bad condition roots", () => {
    const bad = g([
      { id: "start", type: "trigger", config: { kind: "webhook" }, next: ["a", "b"] },
      { id: "a", type: "agent", config: { instructions: "x {{nope.x}}" }, next: ["check"] },
      { id: "b", type: "agent", config: { instructions: "uses {{a.reply}}" }, next: [] },
      { id: "check", type: "condition", config: { if: "issue.labels contains 'ok'" }, next: ["review"] },
      { id: "review", type: "approval", config: { approver: "owner", show: ["invoice", "a.reply"] }, next: [] },
    ]);
    const issues = graphIssues(bad);
    expect(issues).toHaveLength(4);
    expect(issues[0]).toMatch(/^a: "nope\.x" refers to "nope", which isn't an earlier step\. Use \{\{trigger\.<field>\}\}/);
    expect(issues.some((i) => i.startsWith('b: "a.reply" refers to "a"'))).toBe(true);
    expect(issues.some((i) => i.startsWith('check: "issue.labels contains \'ok\'" refers to "issue"'))).toBe(true);
    expect(issues.some((i) => i.startsWith('review: "invoice" refers to "invoice"'))).toBe(true);
  });

  it("every shipped kit workflow is clean", () => {
    for (const k of KITS) for (const wf of k.workflows) expect(graphIssues(wf.graph, k.agentTemplate.tools), `${k.id}/${wf.id}`).toEqual([]);
  });
});

describe("expectedFields", () => {
  it("lists the fields later steps read from an agent step", () => {
    expect(expectedFields(qaGraph, "draft_reply")).toEqual(["reply"]);
    expect(expectedFields(qaGraph, "email_customer")).toEqual([]);
  });
});

describe("approvalCovers", () => {
  it("follows conditions, and an explicit covers list", () => {
    const g = { nodes: [
      { id: "trigger", type: "trigger", config: { kind: "manual" }, next: ["ok"] },
      { id: "ok", type: "approval", config: { approver: "owner" }, next: ["if"] },
      { id: "if", type: "condition", config: { if: "trigger.x" }, next: ["a", "b"] },
      { id: "a", type: "notify", config: { channel: "email" }, next: [] },
      { id: "b", type: "notify", config: { channel: "email" }, next: ["c"] },
      { id: "c", type: "notify", config: { channel: "email" }, next: [] },
    ] } as unknown as WorkflowGraph;
    expect(approvalCovers(g, g.nodes[1]!).sort()).toEqual(["a", "b", "if"]);
    expect(approvalCovers(g, { ...g.nodes[1]!, config: { approver: "owner", covers: ["c"] } })).toEqual(["c"]);
  });
});

describe("stripTemplates", () => {
  it("removes only the named templates, deeply", () => {
    expect(stripTemplates(["owner", "{{ a.b }}, {{c.d}}"], new Set(["a.b"]))).toEqual(["owner", ", {{c.d}}"]);
    expect(stripTemplates({ to: "{{a.b}}" }, new Set())).toEqual({ to: "{{a.b}}" });
  });
});

describe("session titles and delivery errors", () => {
  const id = "0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0";
  it("are unique per task and at most 100 characters", () => {
    const long = sessionTitle({ id, title: "x".repeat(150) });
    expect([...long].length).toBeLessThanOrEqual(100);
    expect(long.endsWith(` · ${id.slice(0, 8)}`)).toBe(true);
    const a = sessionTitle({ id, title: "Support: draft_reply" });
    const b = sessionTitle({ id: "9a8b7c6d-4b5a-4968-8776-a5b4c3d2e1f0", title: "Support: draft_reply" });
    expect(a).not.toBe(b);
    expect(a).toBe(`Support: draft_reply · ${id.slice(0, 8)}`);
    expect([...sessionTitle({ id, title: "日本語のタイトル".repeat(20) })].length).toBeLessThanOrEqual(100);
  });
  it("only capacity and network errors wait without counting as a try", () => {
    expect(isTransientDeliveryError(new DeliveryError(429, "rate_limited", "slow down"))).toBe(true);
    expect(isTransientDeliveryError(new DeliveryError(503, "instance_unavailable", "starting"))).toBe(true);
    expect(isTransientDeliveryError(new DeliveryError(400, "instance_unavailable", "starting"))).toBe(true);
    expect(isTransientDeliveryError(new DeliveryError(400, "invalid_title", "Title is already in use"))).toBe(false);
    expect(isTransientDeliveryError(new TypeError("fetch failed"))).toBe(true);
    expect(isTransientDeliveryError(new Error("the workflow runtime device was revoked"))).toBe(false);
  });
});

describe("step error codes", () => {
  it("every code a step can fail with has a plain message in the web app", async () => {
    const { STEP_ERROR_CODES } = await import("@hermes/protocol");
    const { readFileSync } = await import("node:fs");
    const en = JSON.parse(readFileSync(new URL("../../../apps/app-assets/messages/app/en.json", import.meta.url), "utf8"));
    const messages = en.app.work.workflows.detail.stepError as Record<string, string>;
    for (const code of STEP_ERROR_CODES) expect(messages[code], code).toBeTruthy();
  });
});
