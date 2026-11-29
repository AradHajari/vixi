// The Run card's counts and nesting agree with the helper tree (the phone summary row and the dock).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildTree, effectiveRunStatus, memberRows, type SwarmMemberStatus, type UiSwarmRun } from "@hermes/client";
import { createTranslator } from "../../../../lib/i18n/format";
import messages from "../../../../../../../apps/app-assets/messages/app/en.json";
import { waitLabel } from "../team/team-row";
import { RUN, foldScene, teamScene } from "../team/fixtures";
import { askingMembers, isWorking, treeWorking } from "../team/team-summary";
import { MAX_INDENT, canStopAll, memberDepths, memberView } from "./run-card";

describe("working: the Run card's header and the phone summary count the same helpers", () => {
  it("a helper waiting for the person waits for you (the badge counts it), a queued one has not started: neither works", () => {
    const { swarm } = foldScene(teamScene("needs-you"));
    const run = swarm.runs[RUN]!;
    const tree = buildTree(swarm, { status: "running", activity: null });
    const asking = askingMembers(run);
    const card = memberRows(run).filter((r) => isWorking(r.member.status, asking.has(r.member.id))).length;
    const needing = Object.values(tree.nodes).filter((n) => n.kind !== "root" && n.needs.length > 0).length;
    expect(tree.size).toBe(7);
    expect(tree.active).toBe(6);            // queued included: not what "working" says
    expect(needing).toBeGreaterThan(0);
    expect(asking.size).toBe(needing);
    expect(treeWorking(tree)).toBe(5 - needing);
    expect(card).toBe(treeWorking(tree));
    expect(isWorking("queued")).toBe(false);
    expect(isWorking("waiting")).toBe(true);
    expect(isWorking("running", true)).toBe(false);
  });
});

describe("memberDepths: the card nests one step per level", () => {
  it("a 5-level chain counts every level; the card draws at most MAX_INDENT steps", () => {
    const { swarm } = foldScene(teamScene("deep"));
    const d = memberDepths(swarm.runs[RUN]!);
    expect(["d1", "d2", "d3", "d4", "d5", "d2b", "d3b"].map((id) => d.get(id))).toEqual([0, 1, 2, 3, 4, 1, 2]);
    expect(MAX_INDENT).toBe(3);
  });
  it("a parent loop or an unknown parent ends the chain", () => {
    const m = (id: string, parentId: string | null) => ({ id, parentId, kind: "child" }) as never;
    const d = memberDepths({ members: { a: m("a", "b"), b: m("b", "a"), c: m("c", "gone"), e: m("e", "c") } });
    expect(d.get("a")).toBe(1);
    expect(d.get("b")).toBe(1);
    expect(d.get("c")).toBe(0);
    expect(d.get("e")).toBe(1);
  });
});

describe("ask notices", () => {
  it("the instance's 'waiting for your approval' note is left to the ask cards; other notes stay", async () => {
    const { isAskNotice } = await import("./run-card");
    expect(isAskNotice("Helper “Clear the dist folders” on Alex's Mac is waiting for your approval.")).toBe(true);
    expect(isAskNotice("Helper “x” is waiting for your approval")).toBe(true);
    expect(isAskNotice("Budget is 80% spent.")).toBe(false);
  });
});

describe("memberView: the card's helper rows say what the dock says", () => {
  const t = createTranslator("en", messages, "app.chat.swarm");
  const find = (run: { members: Record<string, { goal: string }> }, start: string) => Object.values(run.members).find((m) => m.goal.startsWith(start)) as never;
  it("a queued helper waiting for a free spot says so (team-row waitLabel), like its dock row", () => {
    const { swarm } = foldScene(teamScene("running"));
    const run = swarm.runs[RUN]!;
    const v = memberView(run, effectiveRunStatus(run), find(run, "Re-run the flaky"), null, t, "en");
    expect(v.line).toBe(t("team.waitingOn.slot"));
    expect(v.line).toBe(waitLabel({ kind: "slot", detail: null } as never, t, "en"));
    expect(v.live).toBe(true);
    expect(v.shown).toBe("queued");
  });
  it("a helper the feed still shows as queued in an interrupted run reads as interrupted, with no Message or Stop", () => {
    const { swarm } = foldScene(teamScene("stopped"));
    const run = swarm.runs[RUN]!;
    const v = memberView(run, effectiveRunStatus(run), find(run, "Re-run the flaky"), null, t, "en");
    expect(v.live).toBe(false);
    expect(v.shown).toBe("interrupted");
    expect(v.line).toBe(t("status.interrupted"));
  });
});

describe("canStopAll: Stop all shows only while a helper of the run can still be stopped", () => {
  const { swarm } = foldScene(teamScene("starting"));   // Vixi running, one helper working
  const run = swarm.runs[RUN]!;
  /** The run with every helper (never Vixi itself) at `status`. */
  const all = (status: SwarmMemberStatus): UiSwarmRun => ({
    ...run, members: Object.fromEntries(Object.entries(run.members).map(([id, m]) => [id, m.kind === "root" ? m : { ...m, status }])),
  });
  it("a working helper: shown", () => {
    expect(effectiveRunStatus(run)).toBe("running");
    expect(memberRows(run).length).toBe(1);
    expect(canStopAll(run, "running")).toBe(true);
  });
  it("its only helper stopped while the run still reads running (prod 6d83105, before the idle watcher ends it): hidden", () => {
    for (const s of ["stopped", "done", "failed", "interrupted"] as const) expect(canStopAll(all(s), "running")).toBe(false);
  });
  it("a queued helper, or one waiting (on mail, its helpers or the person), can still be stopped", () => {
    for (const s of ["queued", "waiting", "running"] as const) expect(canStopAll(all(s), "running")).toBe(true);
    expect(canStopAll(all("waiting"), "waiting")).toBe(true);
  });
  it("an ended run never shows it, even if the feed still shows a helper working", () => {
    for (const s of ["done", "failed", "stopped", "interrupted"] as const) expect(canStopAll(run, s)).toBe(false);
  });
  it("Vixi itself (the root member) is not a helper Stop all would stop", () => {
    const root = { ...Object.values(run.members)[0]!, id: "root", kind: "root" as const, status: "running" as const };
    expect(canStopAll({ members: { ...all("stopped").members, root } }, "running")).toBe(false);
  });
});

describe("the Stop all fold (swarm.css .sw-foot)", () => {
  const css = readFileSync(new URL("./swarm.css", import.meta.url), "utf8");
  const rule = (sel: string) => new RegExp(`(^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`).exec(css)?.[2] ?? "";
  it("folded, the button is gone for taps, screen readers and Tab, after the fold has played", () => {
    const off = rule('.sw-foot:not([data-open="true"]) > div > .vc-foot');
    expect(off).toMatch(/opacity: 0/);
    expect(off).toMatch(/visibility: hidden/);
    expect(off).toMatch(/pointer-events: none/);
    expect(off).toMatch(/visibility 0s linear var\(--t-2\)/);
  });
  it("the fold's clip leaves room above the button for its focus ring, and gives the room back", () => {
    const box = rule(".sw-foot > div");
    const pad = Number(/padding-top: (\d+)px/.exec(box)?.[1]);
    expect(pad).toBeGreaterThanOrEqual(4);   // the global ring: 2 px wide, 2 px out
    expect(box).toMatch(new RegExp(`margin-top: -${pad}px`));
  });
});
