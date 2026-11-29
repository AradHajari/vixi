// normalizeGraph is pure: one description gives one approval preview and trigger name, however the model phrased it.
import { describe, expect, it } from "vitest";
import type { WorkflowGraph } from "@hermes/protocol";
import { normalizeGraph, questionSource } from "../src/services/workflows/normalize";
import { graphIssues } from "../src/services/workflows/store";

type N = WorkflowGraph["nodes"][number];
const node = (id: string, type: N["type"], config: Record<string, unknown>, next: string[] = []) => ({ id, type, config, next }) as N;
const g = (nodes: N[]): WorkflowGraph => ({ nodes });
const email = (subject: string) => ({ channel: "email", to: "{{trigger.customer_email}}", subject, body: "{{draft.reply}}" });
const flow = (triggerId: string, show: unknown, subject = "{{draft.subject}}", q = `{{${triggerId}.question}}`) => g([
  node(triggerId, "trigger", { kind: "webhook" }, ["find_answer"]),
  node("find_answer", "fetch", { source: "knowledge.answer", question: q }, ["draft"]),
  node("draft", "agent", { instructions: "Write the reply." }, ["approve"]),
  node("approve", "approval", { approver: "owner", ...(show === undefined ? {} : { show }) }, ["send"]),
  node("send", "notify", email(subject)),
]);
const showOf = (graph: WorkflowGraph) => (graph.nodes.find((n) => n.type === "approval")!.config as { show?: string[] }).show;

describe("normalizeGraph", () => {
  it("three phrasings of the same workflow give the same approval show", () => {
    const a = normalizeGraph(flow("start", ["draft.subject", "draft.reply"]));
    const b = normalizeGraph(flow("trigger", ["trigger.question", "draft.reply"]));
    const c = normalizeGraph(flow("trigger", ["find_answer.answer", "draft.reply", "draft.reply"]));
    expect(showOf(a)).toEqual(["trigger.question", "draft.reply", "draft.subject"]);
    expect(showOf(b)).toEqual(["trigger.question", "draft.reply", "draft.subject"]);
    expect(showOf(c)).toEqual(["trigger.question", "draft.reply", "draft.subject", "find_answer.answer"]);
    for (const x of [a, b, c]) expect(graphIssues(x)).toEqual([]);
  });

  it("a literal subject is not added; no show at all still gets the question and the reply", () => {
    expect(showOf(normalizeGraph(flow("trigger", ["draft.reply"], "Re: your question")))).toEqual(["trigger.question", "draft.reply"]);
    expect(showOf(normalizeGraph(flow("trigger", undefined, "Re: your question")))).toEqual(["trigger.question", "draft.reply"]);
  });

  it("is idempotent and names the trigger", () => {
    const once = normalizeGraph(flow("start", ["draft.reply"], "{{draft.subject}}", "{{trigger.question}}"));
    expect(normalizeGraph(once)).toEqual(once);
    expect(once.nodes[0]!.id).toBe("trigger");
    expect(once.nodes[0]!.next).toEqual(["find_answer"]);
  });

  it("leaves the trigger id alone when an expression uses it", () => {
    const out = normalizeGraph(flow("start", ["draft.reply"], "{{draft.subject}}", "{{start.question}}"));
    // the question template is read as the trigger's field, but the id is still referenced by the fetch step
    expect(out.nodes[0]!.id).toBe("start");
  });

  it("does nothing without an approval", () => {
    const plain = g([node("trigger", "trigger", { kind: "manual" }, ["x"]), node("x", "transform", { set: { a: "trigger.a" } })]);
    expect(normalizeGraph(plain)).toEqual(plain);
  });

  it("finds the question in an agent's instructions only for question-like fields", () => {
    const withAgent = (f: string) => g([node("trigger", "trigger", { kind: "webhook" }, ["a"]), node("a", "agent", { instructions: `Answer {{trigger.${f}}}.` })]);
    expect(questionSource(withAgent("request"))).toBe("trigger.request");
    expect(questionSource(withAgent("customer_email"))).toBeNull();
  });
});
