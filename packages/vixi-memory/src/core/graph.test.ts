import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { openNodeSqlite } from "./adapters/nodeSqlite.ts";
import type { Op } from "./ops.ts";
import { DAY_MS } from "./plasticity.ts";
import { SCHEMA_SQL } from "./schema.ts";
import { MemoryInputError } from "./store.ts";
import { T0, dumpTables, memoryStore, removeDir, saved, tempDir } from "./testHelpers.ts";

const WEB = "repo:github.com/acme/web";
const API = "repo:github.com/acme/api";

describe("graph snapshot", () => {
  it("carries every memory state with entity ids, and entity mass from active weights", () => {
    const clock = { now: T0 };
    const store = memoryStore("deviceaa", clock);
    const context = { repo: WEB };
    const deploy = saved(
      store.remember(
        { statement: "The web app deploys to Vercel", origin: "agent", about: ["Vercel"] },
        context,
      ),
    );
    const preview = store.remember(
      { statement: "Preview builds run on Vercel too", origin: "user", about: ["Vercel"] },
      context,
    );
    const staging = saved(
      store.remember(
        { statement: "Staging lives on Fly", origin: "agent", about: ["Fly"] },
        context,
      ),
    );
    store.archive(staging.id);
    const fixed = store.correct(
      deploy.id,
      "The web app deploys to Vercel from main",
      context,
      "user",
    );
    clock.now += 2 * DAY_MS;

    const graph = store.graph({ history: true });
    expect(graph.revision).toBe(store.opCount());
    expect(graph.domains).toEqual([]);
    const vercel = graph.entities.find((entity) => entity.name === "Vercel")!;
    expect(vercel.x).toBeNull();
    const mentioning = graph.memories.filter(
      (memory) => memory.state === "active" && memory.entityIds.includes(vercel.id),
    );
    expect(mentioning.map((memory) => memory.id).sort()).toEqual(
      [preview.memory.id, fixed.memory.id].sort(),
    );
    expect(vercel.mass).toBeCloseTo(
      mentioning.reduce((total, memory) => total + memory.weight, 0),
      12,
    );
    const views = store.list({ states: ["active", "superseded", "archived"] }).items;
    expect(graph.memories).toHaveLength(views.length);
    for (const view of views) {
      const memory = graph.memories.find((entry) => entry.id === view.id)!;
      expect(memory).toMatchObject({
        state: view.state,
        weight: view.weight,
        tier: view.tier,
        validFrom: view.validFrom,
        validTo: view.validTo,
      });
      expect(memory.entityIds).toEqual(view.entities.map((entity) => entity.id));
    }
    expect(new Set(graph.memories.map((memory) => memory.state))).toEqual(
      new Set(["active", "superseded", "archived"]),
    );
  });

  it("round-trips entity placement and predicate links through a refold", () => {
    const clock = { now: T0 };
    const store = memoryStore("deviceaa", clock);
    store.remember(
      { statement: "The web app deploys to Vercel", origin: "agent", about: ["Vercel"] },
      { repo: WEB },
    );
    const entities = store.graph().entities;
    const vercel = entities.find((entity) => entity.name === "Vercel")!;
    const web = entities.find((entity) => entity.etype === "repo")!;

    store.placeEntities([
      { id: vercel.id, x: 10.12345, y: -3.456 },
      { id: "missing", x: 1, y: 1 },
      { id: web.id, x: Number.NaN, y: 0 },
    ]);
    const link = store.connect({ from: web.id, to: vercel.id, predicate: "  Deploys   To " });
    expect(link).toMatchObject({
      from: web.id,
      to: vercel.id,
      type: "REL",
      predicate: "deploys to",
      weight: 1,
    });
    const stability = () =>
      Number(store.db.prepare("SELECT stab FROM link WHERE id = ?").get(link.id)?.stab);
    const first = stability();
    clock.now += 5 * DAY_MS;
    expect(store.connect({ from: web.id, to: vercel.id, predicate: "deploys to" }).id).toBe(
      link.id,
    );
    expect(stability()).toBeGreaterThan(first);
    store.connect({ from: web.id, to: vercel.id, predicate: "uses" });
    expect(
      store.connect({ from: web.id, to: vercel.id, predicate: "x".repeat(60) }).predicate,
    ).toHaveLength(40);
    expect(store.graph().links.filter((entry) => entry.type === "REL")).toHaveLength(3);

    expect(() => store.connect({ from: web.id, to: web.id, predicate: "is" })).toThrow(
      MemoryInputError,
    );
    expect(() => store.connect({ from: web.id, to: vercel.id, predicate: "   " })).toThrow(
      /predicate/,
    );
    expect(() => store.connect({ from: "nope", to: vercel.id, predicate: "is" })).toThrow(
      /No entity/,
    );

    const before = dumpTables(store);
    store.rebuild();
    expect(dumpTables(store)).toEqual(before);
    const placed = store.graph().entities;
    expect(placed.find((entity) => entity.id === vercel.id)).toMatchObject({ x: 10.12, y: -3.46 });
    expect(placed.find((entity) => entity.id === web.id)).toMatchObject({ x: null, y: null });

    const summaries = store.activity(20).map((entry) => entry.summary);
    expect(summaries).toContain("Linked web → Vercel (deploys to)");
    expect(summaries).toContain("Arranged 2 entities");

    store.disconnect(link.id);
    expect(store.graph().links.some((entry) => entry.id === link.id)).toBe(false);
    const afterRemove = dumpTables(store);
    store.rebuild();
    expect(dumpTables(store)).toEqual(afterRemove);
    expect(() => store.disconnect(link.id)).toThrow(/No link/);
  });
});

describe("activity", () => {
  it("pages newest first and never shows the text of an erased memory, on any device", () => {
    const clock = { now: T0 };
    const a = memoryStore("deviceaa", clock);
    const b = memoryStore("devicebb", clock);
    const { memory } = a.remember({ statement: "My partner is called Robin", origin: "user" }, {});
    clock.now += 1_000;
    a.boost(memory.id);
    b.ingest(a.ops());
    expect(b.activity(10).map((entry) => entry.summary)).toEqual([
      "Reinforced “My partner is called Robin”",
      "Remembered “My partner is called Robin”",
    ]);
    clock.now += 1_000;
    a.erase(memory.id);
    b.ingest(a.ops());
    for (const store of [a, b]) {
      const entries = store.activity(10);
      expect(entries[0]).toMatchObject({ type: "forget", memoryId: memory.id });
      expect(JSON.stringify(entries)).not.toContain("partner");
      expect(JSON.stringify(store.ops())).not.toContain("partner");
    }

    for (let index = 0; index < 4; index += 1) {
      clock.now += 1_000;
      a.remember({ statement: `Fact number ${"abcd"[index]} about paging`, origin: "agent" }, {});
    }
    const all = a.activity(100);
    const firstPage = a.activity(3);
    const secondPage = a.activity(3, firstPage[2]!.hlc);
    expect([...firstPage, ...secondPage]).toEqual(all.slice(0, 6));
    expect(all.map((entry) => entry.hlc)).toEqual(
      all
        .map((entry) => entry.hlc)
        .sort()
        .reverse(),
    );
  });
});

describe("convergence", () => {
  it("ends with identical graph and list on every replica whatever the op order", () => {
    const clock = { now: T0 };
    const a = memoryStore("deviceaa", clock);
    const b = memoryStore("devicebb", clock);
    const context = { repo: WEB };
    const x = saved(
      a.remember(
        { statement: "The web app deploys to Vercel", origin: "agent", about: ["Vercel"] },
        context,
      ),
    );
    clock.now += 1_000;
    const y = b.remember(
      { statement: "Background jobs run on Fly machines", origin: "user", about: ["Fly"] },
      context,
    );
    b.ingest(a.ops());
    const named = (name: string) => b.graph().entities.find((entity) => entity.name === name)!.id;
    clock.now += 1_000;
    b.connect({ from: named("Fly"), to: named("Vercel"), predicate: "complements" });
    a.placeEntities([{ id: named("Vercel"), x: 4, y: 2 }]);
    b.markUsed([x.id, y.memory.id]);
    clock.now += DAY_MS;
    a.markUsed([x.id]);

    const all: ReadonlyArray<Op> = [
      ...a.ops(),
      ...b.ops().filter((op) => op.deviceId === "devicebb"),
    ];
    const replicas = [3, 7, 11].map((seed) => {
      const replica = memoryStore(`replica${seed}`, clock);
      const order = [...all].sort((p, q) => ((p.seq * seed) % 5) - ((q.seq * seed) % 5));
      for (let start = 0; start < order.length; start += 3) {
        replica.ingest(order.slice(start, start + 3));
      }
      return replica;
    });
    a.ingest(b.ops());
    b.ingest(a.ops());
    const states = ["active", "superseded", "archived"] as const;
    const expected = { graph: a.graph(), list: a.list({ states: [...states] }) };
    for (const store of [b, ...replicas]) {
      expect({ graph: store.graph(), list: store.list({ states: [...states] }) }).toEqual(expected);
    }
    expect(expected.graph.links.map((link) => link.type).sort()).toEqual(["ASSOC", "REL"]);
  });
});

describe("schema migration", () => {
  it("opens a v1 file, adds the missing columns and keeps existing rows", () => {
    const dir = tempDir("migrate");
    try {
      const path = NodePath.join(dir, "memory.db");
      const v1 = SCHEMA_SQL.replace(
        "  w_cache REAL,\n  predicate TEXT\n",
        "  w_cache REAL\n",
      ).replace(/emb_model TEXT,\n  confirmed_at[^)]*compressed_into TEXT\n/, "emb_model TEXT\n");
      expect(v1).not.toContain("  predicate TEXT\n");
      expect(v1).not.toContain("compressed_into");
      const raw = openNodeSqlite(path);
      raw.exec(v1);
      raw.exec("INSERT INTO kv_meta (key, value) VALUES ('schema_version', '1')");
      raw.exec(
        "INSERT INTO link (id, src, dst, type, origin, w_cache) VALUES ('old', 'a', 'b', 'ASSOC', 'recall', 0.1)",
      );
      raw.close();

      const clock = { now: T0 };
      const store = memoryStore("deviceaa", clock, path);
      const columns = store.db.prepare("PRAGMA table_info(link)").all();
      expect(columns.map((column) => column.name)).toContain("predicate");
      const kept = store.remember({ statement: "Lunch is at noon", origin: "user" }, {}).memory.id;
      expect(store.graph().memories).toMatchObject([
        { id: kept, disputed: false, gen: 0, compressedInto: null, expiresAt: null },
      ]);
      expect(
        store.db.prepare("SELECT value FROM kv_meta WHERE key = 'schema_version'").get()?.value,
      ).toBe("3");
      expect(
        store.db.prepare("SELECT predicate, w_cache FROM link WHERE id = 'old'").get(),
      ).toEqual({
        predicate: null,
        w_cache: 0.1,
      });
      const vercel = store.upsertEntity({ name: "Vercel", etype: "tool" });
      const fly = store.upsertEntity({ name: "Fly", etype: "tool" });
      expect(store.connect({ from: fly, to: vercel, predicate: "replaces" }).predicate).toBe(
        "replaces",
      );
      store.close();
      const reopened = memoryStore("deviceaa", clock, path);
      expect(reopened.graph().links.some((link) => link.predicate === "replaces")).toBe(true);
      reopened.close();
    } finally {
      removeDir(dir);
    }
  });
});

describe("scope isolation", () => {
  it("keeps thread and repo memories out of other threads and repos", () => {
    const store = memoryStore("deviceaa", { now: T0 });
    const threadOne = { threadId: "t1", repo: WEB };
    const threadTwo = { threadId: "t2", repo: WEB };
    store.remember(
      {
        statement: "Thread one is refactoring the billing page",
        origin: "agent",
        scope: "thread",
      },
      threadOne,
    );
    store.remember(
      { statement: "Web billing uses Stripe checkout", origin: "agent" },
      { repo: WEB },
    );
    store.remember(
      { statement: "Api billing sends invoices monthly", origin: "agent" },
      { repo: API },
    );
    const recalled = (context: typeof threadOne | { repo: string }) =>
      store
        .recall({ query: "billing", context, budget: 400 })
        .included.map((item) => item.memory.text)
        .sort();
    expect(recalled(threadOne)).toEqual([
      "Thread one is refactoring the billing page",
      "Web billing uses Stripe checkout",
    ]);
    expect(recalled(threadTwo)).toEqual(["Web billing uses Stripe checkout"]);
    expect(recalled({ repo: API })).toEqual(["Api billing sends invoices monthly"]);
  });
});

describe("embeddings and dry runs", () => {
  it("stores quantized vectors, seeds recall from a query vector, and explain writes nothing", () => {
    const clock = { now: T0 };
    const store = memoryStore("deviceaa", clock);
    const ui = saved(
      store.remember({ statement: "The design system lives in packages/ui", origin: "agent" }, {}),
    ).id;
    const lunch = store.remember({ statement: "Lunch is at noon on Fridays", origin: "user" }, {})
      .memory.id;
    expect(
      store
        .missingEmbeddings("m1", 10)
        .map((row) => row.id)
        .sort(),
    ).toEqual([ui, lunch].sort());
    store.putEmbeddings("m1", [
      { id: ui, vector: new Float32Array([1, 0, 0]) },
      { id: lunch, vector: new Float32Array([0, 1, 0]) },
      { id: "ghost", vector: new Float32Array([0, 0, 1]) },
    ]);
    expect(store.missingEmbeddings("m1", 10)).toEqual([]);
    expect(store.missingEmbeddings("m2", 10)).toHaveLength(2);
    expect(store.db.prepare("SELECT emb_model FROM memory WHERE id = ?").get(ui)?.emb_model).toBe(
      "m1",
    );

    const before = { ops: store.opCount(), tables: dumpTables(store) };
    const result = store.explain({
      query: "zzz qqq",
      context: {},
      budget: 200,
      queryVector: new Float32Array([0.9, 0.1, 0]),
      embModel: "m1",
    });
    expect(result.seeds.map((seed) => [seed.id, seed.ranks.vector])).toEqual([[ui, 1]]);
    expect(result.included[0]!.memory.id).toBe(ui);
    expect(store.opCount()).toBe(before.ops);
    expect(dumpTables(store)).toEqual(before.tables);
  });
});
