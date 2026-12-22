import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { openNodeSqlite } from "./adapters/nodeSqlite.ts";
import { WORKING_SET_CAP, WORKING_SET_TARGET, runConsolidation } from "./consolidate.ts";
import type { Op } from "./ops.ts";
import { DAY_MS } from "./plasticity.ts";
import { MemoryInputError, MemoryStore } from "./store.ts";
import {
  T0,
  distinctStatement,
  dumpTables,
  memoryStore,
  removeDir,
  saved,
  tempDir,
} from "./testHelpers.ts";
import { MAX_PINS } from "./views.ts";

const WEB = { repo: "repo:github.com/acme/web" };
const API = { repo: "repo:github.com/acme/api" };

const seeded = (seed: number) => {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    return state / 2 ** 31;
  };
};

const shuffled = <T>(values: ReadonlyArray<T>, seed: number): Array<T> => {
  const random = seeded(seed);
  return values
    .map((value) => ({ value, key: random() }))
    .sort((a, b) => a.key - b.key)
    .map((entry) => entry.value);
};

describe("recall past dead rows", () => {
  it.each(["archived", "superseded", "sibling repo"])(
    "finds the live memory behind 45 better-matching %s rows",
    (kind) => {
      const store = memoryStore("deviceaa", { now: T0 });
      for (let index = 0; index < 45; index += 1) {
        const context = kind === "sibling repo" ? API : WEB;
        const dead = saved(
          store.remember(
            { statement: distinctStatement(index, "Zebra zebra"), origin: "agent", about: [] },
            context,
          ),
        );
        if (kind === "archived") store.archive(dead.id);
        if (kind === "superseded") {
          store.correct(dead.id, distinctStatement(index + 100, "Yak"), WEB, "user");
        }
      }
      const live = saved(
        store.remember(
          {
            statement: "The long nightly import job also happens to mention a zebra once",
            origin: "agent",
            about: [],
          },
          WEB,
        ),
      );
      const { included } = store.recall({ query: "zebra", context: WEB, budget: 400 });
      expect(included.map((item) => item.memory.id)).toEqual([live.id]);
    },
  );

  it("drops the vector of a memory that leaves the active set", () => {
    const store = memoryStore("deviceaa", { now: T0 });
    const ids = [0, 1, 2].map(
      (index) =>
        store.remember({ statement: distinctStatement(index), origin: "user" }, {}).memory.id,
    );
    store.putEmbeddings(
      "m1",
      ids.map((id) => ({ id, vector: new Float32Array([1, 0]) })),
    );
    store.archive(ids[0]!);
    store.erase(ids[1]!);
    const left = store.db.prepare("SELECT item_id FROM emb").all();
    expect(left.map((row) => row.item_id)).toEqual([ids[2]]);
    store.restore(ids[0]!);
    expect(store.missingEmbeddings("m1", 10).map((row) => row.id)).toEqual([ids[0]]);
  });
});

describe("v2 to v3 migration", () => {
  it("backs the file up, refolds once without writing ops, and heals after a v2 build ran", () => {
    const dir = tempDir("v3");
    try {
      const path = NodePath.join(dir, "memory.db");
      const clock = { now: T0 };
      const store = memoryStore("deviceaa", clock, path);
      const { id } = store.remember(
        { statement: "I prefer pnpm", origin: "user", pin: true },
        {},
      ).memory;
      const ops = store.ops();
      const expected = dumpTables(store);
      // What a v2 build leaves behind: no marker, and rows without any of the v3 values.
      const downgrade = () => {
        const raw = openNodeSqlite(path);
        raw.exec("DELETE FROM kv_meta WHERE key = 'v3_migrated'");
        raw.exec("UPDATE memory SET confirmed_at = NULL, evidence_at = NULL, review_at = NULL");
        raw.exec("DELETE FROM fts_map");
        raw.close();
      };
      store.close();
      expect(NodeFS.existsSync(`${path}.v2.bak`)).toBe(false);
      downgrade();

      const migrated = memoryStore("deviceaa", clock, path);
      expect(migrated.ops()).toEqual(ops);
      expect(dumpTables(migrated)).toEqual(expected);
      expect(migrated.requireMemory(id)).toMatchObject({ confirmedAt: T0, evidenceAt: T0 });
      expect(migrated.recall({ query: "pnpm", context: {} }).included).toHaveLength(1);
      migrated.close();
      const backup = openNodeSqlite(`${path}.v2.bak`);
      expect(backup.prepare("SELECT evidence_at FROM memory").get()?.evidence_at).toBeNull();
      backup.close();
      expect(NodeFS.readdirSync(dir).filter((file) => file.endsWith(".tmp"))).toEqual([]);

      // A v2 build opening the migrated file resets only `schema_version`.
      const v2 = openNodeSqlite(path);
      v2.exec("UPDATE kv_meta SET value = '2' WHERE key = 'schema_version'");
      v2.exec("UPDATE memory SET evidence_at = NULL");
      v2.close();
      const healed = memoryStore("deviceaa", clock, path);
      expect(dumpTables(healed)).toEqual(expected);
      expect(healed.opCount()).toBe(ops.length);
      healed.close();
    } finally {
      removeDir(dir);
    }
  });

  it("seeds no domains and writes none", () => {
    const store = memoryStore("deviceaa", { now: T0 });
    store.remember(
      { statement: "The web app runs on Vercel", origin: "user", about: ["Vercel"] },
      WEB,
    );
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM domain").get()?.n).toBe(0);
    expect(
      store.db.prepare("SELECT COUNT(*) AS n FROM entity WHERE domain_id IS NOT NULL").get()?.n,
    ).toBe(0);
  });
});

describe("fold", () => {
  it("converges for every op type in any arrival order, and gives the same ids for a seed", () => {
    const run = () => {
      const clock = { now: T0 };
      const open = (deviceId: string, seed: number) =>
        MemoryStore.open({
          storage: openNodeSqlite(":memory:"),
          deviceId,
          clock: () => clock.now,
          random: seeded(seed),
        });
      const a = open("deviceaa", 1);
      const b = open("devicebb", 2);
      const say = (store: MemoryStore, index: number, context = {}) =>
        saved(store.remember({ statement: distinctStatement(index), origin: "agent" }, context)).id;
      const x = say(a, 1, WEB);
      const y = say(a, 2, WEB);
      const z = say(a, 3);
      const old = [4, 5, 6].map((index) => say(a, index));
      b.ingest(a.ops());
      for (const store of [a, b]) {
        clock.now += 1_000;
        store.markUsed([x, y]);
      }
      a.feedback(z, "override", "agent");
      clock.now += 1_000;
      b.feedback(z, "confirm", "user");
      a.feedback(y, "dismiss", "agent");
      a.pin(x, true, "agent");
      b.pin(z, true);
      clock.now += 1_000;
      const into = b.remember({ statement: "They are all alike", origin: "user" }, {}).memory.id;
      b.applyPlan(() => ({
        count: 1,
        ops: [{ type: "memory.compress", payload: { ids: old, into } }],
      }));
      b.restore(old[0]!);
      clock.now += 1_000;
      // Both devices put the repo to sleep while apart; it has slept since the first one.
      for (const store of [a, b]) {
        store.applyPlan(() => ({
          count: 1,
          ops: [{ type: "scope.hibernate", payload: { scope: WEB.repo, capsule: "asleep" } }],
        }));
        clock.now += DAY_MS;
      }
      a.wakeScope(WEB.repo);
      a.decay(x);
      a.erase(y);
      clock.now += 1_000;
      const all: ReadonlyArray<Op> = [
        ...a.ops(),
        ...b.ops().filter((op) => op.deviceId === "devicebb"),
      ];
      a.ingest(b.ops());
      b.ingest(a.ops());
      return { all, a: dumpTables(a), b: dumpTables(b), clock };
    };
    const first = run();
    expect(first.b).toEqual(first.a);
    for (let seed = 1; seed <= 12; seed += 1) {
      const replica = memoryStore(`replica${seed}`, first.clock);
      const order = shuffled(first.all, seed);
      for (let start = 0; start < order.length; start += 3) {
        replica.ingest(order.slice(start, start + 3));
      }
      expect(dumpTables(replica), `seed ${seed}`).toEqual(first.a);
    }
    const second = run();
    expect(second.all).toEqual(first.all);
    expect(second.a).toEqual(first.a);
  });
});

describe("two clocks", () => {
  it("retires a stale fact however often it is recalled, and keeps identity for three years", () => {
    const clock = { now: T0 };
    const store = memoryStore("deviceaa", clock);
    const fact = saved(
      store.remember(
        { statement: "Staging deploys go through the old Jenkins box", origin: "agent" },
        {},
      ),
    );
    const name = store.remember({ statement: "My name is Robin", origin: "user" }, {}).memory;
    const start = fact.weight;
    for (let day = 0; day < 3 * 365; day += 5) {
      clock.now += 5 * DAY_MS;
      store.markUsed([fact.id]);
      if (day % 30 === 0) store.consolidate({ owner: "test" });
    }
    const zombie = store.requireMemory(fact.id);
    expect(zombie.truth).toBeCloseTo(2 ** -3, 2);
    expect(zombie.weight).toBeLessThan(start / 4);
    expect(store.checkup()).toMatchObject([{ type: "memory", id: fact.id, reason: "stale" }]);
    // Once recall stops, it is archived like any other faded fact.
    clock.now += 120 * DAY_MS;
    store.consolidate({ owner: "test" });
    expect(store.requireMemory(fact.id).state).toBe("archived");
    expect(store.requireMemory(name.id)).toMatchObject({ state: "active", truth: 1 });
    const recalled = store.recall({ query: "what is my name", context: {} });
    expect(recalled.included.map((item) => item.memory.id)).toEqual([name.id]);
  });

  it("lets only the user lift stability past 30 days, while an agent restating renews evidence", () => {
    const clock = { now: T0 };
    const store = memoryStore("deviceaa", clock);
    const statement = "Invoices are rounded to the nearest cent";
    const { id } = saved(store.remember({ statement, origin: "agent" }, {}));
    const stability = () =>
      Number(store.db.prepare("SELECT stab FROM memory WHERE id = ?").get(id)?.stab);
    for (let index = 0; index < 20; index += 1) {
      clock.now += 25 * DAY_MS;
      store.remember({ statement, origin: "agent" }, {});
    }
    expect(stability()).toBeLessThanOrEqual(30);
    expect(store.requireMemory(id)).toMatchObject({ evidenceAt: clock.now, confirmedAt: null });
    clock.now += 25 * DAY_MS;
    store.feedback(id, "confirm", "user");
    expect(stability()).toBeGreaterThan(30);
    expect(store.requireMemory(id)).toMatchObject({
      confirmedAt: clock.now,
      evidenceAt: clock.now,
    });
    expect(() => store.feedback(id, "confirm", "agent")).toThrow(/Only the user/);
  });
});

describe("pins", () => {
  it("caps them at 12, naming the three weakest, and lapses an agent's pin without archiving", () => {
    const clock = { now: T0 };
    const store = memoryStore("deviceaa", clock);
    const pinned = Array.from({ length: MAX_PINS - 1 }, (_, index) => {
      return store.remember({ statement: distinctStatement(index), origin: "user", pin: true }, {})
        .memory;
    });
    const agent = saved(
      store.remember({ statement: distinctStatement(50), origin: "agent", pin: true }, WEB),
    );
    expect(pinned[0]).toMatchObject({ reviewAt: T0 + 180 * DAY_MS, expiresAt: null });
    expect(agent).toMatchObject({ pinned: true, expiresAt: T0 + 30 * DAY_MS });

    const ops = store.opCount();
    const extra = { statement: distinctStatement(51), origin: "user" as const, pin: true };
    let error: unknown;
    try {
      store.remember(extra, {});
    } catch (cause) {
      error = cause;
    }
    expect(error).toBeInstanceOf(MemoryInputError);
    expect(error).toMatchObject({ reason: "pin_limit" });
    const named = [...pinned, agent].filter(({ id }) => (error as Error).message.includes(id));
    expect(named).toHaveLength(3);
    expect(store.opCount()).toBe(ops);
    // Pinning what is already pinned takes no new place.
    expect(store.pin(pinned[0]!.id, true).pinned).toBe(true);

    clock.now += 31 * DAY_MS;
    expect(store.consolidate({ owner: "test" })).toMatchObject({ pinsExpired: 1, archived: 0 });
    expect(store.requireMemory(agent.id)).toMatchObject({ pinned: false, state: "active" });
    expect(store.remember(extra, {}).memory.pinned).toBe(true);
  });

  it("offers pins past the cap in Checkup and leaves them out of the primer", () => {
    const a = memoryStore("deviceaa", { now: T0 });
    const b = memoryStore("devicebb", { now: T0 });
    for (let index = 0; index < 8; index += 1) {
      a.remember({ statement: distinctStatement(index), origin: "user", pin: true }, {});
      b.remember({ statement: distinctStatement(index + 20), origin: "user", pin: true }, {});
    }
    a.ingest(b.ops());
    const cards = a.checkup();
    expect(cards.map((card) => card.type === "memory" && card.reason)).toEqual(
      Array.from({ length: 4 }, () => "pin_overflow"),
    );
    const primer = a.primer({});
    for (const card of cards) expect(primer.ids).not.toContain(card.id);
    a.resolveCheckup({ type: "keep", id: cards[0]!.id });
    expect(a.requireMemory(cards[0]!.id)).toMatchObject({ pinned: false, state: "active" });
    expect(a.checkup()).toHaveLength(3);
  });
});

describe("hibernation", () => {
  it("puts a quiet repo to sleep and resumes its strength, but not its truth, on return", () => {
    const clock = { now: T0 };
    const store = memoryStore("deviceaa", clock);
    const { id } = saved(
      store.remember(
        { statement: "The web app deploys from the release branch", origin: "agent" },
        WEB,
      ),
    );
    clock.now += 100 * DAY_MS;
    expect(store.consolidate({ owner: "test" })).toMatchObject({ hibernated: 1, archived: 0 });
    const asleep = store.requireMemory(id);
    const [scope] = store.hibernatedScopes();
    expect(scope).toMatchObject({ scope: WEB.repo, hibernatedAt: clock.now });
    expect(scope!.capsule).toBe(
      "2026-01-01 to 2026-01-01: 1 fact\n- The web app deploys from the release branch",
    );
    expect(store.list().total).toBe(1);

    clock.now += 300 * DAY_MS;
    expect(store.consolidate({ owner: "test" })).toMatchObject({ hibernated: 0, archived: 0 });
    store.remember({ statement: "The web app now has a status page", origin: "agent" }, WEB);
    expect(store.hibernatedScopes()).toEqual([]);
    expect(store.wakeScope(WEB.repo)).toBeNull();
    const awake = store.requireMemory(id);
    expect(awake.lastAt).toBe(asleep.lastAt + 300 * DAY_MS);
    expect(awake.evidenceAt).toBe(T0);
    expect(awake.truth!).toBeLessThan(asleep.truth! / 1.7);
    expect(store.consolidate({ owner: "test" })).toMatchObject({ archived: 0 });
  });

  it("erases a memory's words from capsules, on this device and on others", () => {
    const clock = { now: T0 };
    const a = memoryStore("deviceaa", clock);
    const b = memoryStore("devicebb", clock);
    const { id } = a.remember(
      { statement: "The launch codename is Bluebird", origin: "user" },
      WEB,
    ).memory;
    clock.now += 100 * DAY_MS;
    a.consolidate({ owner: "test" });
    b.ingest(a.ops());
    expect(b.hibernatedScopes()[0]!.capsule).toContain("Bluebird");
    clock.now += 1_000;
    a.erase(id);
    b.ingest(a.ops());
    for (const store of [a, b]) {
      expect(JSON.stringify([store.ops(), store.hibernatedScopes()])).not.toContain("Bluebird");
    }
    expect(dumpTables(b)).toEqual(dumpTables(a));
  });
});

describe("compression and the working set", () => {
  const restated = [
    "Nightly export jobs for Snowflake run slowly on Mondays",
    "Nightly export jobs for Snowflake run slowly on Mondays again",
    "The nightly export jobs for Snowflake run slowly on Mondays",
    "Snowflake credentials rotate through Vault every quarter",
    "Finance reads Snowflake dashboards before the board meeting",
  ];
  const seed = (store: MemoryStore) => {
    const about = [store.upsertEntity({ name: "Snowflake", etype: "tool" })];
    // Asserted straight into the log: `remember` would fold the restatements together.
    store.applyPlan(() => ({
      count: restated.length,
      ops: restated.map((text) => ({
        type: "memory.assert" as const,
        payload: {
          id: store.newId(),
          kind: "fact" as const,
          text,
          scope: "personal",
          origin: "agent",
          importance: 0.6,
          sensitivity: 0,
          about,
        },
      })),
    }));
  };

  it("without a model, folds only restatements under one member's own words", () => {
    const clock = { now: T0 };
    const store = memoryStore("deviceaa", clock);
    seed(store);
    clock.now += 61 * DAY_MS;
    expect(store.consolidate({ owner: "test" })).toMatchObject({ compressed: 3, archived: 0 });
    const active = store.list().items;
    const insight = active.find((item) => item.kind === "insight")!;
    expect(insight).toMatchObject({ gen: 1, origin: "agent" });
    expect(restated.slice(0, 3)).toContain(insight.text);
    expect(active.map((item) => item.text)).toEqual(expect.arrayContaining(restated.slice(3)));
    const folded = store.list({ states: ["archived"] }).items;
    expect(folded).toHaveLength(3);
    for (const item of folded) {
      expect(item).toMatchObject({ compressedInto: insight.id, validTo: null });
    }
    const links = store
      .graph({ history: true })
      .links.filter((link) => link.type === "LEARNED_FROM");
    expect(links.map((link) => link.to).sort()).toEqual(folded.map((item) => item.id).sort());

    expect(store.restore(folded[0]!.id)).toMatchObject({ state: "active", compressedInto: null });
    expect(store.consolidate({ owner: "test" })).toMatchObject({ compressed: 0 });

    store.erase(folded.find((item) => item.text === insight.text)!.id);
    expect(JSON.stringify(store.ops())).not.toContain(`"${insight.text}"`);
  });

  it("lets a model write the insight instead, and never compresses an insight again", async () => {
    const clock = { now: T0 };
    const store = memoryStore("deviceaa", clock);
    seed(store);
    clock.now += 61 * DAY_MS;
    const llm = {
      complete: async () =>
        '{"text": "Snowflake exports are slow on Mondays", "replaces": [1, 2, 3, 4, 5]}',
    };
    const report = await runConsolidation(store, { owner: "test", llm });
    expect(report).toMatchObject({ compressed: 5 });
    expect(store.list().items.map((item) => [item.text, item.gen])).toEqual([
      ["Snowflake exports are slow on Mondays", 1],
    ]);
    clock.now += 61 * DAY_MS;
    expect(await runConsolidation(store, { owner: "test", llm })).toMatchObject({ compressed: 0 });
  });

  it("archives the weakest past 500 active memories, never pins or identity", () => {
    const clock = { now: T0 };
    const store = memoryStore("deviceaa", clock);
    const name = store.remember({ statement: "My name is Robin", origin: "user" }, {}).memory.id;
    const pin = store.remember(
      { statement: distinctStatement(9_999), origin: "user", pin: true, importance: 0.1 },
      {},
    ).memory.id;
    store.applyPlan(() => ({
      count: 1,
      ops: Array.from({ length: WORKING_SET_CAP }, (_, index) => ({
        type: "memory.assert" as const,
        payload: {
          id: `m${String(index).padStart(4, "0")}`,
          kind: "fact" as const,
          text: distinctStatement(index),
          scope: "personal",
          origin: "agent",
          importance: 0.3 + index / 1_000,
          sensitivity: 0,
        },
      })),
    }));
    expect(store.consolidate({ owner: "test" })).toMatchObject({
      evicted: WORKING_SET_CAP + 2 - WORKING_SET_TARGET,
    });
    expect(store.list().total).toBe(WORKING_SET_TARGET);
    for (const id of [name, pin, "m0499"]) expect(store.requireMemory(id).state).toBe("active");
    expect(store.requireMemory("m0000").state).toBe("archived");
  });
});

describe("local layout", () => {
  it("fills in unplaced entities without an op, and loses to a placement that synced", () => {
    const store = memoryStore("deviceaa", { now: T0 });
    store.remember(
      { statement: "The web app runs on Vercel", origin: "user", about: ["Vercel"] },
      {},
    );
    const vercel = () => store.graph().entities.find((entity) => entity.name === "Vercel")!;
    const { id } = vercel();
    const ops = store.opCount();
    store.saveLocalLayout([{ id, x: 1, y: 2 }]);
    expect(vercel()).toMatchObject({ x: 1, y: 2 });
    expect(store.opCount()).toBe(ops);
    store.placeEntities([{ id, x: 7, y: 8 }]);
    expect(vercel()).toMatchObject({ x: 7, y: 8 });
    expect(store.getLocalLayout()).toEqual([{ id, x: 1, y: 2 }]);
    store.resetLocalLayout();
    expect(store.getLocalLayout()).toEqual([]);
  });

  it("maps no user node until something is about them, and no entity nothing mentions", () => {
    const store = memoryStore("deviceaa", { now: T0 });
    const { id } = saved(
      store.remember(
        { statement: "Backups land in Glacier", origin: "agent", about: ["Glacier"] },
        WEB,
      ),
    );
    expect(
      store
        .graph()
        .entities.map((entity) => entity.name)
        .toSorted(),
    ).toEqual(["Glacier", "web"]);
    store.archive(id);
    expect(store.graph()).toMatchObject({ entities: [], memories: [], links: [] });
  });
});
