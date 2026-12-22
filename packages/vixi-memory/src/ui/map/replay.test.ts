import { describe, expect, it } from "vite-plus/test";

import type { GraphMemory, GraphSnapshot } from "../../core/graph.ts";
import { activeCountAt, buildTimeline, hybridClock, poseAt, REPLAY_MS } from "./replay.ts";

const DAY = 86_400_000;
const NOW = 1000 * DAY;

const memory = (id: string, day: number, rest: Partial<GraphMemory> = {}): GraphMemory => ({
  id,
  kind: "fact",
  text: id,
  state: "active",
  scope: "global",
  weight: 0.5,
  tier: "warm",
  pinned: false,
  validFrom: day * DAY,
  validTo: null,
  retractedAt: null,
  compressedInto: null,
  disputed: false,
  expiresAt: null,
  reviewAt: null,
  gen: 0,
  truth: 1,
  entityIds: ["e"],
  ...rest,
});

const graph = (memories: ReadonlyArray<GraphMemory>): GraphSnapshot => ({
  revision: 1,
  domains: [],
  entities: ["e", "late"].map((id) => ({
    id,
    name: id,
    etype: "thing",
    domainId: null,
    parentId: null,
    x: 0,
    y: 0,
    mass: 1,
    createdAt: 0,
  })),
  links: [],
  memories,
});

const history = graph([
  memory("first", 0),
  memory("replaced", 10, { state: "superseded", validTo: 20 * DAY }),
  memory("archived", 11, { state: "archived", retractedAt: 500 * DAY }),
  memory("folded", 12, { state: "archived", retractedAt: 600 * DAY, compressedInto: "insight" }),
  memory("undated", 13, { state: "archived", compressedInto: "insight" }),
  memory("insight", 600, { gen: 1, entityIds: ["late"] }),
  memory("restored", 14, { retractedAt: 15 * DAY }),
]);

describe("hybridClock", () => {
  it("spends half the playback on calendar time and half on events", () => {
    // Nine events in the first 1% of the span, then one at the very end.
    const times = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 1000];
    const clock = hybridClock(times, 0, 1000);
    expect(clock.positionAt(0)).toBe(0);
    expect(clock.positionAt(1000)).toBe(1);
    expect(clock.positionAt(9)).toBeCloseTo(0.5 * 0.009 + 0.5 * 0.9);
    // The quiet 99% of the calendar takes just over half the playback.
    expect(1 - clock.positionAt(9)).toBeCloseTo(0.5455, 3);
  });

  it("moves forward only, and timeAt inverts positionAt", () => {
    const clock = hybridClock([3, 3, 50, 51, 700], 0, 1000);
    let previous = -1;
    for (let position = 0; position <= 1; position += 0.05) {
      const at = clock.timeAt(position);
      expect(at).toBeGreaterThan(previous);
      expect(clock.positionAt(at)).toBeCloseTo(position, 9);
      previous = at;
    }
  });
});

describe("buildTimeline", () => {
  const timeline = buildTimeline(history, NOW)!;

  it("has nothing to play for an empty memory", () => {
    expect(buildTimeline(graph([]), NOW)).toBeNull();
  });

  it("counts the memories that were active at each moment", () => {
    const at = (day: number) => activeCountAt(timeline, day * DAY);
    expect(at(0)).toBe(1);
    expect(at(14)).toBe(6);
    expect(at(20)).toBe(5);
    expect(at(499)).toBe(5);
    expect(at(500)).toBe(4);
    // Both originals leave as their insight arrives, dated by the insight when their row is not.
    expect(at(600)).toBe(3);
    const active = history.memories.filter((row) => row.state === "active").length;
    expect(activeCountAt(timeline, timeline.end)).toBe(active);
  });

  it("brings an entity in with the first memory that mentions it", () => {
    expect(timeline.entities.get("e")!.bornAt).toBe(0);
    expect(timeline.entities.get("late")!.bornAt).toBe(600 * DAY);
  });
});

describe("poseAt", () => {
  const timeline = buildTimeline(history, NOW)!;
  const span = (id: string) => timeline.memories.get(id)!;
  const ms = (value: number) => value / REPLAY_MS;

  it("scales a birth in over 350ms", () => {
    const { from } = span("insight");
    expect(poseAt(span("insight"), from - ms(1))).toBeNull();
    expect(poseAt(span("insight"), from)!.scale).toBe(0);
    expect(poseAt(span("insight"), from + ms(175))!.scale).toBeCloseTo(0.5);
    expect(poseAt(span("insight"), from + ms(351))!.scale).toBe(1);
  });

  it("slides a compressed memory into its insight and fades an archived one in place", () => {
    const folding = poseAt(span("folded"), span("folded").until! + ms(350))!;
    expect(span("folded").into).toBe("insight");
    expect(folding.slide).toBeCloseTo(0.5);
    const fading = poseAt(span("archived"), span("archived").until! + ms(250))!;
    expect(fading).toMatchObject({ slide: 0 });
    expect(fading.alpha).toBeCloseTo(0.5);
    expect(poseAt(span("archived"), span("archived").until! + ms(501))).toBeNull();
  });

  it("ends on the map as it is now", () => {
    for (const row of history.memories) {
      const pose = poseAt(span(row.id), 1);
      expect(pose).toEqual(row.state === "active" ? { scale: 1, alpha: 1, slide: 0 } : null);
    }
  });
});
