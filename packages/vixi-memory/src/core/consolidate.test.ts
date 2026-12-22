import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { runConsolidation } from "./consolidate.ts";
import type { LlmAdapter } from "./llm.ts";
import { DAY_MS, HEBBIAN_FAN_OUT } from "./plasticity.ts";
import {
  T0,
  distinctStatement,
  dumpTables,
  memoryStore,
  removeDir,
  saved,
  tempDir,
} from "./testHelpers.ts";

const WEB = "repo:github.com/acme/web";
const EMPTY = {
  merged: 0,
  contradictions: 0,
  distilled: 0,
  compressed: 0,
  hibernated: 0,
  pinsExpired: 0,
  archived: 0,
  evicted: 0,
  assocPruned: 0,
};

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
      saved(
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
        ),
      ).id;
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
    const faded = saved(store.remember({ statement: distinctStatement(1), origin: "agent" }, {}));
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
    const fresh = saved(store.remember({ statement: distinctStatement(3), origin: "agent" }, {}));

    const insert = store.db.prepare(
      "INSERT INTO link (id, src, dst, type, origin, w_cache) VALUES (?, 'hub', ?, 'ASSOC', 'recall', ?)",
    );
    for (let index = 0; index < HEBBIAN_FAN_OUT + 2; index += 1) {
      insert.run(`legacy${String(index).padStart(2, "0")}`, `n${index}`, 0.5 - index / 100);
    }

    const report = store.consolidate({ owner: "test" });
    expect(report).toMatchObject({ archived: 2, assocPruned: 2, primerRebuilt: true });
    const state = (id: string) => store.get(id)!.memory.state;
    expect(state(faded.id)).toBe("archived");
    expect(state(user.memory.id)).toBe("archived");
    expect(state(pinned.memory.id)).toBe("active");
    expect(state(fresh.id)).toBe("active");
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

  it("lets a model merge name variants, settle slotless contradictions and distill episodes", async () => {
    const clock = { now: T0 };
    const store = memoryStore("deviceaa", clock);
    const say = (statement: string, extra: object = {}) =>
      store.remember({ statement, origin: "user", ...extra }, {}).memory;
    say("The billing service stores invoices in Postgres", { about: ["Postgres"] });
    say("Nightly backups dump PostgreSQL to object storage", { about: ["PostgreSQL"] });
    const acme = say("I work at Acme");
    clock.now += DAY_MS;
    const globex = say("I work at Globex");
    const episodes = [
      "Rust ownership rules keep tripping me up",
      "Reading the Rust book chapter on lifetimes",
      "Rust borrow checker errors take a while to fix",
    ].map((statement) => say(statement, { origin: "extractor" }));
    const pinned = say("Rust is my favourite side-project language", { pin: true });

    const prompts: Array<string> = [];
    // Picks the numbered lines of a prompt that match, as the model's answer.
    const numbers = (prompt: string, match: (line: string) => boolean) =>
      prompt
        .split("\n")
        .flatMap((line) => (/^\d+\. /.test(line) && match(line) ? [Number.parseInt(line)] : []));
    const llm: LlmAdapter = {
      complete: async (prompt) => {
        prompts.push(prompt);
        if (prompt.includes('"same"')) {
          return `{"same": ${JSON.stringify(numbers(prompt, (line) => line.includes("Postgre")))}}`;
        }
        if (prompt.includes('"contradicts"')) {
          const hits = numbers(prompt, (line) => line.includes("Acme") && line.includes("Globex"));
          return `Sure! \`\`\`json\n{"contradicts": ${JSON.stringify(hits)}}\n\`\`\``;
        }
        return '{"text": "Is learning Rust: ownership, borrowing and lifetimes", "replaces": [1, 2, 3]}';
      },
    };

    const report = await runConsolidation(store, { owner: "test", llm });
    expect(report).toMatchObject({ merged: 1, contradictions: 1, distilled: 1 });
    expect(store.graph().entities.filter((entity) => /postgre/i.test(entity.name))).toHaveLength(1);
    expect(store.get(acme.id)!.memory).toMatchObject({
      state: "superseded",
      supersededBy: globex.id,
    });
    const insight = store.list({ kinds: ["insight"] }).items;
    expect(insight.map((item) => item.text)).toEqual([
      "Is learning Rust: ownership, borrowing and lifetimes",
    ]);
    for (const episode of episodes) {
      expect(store.get(episode.id)!.memory).toMatchObject({
        state: "archived",
        validTo: null,
        compressedInto: insight[0]!.id,
      });
    }
    expect(store.get(pinned.id)!.memory.state).toBe("active");
    expect(prompts.length).toBeLessThanOrEqual(6);

    const replica = memoryStore("devicebb", { now: clock.now });
    replica.ingest(store.ops());
    expect(dumpTables(replica)).toEqual(dumpTables(store));
  });

  it("ignores malformed or failing model replies and still runs the heuristic pass", async () => {
    const store = memoryStore("deviceaa", { now: T0 });
    store.remember({ statement: "I work at Acme", origin: "user" }, {});
    store.remember({ statement: "I work at Globex", origin: "user" }, {});
    store.remember({ statement: "Postgres runs billing", origin: "user", about: ["Postgres"] }, {});
    store.remember({ statement: "PostgreSQL backups", origin: "user", about: ["PostgreSQL"] }, {});
    const before = store.opCount();
    const replies = [
      '{"same": "all of them"}',
      '{"contradicts": [0, 99, "1", 1.5]}',
      "no json here",
    ];
    const llm: LlmAdapter = {
      complete: async () => {
        const reply = replies.shift();
        if (reply === undefined) throw new Error("model unavailable");
        return reply;
      },
    };
    expect(await runConsolidation(store, { owner: "test", llm })).toMatchObject(EMPTY);
    expect(store.opCount()).toBe(before);
    expect(await runConsolidation(store, { owner: "test" })).toMatchObject(EMPTY);
    // A malformed reply is not a "no": the same pair is asked again next time.
    const sane: LlmAdapter = { complete: async () => '{"same": [1], "contradicts": []}' };
    expect(await runConsolidation(store, { owner: "test", llm: sane })).toMatchObject({
      merged: 1,
    });
  });
});
