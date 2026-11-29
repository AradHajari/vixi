// L1.3 study routes against real Postgres + Redis.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { instanceToken, instHeaders, signup } from "./helpers";
import { call, type EduTestApp, fresh, makeEduApp, type User } from "./edu-helpers";

let t: EduTestApp;
let alice: User, bob: User;
beforeAll(async () => {
  t = await makeEduApp();
  alice = await signup(t);
  bob = await signup(t);
});
afterAll(async () => { await t?.close(); });

const quizBody = {
  title: "Biology check", mode: "practice",
  questions: [
    { id: "q1", kind: "mcq", prompt_md: "Powerhouse of the cell?", points: 1, topic: "Cells", choices: [{ id: "a", md: "Nucleus" }, { id: "b", md: "Mitochondria" }], answer: "b", explanation_md: "ATP." },
    { id: "q2", kind: "numeric", prompt_md: "g on Earth (m/s²)?", points: 2, topic: "Physics", answer: 9.81, tolerance: 0.05 },
    { id: "q3", kind: "math", prompt_md: "Simplify $(x+1)^2$", points: 2, topic: "Algebra", answer: "x^2+2x+1" },
    { id: "q4", kind: "short", prompt_md: "How do plants make food?", points: 2, topic: "Plants", expected_md: "Photosynthesis using chlorophyll", rubric_md: "mention chlorophyll" },
  ],
};

describe("sets, sources, notes", () => {
  let setId: string;
  it("creates, lists (with counts), reads, patches; other users get 404", async () => {
    const c = await call(t, "POST", "/v1/edu/sets", alice, { title: "Bio 101", subject: "Biology", level: "college", emoji: "🌱" });
    expect(c.status).toBe(201);
    setId = c.body.id;
    const list = await call(t, "GET", "/v1/edu/sets", alice);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].counts).toMatchObject({ sources: 0, notes: 0, decks: 0, quizzes: 0, dueCards: 0 });
    expect((await call(t, "GET", `/v1/edu/sets/${setId}`, bob)).status).toBe(404);
    expect((await call(t, "PATCH", `/v1/edu/sets/${setId}`, bob, { title: "x" })).status).toBe(404);
    expect((await call(t, "DELETE", `/v1/edu/sets/${setId}`, bob)).status).toBe(404);
    expect((await call(t, "GET", "/v1/edu/sets", bob)).body).toEqual([]);
    const p = await call(t, "PATCH", `/v1/edu/sets/${setId}`, alice, { title: "Bio 101 (fall)" });
    expect(p.body.title).toBe("Bio 101 (fall)");
    expect((await call(t, "GET", "/v1/edu/sets")).status).toBe(401);
    expect((await call(t, "POST", "/v1/edu/sets", alice, { title: "" })).status).toBe(400);
  });

  it("adds and removes sources; url sources must be http(s)", async () => {
    const s = await call(t, "POST", `/v1/edu/sets/${setId}/sources`, alice, { kind: "url", ref: "https://en.wikipedia.org/wiki/Cell", title: "Cell" });
    expect(s.status).toBe(201);
    expect(s.body.status).toBe("pending");
    expect((await call(t, "POST", `/v1/edu/sets/${setId}/sources`, alice, { kind: "url", ref: "javascript:alert(1)" })).status).toBe(400);
    const topic = await call(t, "POST", `/v1/edu/sets/${setId}/sources`, alice, { kind: "topic", ref: "photosynthesis" });
    expect(topic.body.status).toBe("ready");
    expect((await call(t, "DELETE", `/v1/edu/sets/${setId}/sources/${topic.body.id}`, bob)).status).toBe(404);
    expect((await call(t, "DELETE", `/v1/edu/sets/${setId}/sources/${topic.body.id}`, alice)).status).toBe(204);
    const g = await call(t, "GET", `/v1/edu/sets/${setId}`, alice);
    expect(g.body.sources).toHaveLength(1);
  });

  it("notes made by the agent are readable/editable by the owner only", async () => {
    const tok = instanceToken(t, alice.auth.user.id);
    const n = await call(t, "POST", "/internal/edu/notes", instHeaders(tok), { setId, title: "Cells", depth: "summary", bodyMd: "# Cells\n\n$E=mc^2$", citations: [{ sourceId: "s1", page: 2 }] });
    expect(n.status).toBe(200);
    expect(n.body.cardMarkdown).toBe(`[Cells](tavix-notes:${n.body.id})`);
    const get = await call(t, "GET", `/v1/edu/notes/${n.body.id}`, alice);
    expect(get.body).toMatchObject({ title: "Cells", depth: "summary", citations: [{ sourceId: "s1", page: 2 }] });
    expect((await call(t, "GET", `/v1/edu/notes/${n.body.id}`, bob)).status).toBe(404);
    expect((await call(t, "PATCH", `/v1/edu/notes/${n.body.id}`, alice, { bodyMd: "updated" })).body.bodyMd).toBe("updated");
    const set = await call(t, "GET", `/v1/edu/sets/${setId}`, alice);
    expect(set.body.notes).toHaveLength(1);
    expect((await call(t, "DELETE", `/v1/edu/notes/${n.body.id}`, alice)).status).toBe(204);
  });
});

describe("decks and FSRS review", () => {
  let deckId: string;
  it("creates a deck, imports cards and replaces/reorders them", async () => {
    const d = await call(t, "POST", "/v1/edu/decks", alice, { title: "Spanish", cards: [{ front_md: "cat", back_md: "gato", tags: ["animals"] }, { front_md: "dog", back_md: "perro", tags: ["animals"] }] });
    expect(d.status).toBe(201);
    deckId = d.body.id;
    expect(d.body.cardCount).toBe(2);
    const imp = await call(t, "POST", `/v1/edu/decks/${deckId}/import`, alice, { format: "quizlet", text: "bird\tpájaro\nfish\tpez" });
    expect(imp.body.added).toBe(2);
    expect((await call(t, "POST", `/v1/edu/decks/${deckId}/import`, alice, { format: "csv", text: "nothing" })).status).toBe(400);
    expect((await call(t, "POST", `/v1/edu/decks/${deckId}/import`, bob, { format: "quizlet", text: "a\tb" })).status).toBe(404);
    const g = await call(t, "GET", `/v1/edu/decks/${deckId}`, alice);
    expect(g.body.cards.map((c: { front_md: string }) => c.front_md)).toEqual(["cat", "dog", "bird", "fish"]);
    const reordered = [...g.body.cards].reverse().slice(0, 3).map((c: Record<string, unknown>) => ({ id: c.id, kind: c.kind, front_md: c.front_md, back_md: c.back_md, tags: c.tags }));
    const put = await call(t, "PUT", `/v1/edu/decks/${deckId}/cards`, alice, { cards: [...reordered, { front_md: "horse", back_md: "caballo" }] });
    expect(put.body.cards.map((c: { front_md: string }) => c.front_md)).toEqual(["fish", "bird", "dog", "horse"]);
    expect(put.body.cardCount).toBe(4);
    expect(put.body.cards[0].id).toBe(reordered[0]!.id);
  });

  it("due queue → review → FSRS state + next due per rating; logs, mastery, streak", async () => {
    const due = await call(t, "GET", `/v1/edu/review/due?deckId=${deckId}`, alice);
    expect(due.body.counts).toEqual({ new: 4, learning: 0, review: 0 });
    const cardId = due.body.cards.find((c: { card: { front_md: string } }) => c.card.front_md === "dog").card.id;
    const r = await call(t, "POST", "/v1/edu/review", { ...alice.headers, "x-timezone": "America/Toronto" }, { cardId, rating: 3, durationMs: 4200 });
    expect(r.status).toBe(200);
    expect(r.body.state).toMatchObject({ state: "learning", reps: 1, step: 1 }); // persisted (0046): the next Good graduates
    expect(Object.keys(r.body.next)).toEqual(["1", "2", "3", "4"]);
    const after = await call(t, "GET", `/v1/edu/review/due?deckId=${deckId}`, alice);
    expect(after.body.counts).toEqual({ new: 3, learning: 0, review: 0 });
    t.clock.advance(11 * 60_000);
    const later = await call(t, "GET", `/v1/edu/review/due?deckId=${deckId}`, alice);
    expect(later.body.counts.learning).toBe(1);
    expect(later.body.cards[0].card.id).toBe(cardId);
    const r2 = await call(t, "POST", "/v1/edu/review", await fresh(t, alice), { cardId, rating: 3 });
    expect(r2.body.state.state).toBe("review");
    const logs = await t.ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from review_log where card_id = ${cardId}`);
    expect(logs[0]!.n).toBe(2);
    const m = await call(t, "GET", "/v1/edu/mastery", alice);
    expect(m.body.topics.find((x: { topicKey: string }) => x.topicKey === "animals")).toMatchObject({ evidence: 2 });
    expect((await call(t, "POST", "/v1/edu/review", bob, { cardId, rating: 3 })).status).toBe(404);
    expect((await call(t, "POST", "/v1/edu/review", alice, { cardId, rating: 5 })).status).toBe(400);
    // Bob's state for the same card is separate (he can't see Alice's deck at all).
    expect((await call(t, "GET", `/v1/edu/review/due?deckId=${deckId}`, bob)).status).toBe(404);
  });
});

describe("quizzes and attempts (server-side checking)", () => {
  let quizId: string;
  it("owner sees the key; ?key=0 strips it", async () => {
    const c = await call(t, "POST", "/v1/edu/quizzes", alice, quizBody);
    expect(c.status).toBe(201);
    quizId = c.body.id;
    const g = await call(t, "GET", `/v1/edu/quizzes/${quizId}`, alice);
    expect(g.body.hasKey).toBe(true);
    expect(g.body.questions[0].answer).toBe("b");
    const s = await call(t, "GET", `/v1/edu/quizzes/${quizId}?key=0`, alice);
    expect(s.body.questions[0].answer).toBeUndefined();
    expect(s.body.questions[3].expected_md).toBeUndefined();
    expect((await call(t, "GET", `/v1/edu/quizzes/${quizId}`, bob)).status).toBe(404);
    expect((await call(t, "POST", "/v1/edu/quizzes", alice, { ...quizBody, questions: [quizBody.questions[0], quizBody.questions[0]] })).status).toBe(400);
  });

  it("answers are checked on the server (mcq, numeric, math, short via judge) and finish reports by topic", async () => {
    const a = await call(t, "POST", `/v1/edu/quizzes/${quizId}/attempts`, alice);
    expect(a.body.max).toBe(7);
    const ans = (questionId: string, response: unknown) => call(t, "POST", `/v1/edu/attempts/${a.body.id}/answer`, alice, { questionId, response });
    expect((await ans("q1", "b")).body).toMatchObject({ correct: true, score: 1, max: 1, explanation_md: "ATP.", expected: "Mitochondria" });
    expect((await ans("q2", "9.7")).body).toMatchObject({ correct: false, score: 0 });
    expect((await ans("q3", "(x+1)(x+1)")).body).toMatchObject({ correct: true, score: 2 });
    const short = await ans("q4", "They use sunlight but I forget the word");
    expect(short.body).toMatchObject({ correct: false, score: 0.5, feedback_md: "Mention chlorophyll." });
    expect(t.judge.calls).toBe(1);
    expect((await ans("nope", "x")).status).toBe(404);
    expect((await call(t, "POST", `/v1/edu/attempts/${a.body.id}/answer`, bob, { questionId: "q1", response: "b" })).status).toBe(404);
    const f = await call(t, "POST", `/v1/edu/attempts/${a.body.id}/finish`, alice);
    expect(f.body).toMatchObject({ score: 3.5, max: 7, byTopic: { Cells: { score: 1, max: 1 }, Physics: { score: 0, max: 2 } } });
    expect(f.body.missed.map((m: { questionId: string }) => m.questionId)).toEqual(["q2", "q4"]);
    expect((await call(t, "POST", `/v1/edu/attempts/${a.body.id}/finish`, alice)).status).toBe(409);
    expect((await ans("q1", "a")).status).toBe(409);
    const g = await call(t, "GET", `/v1/edu/attempts/${a.body.id}`, alice);
    expect(g.body.score).toBe(3.5);
    const m = await call(t, "GET", "/v1/edu/mastery", alice);
    expect(m.body.topics.find((x: { topicKey: string }) => x.topicKey === "physics").score).toBe(0);
  });

  it("TST-sw0-w-027: when the short-answer judge fails the answer is marked unjudged and does not count as a zero for mastery", async () => {
    const a = await call(t, "POST", `/v1/edu/quizzes/${quizId}/attempts`, alice);
    const before = (await call(t, "GET", "/v1/edu/mastery", alice)).body.topics;
    const real = t.judge.judge.bind(t.judge);
    t.judge.judge = async () => { throw new Error("model down"); };
    let r;
    try { r = await call(t, "POST", `/v1/edu/attempts/${a.body.id}/answer`, alice, { questionId: "q4", response: "Plants make food from light" }); } finally { t.judge.judge = real; }
    expect(r.status).toBe(200);
    const got = await call(t, "GET", `/v1/edu/attempts/${a.body.id}`, alice);
    expect(got.body.answers.find((x: { questionId: string }) => x.questionId === "q4")).toMatchObject({ unjudged: true });
    expect((await call(t, "GET", "/v1/edu/mastery", alice)).body.topics).toEqual(before);
  });

  it("test mode hides correctness until finish and enforces the time limit", async () => {
    const c = await call(t, "POST", "/v1/edu/quizzes", alice, { ...quizBody, title: "Timed", mode: "test", timeLimitSec: 60 });
    const a = await call(t, "POST", `/v1/edu/quizzes/${c.body.id}/attempts`, alice);
    // The owner may see the key, so stage the reveal check with a class student instead (see edu-classes); here: time.
    t.clock.advance(120_000);
    expect((await call(t, "POST", `/v1/edu/attempts/${a.body.id}/answer`, alice, { questionId: "q1", response: "b" })).status).toBe(409);
  });
});

describe("plans, streaks and home", () => {
  it("plan calendar export returns an ICS", async () => {
    const tok = instanceToken(t, alice.auth.user.id);
    const examAt = new Date(t.clock.now() + 5 * 86_400_000).toISOString();
    const p = await call(t, "POST", "/internal/edu/plans", instHeaders(tok), { title: "Midterm", examAt, items: [{ id: "i1", title: "Review cells", topicKeys: ["cells"], minutes: 30, activity: "cards", at: new Date(t.clock.now() + 86_400_000).toISOString() }] });
    expect(p.body.cardMarkdown).toContain("tavix-plan:");
    const g = await call(t, "GET", `/v1/edu/plans/${p.body.id}`, alice);
    expect(g.body.items).toHaveLength(1);
    expect((await call(t, "GET", `/v1/edu/plans/${p.body.id}`, bob)).status).toBe(404);
    const ics = await call(t, "POST", `/v1/edu/plans/${p.body.id}/calendar`, alice, { provider: "google" });
    expect(ics.body.requested).toBe(false);
    expect(ics.body.events).toBe(2);
    expect(ics.body.ics).toMatch(/^BEGIN:VCALENDAR\r\n/);
    expect(ics.body.ics).toContain("SUMMARY:Exam: Midterm");
    const patched = await call(t, "PATCH", `/v1/edu/plans/${p.body.id}`, alice, { items: [{ id: "i1", title: "Review cells", topicKeys: ["cells"], minutes: 30, activity: "cards", done: true }] });
    expect(patched.body.items[0].done).toBe(true);
  });

  it("streak counts local days in the user's time zone and breaks after a missed day", async () => {
    const u = await signup(t);
    const d = await call(t, "POST", "/v1/edu/decks", u, { title: "S", cards: [{ front_md: "a", back_md: "b" }, { front_md: "c", back_md: "d" }, { front_md: "e", back_md: "f" }] });
    const ids = (await call(t, "GET", `/v1/edu/decks/${d.body.id}`, u)).body.cards.map((c: { id: string }) => c.id);
    t.clock.set("2026-10-20T14:00:00Z"); // 23:00 in Tokyo
    await call(t, "POST", "/v1/edu/review", await fresh(t, u, { "x-timezone": "Asia/Tokyo" }), { cardId: ids[0], rating: 3 });
    t.clock.set("2026-10-20T16:00:00Z"); // 01:00 next day in Tokyo (same UTC day)
    await call(t, "POST", "/v1/edu/review", await fresh(t, u), { cardId: ids[1], rating: 3 });
    let h = await call(t, "GET", "/v1/edu/home", await fresh(t, u));
    expect(h.body.streak).toMatchObject({ current: 2, best: 2, tz: "Asia/Tokyo" });
    t.clock.set("2026-10-23T03:00:00Z");
    h = await call(t, "GET", "/v1/edu/home", await fresh(t, u));
    expect(h.body.streak.current).toBe(0);
    await call(t, "POST", "/v1/edu/review", await fresh(t, u), { cardId: ids[2], rating: 3 });
    h = await call(t, "GET", "/v1/edu/home", await fresh(t, u));
    expect(h.body.streak).toMatchObject({ current: 1, best: 2 });
  });

  it("home aggregates due cards, sets, upcoming and weak topics", async () => {
    alice = { ...alice, ...(await fresh(t, alice)) };
    bob = { ...bob, ...(await fresh(t, bob)) };
    const h = await call(t, "GET", "/v1/edu/home", alice);
    expect(h.status).toBe(200);
    expect(h.body.dueCards).toBeGreaterThan(0);
    expect(h.body.sets.length).toBeGreaterThanOrEqual(1);
    expect(h.body.weakTopics.map((w: { topicKey: string }) => w.topicKey)).toContain("physics");
    expect(Array.isArray(h.body.classes) && Array.isArray(h.body.assignmentsDue) && Array.isArray(h.body.upcoming)).toBe(true);
    const empty = await call(t, "GET", "/v1/edu/home", bob);
    expect(empty.body).toMatchObject({ dueCards: 0, sets: [], classes: [], weakTopics: [], streak: { current: 0 } });
  });

  it("deleting a set cascades to sources and notes", async () => {
    const s = await call(t, "POST", "/v1/edu/sets", alice, { title: "Temp" });
    await call(t, "POST", `/v1/edu/sets/${s.body.id}/sources`, alice, { kind: "topic", ref: "x" });
    expect((await call(t, "DELETE", `/v1/edu/sets/${s.body.id}`, alice)).status).toBe(204);
    const n = await t.ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from study_sources where set_id = ${s.body.id}`);
    expect(n[0]!.n).toBe(0);
  });
});
