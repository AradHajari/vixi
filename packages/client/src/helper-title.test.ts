import { describe, expect, it } from "vitest";
import { applySwarmEvent, emptySwarm } from "./swarm";
import { buildTree, helperTitle, memberKey } from "./swarm-tree";

// The same table as python/hermes_cloud/tests/test_delegation_ext.py `test_goal_title_role_prompts` (the instance's
// twin, delegation_ext.goal_title): keep them in step.
const CASES: [string, string][] = [
  // Prod 2026-11-19 (Fast model): the goals were role prompts, so the rows read "You are …".
  ['You are the helper named "Lead the cleanup". Do NOT do the cleanup work yourself. Your only job: start exactly one sub-helper', "Lead the cleanup"],
  ['You are "Tidy scratch folders". Use the terminal, one command at a time, in this order: (1) mkdir -p /opt/data', "Tidy scratch folders"],
  ["You are “Lead the cleanup.” Do it now", "Lead the cleanup"],
  ["You are a research assistant. Find three flights from YVR to SFO under $300. Then report.", "Find three flights from YVR to SFO under $300"],
  ["You are a QA helper.\nCheck the signup flow on staging\nmore details here", "Check the signup flow on staging"],
  ["You are a helper. Your only job is to tidy the scratch folders.", "Tidy the scratch folders"],
  ["You are careful. You are precise.\nYour task: summarise the PR", "Summarise the PR"],
  ["Act as a reviewer. Review PR 12 for bugs.", "Review PR 12 for bugs"],
  ["You're an expert copywriter", "Expert copywriter"],
  ["You are a helper", "Helper"],
  ["Task: Tidy the scratch folders", "Tidy the scratch folders"],
  ["Name: Tidy scratch folders\nDelete things", "Tidy scratch folders"],
  ["Your job is to check the changelog links.", "Check the changelog links"],
  // Plain goals keep their first line / sentence, markup stripped, cut at a word.
  ["Draft the release notes from the merged PRs", "Draft the release notes from the merged PRs"],
  ['Lead the release\n[[mock:steps [{"text":"x"}]]]', "Lead the release"],
  ["## Collect the **quarterly** GDP figures for every country in the euro area and compare them with the previous year. Then write a summary.", "Collect the quarterly GDP figures for every country in the euro…"],
  ["Check disk usage on the Mac:\n$ du -sh ~/*", "Check disk usage on the Mac"],
  ["Compute 17*23 and check it", "Compute 17*23 and check it"],
  ["Your name tag says hi", "Your name tag says hi"],
  // Prod 2026-11-19 run 3 (S12 F1): a single-quoted name, and apostrophes inside words are never a name.
  ["You are 'Tidy scratch folders'. Work in the terminal, one command at a time, using the scratch directory", "Tidy scratch folders"],
  ["You are \u2018Lead the cleanup\u2019, a helper. Start one sub-helper", "Lead the cleanup"],
  ["You are the user's helper. Check the user's calendar for Friday.", "Check the user's calendar for Friday"],
  ["You're 'Pricing scout': compare three plans", "Pricing scout"],
  ["", ""],
];

describe("helperTitle: a short human name, never role-prompt text", () => {
  it.each(CASES)("%j -> %j", (goal, want) => {
    expect(helperTitle(goal)).toBe(want);
  });
  it("never starts with 'You are' and stays one short line", () => {
    for (const [goal] of CASES) {
      const t = helperTitle(goal);
      expect(t).not.toMatch(/^you\s+are\b/i);
      expect(t).not.toMatch(/\n/);
      expect(t.length).toBeLessThanOrEqual(64);
    }
  });
  it("is the tree's default row name, so stored helpers with a role-prompt goal read right too", () => {
    const R = "run_aaaaaaaaaaaa";
    let s = emptySwarm();
    s = applySwarmEvent(s, "swarm.run", { swarm_run_id: R, status: "running", title: "Clean up" }, 1_000_000);
    s = applySwarmEvent(s, "subagent.start", { swarm_run_id: R, member_id: "sa-1", goal: 'You are the helper named "Lead the cleanup". Do NOT do it yourself.', depth: 1 }, 1_001_000);
    s = applySwarmEvent(s, "subagent.start", { swarm_run_id: R, member_id: "sa-2", goal: 'You are "Tidy scratch folders". Use the terminal.', depth: 2, parent_id: "sa-1" }, 1_002_000);
    const tree = buildTree(s, { status: "running", activity: null });
    expect(tree.nodes[memberKey(R, "sa-1")]?.name).toBe("Lead the cleanup");
    expect(tree.nodes[memberKey(R, "sa-2")]?.name).toBe("Tidy scratch folders");
  });
});
