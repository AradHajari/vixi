import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { admit } from "./admission.ts";
import { CHECKUP_MAX_CARDS, statementHash, type InboxCandidate } from "./inbox.ts";
import { DAY_MS } from "./plasticity.ts";
import { splitPassages } from "./repoDocs.ts";
import { T0, distinctStatement, memoryStore, removeDir, saved, tempDir } from "./testHelpers.ts";

describe("admission", () => {
  it.each([
    ["Next steps are to update the billing form", "transient_task"],
    ["The refund flow is fixed in PR 4821", "transient_task"],
    ["Work continues on branch feat/new-billing", "transient_task"],
    ["The regression came from commit 1a897154ca6", "transient_task"],
    ["The crash is raised at store.ts:412 during startup", "code_trivia"],
    ["The function parseHlc is defined in hlc.ts", "code_trivia"],
    ["Uses it", "uninformative"],
    ["The API server listens on port 8787", null],
    ["The component library lives in packages/ui", null],
    ["Brand accent color is #663399 on every surface", null],
    ["Prefers small pull requests with one reviewer", null],
  ])("%s -> %s", (statement, reason) => {
    expect(admit({ statement, origin: "agent" })).toEqual(
      reason === null ? { status: "ok" } : { status: "rejected", reason },
    );
    expect(admit({ statement, origin: "user" })).toEqual({ status: "ok" });
    expect(admit({ statement, origin: "agent", explicit: true })).toEqual({ status: "ok" });
  });

  it("turns away what the repo's own docs say, but not what merely shares their words", () => {
    const dir = tempDir("docs");
    try {
      NodeFS.mkdirSync(NodePath.join(dir, ".git"));
      const agents = NodePath.join(dir, "AGENTS.md");
      NodeFS.writeFileSync(agents, "# Rules\n\n- Run `vp test` before every push to main.\n");
      const store = memoryStore("deviceaa", { now: T0 });
      const say = (statement: string) =>
        store.remember({ statement, origin: "agent" }, { cwd: dir });
      expect(say("Run vp test before every push to main")).toMatchObject({
        status: "rejected",
        reason: "repo_docs",
        memory: null,
      });
      expect(say("Releases need two approvals before a push").status).toBe("created");
      expect(store.list().total).toBe(1);
      expect(splitPassages("- one rule\n- another rule")).toHaveLength(2);
    } finally {
      removeDir(dir);
    }
  });

  it("still refuses secrets in explicit saves, and brings the rest up for review", () => {
    const store = memoryStore("deviceaa", { now: T0 });
    const explicit = (statement: string) =>
      store.remember({ statement, origin: "agent", explicit: true }, {});
    expect(() => explicit("The key is sk-proj-abcdefghijklmnopqrstuv")).toThrow(/secret/i);
    expect(saved(explicit("Release branch is release/2026-01"))).toMatchObject({
      pinned: false,
      reviewAt: T0 + 30 * DAY_MS,
    });
  });
});

const candidate = (statement: string, score = 0.5): InboxCandidate => ({
  hash: statementHash(statement),
  statement,
  kind: "preference",
  scope: "personal",
  source: "codex",
  quote: null,
  sessions: 2,
  score,
  at: T0,
});

describe("checkup", () => {
  it("queues the most urgent first and at most 12", () => {
    const clock = { now: T0 };
    const store = memoryStore("deviceaa", clock);
    const say = (index: number, extra: object = {}) =>
      saved(store.remember({ statement: distinctStatement(index), origin: "agent", ...extra }, {}))
        .id;
    const stale = say(1);
    const pinned = say(2, { origin: "user", pin: true });
    clock.now += 400 * DAY_MS;
    store.markUsed([stale]);
    const disputed = say(3, { statement: "Invoices are sent on the first of the month" });
    store.feedback(disputed, "override", "agent");
    const dismissed = say(4);
    for (let index = 0; index < 3; index += 1) store.feedback(dismissed, "dismiss", "agent");
    store.inbox.add(
      Array.from({ length: 20 }, (_, index) => candidate(distinctStatement(index + 40), index)),
    );

    const cards = store.checkup();
    expect(cards).toHaveLength(CHECKUP_MAX_CARDS);
    expect(cards.slice(0, 5)).toMatchObject([
      { reason: "disputed", id: disputed },
      { reason: "dismissed", id: dismissed },
      { reason: "stale", id: stale },
      { reason: "pin_due", id: pinned },
      { type: "candidate", item: { score: 19 } },
    ]);
    expect(store.primer({}).ids).not.toContain(disputed);
    const recalled = store.recall({ query: "when are invoices sent", context: {} });
    expect(recalled.text).toContain("(disputed)");

    for (const id of [disputed, dismissed, stale, pinned]) {
      expect(store.resolveCheckup({ type: "keep", id }).memory).toMatchObject({
        id,
        disputed: false,
        confirmedAt: clock.now,
        truth: 1,
      });
    }
    expect(store.checkup().every((card) => card.type === "candidate")).toBe(true);
  });

  it("asks before retiring a rule the user confirmed, instead of archiving it", () => {
    const clock = { now: T0 };
    const store = memoryStore("deviceaa", clock);
    const rule = store.remember(
      { statement: "Always squash commits before merging", origin: "user", kind: "rule" },
      {},
    ).memory.id;
    clock.now += 800 * DAY_MS;
    expect(store.consolidate({ owner: "test" })).toMatchObject({ archived: 0 });
    expect(store.checkup()).toMatchObject([{ id: rule, reason: "fading" }]);

    const snoozed = store.resolveCheckup({ type: "snooze", id: rule });
    expect(snoozed.cards).toEqual([]);
    expect(
      store.resolveCheckup({ type: "undo", undoToken: snoozed.undoToken! }).cards,
    ).toHaveLength(1);
    store.resolveCheckup({ type: "snooze", id: rule });
    clock.now += 31 * DAY_MS;
    const forgotten = store.resolveCheckup({ type: "forget", id: rule });
    expect(forgotten.memory?.state).toBe("archived");
    store.resolveCheckup({ type: "undo", undoToken: forgotten.undoToken! });
    expect(store.requireMemory(rule).state).toBe("active");

    const edited = store.resolveCheckup({
      type: "edit",
      id: rule,
      statement: "Always rebase before merging",
    });
    expect(edited.memory).toMatchObject({ text: "Always rebase before merging", state: "active" });
    expect(store.requireMemory(rule).state).toBe("superseded");
    expect(store.resolveCheckup({ type: "undo", undoToken: edited.undoToken! }).memory?.text).toBe(
      "Always squash commits before merging",
    );
  });

  it("saves a candidate only when kept, and never offers a decided one again", () => {
    const clock = { now: T0 };
    const store = memoryStore("deviceaa", clock);
    const all = ["Prefers dark roast coffee", "Prefers short meetings", "Prefers window seats"];
    expect(store.inbox.add(all.map((statement) => candidate(statement)))).toBe(3);
    expect(store.list().total).toBe(0);
    const [first, second, third] = store.checkup().map((card) => card.id) as [
      string,
      string,
      string,
    ];

    const kept = store.resolveCheckup({ type: "keep", id: first });
    expect(kept.memory).toMatchObject({ origin: "user", kind: "preference", scope: "personal" });
    expect(store.resolveCheckup({ type: "undo", undoToken: kept.undoToken! }).cards).toHaveLength(
      3,
    );
    expect(store.list().total).toBe(0);

    store.resolveCheckup({ type: "keep", id: first });
    store.resolveCheckup({ type: "forget", id: second });
    expect(store.resolveCheckup({ type: "snooze", id: third }).cards).toEqual([]);
    expect(store.inbox.add(all.map((statement) => candidate(`${statement}.`)))).toBe(0);
    clock.now += 31 * DAY_MS;
    expect(store.checkup()).toMatchObject([{ id: third }]);
  });

  it("holds an agent's time-bound remark for the user, and forgets its words with the memory", () => {
    const store = memoryStore("deviceaa", { now: T0 });
    const statement = "Reviews go through the platform team this month";
    expect(store.remember({ statement, origin: "agent" }, {})).toMatchObject({
      status: "rejected",
      reason: "transient_task",
    });
    const [card] = store.checkup();
    const { memory } = store.resolveCheckup({ type: "keep", id: card!.id });
    store.erase(memory!.id);
    expect(JSON.stringify(store.db.prepare("SELECT * FROM inbox").all())).not.toContain("platform");
  });
});
