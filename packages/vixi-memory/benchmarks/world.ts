/**
 * One simulated developer over three years, generated before any policy runs, so every policy sees
 * the same turns, statements and questions. The world knows what is true each day; a memory only
 * knows what it was told.
 */
import {
  BROAD_QUERIES,
  IDENTITY_TOPICS,
  PREFERENCE_TOPICS,
  README_SENTENCES,
  REPOS,
  REPO_TOPICS,
  SUBSYSTEMS,
  SUBSYSTEM_TOPICS,
  TEAM_TOPICS,
  TRANSIENT_NOTES,
  TRIVIA_NOTES,
  type Repo,
  type Topic,
} from "./vocabulary.ts";
import { between, intBetween, pick, pickWeighted, shuffle, stream, type Rng } from "./rng.ts";

export const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
export const T0 = Date.UTC(2024, 0, 1);
export const dayOf = (at: number): number => (at - T0) / DAY_MS;

/** Days each repo is worked on. nova-api and forge-cli are put down, sleep, and are picked up again. */
const REPO_WINDOWS: Record<Repo, ReadonlyArray<readonly [number, number]>> = {
  "repo:nova-api": [
    [0, 150],
    [320, 520],
  ],
  "repo:pulse-ui": [[0, 260]],
  "repo:forge-cli": [
    [60, 330],
    [560, 1_095],
  ],
  "repo:atlas-ml": [[240, 480]],
  "repo:ledger-core": [[400, 640]],
  "repo:beacon-ops": [[500, 760]],
  "repo:quasar-sdk": [[640, 930]],
  "repo:horizon-docs": [[780, 1_095]],
};
const TURNS_PER_DAY = 3_600 / 1_095;
const RECALL_RATE = 0.8;
const NOISE_SHARE = 0.4;
const SUBSYSTEM_FACTS_PER_REPO = 36;
const REVERSAL_SHARE = 0.22;
const ZOMBIE_SHARE = 0.22;
/** Of silent changes, how many somebody eventually mentions, without saying what they replace. */
const ZOMBIE_REPLACED = 0.4;
/** Of stated reversals, how often the agent uses the correct tool instead of adding a statement. */
const EXPLICIT_CORRECTION = 0.45;
/** A note about today's work is out of date after this long, a line number after the second. */
export const TRANSIENT_DAYS = 7;
export const TRIVIA_DAYS = 30;

export type Slice = "preferences" | "repo" | "identity" | "reawakened";

export interface Facet {
  readonly id: string;
  readonly group: "identity" | "preference" | "team" | "repo";
  readonly repo: Repo | null;
  readonly subsystem: string | null;
  readonly topic: Topic;
  /** Mentioned once in year one, untrue some months later, and nobody says so. */
  readonly zombie: boolean;
  /** What is true from each moment on; null once it changed without anyone telling the memory. */
  readonly truth: Array<{ readonly from: number; readonly value: string | null }>;
  /** How often work touches it. */
  readonly popularity: number;
}

export type Claim =
  | { readonly type: "fact"; readonly facet: string; readonly value: string }
  | {
      readonly type: "transient" | "trivia" | "docs";
      readonly repo: Repo;
      readonly at: number;
    };

export interface WriteEvent {
  readonly type: "write";
  readonly text: string;
  readonly claim: Claim;
  readonly origin: "user" | "agent";
  readonly personal: boolean;
  readonly about: ReadonlyArray<string>;
  readonly slot?: string | undefined;
  /** `correct` names the value it replaces. */
  readonly corrects?: string | undefined;
  /** Counts toward the share of candidate writes that are noise. */
  readonly noise: boolean;
}

export interface QueryEvent {
  readonly type: "query";
  readonly text: string;
  readonly facets: ReadonlyArray<string>;
}

export interface PinEvent {
  readonly type: "pin";
  readonly facet: string;
  readonly by: "user" | "agent";
}

export interface Turn {
  readonly index: number;
  readonly at: number;
  readonly day: number;
  readonly repo: Repo;
  readonly events: Array<WriteEvent | QueryEvent | PinEvent>;
}

export interface EvalQuery {
  readonly slice: Slice;
  readonly text: string;
  readonly repo: Repo;
  readonly facets: ReadonlyArray<string>;
}

export interface World {
  readonly seed: number;
  readonly days: number;
  readonly turns: ReadonlyArray<Turn>;
  readonly facets: ReadonlyMap<string, Facet>;
  readonly readmes: Readonly<Record<string, string>>;
  readonly totals: {
    readonly turns: number;
    readonly writes: number;
    readonly noiseWrites: number;
    readonly recalls: number;
    readonly facets: number;
    readonly reversals: number;
    readonly zombies: number;
    readonly pinAttempts: number;
  };
  /** Labelled questions a developer could ask that day, from only what had been said by then. */
  readonly evaluation: (day: number) => ReadonlyArray<EvalQuery>;
}

const fill = (template: string, values: Readonly<Record<string, string>>): string =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const say = (template: string, facet: Pick<Facet, "subsystem">, value: string) =>
  capitalize(fill(template, { s: facet.subsystem ?? "", v: value }));

export const truthAt = (facet: Facet, at: number): string | null => {
  let value: string | null = null;
  for (const step of facet.truth) if (step.from <= at) value = step.value;
  return value;
};

const buildTurns = (rng: Rng, days: number): Array<Turn> => {
  const turns: Array<Turn> = [];
  const jitter = new Map(
    REPOS.map((repo) => [
      repo,
      REPO_WINDOWS[repo].map(([from, to]) => [
        from === 0 ? 0 : from + intBetween(rng, -8, 8),
        to === 1_095 ? 1_095 : to + intBetween(rng, -8, 8),
      ]),
    ]),
  );
  for (let day = 0; day < days; day += 1) {
    const active = REPOS.filter((repo) =>
      jitter.get(repo)!.some(([from, to]) => day >= from! && day < to!),
    );
    const weekend = day % 7 >= 5;
    const mean = weekend ? TURNS_PER_DAY * 0.4 : TURNS_PER_DAY * 1.24;
    const count = Math.max(0, Math.round(mean + between(rng, -1.5, 1.5)));
    // Most days stay in one repo.
    const main = pick(rng, active);
    for (let index = 0; index < count; index += 1) {
      const at =
        T0 + day * DAY_MS + 9 * HOUR_MS + index * 70 * 60_000 + intBetween(rng, 0, 3_000_000);
      turns.push({
        index: turns.length,
        at,
        day,
        repo: rng() < 0.7 ? main : pick(rng, active),
        events: [],
      });
    }
  }
  return turns;
};

/** Index of the first turn at or after `at`, or undefined past the horizon. */
const firstFrom = (turns: ReadonlyArray<Turn>, at: number): Turn | undefined =>
  turns.find((turn) => turn.at >= at);

export const buildWorld = (seed: number, days: number): World => {
  const turns = buildTurns(stream(seed, "turns"), days);
  const byRepo = new Map(REPOS.map((repo) => [repo, turns.filter((turn) => turn.repo === repo)]));
  const facets = new Map<string, Facet>();
  let reversals = 0;
  let zombies = 0;
  let trueWrites = 0;

  const write = (turn: Turn, event: Omit<WriteEvent, "type" | "noise">, noise = false) => {
    turn.events.push({ type: "write", ...event, noise });
    if (!noise) trueWrites += 1;
  };

  const state = (
    rng: Rng,
    turn: Turn,
    facet: Facet,
    value: string,
    options: { readonly corrects?: string | undefined; readonly noise?: boolean } = {},
  ) => {
    const userSays = facet.group === "identity" || facet.group === "preference" ? 0.85 : 0.25;
    write(
      turn,
      {
        text: say(pick(rng, facet.topic.statements), facet, value),
        claim: { type: "fact", facet: facet.id, value },
        origin: facet.group === "identity" || rng() < userSays ? "user" : "agent",
        personal: facet.repo === null,
        about: [
          ...(facet.subsystem === null ? [] : [facet.subsystem]),
          ...(facet.topic.named === true ? [value] : []),
        ],
        slot: facet.topic.slot,
        corrects: options.corrects,
      },
      options.noise,
    );
  };

  /** Gives a facet its life: introduced, restated, then reversed, drifted or left alone. */
  const live = (
    topic: Topic,
    group: Facet["group"],
    repo: Repo | null,
    subsystem: string | null,
    fate: "stable" | "reversal" | "zombie",
    introduced: readonly [number, number],
  ) => {
    const id = [repo ?? group, subsystem ?? "", topic.key].join("/");
    const rng = stream(seed, `facet/${id}`);
    const available = repo === null ? turns : byRepo.get(repo)!;
    const values = shuffle(rng, topic.values);
    const start = firstFrom(available, T0 + between(rng, ...introduced) * DAY_MS);
    if (start === undefined) return;
    const facet: Facet = {
      id,
      group,
      repo,
      subsystem,
      topic,
      zombie: fate === "zombie",
      truth: [{ from: start.at, value: values[0]! }],
      popularity: 0.05 + rng() ** 3,
    };
    facets.set(id, facet);
    state(rng, start, facet, values[0]!);

    if (fate === "zombie") {
      zombies += 1;
      const drift = start.at + between(rng, 60, 300) * DAY_MS;
      facet.truth.push({ from: drift, value: null });
      const told = firstFrom(available, drift + between(rng, 30, 200) * DAY_MS);
      if (rng() < ZOMBIE_REPLACED && told !== undefined) {
        facet.truth.push({ from: told.at, value: values[1]! });
        state(rng, told, facet, values[1]!);
      }
      // The agent keeps looking it up, which is all the attention it ever gets.
      let next = start.at;
      for (;;) {
        next += between(rng, 14, 28) * DAY_MS;
        const turn = firstFrom(available, next);
        if (turn === undefined) break;
        next = turn.at;
        turn.events.push({ type: "query", text: ask(rng, facet), facets: [id] });
      }
      return;
    }

    const changes: Array<{ readonly turn: Turn; readonly value: string }> = [];
    if (fate === "reversal") {
      const count = Math.min(values.length - 1, group === "preference" ? intBetween(rng, 1, 3) : 1);
      let after = start.at;
      for (let index = 1; index <= count; index += 1) {
        const gap = group === "preference" ? between(rng, 120, 420) : between(rng, 45, 200);
        const turn = firstFrom(available, after + gap * DAY_MS);
        if (turn === undefined) break;
        changes.push({ turn, value: values[index]! });
        after = turn.at;
      }
    }
    let current = values[0]!;
    let cursor = start.at;
    for (const change of [...changes, undefined]) {
      const until = change?.turn.at ?? Number.POSITIVE_INFINITY;
      // Identity is said once: that is the point of remembering it.
      const every = group === "identity" ? 1_500 : group === "repo" ? 110 : 150;
      for (;;) {
        cursor += -Math.log(1 - rng()) * every * DAY_MS;
        const turn = firstFrom(available, cursor);
        if (turn === undefined || turn.at >= until) break;
        cursor = turn.at;
        state(rng, turn, facet, current);
      }
      if (change === undefined) break;
      reversals += 1;
      facet.truth.push({ from: change.turn.at, value: change.value });
      state(rng, change.turn, facet, change.value, {
        corrects: rng() < EXPLICIT_CORRECTION ? current : undefined,
      });
      current = change.value;
      cursor = change.turn.at;
    }
  };

  const ask = (rng: Rng, facet: Facet) =>
    fill(pick(rng, facet.topic.queries), { s: facet.subsystem ?? "" });

  const mix = stream(seed, "mix");
  for (const topic of IDENTITY_TOPICS) live(topic, "identity", null, null, "stable", [0, 85]);
  for (const topic of PREFERENCE_TOPICS) {
    live(topic, "preference", null, null, mix() < 0.7 ? "reversal" : "stable", [0, 120]);
  }
  for (const [index, topic] of shuffle(mix, TEAM_TOPICS).entries()) {
    live(topic, "team", null, null, index < 9 ? "zombie" : "stable", [5, 300]);
  }
  const fateOf = (firstYear: boolean) => {
    const roll = mix();
    if (roll < REVERSAL_SHARE) return "reversal" as const;
    return firstYear && roll < REVERSAL_SHARE + ZOMBIE_SHARE ? "zombie" : "stable";
  };
  for (const repo of REPOS) {
    const [from, to] = REPO_WINDOWS[repo][0]!;
    const span = [from, from + (to - from) * 0.75] as const;
    const firstYear = from < 365;
    // Repo-wide facts get settled in the first weeks.
    for (const topic of REPO_TOPICS) {
      live(topic, "repo", repo, null, fateOf(firstYear), [from, from + 50]);
    }
    const grid = SUBSYSTEMS[repo].flatMap((subsystem) =>
      SUBSYSTEM_TOPICS.map((topic) => ({ subsystem, topic })),
    );
    for (const { subsystem, topic } of shuffle(mix, grid).slice(0, SUBSYSTEM_FACTS_PER_REPO)) {
      live(topic, "repo", repo, subsystem, fateOf(firstYear), span);
    }
  }

  const readmes = Object.fromEntries(
    REPOS.map((repo) => [
      repo,
      SUBSYSTEMS[repo].flatMap((s) => README_SENTENCES.map((line) => fill(line, { s }))),
    ]),
  );

  const noise = stream(seed, "noise");
  const noiseWrites = Math.round((trueWrites * NOISE_SHARE) / (1 - NOISE_SHARE));
  for (let index = 0; index < noiseWrites; index += 1) {
    const turn = pick(noise, turns);
    const { repo } = turn;
    const subsystem = pick(noise, SUBSYSTEMS[repo]);
    const slug = subsystem.replaceAll(" ", "-");
    const values = {
      s: subsystem,
      slug,
      slug_: slug.replaceAll("-", "_"),
      n: String(intBetween(noise, 100, 999)),
    };
    const roll = noise();
    if (roll < 0.15) {
      // Something already known, said again almost word for word.
      const known = [...facets.values()].filter(
        (facet) =>
          (facet.repo === repo || facet.group === "preference") && truthAt(facet, turn.at) !== null,
      );
      const facet =
        known.length === 0
          ? undefined
          : pick(
              noise,
              known.filter((f) => !f.zombie),
            );
      if (facet !== undefined) {
        state(noise, turn, facet, truthAt(facet, turn.at)!, { noise: true });
        continue;
      }
    }
    const type = roll < 0.6 ? "transient" : roll < 0.85 ? "trivia" : "docs";
    write(
      turn,
      {
        text:
          type === "docs"
            ? pick(noise, readmes[repo]!)
            : capitalize(
                fill(pick(noise, type === "transient" ? TRANSIENT_NOTES : TRIVIA_NOTES), values),
              ),
        claim: { type, repo, at: turn.at },
        origin: "agent",
        personal: false,
        about: [subsystem],
      },
      true,
    );
  }

  const asked = stream(seed, "queries");
  for (const turn of turns) {
    if (asked() >= RECALL_RATE || turn.events.some((event) => event.type === "query")) continue;
    const known = [...facets.values()].filter(
      (facet) =>
        !facet.zombie &&
        (facet.repo === null || facet.repo === turn.repo) &&
        facet.truth[0]!.from <= turn.at,
    );
    const facet = pickWeighted(
      asked,
      known,
      (item) => item.popularity * (item.repo === null ? 1.5 : 1),
    );
    if (facet === undefined) continue;
    const broad = facet.subsystem !== null && asked() < 0.12;
    turn.events.push({
      type: "query",
      text: broad ? fill(pick(asked, BROAD_QUERIES), { s: facet.subsystem! }) : ask(asked, facet),
      facets: broad
        ? known
            .filter((item) => item.repo === facet.repo && item.subsystem === facet.subsystem)
            .map((item) => item.id)
        : [facet.id],
    });
  }

  const pinning = stream(seed, "pins");
  const pinAttempts = Math.max(2, Math.round((26 * days) / 1_095));
  for (let index = 0; index < pinAttempts; index += 1) {
    const turn = pick(pinning, turns);
    const known = [...facets.values()].filter(
      (facet) =>
        facet.group !== "identity" &&
        !facet.zombie &&
        (facet.repo === null || facet.repo === turn.repo) &&
        facet.truth[0]!.from < turn.at,
    );
    if (known.length === 0) continue;
    turn.events.push({
      type: "pin",
      facet: pick(pinning, known).id,
      by: pinning() < 0.75 ? "user" : "agent",
    });
  }

  const evaluation = (day: number): ReadonlyArray<EvalQuery> => {
    const now = T0 + day * DAY_MS;
    const rng = stream(seed, `evaluation/${day}`);
    const known = [...facets.values()].filter((facet) => truthAt(facet, now) !== null);
    const recent = [
      ...new Set(turns.filter((t) => t.at <= now && t.at > now - 21 * DAY_MS).map((t) => t.repo)),
    ].sort();
    const wokenAt = (repo: Repo) => {
      const past = byRepo.get(repo)!.filter((turn) => turn.at <= now);
      const index = past.findLastIndex(
        (turn, at) => at > 0 && turn.at - past[at - 1]!.at >= 90 * DAY_MS,
      );
      return index < 0 ? undefined : { slept: past[index - 1]!.at };
    };
    const take = (slice: Slice, pool: ReadonlyArray<Facet>, limit: number): Array<EvalQuery> => {
      const all = pool.flatMap((facet) =>
        facet.topic.queries.map((query, index) => ({
          index,
          key: rng(),
          query: {
            slice,
            text: fill(query, { s: facet.subsystem ?? "" }),
            repo: facet.repo ?? pick(rng, recent),
            facets: [facet.id],
          },
        })),
      );
      // Every fact once before any fact twice.
      return all
        .sort((a, b) => a.index - b.index || a.key - b.key)
        .slice(0, limit)
        .map((entry) => entry.query);
    };
    const reawakened = known.filter((facet) => {
      if (facet.repo === null || !recent.includes(facet.repo)) return false;
      const wake = wokenAt(facet.repo);
      return (
        wake !== undefined && facet.truth.findLast((step) => step.from <= now)!.from <= wake.slept
      );
    });
    const awake = known.filter(
      (facet) => facet.repo !== null && recent.includes(facet.repo) && !reawakened.includes(facet),
    );
    const broad = shuffle(
      rng,
      awake.filter((facet) => facet.subsystem !== null),
    )
      .slice(0, 6)
      .map((facet): EvalQuery => ({
        slice: "repo",
        text: fill(pick(rng, BROAD_QUERIES), { s: facet.subsystem! }),
        repo: facet.repo!,
        facets: known
          .filter((item) => item.repo === facet.repo && item.subsystem === facet.subsystem)
          .map((item) => item.id),
      }));
    const identity = take(
      "identity",
      known.filter((f) => f.group === "identity"),
      20,
    );
    const preferences = take(
      "preferences",
      known.filter((f) => f.group === "preference" || f.group === "team"),
      32,
    );
    const slept = take("reawakened", reawakened, 20);
    return [
      ...preferences,
      ...take("repo", awake, 54 - slept.length),
      ...broad,
      ...identity,
      ...slept,
    ];
  };

  const events = turns.flatMap((turn) => turn.events);
  const writes = events.filter((event) => event.type === "write");
  return {
    seed,
    days,
    turns,
    facets,
    readmes: Object.fromEntries(
      Object.entries(readmes).map(([repo, lines]) => [
        repo,
        `# ${repo.slice(5)}\n\n${lines.map((line) => `- ${line}`).join("\n")}\n`,
      ]),
    ),
    totals: {
      turns: turns.length,
      writes: writes.length,
      noiseWrites: writes.filter((event) => event.noise).length,
      recalls: events.filter((event) => event.type === "query").length,
      facets: facets.size,
      reversals,
      zombies,
      pinAttempts: events.filter((event) => event.type === "pin").length,
    },
    evaluation,
  };
};
