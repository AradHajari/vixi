import { describe, expect, it } from "vitest";
import type { CardState, PlanItem } from "@hermes/protocol";
import { newCardState } from "@hermes/client/edu";
import {
  chatHref, daysUntil, dueLabel, dueState, eduHref, examLabel, greeting, groupPlanByDay, isYouTube, normalizeUrl, planToIcs, ratingIntervals, requeue,
  setMark, statusLine, turnIntoPrompt,
} from "./lib";
import { clock, letter, percent, plural, relDay } from "./ui/format";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("eduHref / chatHref", () => {
  it("maps study object links to routes", () => {
    expect(eduHref(`tavix-deck:${ID}`)).toBe(`/app?study=deck:${ID}`);
    expect(eduHref(`tavix-test:${ID}`)).toBe(`/app?study=test:${ID}`);
    expect(eduHref(`tavix-quiz:${ID}`)).toBe(`/app?study=quiz:${ID}`);
    expect(eduHref(`tavix-plan:${ID}`)).toBe(`/app?study=plan:${ID}`);
    expect(eduHref(`tavix-set:${ID}`)).toBe(`/app?study=set:${ID}`);
    expect(eduHref(`tavix-notes:${ID}`)).toBe(`/app?study=notes:${ID}`);
    expect(eduHref(`tavix-assignment:${ID}`)).toBe(`/app?grade=${ID}`);
    expect(eduHref("tavix-thing:x")).toBeNull();
    expect(eduHref(undefined)).toBeNull();
  });
  it("builds prefilled chat links", () => {
    expect(chatHref({})).toBe("/app");
    const u = new URL(chatHref({ q: "Quiz me & more", set: "s1", mode: "socratic", classId: "c1", assignment: "a1" }), "http://x");
    expect(u.pathname).toBe("/app");
    expect(Object.fromEntries(u.searchParams)).toEqual({ q: "Quiz me & more", set: "s1", mode: "socratic", class: "c1", assignment: "a1" });
  });
  it("writes Turn into prompts with the set title", () => {
    expect(turnIntoPrompt("cards", { title: "Bio" })).toContain("flashcards from my “Bio”");
    expect(turnIntoPrompt("quiz", { title: "Bio" }, "the Calvin cycle")).toContain("focused on the Calvin cycle");
    for (const k of ["notes", "cards", "quiz", "test", "plan", "explain"] as const) expect(turnIntoPrompt(k, { title: "T" })).toMatch(/T/);
  });
});

describe("review helpers", () => {
  const now = new Date("2026-10-17T12:00:00Z");
  it("shows FSRS intervals for a new card (Again 1m · Hard ~6m · Good 10m · Easy days)", () => {
    const iv = ratingIntervals(newCardState(now), "card-1", now);
    expect(iv[1]).toBe("1m");
    expect(iv[3]).toBe("10m");
    expect(iv[4]).toMatch(/d$/);
  });
  it("labels card schedule", () => {
    const st = (over: Partial<CardState>): CardState => ({ ...newCardState(now), ...over });
    expect(dueLabel(undefined).text).toBe("New");
    expect(dueLabel(st({ state: "review", reps: 3, due: "2026-10-17T11:00:00Z" }), now.getTime())).toEqual({ text: "Due", tone: "due" });
    expect(dueLabel(st({ state: "review", reps: 3, due: "2026-10-21T12:00:00Z" }), now.getTime())).toEqual({ text: "in 4d", tone: "later" });
  });
  it("re-queues a card due again soon a few places later, drops it otherwise", () => {
    const q = ["a", "b", "c", "d", "e"].map((id) => ({ card: { id } }));
    const soon = new Date(now.getTime() + 60_000).toISOString();
    const later = new Date(now.getTime() + 86_400_000).toISOString();
    expect(requeue(q, q[0]!, soon, now.getTime()).map((x) => x.card.id)).toEqual(["b", "c", "d", "a", "e"]);
    expect(requeue(q, q[0]!, later, now.getTime()).map((x) => x.card.id)).toEqual(["b", "c", "d", "e"]);
    expect(requeue([q[0]!], q[0]!, soon, now.getTime()).map((x) => x.card.id)).toEqual(["a"]);
  });
});

describe("plans", () => {
  const items: PlanItem[] = [
    { id: "3", title: "C", topicKeys: [], minutes: 10, activity: "quiz", at: "2026-10-19T15:00:00" },
    { id: "1", title: "A", topicKeys: [], minutes: 20, activity: "notes", at: "2026-10-18T09:00:00" },
    { id: "x", title: "Any", topicKeys: [], minutes: 15, activity: "tutor" },
    { id: "2", title: "B", topicKeys: [], minutes: 15, activity: "cards", at: "2026-10-18T18:00:00", done: true },
  ];
  it("groups by local day in time order, unscheduled last", () => {
    const g = groupPlanByDay(items);
    expect(g.map((x) => x.day)).toEqual(["2026-10-18", "2026-10-19", null]);
    expect(g[0]!.items.map((i) => i.id)).toEqual(["1", "2"]);
  });
  it("counts days and labels exams", () => {
    const now = new Date("2026-10-17T20:00:00").getTime();
    expect(daysUntil("2026-10-24T09:00:00", now)).toBe(7);
    expect(examLabel("2026-10-24T09:00:00", now)).toBe("Exam in 7 days");
    expect(examLabel("2026-10-18T09:00:00", now)).toBe("Exam tomorrow");
    expect(examLabel("2026-10-17T08:00:00", now)).toBe("Exam today");
    expect(examLabel("2026-10-15T08:00:00", now)).toBe("Exam was 2 days ago");
    expect(examLabel(null, now)).toBeNull();
  });
  it("exports unfinished scheduled sessions as iCalendar", () => {
    const ics = planToIcs({ id: "p1", title: "Bio, unit 4", items }, new Date("2026-10-17T00:00:00Z"));
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(ics).toContain("SUMMARY:Study: A");
    expect(ics).toContain("DESCRIPTION:Bio\\, unit 4 · 20 min with Vixi AI");
    expect(ics).not.toContain("Study: B");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });
});

describe("small formatters", () => {
  it("formats", () => {
    expect(statusLine(12, 3)).toBe("12 cards due · 3-day streak");
    expect(statusLine(1, 0)).toBe("1 card due · Start a streak today");
    expect(statusLine(0, 1)).toBe("No cards due · 1-day streak");
    expect(greeting(new Date("2026-10-17T09:00:00"))).toBe("Good morning");
    expect(greeting(new Date("2026-10-17T15:00:00"))).toBe("Good afternoon");
    expect(greeting(new Date("2026-10-17T21:00:00"))).toBe("Good evening");
    expect(setMark({ emoji: "🌿", title: "Bio" })).toBe("🌿");
    expect(setMark({ emoji: null, title: "  chem" })).toBe("C");
    expect(clock(125)).toBe("2:05");
    expect(clock(3725)).toBe("1:02:05");
    expect(clock(-5)).toBe("0:00");
    expect(percent(0.836)).toBe("84%");
    expect(plural(1, "card")).toBe("1 card");
    expect(plural(2, "quiz", "quizzes")).toBe("2 quizzes");
    expect(letter(0)).toBe("A");
    expect(letter(3)).toBe("D");
    const now = new Date("2026-10-17T12:00:00").getTime();
    expect(relDay("2026-10-17T15:30:00", now)).toMatch(/^Today/);
    expect(relDay("2026-10-18T09:00:00", now)).toMatch(/^Tomorrow/);
    expect(relDay("2026-10-16T09:00:00", now)).toBe("Yesterday");
    expect(relDay(null, now)).toBe("");
  });
  it("recognises links", () => {
    expect(isYouTube("https://youtu.be/abc")).toBe(true);
    expect(isYouTube("www.youtube.com/watch?v=1")).toBe(true);
    expect(isYouTube("https://example.com")).toBe(false);
    expect(normalizeUrl("khanacademy.org/science")).toBe("https://khanacademy.org/science");
    expect(normalizeUrl("http://a.b/c")).toBe("http://a.b/c");
    expect(normalizeUrl("not a url")).toBeNull();
    expect(normalizeUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeUrl("localhost")).toBeNull();
  });
});

describe("dueState without a state", () => {
  it("treats null and undefined as a new card", () => {
    expect(dueState(null).tone).toBe("new");
    expect(dueState(undefined).tone).toBe("new");
  });
});
