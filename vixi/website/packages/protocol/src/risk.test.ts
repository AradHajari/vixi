import { describe, expect, it } from "vitest";
import vectors from "../risk.vectors.json" with { type: "json" };
import {
  classifyTool, decide, effectiveMode, findRecipients, globMatch, inOrg, RISK_TABLE, scoreRisk, type DecideContext,
} from "./risk";

type Vector = { name: string; tool: string; args: Record<string, unknown>; ctx: DecideContext; risk: number[];
  decision: string; reasonHas?: string };

describe("risk table", () => {
  it("covers the Vixi AI for Work tools and existing risky tools", () => {
    for (const t of ["company_search", "company_answer", "remember", "recall", "request_access", "create_task_for",
      "report_to_owner", "propose", "terminal", "write_file", "node_run", "whatsapp_send", "request_payment"]) {
      expect(RISK_TABLE.tools[t], t).toBeDefined();
    }
    for (const def of Object.values(RISK_TABLE.tools)) {
      expect(RISK_TABLE.actions[def.action]).toBeTypeOf("number");
      expect(RISK_TABLE.reach[def.reach]).toBeTypeOf("number");
    }
  });
  it("classifies by args and finds recipients", () => {
    expect(classifyTool("connected_api", { path: "/x" }).readOnly).toBe(true);
    expect(classifyTool("connected_api", { method: "get", path: "/x" }).readOnly).toBe(true);
    expect(classifyTool("connected_api", { method: "POST", path: "chat.postMessage" }).action).toBe("post");
    expect(classifyTool("connected_api", { method: "POST", path: "/gmail/v1/users/me/drafts" }).action).toBe("draft");
    expect(classifyTool("nope", {}).known).toBe(false);
    expect(findRecipients({ a: ["X@Y.com", { b: "mail z@q.org and x@y.com" }] })).toEqual(["x@y.com", "z@q.org"]);
    expect(inOrg("a@sub.acme.com", ["acme.com"])).toBe(true);
    expect(inOrg("a@notacme.com", ["acme.com"])).toBe(false);
    expect(inOrg("a@acme.com", [])).toBe(false);
  });
  it("modes: the stricter of user and org ceiling", () => {
    expect(effectiveMode("auto", "smart")).toBe("smart");
    expect(effectiveMode("manual", "auto")).toBe("manual");
    expect(effectiveMode(null, "auto")).toBe("auto");
    expect(effectiveMode(null, null)).toBe("smart");
    expect(globMatch("whatsapp_*", "whatsapp_send")).toBe(true);
    expect(globMatch("whatsapp_*", "telegram_send")).toBe(false);
    expect(globMatch("a.b", "aXb")).toBe(false);
  });
  it("score is the max of the weighted dimensions, clamped to 3", () => {
    const r = scoreRisk("request_payment", { amount: 10 }, {});
    expect(r).toEqual({ reversibility: 3, money: 1, reach: 3, sensitivity: 0, blast: 1, score: 3 });
    expect(scoreRisk("read_file", {}, { classification: "restricted" }).score).toBe(0);
  });
});

describe("shared vectors (python runs the same file)", () => {
  for (const v of vectors as Vector[]) {
    it(v.name, () => {
      const d = decide({ tool: v.tool, args: v.args, ctx: v.ctx });
      const r = d.risk;
      expect([r.reversibility, r.money, r.reach, r.sensitivity, r.blast, r.score]).toEqual(v.risk);
      expect(d.decision).toBe(v.decision);
      if (v.reasonHas) expect(d.reason).toContain(v.reasonHas);
    });
  }
});
