import { describe, expect, it } from "vite-plus/test";

import { DAY_MS, HEBBIAN_FAN_OUT, hebbian } from "./plasticity.ts";
import { T0, distinctStatement, dumpTables, memoryStore, saved } from "./testHelpers.ts";

const assocCount = (store: ReturnType<typeof memoryStore>, node: string) =>
  Number(
    store.db
      .prepare("SELECT COUNT(*) AS n FROM link WHERE type = 'ASSOC' AND (src = ? OR dst = ?)")
      .get(node, node)?.n,
  );

describe("markUsed", () => {
  it("strengthens a memory at most once per UTC day, whichever device recalls it", () => {
    const clock = { now: T0 + 10 * 3_600_000 };
    const a = memoryStore("deviceaa", clock);
    const [x, y, z] = [0, 1, 2].map(
      (index) => saved(a.remember({ statement: distinctStatement(index), origin: "agent" }, {})).id,
    ) as [string, string, string];

    expect(a.markUsed([x, y, x])).toEqual({ reinforced: 2, associated: 1 });
    const ops = a.opCount();
    clock.now += 3_600_000;
    expect(a.markUsed([y, x])).toEqual({ reinforced: 0, associated: 0 });
    expect(a.opCount()).toBe(ops);
    expect(a.markUsed([x, z])).toEqual({ reinforced: 1, associated: 1 });
    expect(a.markUsed(["unknown"])).toEqual({ reinforced: 0, associated: 0 });

    const b = memoryStore("devicebb", clock);
    b.ingest(a.ops());
    expect(b.markUsed([x])).toEqual({ reinforced: 0, associated: 0 });
    expect(b.opCount()).toBe(a.opCount());

    clock.now = T0 + DAY_MS + 60_000;
    expect(a.markUsed([x, y])).toEqual({ reinforced: 2, associated: 1 });
    // Being recalled is not being restated: it renews strength, never evidence.
    expect(a.get(x)!.memory).toMatchObject({
      reinforcements: 1,
      evidenceAt: T0 + 10 * 3_600_000,
      lastAt: clock.now,
    });
    const pair = a.graph().links.find((link) => link.id === `assoc:${[x, y].sort().join("|")}`)!;
    expect(pair.weight).toBeCloseTo(hebbian(hebbian(0, 1, 1), 1, 1), 12);
    expect(a.activity(1)[0]!.summary).toBe("Recalled 2 memories");
  });

  it("caps each node's ASSOC fan-out by dropping the weakest links", () => {
    const clock = { now: T0 };
    const store = memoryStore("deviceaa", clock);
    const hub = saved(store.remember({ statement: distinctStatement(0), origin: "agent" }, {})).id;
    const others = Array.from(
      { length: 30 },
      (_, index) =>
        saved(store.remember({ statement: distinctStatement(index + 1), origin: "agent" }, {})).id,
    );
    const strong = others.slice(0, 5);
    for (const other of strong) store.markUsed([hub, other]);
    clock.now += DAY_MS;
    for (const other of strong) store.markUsed([hub, other]);
    for (const other of others.slice(5)) store.markUsed([hub, other]);

    expect(assocCount(store, hub)).toBe(HEBBIAN_FAN_OUT);
    const kept = new Set(
      store.graph().links.flatMap((link) => (link.type === "ASSOC" ? [link.from, link.to] : [])),
    );
    for (const other of strong) expect(kept.has(other)).toBe(true);
    for (const id of [hub, ...others]) {
      expect(assocCount(store, id)).toBeLessThanOrEqual(HEBBIAN_FAN_OUT);
    }
    const before = dumpTables(store);
    store.rebuild();
    expect(dumpTables(store)).toEqual(before);
  });
});
