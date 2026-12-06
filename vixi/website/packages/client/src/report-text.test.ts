import { describe, expect, it } from "vitest";
import { applySwarmEvent, emptySwarm } from "./swarm";
import { buildTree, memberKey, reportText } from "./swarm-tree";

// S12 F2 (prod 2026-11-19): a finished helper's tree row read 'Lead the cleanup  ```json {"status": "done", "summary":
// "Started the sub-helper …' and the depth-2 row was empty. A report shows its summary sentence, never raw JSON.
describe("reportText: a helper's report as people read it", () => {
  const S = "Started the sub-helper; it deleted alpha and kept beta.";
  it.each<[string, string]>([
    [`\`\`\`json\n{"status": "done", "summary": "${S}", "findings": []}\n\`\`\``, S],
    [`\`\`\`\n{"status":"done","summary":"${S}"}\n\`\`\``, S],
    [`{"status":"done","summary":"${S}"}`, S],
    [`Here is my report:\n\`\`\`json\n{"status": "done", "summary": "${S}"}\n\`\`\``, S],
    // the stored row was clipped (2000 chars) in the middle of the JSON, even inside the summary
    [`\`\`\`json\n{"status": "done", "summary": "${S}", "findings": [{"title": "x", "detail": "abc`, S],
    [`{"status": "done", "summary": "Deleted alpha \\u2014 kept be`, "Deleted alpha — kept be"],
    [`{"status":"failed","summary":"","error":"rm was denied"}`, "rm was denied"],
    [`{"status":"done","findings":[]}`, ""],
    [`{"status":"done","summary":"Line one\\nLine two"}`, "Line one\nLine two"],
    ["Plain text report.", "Plain text report."],
    ["```bash\nls -la\n```", "```bash\nls -la\n```"],
    ["{not json at all", "{not json at all"],
    ["", ""],
  ])("%j", (raw, want) => expect(reportText(raw)).toBe(want));
});

describe("tree rows of finished helpers show the summary sentence", () => {
  const R = "run_bbbbbbbbbbbb";
  const tree = (summary: string | null, result?: unknown) => {
    let s = emptySwarm();
    s = applySwarmEvent(s, "swarm.run", { swarm_run_id: R, status: "running", title: "Clean up" }, 1_000_000);
    s = applySwarmEvent(s, "subagent.start", { swarm_run_id: R, member_id: "sa-1", goal: 'You are "Lead the cleanup".', depth: 1 }, 1_001_000);
    s = applySwarmEvent(s, "subagent.complete", { swarm_run_id: R, member_id: "sa-1", status: "done", summary }, 1_002_000);
    // the stored result comes with the run snapshot's member row (mergeSnapshot)
    if (result !== undefined) s = { ...s, runs: { ...s.runs, [R]: { ...s.runs[R]!, members: { ...s.runs[R]!.members, "sa-1": { ...s.runs[R]!.members["sa-1"]!, result } } } } };
    return buildTree(s, { status: "idle", activity: null }).nodes[memberKey(R, "sa-1")]!;
  };
  it("a fenced JSON report", () => {
    const n = tree('```json\n{"status": "done", "summary": "Started the sub-helper. It deleted alpha."}\n```');
    expect(n.status).toBe("done");
    expect(n.activity).toBe("Started the sub-helper. It deleted alpha.");
  });
  it("an empty summary row falls back to the stored result", () => {
    expect(tree("", { status: "done", summary: "Deleted alpha, kept beta" }).activity).toBe("Deleted alpha, kept beta");
    expect(tree(null, { ref: "swarm/run/sa-1.result.txt", preview: "Big table written" }).activity).toBe("Big table written");
  });
});

describe("memberReport (S12 F2 on screens that draw rows themselves, e.g. the mobile run card)", () => {
  it("gives the summary sentence of a fenced JSON report, else the stored result's", async () => {
    const { memberReport } = await import("./swarm-tree");
    expect(memberReport({ summary: '```json\n{"status": "done", "summary": "Deleted alpha and beta."}\n```' })).toBe("Deleted alpha and beta.");
    expect(memberReport({ summary: "", result: { status: "done", summary: "Tidied both folders." } })).toBe("Tidied both folders.");
    expect(memberReport({ summary: '{"status":"done"}', result: { ref: "r", preview: "Long report preview" } })).toBe("Long report preview");
    expect(memberReport({ summary: null, result: null })).toBe("");
    expect(memberReport({ summary: "Plain sentence." })).toBe("Plain sentence.");
  });
});
