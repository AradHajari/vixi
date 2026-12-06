import { describe, expect, it } from "vitest";
import { PLANS } from "./billing.ts";
import {
  SMART_TEAM_CAP, TEAM_CHOICE_OPTIONS, TEAM_CHOICE_SECONDS, parseTeamChoice, parseTeamChoiceMeta, teamChoiceGated, teamChoiceModeOf,
} from "./team-choice.ts";

describe("team choice (QA-023)", () => {
  it("asks on Free and Plus only, with 3 and 4 helpers for a Smart team", () => {
    expect(PLANS.filter((p) => teamChoiceGated(p.id)).map((p) => p.id)).toEqual(["free", "plus"]);
    expect(teamChoiceGated("pro")).toBe(false);
    expect(SMART_TEAM_CAP).toEqual({ free: 3, plus: 4 });
    expect(TEAM_CHOICE_SECONDS).toBe(20);
    expect(TEAM_CHOICE_OPTIONS).toEqual(["smart", "full"]);   // Smart team first: the recommended default
  });
  it("reads the card data from a question's meta and ignores other questions", () => {
    const meta = { options: ["smart", "full"], choice: { kind: "swarm_mode", plan: "free", cap: 3, requested: 5, fullX: 6, smartX: 4, nearLimit: 82 } };
    expect(parseTeamChoiceMeta(meta)).toEqual({ kind: "swarm_mode", plan: "free", cap: 3, requested: 5, fullX: 6, smartX: 4, nearLimit: 82 });
    expect(parseTeamChoiceMeta({ options: ["a"] })).toBeNull();
    expect(parseTeamChoiceMeta({ choice: { kind: "other", cap: 1, requested: 1 } })).toBeNull();
    expect(parseTeamChoiceMeta(null)).toBeNull();
    expect(parseTeamChoiceMeta({ choice: { kind: "swarm_mode", cap: 3, requested: 2 } })).toMatchObject({ fullX: 3, smartX: 3, nearLimit: null });
  });
  it("reads the made choice from a run payload or a stored run", () => {
    const c = { mode: "smart", cap: 3, used: 2, plan: "free", via: "timer" };
    expect(parseTeamChoice({ choice: c })).toEqual(c);
    expect(parseTeamChoice({ spec: { choice: { ...c, mode: "full", cap: null } } })).toMatchObject({ mode: "full", cap: null });
    expect(parseTeamChoice({ spec: {} })).toBeNull();
    expect(parseTeamChoice({ choice: { mode: "huge" } })).toBeNull();
  });
  it("anything but full is the cheaper way", () => {
    expect(teamChoiceModeOf("full")).toBe("full");
    expect(teamChoiceModeOf(" Full ")).toBe("full");
    expect(teamChoiceModeOf("smart")).toBe("smart");
    expect(teamChoiceModeOf("whatever")).toBe("smart");
  });
});
