/**
 * Builds the memory of a fictional developer, January 2024 to December 2026, for demos and videos.
 *
 *   node benchmarks/generate-demo-db.ts --out <dir>
 *
 * Every row goes through the real store on a moving clock, so weights, compressions, sleeping repos
 * and the Checkup queue are what three years would have left behind.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { openNodeSqlite } from "../src/core/adapters/nodeSqlite.ts";
import { normName } from "../src/core/ops.ts";
import { num } from "../src/core/storage.ts";
import { MemoryStore } from "../src/core/store.ts";
import { EMPTY_TOPOLOGY, buildTopology } from "../src/ui/map/topology.ts";
import {
  ARCHITECTURE,
  COLLEAGUES,
  COMPONENTS,
  CROSS_REPO,
  CUSTOMERS,
  DEMO_QUERIES,
  EVOLUTIONS,
  NAMED,
  PASSING_NOTES,
  PASSING_NOTES_PER_COMPONENT,
  PERSONAL,
  RELATIONS,
  RESTATED,
  WORKFLOW,
  type DemoRepo,
} from "./demo-persona.ts";
import { hashSeed, intBetween, pick, seededRng, stream } from "./rng.ts";

const SEED = 7;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const START = Date.UTC(2024, 0, 1);
/** Not in the future for anyone opening the file from here on. */
const END = Date.UTC(2026, 11, 20);
const DAYS = Math.round((END - START) / DAY_MS);
/** How often work comes back to a component, and how often somebody says again that it holds. */
const REVISIT_DAYS = 18;
const RESTATE_DAYS = 200;
const DORMANT_REPO: DemoRepo = "repo:ledger-core";
const DORMANT = [Date.UTC(2025, 1, 10), Date.UTC(2026, 1, 9)] as const;
/** Still used, but nobody has said for a long time that they hold: Checkup asks about these. */
const UNVERIFIED = [
  "Kofi tuned the rate limiter to 600 requests a minute for the free plan",
  "The bundle budget is 180 KB of compressed JavaScript for the first route",
];
const PINNED = [
  "Never merge pull requests with a failing check, even a flaky one",
  "I want the answer first and the reasoning after it",
  "Every migration must be reversible; migrations that drop columns ship one release later",
  "My focus time is 08:00 to 11:00; never suggest meetings then",
];

interface Entry {
  readonly statement: string;
  readonly repo: DemoRepo | null;
  /** What it belongs with; a group is recalled together. */
  readonly group: string;
  readonly origin: "user" | "agent";
  readonly at: number;
  readonly slot?: string | undefined;
  readonly replaces?: string | undefined;
  /** Never recalled again, so it fades. */
  readonly passing: boolean;
}

const monthStart = (month: number) => Date.UTC(2024, month, 1);
const isoDay = (at: number) => new Date(at).toISOString().slice(0, 10);
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const KNOWN_NAMES = [...COMPONENTS.map((component) => component.name), ...NAMED].map((name) => ({
  name,
  pattern: new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "i"),
}));
const aboutOf = (statement: string) =>
  KNOWN_NAMES.filter(({ pattern }) => pattern.test(statement)).map(({ name }) => name);

const planEntries = (): ReadonlyArray<Entry> => {
  const rng = stream(SEED, "demo");
  const entries: Array<Entry> = [];
  const add = (
    entry: Omit<Entry, "at" | "passing"> & { readonly passing?: boolean },
    from: number,
    spreadDays: number,
  ) => {
    // Weekday office hours, and never past the end.
    let day = Math.floor((from - START) / DAY_MS) + Math.floor(rng() * spreadDays);
    while ([0, 6].includes(new Date(START + day * DAY_MS).getUTCDay())) day += 1;
    const at = START + Math.min(day, DAYS - 2) * DAY_MS + 9 * HOUR_MS + rng() * 8 * HOUR_MS;
    entries.push({ passing: false, ...entry, at: Math.round(at) });
  };
  for (const [index, [month, statement, slot]] of PERSONAL.entries()) {
    const at = index === 0 ? START : monthStart(month);
    add({ statement, slot, repo: null, group: "personal", origin: "user" }, at, index < 4 ? 1 : 25);
  }
  for (const [month, statement] of WORKFLOW) {
    add({ statement, repo: null, group: "workflow", origin: "user" }, monthStart(month), 27);
  }
  for (const [month, statement] of ARCHITECTURE) {
    add({ statement, repo: null, group: "architecture", origin: "agent" }, monthStart(month), 27);
  }
  for (const [month, repo, statement] of CROSS_REPO) {
    add({ statement, repo, group: `cross/${repo}`, origin: "agent" }, monthStart(month), 27);
  }
  for (const { repo, steps } of EVOLUTIONS) {
    steps.forEach(([month, statement], index) =>
      add(
        {
          statement,
          repo: repo ?? null,
          group: "choices",
          origin: "user",
          replaces: steps[index - 1]?.[1],
        },
        monthStart(month),
        20,
      ),
    );
  }
  for (const { repo, month, lines } of RESTATED) {
    lines.forEach((statement, index) =>
      add(
        { statement, repo, group: `restated/${month}`, origin: "agent" },
        monthStart(month) + index * 9 * DAY_MS,
        8,
      ),
    );
  }
  for (const { repo, name, month, lines } of COMPONENTS) {
    const group = `component/${name}`;
    lines.forEach((statement, index) =>
      add(
        { statement, repo, group, origin: rng() < 0.3 ? "user" : "agent" },
        monthStart(month) + index * 12 * DAY_MS,
        11,
      ),
    );
    const article = lines.some((line) => line.toLowerCase().includes(`the ${name.toLowerCase()} `));
    const first = Math.floor(rng() * PASSING_NOTES.length);
    const last = repo === DORMANT_REPO ? 12 : 34;
    for (let index = 0; index < PASSING_NOTES_PER_COMPONENT; index += 1) {
      const when = monthStart(intBetween(rng, Math.min(month + 1, last), last));
      const statement = PASSING_NOTES[(first + index) % PASSING_NOTES.length]!.replace(
        "{c}",
        article ? `the ${name}` : name,
      )
        .replace("{n}", String(intBetween(rng, 11, 48)))
        .replace("{person}", pick(rng, COLLEAGUES))
        .replace("{customer}", pick(rng, CUSTOMERS))
        .replace(
          "{month}",
          new Date(when).toLocaleString("en-US", { month: "long", timeZone: "UTC" }),
        );
      add(
        { statement: capitalize(statement), repo, group, origin: "agent", passing: true },
        when,
        27,
      );
    }
  }
  return entries.sort((a, b) => a.at - b.at || (a.statement < b.statement ? -1 : 1));
};

const count = (store: MemoryStore, where: string) =>
  num(store.db.prepare(`SELECT COUNT(*) AS n FROM memory WHERE ${where}`).get()?.n) ?? 0;

const communitiesOf = (store: MemoryStore) => {
  const graph = store.graph();
  const names = new Map(graph.entities.map((entity) => [entity.id, entity.name]));
  return buildTopology(graph, EMPTY_TOPOLOGY)
    .communities.filter((community) => community.label !== null)
    .map((community) => ({
      label: community.label!,
      members: community.members.map((id) => names.get(id)!),
    }))
    .sort((a, b) => b.members.length - a.members.length);
};

export const generateDemo = (outDir: string) => {
  const path = NodePath.join(outDir, "memory.db");
  if (NodeFS.existsSync(path)) {
    throw new Error(
      `${path} already exists. Pick an empty folder; this never overwrites a memory.`,
    );
  }
  NodeFS.mkdirSync(outDir, { recursive: true });
  const clock = { now: START };
  const store = MemoryStore.open({
    storage: openNodeSqlite(path),
    deviceId: "maya-laptop",
    clock: () => clock.now,
    random: seededRng(hashSeed(`${SEED}/demo-ids`)),
  });
  const entries = planEntries();
  const ids = new Map<string, string>();
  const groups = new Map<string, Array<Entry>>();
  const milestones: Array<{ readonly at: string; readonly event: string }> = [];
  const milestone = (event: string) =>
    milestones.push({ at: new Date(clock.now).toISOString(), event });
  const providers = ["claude", "codex", "cursor"];
  let thread = 0;

  const say = (entry: Entry) => {
    const context = entry.repo === null ? {} : { repo: entry.repo };
    thread += 1;
    const provenance = {
      sourceKind: "mcp" as const,
      provider: providers[thread % providers.length],
      threadId: `demo-thread-${thread}`,
    };
    const old = entry.replaces === undefined ? undefined : ids.get(entry.replaces);
    const known = ids.get(entry.statement);
    const saved =
      old !== undefined && known === undefined
        ? store.correct(old, entry.statement, context, entry.origin, provenance)
        : store.remember(
            {
              statement: entry.statement,
              origin: entry.origin,
              scope: entry.repo === null ? "personal" : "repo",
              about: aboutOf(entry.statement),
              slot: entry.slot,
            },
            context,
            provenance,
          );
    if (saved.memory === null) throw new Error(`Rejected "${entry.statement}": ${saved.reason}`);
    ids.set(entry.statement, saved.memory.id);
  };

  const isActive = (id: string) => store.requireMemory(id).state === "active";
  const asleep = (repo: DemoRepo | null, at: number) =>
    repo === DORMANT_REPO && at >= DORMANT[0] && at < DORMANT[1];
  const activeIds = (members: ReadonlyArray<Entry>) =>
    members
      .filter((entry) => !entry.passing)
      .map((entry) => ids.get(entry.statement)!)
      .filter(isActive);

  const entityId = (name: string) =>
    store.db
      .prepare("SELECT id FROM entity WHERE state = 'active' AND norm_name = ? ORDER BY id LIMIT 1")
      .get(normName(name))?.id;
  let unconnected = RELATIONS;
  const connectKnown = () => {
    unconnected = unconnected.filter(([fromName, predicate, toName]) => {
      const from = entityId(fromName);
      const to = entityId(toName);
      if (from === undefined || to === undefined) return true;
      store.connect({ from: String(from), predicate, to: String(to) });
      return false;
    });
  };

  const activeByDay: Array<{
    readonly date: string;
    readonly active: number;
    readonly awake: number;
    readonly stored: number;
  }> = [];
  const clusters: Array<{ readonly date: string; readonly labels: ReadonlyArray<string> }> = [];
  let next = 0;
  let bloomed = false;
  let compressed = 0;

  for (let day = 0; day < DAYS; day += 1) {
    const midnight = START + day * DAY_MS;
    clock.now = midnight + 8 * HOUR_MS;
    const report = store.consolidate({ owner: "demo" })!;
    if (report.compressed > 0 && compressed === 0) milestone("First compression");
    compressed += report.compressed;
    if (report.hibernated > 0) milestone("ledger-core falls asleep");

    if (midnight === DORMANT[1]) {
      clock.now = midnight + 9 * HOUR_MS;
      store.wakeScope(DORMANT_REPO);
      milestone("ledger-core wakes up");
      // Coming back, Maya checks what still holds before relying on it.
      for (const entry of entries) {
        if (entry.repo === DORMANT_REPO && !entry.passing) {
          clock.now += 60_000;
          say(entry);
        }
      }
    }
    for (; next < entries.length && entries[next]!.at < midnight + DAY_MS; next += 1) {
      const entry = entries[next]!;
      clock.now = Math.max(clock.now + 1_000, entry.at);
      say(entry);
      if (next === 0) milestone("First memory");
      groups.set(entry.group, [...(groups.get(entry.group) ?? []), entry]);
    }

    clock.now = Math.max(clock.now + 1_000, midnight + 18 * HOUR_MS);
    for (const [group, members] of groups) {
      if (group.startsWith("restated/")) continue;
      const repo = members[0]!.repo;
      if (asleep(repo, midnight)) continue;
      const lastDay = repo === DORMANT_REPO && midnight + DAY_MS === DORMANT[0];
      if (!lastDay && (day + hashSeed(group)) % REVISIT_DAYS !== 0) continue;
      const active = activeIds(members);
      // One recall returns a handful, not a whole topic.
      for (let index = 0; index < active.length; index += 6) {
        clock.now += 60_000;
        store.markUsed(active.slice(index, index + 6));
      }
    }
    for (const entry of entries.slice(0, next)) {
      if (entry.passing || entry.group.startsWith("restated/") || asleep(entry.repo, midnight))
        continue;
      if (UNVERIFIED.includes(entry.statement)) continue;
      const age = Math.floor((midnight - entry.at) / DAY_MS);
      if (age > 0 && age % RESTATE_DAYS === 0 && isActive(ids.get(entry.statement)!)) {
        clock.now += 1_000;
        say(entry);
      }
    }

    if (isoDay(midnight) === "2024-09-01") {
      for (const statement of PINNED) store.pin(ids.get(statement)!, true);
    }
    // Pins come up for review twice a year. The last one was left for the demo.
    if (day > 200 && day % 170 === 0) {
      for (const statement of PINNED.slice(day > DAYS - 200 ? 1 : 0)) {
        store.feedback(ids.get(statement)!, "confirm", "user");
      }
    }
    if (new Date(midnight).getUTCDate() === 1 && day > 0) {
      connectKnown();
      const labels = communitiesOf(store).map((community) => community.label);
      clusters.push({ date: isoDay(midnight), labels });
      if (!bloomed && labels.length >= 5) {
        bloomed = true;
        milestone(`Map blooms into ${labels.length} clusters`);
      }
    }
    activeByDay.push({
      date: isoDay(midnight),
      active: count(store, "state = 'active'"),
      awake: count(
        store,
        "state = 'active' AND scope NOT IN (SELECT scope FROM scope_state WHERE hibernated_at IS NOT NULL)",
      ),
      stored: count(store, "1"),
    });
  }

  if (unconnected.length > 0) throw new Error(`Never connected: ${unconnected.join("; ")}`);
  // Left for the user to settle: a memory they contradicted, and two passing remarks.
  store.feedback(
    ids.get("Beta builds leave the release pipeline every Thursday")!,
    "override",
    "user",
  );
  for (const [statement, repo] of [
    ["Use the shared Stripe sandbox for billing tests for now", "repo:nova-api"],
    ["Skip the drift monitor on the fraud model this month", "repo:atlas-ml"],
  ] as const) {
    clock.now += 60_000;
    const result = store.remember({ statement, origin: "agent" }, { repo });
    if (result.status !== "rejected") throw new Error(`"${statement}" skipped the inbox.`);
  }
  milestone("Steady state");

  const communities = communitiesOf(store);
  const queries = DEMO_QUERIES.map(({ query, repo, expect }) => {
    const { included } = store.recall({
      query,
      context: repo === null ? {} : { repo },
      budget: 400,
    });
    const top = included.map(({ memory }) => memory.text);
    const rank = top.findIndex((text) => text.toLowerCase().includes(expect.toLowerCase())) + 1;
    return { query, repo, expect, rank, top: top.slice(0, 3) };
  });
  const manifest = {
    persona: "Maya Lin (fictional)",
    seed: SEED,
    from: isoDay(START),
    to: isoDay(END),
    database: "memory.db",
    totals: {
      active: count(store, "state = 'active'"),
      superseded: count(store, "state = 'superseded'"),
      archived: count(store, "state = 'archived' AND compressed_into IS NULL"),
      compressed: count(store, "compressed_into IS NOT NULL"),
      insights: count(store, "gen = 1"),
      stored: count(store, "1"),
      ops: store.opCount(),
    },
    milestones,
    communities,
    clustersByMonth: clusters,
    checkup: store
      .checkup()
      .map((card) =>
        card.type === "memory"
          ? { reason: card.reason, text: card.memory.text }
          : { reason: "candidate", text: card.item.statement },
      ),
    recallSimulatorQueries: queries,
    activeByDay,
  };
  store.close();
  NodeFS.writeFileSync(
    NodePath.join(outDir, "demo-manifest.json"),
    `${JSON.stringify(manifest, null, 1)}\n`,
  );
  return manifest;
};

if (import.meta.main) {
  const { values } = NodeUtil.parseArgs({ options: { out: { type: "string" } } });
  if (values.out === undefined) throw new Error("Say where to write it: --out <dir>");
  const { activeByDay, clustersByMonth, ...summary } = generateDemo(NodePath.resolve(values.out));
  console.log(NodeUtil.inspect(summary, { depth: 5, maxArrayLength: 40, breakLength: 140 }));
  console.log(`${activeByDay.length} days, ${clustersByMonth.length} monthly snapshots`);
}
