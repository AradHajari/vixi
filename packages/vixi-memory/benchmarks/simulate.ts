/** Runs one policy through one simulated developer's years and scores it at each checkpoint. */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { num } from "../src/core/storage.ts";
import type { MemoryStore } from "../src/core/store.ts";
import { openPolicy, type Counters, type Policy, type PolicyStore } from "./policies.ts";
import { stream } from "./rng.ts";
import { REPOS, repoName } from "./vocabulary.ts";
import {
  DAY_MS,
  T0,
  TRANSIENT_DAYS,
  TRIVIA_DAYS,
  truthAt,
  type Claim,
  type EvalQuery,
  type Slice,
  type Turn,
  type World,
} from "./world.ts";

export const TOP = 5;
export const CHECKPOINTS = [90, 180, 365, 730, 1_095] as const;
const SAMPLE_EVERY_DAYS = 15;
/** Per surfaced memory. Sparse on purpose: people rarely grade their tools. */
const DISMISS_STALE = 0.05;
const OVERRIDE_STALE = 0.03;
const DISMISS_OFF_TOPIC = 0.004;
const CONFIRM_ANSWER = 0.012;

export const STALE_REASONS = ["outdated", "drifted", "expired_note", "wrong_repo"] as const;
export type StaleReason = (typeof STALE_REASONS)[number];
export type Verdict = "answer" | "current" | StaleReason;

const judgeClaim = (
  world: World,
  claim: Claim,
  facets: ReadonlyArray<string>,
  repo: string,
  now: number,
): Verdict => {
  if (claim.type !== "fact") {
    if (claim.repo !== repo) return "wrong_repo";
    const age = (now - claim.at) / DAY_MS;
    if (claim.type === "transient") return age > TRANSIENT_DAYS ? "expired_note" : "current";
    if (claim.type === "trivia") return age > TRIVIA_DAYS ? "expired_note" : "current";
    return "current";
  }
  const facet = world.facets.get(claim.facet)!;
  if (facet.repo !== null && facet.repo !== repo) return "wrong_repo";
  if (truthAt(facet, now) !== claim.value) return facet.zombie ? "drifted" : "outdated";
  return facets.includes(claim.facet) ? "answer" : "current";
};

const ORDER: ReadonlyArray<Verdict> = ["answer", "current", ...STALE_REASONS];

/** The kindest reading of a memory that covers several repos at once. */
export const judge = (
  world: World,
  claims: ReadonlyArray<Claim>,
  facets: ReadonlyArray<string>,
  repo: string,
  now: number,
): Verdict => {
  const verdicts = new Set(claims.map((claim) => judgeClaim(world, claim, facets, repo, now)));
  return ORDER.find((verdict) => verdicts.has(verdict))!;
};

export interface CheckpointMetrics {
  readonly day: number;
  readonly queries: number;
  readonly mrr: number;
  readonly precisionAt5: number;
  readonly recallAt5: number;
  readonly staleIntrusionRate: number;
  readonly identityRetention: number;
  /** Active memories outside sleeping repos: what the 500 cap is about. */
  readonly activeCount: number;
  /** Active memories including those of sleeping repos. */
  readonly activeWithAsleepCount: number;
  readonly totalStoredCount: number;
  readonly opCount: number;
  readonly dbSizeKb: number;
  readonly mrrBySlice: Readonly<Record<Slice, number | null>>;
  readonly recallAt5BySlice: Readonly<Record<Slice, number | null>>;
  readonly staleByReason: Readonly<Record<StaleReason, number>>;
  readonly drift: DriftProbe;
}

/**
 * Asks after things that changed without anyone saying so. No answer in memory is right, so these
 * questions stay out of the quality metrics above; what matters is how strongly the old one speaks.
 */
export interface DriftProbe {
  readonly probes: number;
  /** Share of probes where the outdated statement is still active, and still in the top 5. */
  readonly activeRate: number;
  readonly surfacedRate: number;
  /** Mean weight of those statements while active, and of statements that answer a query. */
  readonly weight: number | null;
  readonly liveWeight: number | null;
  /** Untrue memories the Checkup queue shows the user, of the cards it shows. */
  readonly checkupCards: number;
  readonly checkupUntrue: number;
}

const count = (store: Pick<MemoryStore, "db">, sql: string): number =>
  num(store.db.prepare(sql).get()?.n) ?? 0;

const AWAKE_ACTIVE = `SELECT COUNT(*) AS n FROM memory WHERE state = 'active' AND scope NOT IN (SELECT scope FROM scope_state WHERE hibernated_at IS NOT NULL)`;

export const databaseKb = (store: Pick<MemoryStore, "db">): number =>
  ((num(store.db.prepare("PRAGMA page_count").get()?.page_count) ?? 0) *
    (num(store.db.prepare("PRAGMA page_size").get()?.page_size) ?? 0)) /
  1_024;

const mean = (values: ReadonlyArray<number>): number =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

const scoreQuery = (memory: PolicyStore, world: World, query: EvalQuery, now: number) => {
  const recalled = memory.recall(query.text, query.repo);
  const verdicts = recalled.map(({ id }) =>
    judge(world, memory.claimsOf(id), query.facets, query.repo, now),
  );
  const top = verdicts.slice(0, TOP);
  const found = new Set(
    recalled
      .slice(0, TOP)
      .flatMap(({ id }, index) =>
        top[index] === "answer"
          ? memory
              .claimsOf(id)
              .flatMap((claim) =>
                claim.type === "fact" && query.facets.includes(claim.facet) ? [claim.facet] : [],
              )
          : [],
      ),
  );
  const first = verdicts.indexOf("answer");
  return {
    slice: query.slice,
    answer: first < 0 ? undefined : recalled[first]!.weight,
    reciprocalRank: first < 0 ? 0 : 1 / (first + 1),
    precision: top.length === 0 ? 0 : top.filter((v) => v === "answer").length / top.length,
    recall: found.size / Math.min(TOP, query.facets.length),
    top,
  };
};

const averageOrNull = (values: ReadonlyArray<number>) =>
  values.length === 0 ? null : mean(values);

const probeDrift = (
  memory: PolicyStore,
  world: World,
  now: number,
  answers: ReadonlyArray<number | undefined>,
): DriftProbe => {
  const drifted = [...world.facets.values()].filter(
    (facet) => facet.zombie && facet.truth[0]!.from <= now && truthAt(facet, now) === null,
  );
  const weights: Array<number> = [];
  let surfaced = 0;
  for (const facet of drifted) {
    const old = memory.activeWeight(facet.id, facet.truth[0]!.value!);
    if (old === undefined) continue;
    weights.push(old);
    const repo = facet.repo ?? REPOS[0];
    const text = facet.topic.queries[0]!.replace("{s}", facet.subsystem ?? "");
    const top = memory.recall(text, repo).slice(0, TOP);
    if (
      top.some(({ id }) =>
        memory.claimsOf(id).some((claim) => claim.type === "fact" && claim.facet === facet.id),
      )
    ) {
      surfaced += 1;
    }
  }
  const cards = memory.checkup();
  const weighs = memory.policy !== "add-only";
  return {
    probes: drifted.length,
    activeRate: drifted.length === 0 ? 0 : weights.length / drifted.length,
    surfacedRate: drifted.length === 0 ? 0 : surfaced / drifted.length,
    weight: weighs ? averageOrNull(weights) : null,
    liveWeight: weighs ? averageOrNull(answers.filter((weight) => weight !== undefined)) : null,
    checkupCards: cards.length,
    checkupUntrue: cards.filter(({ id, scope }) => {
      const repo = scope.startsWith("repo:") ? scope : homeOf(world, memory.claimsOf(id));
      const verdict = judge(world, memory.claimsOf(id), [], repo, now);
      return verdict !== "answer" && verdict !== "current";
    }).length,
  };
};

/** A repo to judge a personal memory from: the one it speaks of, or any. */
const homeOf = (world: World, claims: ReadonlyArray<Claim>): string => {
  const claim = claims[0]!;
  return (claim.type === "fact" ? world.facets.get(claim.facet)!.repo : claim.repo) ?? REPOS[0];
};

export const evaluate = (
  memory: PolicyStore,
  world: World,
  day: number,
  everyNth = 1,
): CheckpointMetrics => {
  const now = T0 + day * DAY_MS;
  const queries = world.evaluation(day).filter((_, index) => index % everyNth === 0);
  const scores = queries.map((query) => scoreQuery(memory, world, query, now));
  const returned = scores.flatMap((score) => score.top);
  const bySlice = (read: (score: (typeof scores)[number]) => number) => {
    const of = (slice: Slice) => {
      const inSlice = scores.filter((score) => score.slice === slice);
      return inSlice.length === 0 ? null : mean(inSlice.map(read));
    };
    return {
      preferences: of("preferences"),
      repo: of("repo"),
      identity: of("identity"),
      reawakened: of("reawakened"),
    };
  };
  const share = (reason: StaleReason) =>
    returned.length === 0 ? 0 : returned.filter((v) => v === reason).length / returned.length;
  const staleByReason = {
    outdated: share("outdated"),
    drifted: share("drifted"),
    expired_note: share("expired_note"),
    wrong_repo: share("wrong_repo"),
  };
  // One question per identity fact counts, whichever wording: either finds it or neither does.
  const identity = new Map<string, number>();
  queries.forEach((query, index) => {
    if (query.slice !== "identity") return;
    const [facet] = query.facets;
    identity.set(facet!, Math.max(identity.get(facet!) ?? 0, scores[index]!.recall));
  });
  return {
    day,
    queries: queries.length,
    mrr: mean(scores.map((score) => score.reciprocalRank)),
    precisionAt5: mean(scores.map((score) => score.precision)),
    recallAt5: mean(scores.map((score) => score.recall)),
    staleIntrusionRate: Object.values(staleByReason).reduce((sum, value) => sum + value, 0),
    identityRetention: mean([...identity.values()]),
    activeCount: count(memory.store, AWAKE_ACTIVE),
    activeWithAsleepCount: count(
      memory.store,
      "SELECT COUNT(*) AS n FROM memory WHERE state = 'active'",
    ),
    totalStoredCount: count(memory.store, "SELECT COUNT(*) AS n FROM memory"),
    opCount: memory.store.opCount(),
    dbSizeKb: databaseKb(memory.store),
    mrrBySlice: bySlice((score) => score.reciprocalRank),
    recallAt5BySlice: bySlice((score) => score.recall),
    staleByReason,
    drift: probeDrift(
      memory,
      world,
      now,
      scores.map((score) => score.answer),
    ),
  };
};

/** Checkouts with the README the admission gate compares against. */
export const createCheckouts = (world: World) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "growthring-bench-"));
  for (const [repo, readme] of Object.entries(world.readmes)) {
    const dir = NodePath.join(root, repoName(repo));
    NodeFS.mkdirSync(NodePath.join(dir, ".git"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(dir, "README.md"), readme);
  }
  return {
    cwdOf: (repo: string) => NodePath.join(root, repoName(repo)),
    remove: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
};

const applyFeedback = (
  memory: PolicyStore,
  world: World,
  turn: Turn,
  id: string,
  verdict: Verdict,
) => {
  const claim = memory.claimsOf(id)[0]!;
  const key = claim.type === "fact" ? `${claim.facet}=${claim.value}` : `${claim.type}@${claim.at}`;
  // Drawn per turn and claim, so every policy meets the same user in the same mood.
  const roll = stream(world.seed, `feedback/${turn.index}/${key}`)();
  if (verdict === "answer") {
    if (roll < CONFIRM_ANSWER) memory.feedback(id, "confirm");
  } else if (verdict === "current") {
    if (roll < DISMISS_OFF_TOPIC) memory.feedback(id, "dismiss");
  } else if (roll < DISMISS_STALE) memory.feedback(id, "dismiss");
  else if (roll < DISMISS_STALE + OVERRIDE_STALE) memory.feedback(id, "override");
};

export interface RunResult {
  readonly policy: Policy;
  readonly seed: number;
  readonly checkpoints: ReadonlyArray<CheckpointMetrics>;
  readonly trajectory: ReadonlyArray<{ readonly day: number; readonly activeCount: number }>;
  readonly counters: Counters;
}

export interface RunHooks {
  /** Another engine to run the same years through. */
  readonly open?: typeof openPolicy | undefined;
  /** Days to score; the last day is always scored. False scores nothing. */
  readonly checkpoints?: ReadonlyArray<number> | false | undefined;
  /** Thins the evaluation for a smoke run. */
  readonly everyNthQuery?: number | undefined;
  /** Wraps each engine call, for the latency experiment. */
  readonly time?: ((kind: "recall" | "write", run: () => void) => void) | undefined;
  readonly atCheckpoint?: ((memory: PolicyStore, day: number) => void) | undefined;
}

export const simulate = (
  policy: Policy,
  world: World,
  options: { readonly path?: string | undefined } & RunHooks = {},
): RunResult => {
  const checkouts = createCheckouts(world);
  const clock = { now: T0 };
  const memory = (options.open ?? openPolicy)(policy, {
    seed: world.seed,
    clock,
    path: options.path,
    cwdOf: checkouts.cwdOf,
  });
  const time = options.time ?? ((_, run) => run());
  const checkpoints: Array<CheckpointMetrics> = [];
  const trajectory: Array<{ day: number; activeCount: number }> = [];
  const scored = options.checkpoints !== false;
  const due = (options.checkpoints || CHECKPOINTS).filter((day) => day <= world.days);
  if (!due.includes(world.days)) due.push(world.days);
  let nextSample = 0;
  const advance = (at: number) => {
    while (nextSample <= world.days && T0 + nextSample * DAY_MS <= at) {
      if (scored)
        trajectory.push({ day: nextSample, activeCount: count(memory.store, AWAKE_ACTIVE) });
      nextSample += SAMPLE_EVERY_DAYS;
    }
    while (due.length > 0 && T0 + due[0]! * DAY_MS <= at) {
      const day = due.shift()!;
      clock.now = T0 + day * DAY_MS;
      if (scored) checkpoints.push(evaluate(memory, world, day, options.everyNthQuery));
      options.atCheckpoint?.(memory, day);
    }
    clock.now = at;
  };

  try {
    let slept = Number.NEGATIVE_INFINITY;
    const opened = new Map<string, number>();
    for (const turn of world.turns) {
      advance(turn.at);
      if (opened.get(turn.repo) !== turn.day) {
        opened.set(turn.repo, turn.day);
        memory.startSession(turn.repo);
      }
      if (turn.at - slept >= DAY_MS) {
        memory.sleep();
        slept = turn.at;
      }
      for (const event of turn.events) {
        clock.now += 1_000;
        if (event.type === "write") time("write", () => memory.write(event, turn.repo));
        else if (event.type === "pin") memory.pin(event.facet, event.by);
        else {
          let recalled: ReturnType<PolicyStore["recall"]> = [];
          time("recall", () => {
            recalled = memory.recall(event.text, turn.repo);
          });
          memory.markUsed(recalled.map(({ id }) => id));
          for (const { id } of recalled.slice(0, TOP)) {
            const verdict = judge(world, memory.claimsOf(id), event.facets, turn.repo, clock.now);
            applyFeedback(memory, world, turn, id, verdict);
          }
        }
      }
    }
    advance(T0 + world.days * DAY_MS);
    return { policy, seed: world.seed, checkpoints, trajectory, counters: memory.counters };
  } finally {
    memory.store.close();
    checkouts.remove();
  }
};
