import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { openNodeSqlite } from "./adapters/nodeSqlite.ts";
import type { Op } from "./ops.ts";
import {
  DAY_MS,
  hebbian,
  initialStability,
  reinforceStability,
  retrievability,
  weight,
} from "./plasticity.ts";
import { PRIMER_MAX_BYTES } from "./primer.ts";
import { normalizeRemote, repoForCwd, scopeFactor } from "./scope.ts";
import { MemorySessions } from "./session.ts";
import { MemoryInputError, MemoryStore } from "./store.ts";
import { saved } from "./testHelpers.ts";

const T0 = Date.UTC(2026, 0, 1);

const makeStore = (deviceId: string, clock: { now: number }) =>
  MemoryStore.open({ storage: openNodeSqlite(":memory:"), deviceId, clock: () => clock.now });

/** Every materialized table, canonically ordered: equal dumps mean equal state. */
const dump = (store: MemoryStore) => {
  const tables = {
    entity: "SELECT * FROM entity ORDER BY id",
    memory: "SELECT * FROM memory ORDER BY id",
    memory_entity: "SELECT * FROM memory_entity ORDER BY memory_id, entity_id, role",
    link: "SELECT * FROM link ORDER BY id",
    episode: "SELECT * FROM episode ORDER BY id",
    evidence: "SELECT * FROM evidence ORDER BY item_id, episode_id, role",
    slot_registry: "SELECT * FROM slot_registry ORDER BY key",
    fts: "SELECT item_id, name, text FROM fts ORDER BY item_id",
  };
  return Object.fromEntries(
    Object.entries(tables).map(([name, sql]) => [name, store.db.prepare(sql).all()]),
  );
};

const shuffle = <T>(values: ReadonlyArray<T>, seed: number): Array<T> => {
  const result = [...values];
  let state = seed;
  for (let index = result.length - 1; index > 0; index -= 1) {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    const swap = state % (index + 1);
    [result[index], result[swap]] = [result[swap]!, result[index]!];
  }
  return result;
};

describe("plasticity", () => {
  it("gives R(S) = 0.9 and almost no spacing gain while an item is fresh", () => {
    expect(retrievability(5, 5)).toBeCloseTo(0.9, 10);
    const stability = initialStability(0.7);
    expect(reinforceStability(stability, 1, 1)).toBe(stability);
    expect(reinforceStability(stability, 0.999, 1) / stability - 1).toBeLessThan(0.005);
    // Reinforcing after forgetting grows stability far more than reinforcing while fresh.
    const late = reinforceStability(stability, 0.6, 1);
    const early = reinforceStability(stability, 0.97, 1);
    expect(late - stability).toBeGreaterThan(10 * (early - stability));
  });

  it("keeps weights in [0, 1] with pinned and user floors", () => {
    const base = { origin: "agent", importance: 0.7, stab: 2, lastAt: T0 };
    expect(weight({ ...base, pinned: true }, T0 + 400 * DAY_MS)).toBe(1);
    expect(weight({ ...base, pinned: false, origin: "user" }, T0 + 4_000 * DAY_MS)).toBeGreaterThan(
      0.15,
    );
    expect(weight({ ...base, pinned: false }, T0 + 4_000 * DAY_MS)).toBeLessThan(0.05);
    expect(hebbian(0.5, 1, 1)).toBeCloseTo(0.55);
  });
});

describe("op log", () => {
  it("converges to identical state whatever order ops arrive in", () => {
    const clock = { now: T0 };
    const a = makeStore("deviceaa", clock);
    const b = makeStore("devicebb", clock);
    const context = { repo: "repo:github.com/acme/web" };
    a.remember({ statement: "Prefers pnpm over npm", origin: "user" }, {});
    clock.now += 1_000;
    b.remember({ statement: "Prefers yarn for installs", origin: "agent" }, {});
    const deploy = saved(
      a.remember(
        {
          statement: "The web app deploys from the main branch",
          origin: "agent",
          about: ["Vercel"],
        },
        context,
      ),
    );
    clock.now += 1_000;
    b.remember({ statement: "Use vitest for unit tests", origin: "agent", kind: "rule" }, context);
    a.boost(deploy.id);
    clock.now += DAY_MS;
    a.pin(deploy.id, true);
    b.remember({ statement: "Releases are tagged every Friday", origin: "user" }, context);

    const all: ReadonlyArray<Op> = [...a.ops(), ...b.ops()];
    const dumps = [1, 2, 3, 4, 5].map((seed) => {
      const replica = makeStore(`replica${seed}`, clock);
      const order = shuffle(all, seed);
      for (let start = 0; start < order.length; start += 2) {
        replica.ingest(order.slice(start, start + 2));
      }
      return dump(replica);
    });
    a.ingest(b.ops());
    b.ingest(a.ops());
    for (const other of [...dumps.slice(1), dump(a), dump(b)]) expect(other).toEqual(dumps[0]);
  });

  it("supersedes a one-cardinality slot deterministically after an offline split", () => {
    const clockA = { now: T0 };
    const clockB = { now: T0 + 5 };
    const a = makeStore("deviceaa", clockA);
    const b = makeStore("devicebb", clockB);
    a.remember({ statement: "Prefers npm", origin: "user" }, {});
    b.remember({ statement: "Prefers pnpm now", origin: "user" }, {});
    a.ingest(b.ops());
    b.ingest(a.ops());
    for (const store of [a, b]) {
      const active = store.list({ kinds: ["preference"] }).items;
      expect(active.map((item) => item.text)).toEqual(["Prefers pnpm now"]);
      const old = store.list({ states: ["superseded"] }).items;
      expect(old.map((item) => item.text)).toEqual(["Prefers npm"]);
      expect(old[0]!.supersededBy).toBe(active[0]!.id);
      expect(old[0]!.validTo).toBe(active[0]!.validFrom);
    }
    expect(dump(a)).toEqual(dump(b));
  });

  it("erases text from the op log and from every table", () => {
    const clock = { now: T0 };
    const store = makeStore("deviceaa", clock);
    const { memory } = store.remember(
      { statement: "My partner is called Robin", origin: "user", about: ["Robin"] },
      {},
    );
    store.boost(memory.id);
    store.erase(memory.id);
    expect(store.list({ states: ["active", "archived", "superseded"] }).items).toEqual([]);
    expect(JSON.stringify(store.ops())).not.toContain("partner is called");
    store.rebuild();
    expect(store.list({ query: "partner" }).items).toEqual([]);
  });
});

describe("store", () => {
  it("rejects secrets and over-long statements, and reinforces near-duplicates", () => {
    const store = makeStore("deviceaa", { now: T0 });
    expect(() =>
      store.remember(
        { statement: "API key is sk-proj-abcdefghijklmnopqrstuv", origin: "user" },
        {},
      ),
    ).toThrow(MemoryInputError);
    expect(() => store.remember({ statement: "x".repeat(301), origin: "user" }, {})).toThrow(
      /under 300/,
    );
    const first = saved(
      store.remember({ statement: "The API server listens on port 8787", origin: "agent" }, {}),
    );
    const again = store.remember(
      { statement: "The API server listens on port 8787.", origin: "agent" },
      {},
    );
    expect(again.status).toBe("reinforced");
    expect(saved(again).id).toBe(first.id);
    expect(saved(again).reinforcements).toBe(2);
    store.remember({ statement: "I prefer npm for this repo", origin: "user" }, {});
    const switched = store.remember(
      { statement: "I prefer pnpm for this repo", origin: "user" },
      {},
    );
    expect(switched.status).toBe("superseded");
    expect(switched.superseded.map((item) => item.text)).toEqual(["I prefer npm for this repo"]);
  });

  it("corrects by query and keeps the history chain", () => {
    const store = makeStore("deviceaa", { now: T0 });
    const context = { repo: "repo:github.com/acme/web" };
    store.remember({ statement: "CI runs on CircleCI", origin: "agent" }, context);
    const fixed = store.correct("CircleCI", "CI runs on GitHub Actions", context, "user");
    expect(fixed.superseded[0]!.text).toBe("CI runs on CircleCI");
    const detail = store.get(fixed.memory.id)!;
    expect(detail.history.map((item) => item.text)).toEqual(["CI runs on CircleCI"]);
    expect(detail.weightSeries.length).toBeGreaterThan(2);
  });
});

describe("scope", () => {
  it("normalizes remotes", () => {
    expect(normalizeRemote("git@github.com:Owner/Repo.git")).toBe("github.com/owner/repo");
    expect(normalizeRemote("https://user@github.com/owner/repo/")).toBe("github.com/owner/repo");
    expect(normalizeRemote("ssh://git@host.com:2222/team/app.git")).toBe("host.com/team/app");
  });

  it("gives every worktree of a repository the same scope, with no subprocess", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vixi-memory-scope-"));
    try {
      const main = NodePath.join(root, "main");
      const worktree = NodePath.join(root, "wt");
      NodeFS.mkdirSync(NodePath.join(main, ".git", "worktrees", "wt"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(main, ".git", "config"),
        '[core]\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:Acme/Web.git\n',
      );
      NodeFS.writeFileSync(NodePath.join(main, ".git", "worktrees", "wt", "commondir"), "../..\n");
      NodeFS.mkdirSync(NodePath.join(worktree, "src"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(worktree, ".git"),
        `gitdir: ${NodePath.join(main, ".git", "worktrees", "wt")}\n`,
      );
      expect(repoForCwd(main)?.id).toBe("repo:github.com/acme/web");
      expect(repoForCwd(NodePath.join(worktree, "src"))?.id).toBe("repo:github.com/acme/web");
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });

  it("never leaks a sibling repo's memories into recall or the primer", () => {
    const store = makeStore("deviceaa", { now: T0 });
    const web = { repo: "repo:github.com/acme/web" };
    const api = { repo: "repo:github.com/acme/api" };
    store.remember(
      { statement: "Deploys use the blue-green script", origin: "user", pin: true },
      web,
    );
    store.remember({ statement: "Deploys use kubectl rollout", origin: "user" }, api);
    expect(scopeFactor("repo:github.com/acme/web", { repo: api.repo })).toBe(0);
    const fromApi = store.explain({ query: "how do deploys work", context: api, budget: 400 });
    expect(fromApi.included.map((item) => item.memory.text)).toEqual([
      "Deploys use kubectl rollout",
    ]);
    const leaked = fromApi.candidates.find((item) => item.memory.text.includes("blue-green"));
    expect(leaked === undefined || (!leaked.included && leaked.reason === "scope")).toBe(true);
    expect(store.primer(api).text).not.toContain("blue-green");
    expect(store.primer(web).text).toContain("blue-green");
  });
});

describe("recall", () => {
  it("explains without emitting ops or changing weights", () => {
    const clock = { now: T0 };
    const store = makeStore("deviceaa", clock);
    const context = { repo: "repo:github.com/acme/web" };
    store.remember({ statement: "Prefers pnpm over npm", origin: "user" }, context);
    store.remember(
      {
        statement: "The design system lives in packages/ui",
        origin: "agent",
        about: ["Design system"],
      },
      context,
    );
    store.remember(
      {
        statement: "Buttons must use the shared Button primitive",
        origin: "agent",
        about: ["Design system"],
      },
      context,
    );
    clock.now += 3 * DAY_MS;
    const before = { ops: store.opCount(), tables: dump(store) };
    const result = store.explain({
      query: "where is the design system",
      context,
      budget: 200,
      whyNot: "pnpm",
    });
    expect(result.dryRun).toBe(true);
    expect(store.opCount()).toBe(before.ops);
    expect(dump(store)).toEqual(before.tables);
    expect(result.iterations.length).toBeGreaterThan(1);
    expect(result.iterations.length).toBeLessThanOrEqual(11);
    // Memories filed under the linked entity come back with it.
    expect(result.included.map((item) => item.memory.text)).toEqual(
      expect.arrayContaining(["Buttons must use the shared Button primitive"]),
    );
    expect(result.whyNot?.reason).toBe("not_reached");
  });

  it("marks packed candidates included and does not cap first-person memories by the self entity", () => {
    const store = makeStore("deviceaa", { now: T0 });
    const context = { threadId: "t1" };
    for (const statement of [
      "I run tests with Vitest before every commit",
      "I use TypeScript with strict mode everywhere",
      "I prefer pnpm for every package install",
      "I deploy the web app to Cloudflare Pages",
    ]) {
      store.remember({ statement, origin: "user" }, context);
    }
    const result = store.explain({
      query: "I use tests pnpm TypeScript deploy",
      context,
      budget: 600,
    });
    expect(result.included.length).toBeGreaterThanOrEqual(3);
    for (const candidate of result.included) {
      expect(candidate.included).toBe(true);
      expect(candidate.reason).toBeNull();
    }
  });
});

describe("recall relevance floor", () => {
  it("keeps strong unrelated memories out and returns nothing rather than filler", () => {
    const clock = { now: T0 };
    const store = makeStore("deviceaa", clock);
    const context = { threadId: "t1" };
    for (const statement of [
      "My dog is called Pixel",
      "I drink coffee in the morning",
      "I live in Lisbon",
    ]) {
      const { memory } = store.remember({ statement, origin: "user", importance: 1 }, context);
      store.boost(memory.id);
    }
    store.remember({ statement: "I prefer pnpm over npm", origin: "user" }, context);
    store.remember({ statement: "I run tests with Vitest", origin: "user" }, context);
    clock.now += DAY_MS;

    const result = store.explain({ query: "what package manager do I use", context, budget: 600 });
    const texts = result.included.map((item) => item.memory.text);
    expect(texts).toContain("I prefer pnpm over npm");
    expect(texts).not.toContain("My dog is called Pixel");
    expect(texts).not.toContain("I drink coffee in the morning");
    const dog = result.candidates.find((item) => item.memory.text === "My dog is called Pixel");
    expect(dog?.reason).toBe("low_relevance");

    const nothing = store.recall({ query: "what is the weather on Mars", context, budget: 600 });
    expect(nothing.included).toEqual([]);
    expect(nothing.text).toBe("");
  });
});

describe("sessions", () => {
  it("freezes a byte-identical primer per session and skips sensitive items", () => {
    const clock = { now: T0 };
    const store = makeStore("deviceaa", clock);
    const context = { threadId: "t1", repo: "repo:github.com/acme/web" };
    store.remember({ statement: "Timezone is Europe/Berlin", origin: "user", pin: true }, context);
    store.remember(
      { statement: "Home address is 1 Example Street", origin: "user", sensitivity: 2 },
      context,
    );
    const sessions = new MemorySessions(store);
    const first = sessions.forTurn({ sessionKey: "t1:p1", text: "hello", context });
    expect(first.primerSent).toBe(true);
    expect(first.block).toContain("Europe/Berlin");
    expect(first.block).not.toContain("Example Street");
    const primer = sessions.primerFor("t1:p1", context).text;
    store.remember(
      { statement: "Prefers tabs for indentation", origin: "user", pin: true },
      context,
    );
    clock.now += DAY_MS;
    const second = sessions.forTurn({ sessionKey: "t1:p1", text: "hello", context });
    expect(second.primerSent).toBe(false);
    expect(sessions.primerFor("t1:p1", context).text).toBe(primer);
    expect(new TextEncoder().encode(primer).length).toBeLessThanOrEqual(PRIMER_MAX_BYTES);
    const fresh = sessions.forTurn({ sessionKey: "t1:p2", text: "hello", context });
    expect(fresh.block).toContain("Prefers tabs");
  });
});

describe("core boundary", () => {
  it("imports neither Effect nor anything from Vixi", () => {
    const dir = NodePath.dirname(new URL(import.meta.url).pathname);
    const files = NodeFS.readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((file) =>
      file.endsWith(".ts"),
    );
    for (const file of files) {
      const source = NodeFS.readFileSync(NodePath.join(dir, file), "utf8");
      expect(source, file).not.toMatch(/from "(effect|@t3tools|@vixi)[/"]/);
    }
  });
});
