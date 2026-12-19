import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { DAY_MS, HEBBIAN_FAN_OUT } from "./plasticity.ts";
import {
  T0,
  distinctStatement,
  dumpTables,
  memoryStore,
  removeDir,
  tempDir,
} from "./testHelpers.ts";

const WEB = "repo:github.com/acme/web";
const EMPTY = { merged: 0, contradictions: 0, distilled: 0, archived: 0, assocPruned: 0 };

describe("consolidate", () => {
  it("merges entities duplicated offline, then settles the slot they now share", () => {
    const clockA = { now: T0 };
    const clockB = { now: T0 + 5 };
    const a = memoryStore("deviceaa", clockA);
    const b = memoryStore("devicebb", clockB);
    const context = { repo: WEB };
    const hosted = (object: string) => ({
      statement: `The web app is hosted on ${object}`,
      origin: "user" as const,
      kind: "relation" as const,
      subject: "Web app",
      predicate: "HOSTED_ON",
      object,
    });
    a.remember(hosted("Vercel"), context);
    b.remember(hosted("Netlify"), context);
    a.ingest(b.ops());
    b.ingest(a.ops());
    expect(a.list({ kinds: ["relation"] }).items).toHaveLength(2);

    const report = a.consolidate({ owner: "test" });
    // "Web app" and the repo entity "web" were each created on both devices.
    expect(report).toMatchObject({ merged: 2, contradictions: 1, primerRebuilt: true });
    const active = a.list({ kinds: ["relation"] }).items;
    expect(active.map((item) => item.text)).toEqual(["The web app is hosted on Netlify"]);
    expect(a.graph().entities.filter((entity) => entity.name === "Web app")).toHaveLength(1);

    b.ingest(a.ops());
    expect(dumpTables(b)).toEqual(dumpTables(a));
    expect(b.consolidate({ owner: "test" })).toMatchObject(EMPTY);
  });

  it("distills three restated episodes into one semantic memory, and leaves pairs alone", () => {
    const clock = { now: T0 };
    const store = memoryStore("deviceaa", clock);
    const context = { repo: WEB };
    const uses = (statement: string, object: string) =>
      store.remember(
        {
          statement,
          origin: "extractor",
          kind: "relation",
          subject: "Me",
          predicate: "USES",
          object,
        },
        context,
      ).memory.id;
    const episodes = [
      uses("Uses pnpm to install packages", "pnpm"),
      uses("Installs dependencies with pnpm everywhere", "pnpm"),
      uses("Reaches for pnpm when adding a dependency", "pnpm"),
    ];
    uses("Uses Vitest for unit tests", "Vitest");
    uses("Runs the Vitest watcher while coding", "Vitest");

    const report = store.consolidate({ owner: "test" });
    expect(report).toMatchObject({ distilled: 1, contradictions: 0, merged: 0 });
    const active = store.list({ kinds: ["relation"] }).items;
    const distilled = active.find((item) => item.object?.name === "pnpm")!;
    expect(distilled).toMatchObject({
      origin: "agent",
      text: "Reaches for pnpm when adding a dependency",
      predicate: "USES",
    });
    expect(active.filter((item) => item.object?.name === "Vitest")).toHaveLength(2);
    const superseded = store.list({ states: ["superseded"] }).items;
    expect(superseded.map((item) => item.id).sort()).toEqual([...episodes].sort());
    for (const item of superseded) expect(item.supersededBy).toBe(distilled.id);
    expect(store.get(distilled.id)!.history).toHaveLength(3);
    expect(store.consolidate({ owner: "test" })).toMatchObject(EMPTY);
  });

  it("archives unpinned memories dormant for 90 days, prunes ASSOC overflow, stages the primer", () => {
    const clock = { now: T0 };
    const store = memoryStore("deviceaa", clock);
    const faded = store.remember({ statement: distinctStatement(1), origin: "agent" }, {});
    const user = store.remember({ statement: distinctStatement(2), origin: "user" }, {});
    const pinned = store.remember(
      {
        statement: "Timezone is Europe/Berlin",
        origin: "user",
        pin: true,
      },
      {},
    );
    clock.now += 200 * DAY_MS;
    const fresh = store.remember({ statement: distinctStatement(3), origin: "agent" }, {});

    const insert = store.db.prepare(
      "INSERT INTO link (id, src, dst, type, origin, w_cache) VALUES (?, 'hub', ?, 'ASSOC', 'recall', ?)",
    );
    for (let index = 0; index < HEBBIAN_FAN_OUT + 2; index += 1) {
      insert.run(`legacy${String(index).padStart(2, "0")}`, `n${index}`, 0.5 - index / 100);
    }

    const report = store.consolidate({ owner: "test" });
    expect(report).toMatchObject({ archived: 2, assocPruned: 2, primerRebuilt: true });
    const state = (id: string) => store.get(id)!.memory.state;
    expect(state(faded.memory.id)).toBe("archived");
    expect(state(user.memory.id)).toBe("archived");
    expect(state(pinned.memory.id)).toBe("active");
    expect(state(fresh.memory.id)).toBe("active");
    const kept = store.db
      .prepare("SELECT id FROM link WHERE src = 'hub' ORDER BY id")
      .all()
      .map((row) => String(row.id));
    expect(kept).toHaveLength(HEBBIAN_FAN_OUT);
    expect(kept).not.toContain("legacy25");
    expect(store.stagedPrimer()?.text).toContain("Europe/Berlin");
  });

  it("returns null while another owner holds an unexpired lease, across connections", () => {
    const dir = tempDir("lease");
    try {
      const path = NodePath.join(dir, "memory.db");
      const clock = { now: T0 };
      const a = memoryStore("deviceaa", clock, path);
      const b = memoryStore("deviceaa", clock, path);
      const lease = () =>
        a.db.prepare("SELECT value FROM kv_meta WHERE key = 'consolidate_lease'").get()?.value;
      b.db
        .prepare("INSERT INTO kv_meta (key, value) VALUES ('consolidate_lease', ?)")
        .run(`other|${clock.now + 60_000}`);
      expect(a.consolidate({ owner: "mine" })).toBeNull();
      expect(lease()).toBe(`other|${T0 + 60_000}`);
      expect(b.consolidate({ owner: "other" })).not.toBeNull();
      expect(lease()).toBeUndefined();

      b.db
        .prepare("INSERT INTO kv_meta (key, value) VALUES ('consolidate_lease', ?)")
        .run(`other|${clock.now + 60_000}`);
      clock.now += 61_000;
      expect(a.consolidate({ owner: "mine" })).not.toBeNull();
      expect(lease()).toBeUndefined();
      a.close();
      b.close();
    } finally {
      removeDir(dir);
    }
  });
});
