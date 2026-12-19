import { describe, expect, it } from "vite-plus/test";

import { buildCapturePrompt, captureGate, parseCaptureResponse } from "./capture.ts";
import { T0, distinctStatement, memoryStore } from "./testHelpers.ts";

describe("captureGate", () => {
  it("passes first-person durable statements", () => {
    for (const text of [
      "I prefer pnpm over npm for every project.",
      "From now on, reply in German please.",
      "My name is Sam, and I work at a small studio.",
      "We use Vitest here. Can you add a test?",
      "Never commit directly to main in this repo",
      "Remember that staging deploys need a manual approval.",
    ]) {
      expect(captureGate(text), text).toEqual({ ok: true });
    }
  });

  it("rejects short, long, question-only, code-heavy, secret and transient messages", () => {
    const cases: ReadonlyArray<[string, string]> = [
      ["ok thanks", "too_short"],
      [`I prefer tabs. ${"x".repeat(2_000)}`, "too_long"],
      ["Should I always use pnpm here?", "question"],
      ["Remember this:\n```ts\nconst a = 1;\n```", "code"],
      ["always {}[]();=>{}[]();=>!!", "code"],
      ["Remember that my api key is sk-proj-abcdefghijklmnopqrstuvwx", "secret"],
      ["Please fix the failing test in utils.ts", "not_durable"],
    ];
    for (const [text, reason] of cases)
      expect(captureGate(text), text).toEqual({ ok: false, reason });
  });
});

describe("capture prompt", () => {
  it("quotes the message and at most eight known memories, and lists the real kinds", () => {
    const store = memoryStore("deviceaa", { now: T0 });
    for (let index = 0; index < 10; index += 1) {
      store.remember({ statement: distinctStatement(index), origin: "agent" }, {});
    }
    const prompt = buildCapturePrompt({
      userText: "I prefer pnpm over npm.",
      nearby: store.list().items,
    });
    expect(prompt).toContain("<message>\nI prefer pnpm over npm.\n</message>");
    expect(prompt.match(/^- \[fact\] Token /gm)).toHaveLength(8);
    expect(prompt).toContain("relation, preference, fact, rule, procedure, decision, insight");
    expect(prompt).toContain('{"memories":[]}');
  });
});

describe("parseCaptureResponse", () => {
  it("reads fenced or embedded JSON and keeps only valid, safe, unique items", () => {
    const raw = [
      "Sure! Here you go:",
      "```json",
      JSON.stringify({
        memories: [
          { statement: "  Prefers   pnpm over npm ", kind: "preference" },
          { statement: "Prefers pnpm over npm", kind: "preference" },
          { statement: "Has a cat", kind: "pet" },
          { statement: "x".repeat(301), kind: "fact" },
          { statement: "Token is ghp_abcdefghijklmnopqrstuvwxyz0123456789", kind: "fact" },
          { statement: "Deploys from main", kind: "decision" },
          { statement: "Uses Vitest", kind: "fact" },
          { statement: "Works in Berlin", kind: "fact" },
        ],
      }),
      "```",
    ].join("\n");
    expect(parseCaptureResponse(raw)).toEqual([
      { statement: "Prefers pnpm over npm", kind: "preference" },
      { statement: "Deploys from main", kind: "decision" },
      { statement: "Uses Vitest", kind: "fact" },
    ]);
    expect(
      parseCaptureResponse(
        'Result: {"memories":[{"statement":"Likes dark mode","kind":"preference"}]} done',
      ),
    ).toEqual([{ statement: "Likes dark mode", kind: "preference" }]);
  });

  it("returns nothing for empty, malformed or wrongly shaped output", () => {
    for (const raw of [
      "",
      "nothing durable",
      "{not json",
      '{"memories":"x"}',
      "[]",
      '{"memories":[]}',
    ]) {
      expect(parseCaptureResponse(raw)).toEqual([]);
    }
  });
});
