import { describe, expect, it } from "vitest";
import { ROOT_KEY, buildTree, type MemberKey, type Tree, type TreeNode, type TreeRow } from "@hermes/client";
import { foldScene, teamScene } from "./fixtures";
import { capRows, dockSlots, newestFirst, settleTree } from "./team-tree";
import { treeFailed, treeWorking } from "./team-summary";

// root ─ A ─ A1, A2 ; B ; C ; D ─ D1 ; E ; F   (all open)
const parents: Record<string, string | null> = { root: null, A: "root", A1: "A", A2: "A", B: "root", C: "root", D: "root", D1: "D", E: "root", F: "root" };
const tree = { nodes: Object.fromEntries(Object.entries(parents).map(([k, p]) => [k, { key: k, parentKey: p } as unknown as TreeNode])) } as unknown as Tree;
const rows: TreeRow[] = ["root", "A", "A1", "A2", "B", "C", "D", "D1", "E", "F"].map((key) => ({ key, depth: 0, hasChildren: false }));
const keys = (r: readonly TreeRow[]) => r.map((x) => x.key).join(",");
const pin = (...k: MemberKey[]) => new Set<MemberKey>([ROOT_KEY, ...k]);

describe("dockSlots", () => {
  it("gives 3-4 helpers on a laptop and more on tall screens, never fewer than 2", () => {
    expect(dockSlots(768, false)).toBe(5); // root + 3 + "more"
    expect(dockSlots(900, false)).toBe(6); // root + 4 + "more"
    expect(dockSlots(1440, false)).toBe(9);
    expect(dockSlots(500, false)).toBe(4);
    expect(dockSlots(820, true)).toBe(4); // 44 px touch rows: root + 2 + "more"
    expect(dockSlots(1180, true)).toBe(5);
  });
});

describe("capRows", () => {
  it("shows everything when it fits", () => {
    expect(keys(capRows(rows, tree, 10, pin()))).toBe(keys(rows));
  });
  it("fills the first rows in order, one slot left for the more row", () => {
    expect(keys(capRows(rows, tree, 5, pin()))).toBe("root,A,A1,A2");
  });
  it("keeps an asking row past the cap, with its parent, inside the same budget", () => {
    expect(keys(capRows(rows, tree, 6, pin("D1")))).toBe("root,A,A1,D,D1");
  });
  it("keeps the chat on screen", () => {
    expect(keys(capRows(rows, tree, 5, pin("F")))).toBe("root,A,A1,F");
  });
  it("lets pinned rows exceed the budget rather than hide an ask", () => {
    expect(keys(capRows(rows, tree, 5, pin("D1", "E", "F")))).toBe("root,D,D1,E,F");
  });
  it("never hides a single row behind a more row", () => {
    expect(keys(capRows(rows, tree, 9, pin()))).toBe("root,A,A1,A2,B,C,D,D1"); // "2 more"
    expect(keys(capRows(rows, tree, 5, pin("A1", "A2", "B", "C", "D1", "E")))).toBe(keys(rows)); // pins leave 1 hidden
  });
});

describe("capRows: failures stay in view", () => {
  it("keeps failed rows ahead of the in-order fill, with their parents, inside the budget", () => {
    expect(keys(capRows(rows, tree, 6, pin(), ["D1", "F"]))).toBe("root,A,D,D1,F");
  });
  it("never lets failures blow the budget (asks still win)", () => {
    expect(keys(capRows(rows, tree, 5, pin("E"), ["D1", "F", "C"]))).toBe("root,D,D1,E");
  });
});

describe("settleTree: a run that ended reads as ended", () => {
  const label = "Working with helpers";
  const rootLive = { status: "running" as const, activity: `${label} · Get version 1.4 ready to ship` };
  it("a queued helper of an interrupted run, and Vixi's hand-off row, read as interrupted", () => {
    const { swarm } = foldScene(teamScene("stopped"));
    const t = buildTree(swarm, rootLive);
    const flaky = Object.values(t.nodes).find((n) => n.name.startsWith("Re-run the flaky"))!;
    expect(flaky.status).toBe("queued");
    const s = settleTree(t, swarm.runs, label, (st) => `run:${st}`);
    expect(s.nodes[flaky.key]!.status).toBe("interrupted");
    expect(s.nodes[flaky.key]!.waitingOn).toBeNull();
    expect(s.root.status).toBe("interrupted");
    expect(s.root.activity).toBe("run:interrupted");
    expect(s.active).toBe(0);
    expect(treeWorking(s)).toBe(0);
    // Stable: the same objects again (memoised rows don't re-render).
    expect(settleTree(t, swarm.runs, label, (st) => `run:${st}`).nodes[flaky.key]).toBe(s.nodes[flaky.key]);
  });
  it("a run that failed ends Vixi's hand-off row as failed (header reads Didn't finish, no working spinner)", () => {
    const { swarm } = foldScene(teamScene("failed"));
    const built = buildTree(swarm, rootLive);
    const t = { ...built, nodes: Object.fromEntries(Object.entries(built.nodes).map(([k, n]) => [k, n.kind === "root" || n.kind === "earlier" ? n : { ...n, status: "failed" as const }])) } as typeof built;
    const s = settleTree(t, swarm.runs, label, (st) => `run:${st}`);
    expect(s.root.status).toBe("failed");
    expect(s.root.activity).toBe("run:failed");
    expect(treeWorking(s)).toBe(0);
  });
  it("a run whose helpers all finished ends Vixi's hand-off row as done (no stuck Working header)", () => {
    const { swarm } = foldScene(teamScene("done"));
    const built = buildTree(swarm, rootLive);
    const t = { ...built, nodes: Object.fromEntries(Object.entries(built.nodes).map(([k, n]) => [k, n.kind === "root" || n.kind === "earlier" ? n : { ...n, status: "done" as const }])) } as typeof built;
    const s = settleTree(t, swarm.runs, label, (st) => `run:${st}`);
    expect(s.root.status).toBe("done");
    expect(treeWorking(s)).toBe(0);
  });
  it("leaves a live run alone (same tree)", () => {
    const { swarm } = foldScene(teamScene("running"));
    const t = buildTree(swarm, rootLive);
    expect(settleTree(t, swarm.runs, label)).toBe(t);
  });
});

describe("treeFailed: the phone summary counts failures", () => {
  it("counts every failed helper at any depth", () => {
    const { swarm } = foldScene(teamScene("failed"));
    expect(treeFailed(buildTree(swarm, { status: "running", activity: null }))).toBe(2);
    const { swarm: ok } = foldScene(teamScene("running"));
    expect(treeFailed(buildTree(ok, { status: "running", activity: null }))).toBe(0);
  });
});

describe("newestFirst (owner 2026-11-28: the latest helper on top)", () => {
  it("reverses every node's helpers and leaves the feed tree untouched", () => {
    const t: Tree = buildTree(foldScene(teamScene("done")).swarm, { status: "idle" as const, activity: "" });
    const root = t.nodes[ROOT_KEY]!;
    const shown = newestFirst(t);
    expect(shown.nodes[ROOT_KEY]!.children).toEqual([...root.children].reverse());
    expect(t.nodes[ROOT_KEY]!.children).toEqual(root.children);            // no mutation of the settled tree
    for (const [k, n] of Object.entries(t.nodes)) expect(shown.nodes[k]!.children).toEqual([...n.children].reverse());
  });
});
