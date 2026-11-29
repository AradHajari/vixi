// L1.7 agent API (/internal/edu/*, /internal/blobs) with a fake embedder (pgvector) and without (full-text).
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { instanceToken, instHeaders, signup } from "./helpers";
import { call, type EduTestApp, FakeChat, FakeEmbedder, makeEduApp, png, upload, type User } from "./edu-helpers";

let t: EduTestApp;
let alice: User, bob: User;
let ai: Record<string, string>, bi: Record<string, string>;
beforeAll(async () => {
  t = await makeEduApp({ env: { EDU_CLASSES_ENABLED: "1" }, embedder: new FakeEmbedder(), chat: new FakeChat(() => JSON.stringify({ name: "Bob Builder" })) });
  alice = await signup(t);
  bob = await signup(t);
  ai = instHeaders(instanceToken(t, alice.auth.user.id));
  bi = instHeaders(instanceToken(t, bob.auth.user.id));
});
afterAll(async () => { await t?.close(); });

const PAGES = [
  { page: 1, text: "Photosynthesis converts light energy into chemical energy. Chlorophyll in the chloroplasts absorbs light." },
  { page: 2, text: "The Calvin cycle fixes carbon dioxide into sugars using ATP and NADPH from the light reactions." },
  { page: 3, text: "Cellular respiration releases energy from glucose in the mitochondria." },
];

describe("agent creates study objects and gets chat cards", () => {
  let setId: string;
  it("requires an instance token", async () => {
    expect((await call(t, "POST", "/internal/edu/sets", {}, { title: "x" })).status).toBe(401);
    expect((await call(t, "POST", "/internal/edu/sets", alice, { title: "x" })).status).toBe(401);
    expect((await call(t, "POST", "/internal/edu/sets", { authorization: "Instance nope-nope-nope" }, { title: "x" })).status).toBe(401);
  });

  it("sets, decks, quizzes (quiz vs test link) with cardMarkdown; updates by id; other users' objects 404", async () => {
    const s = await call(t, "POST", "/internal/edu/sets", ai, { title: "Biology [unit 2]", subject: "Biology" });
    setId = s.body.id;
    expect(s.body).toMatchObject({ url: `https://www.test/app/learn/sets/${setId}`, cardMarkdown: `[Biology unit 2](tavix-set:${setId})` });
    const upd = await call(t, "POST", "/internal/edu/sets", ai, { id: setId, description: "Cells and energy" });
    expect(upd.body.id).toBe(setId);
    expect((await call(t, "POST", "/internal/edu/sets", bi, { id: setId, title: "hijack" })).status).toBe(404);
    const d = await call(t, "POST", "/internal/edu/decks", ai, { title: "Energy cards", setId, cards: [{ front_md: "ATP?", back_md: "energy currency", tags: ["energy"] }] });
    expect(d.body.cardMarkdown).toBe(`[Energy cards](tavix-deck:${d.body.id})`);
    expect(d.body.cardCount).toBe(1);
    const d2 = await call(t, "POST", "/internal/edu/decks", ai, { id: d.body.id, cards: [{ front_md: "a", back_md: "b" }, { front_md: "c", back_md: "d" }] });
    expect(d2.status).toBe(200);
    expect((await call(t, "GET", `/v1/edu/decks/${d.body.id}`, alice)).body.cardCount).toBe(2);
    const q = await call(t, "POST", "/internal/edu/quizzes", ai, { title: "Energy test", mode: "test", setId, timeLimitSec: 600, questions: [{ id: "1", kind: "truefalse", prompt_md: "ATP stores energy", answer: true }] });
    expect(q.body.cardMarkdown).toBe(`[Energy test](tavix-test:${q.body.id})`);
    const q2 = await call(t, "POST", "/internal/edu/quizzes", ai, { title: "Practice", questions: [{ id: "1", kind: "fill", prompt_md: "x", answer: "y" }] });
    expect(q2.body.cardMarkdown).toContain("tavix-quiz:");
    expect((await call(t, "POST", "/internal/edu/quizzes", bi, { title: "x", setId, questions: [{ id: "1", kind: "fill", prompt_md: "x", answer: "y" }] })).status).toBe(404);
    expect((await call(t, "POST", "/internal/edu/notes", bi, { setId, title: "x", bodyMd: "y" })).status).toBe(404);
  });

  it("source ingestion chunks pages and embeds them; search is vector-first with citations", async () => {
    const r = await call(t, "POST", `/internal/edu/sets/${setId}/sources`, ai, { kind: "file", title: "Ch. 5 PDF", ref: "file_123", pages: PAGES });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ chunks: 3, embedded: 3 });
    const set = await call(t, "GET", `/v1/edu/sets/${setId}`, alice);
    expect(set.body.sources[0]).toMatchObject({ status: "ready", pages: 3, title: "Ch. 5 PDF" });
    const hits = await call(t, "POST", "/internal/edu/search", ai, { setId, query: "Calvin cycle carbon dioxide sugars", k: 2 });
    expect(hits.body).toHaveLength(2);
    expect(hits.body[0]).toMatchObject({ page: 2, sourceId: r.body.sourceId, sourceTitle: "Ch. 5 PDF" });
    expect(hits.body[0].score).toBeGreaterThan(hits.body[1].score);
    // re-ingesting the same source replaces its chunks
    const again = await call(t, "POST", `/internal/edu/sets/${setId}/sources`, ai, { sourceId: r.body.sourceId, pages: PAGES.slice(0, 1) });
    expect(again.body.chunks).toBe(1);
    const n = await t.ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from study_chunks where source_id = ${r.body.sourceId}`);
    expect(n[0]!.n).toBe(1);
    expect((await call(t, "POST", "/internal/edu/search", bi, { setId, query: "light" })).status).toBe(404);
    await call(t, "POST", `/internal/edu/sets/${setId}/sources`, ai, { sourceId: r.body.sourceId, pages: PAGES });
  });

  it("search falls back to full-text (and substring) without an embedder", async () => {
    const t2 = await makeEduApp({ embedder: null });
    try {
      const u = await signup(t2);
      const h = instHeaders(instanceToken(t2, u.auth.user.id));
      const s = await call(t2, "POST", "/internal/edu/sets", h, { title: "Bio" });
      const r = await call(t2, "POST", `/internal/edu/sets/${s.body.id}/sources`, h, { title: "notes", pages: PAGES });
      expect(r.body).toMatchObject({ chunks: 3, embedded: 0 });
      const hits = await call(t2, "POST", "/internal/edu/search", h, { query: "mitochondria glucose", k: 3 });
      expect(hits.body[0]).toMatchObject({ page: 3 });
      const sub = await call(t2, "POST", "/internal/edu/search", h, { query: "chloroplast", k: 3 }); // substring of "chloroplasts"
      expect(sub.body[0]).toMatchObject({ page: 1 });
      expect((await call(t2, "POST", "/internal/edu/search", h, { query: "zebra", k: 3 })).body).toEqual([]);
    } finally { await t2.close(); }
  });
});

describe("agent context, classes and grading", () => {
  let classId: string, asgId: string, jobId: string;
  it("context reports classes and the strictest active policy (Socratic enforcement)", async () => {
    const cls = await call(t, "POST", "/v1/edu/classes", alice, { name: "Bio 9", policy: { tutorMode: "socratic", allowFinalAnswers: true } });
    classId = cls.body.id;
    await call(t, "POST", "/v1/edu/join", bob, { code: cls.body.joinCode });
    const a = await call(t, "POST", "/internal/edu/assignments", ai, { classId, title: "Energy worksheet", kind: "written", questions: [{ id: "q1", label: "1", prompt_md: "Explain ATP", points: 4, expected_md: "energy carrier" }], policy: { allowFinalAnswers: false } });
    asgId = a.body.id;
    expect(a.body).toMatchObject({ status: "draft", cardMarkdown: `[Energy worksheet](tavix-assignment:${asgId})` });
    expect((await call(t, "POST", "/internal/edu/assignments", bi, { classId, title: "x", kind: "written" })).status).toBe(403);
    let ctxB = await call(t, "GET", "/internal/edu/context", bi);
    expect(ctxB.body.activeAssignments).toEqual([]);
    expect(ctxB.body.policy).toMatchObject({ allowFinalAnswers: true, source: null });
    await call(t, "POST", `/v1/edu/assignments/${asgId}/publish`, alice, {});
    ctxB = await call(t, "GET", "/internal/edu/context", bi);
    expect(ctxB.body.classes).toEqual([expect.objectContaining({ id: classId, role: "student" })]);
    expect(ctxB.body.activeAssignments[0]).toMatchObject({ id: asgId, policy: { tutorMode: "socratic", allowFinalAnswers: false } });
    expect(ctxB.body.policy).toMatchObject({ tutorMode: "socratic", allowFinalAnswers: false, source: { assignmentId: asgId } });
    const ctxA = await call(t, "GET", "/internal/edu/context", ai);
    expect(ctxA.body.sets.length).toBeGreaterThan(0);
    expect(ctxA.body.profile).toEqual({ role: null, level: null }); // no learner profile yet
    await call(t, "PATCH", "/v1/edu/profile", alice, { role: "teacher", level: "high" });
    expect((await call(t, "GET", "/internal/edu/context", ai)).body.profile).toEqual({ role: "teacher", level: "high" });
    expect(ctxA.body.classes[0].role).toBe("teacher");
  });

  it("rubric via agent, file import via /internal/blobs, grade job, submissions and insights (teacher only)", async () => {
    const r = await call(t, "POST", "/internal/edu/rubric", ai, { assignmentId: asgId, items: [{ questionId: "q1", label: "Mentions energy", points: 4, kind: "credit" }] });
    expect(r.body.items).toHaveLength(1);
    expect((await call(t, "POST", "/internal/edu/rubric", bi, { assignmentId: asgId, items: [] })).status).toBe(403);
    const up = await upload(t, "/internal/blobs", ai, await png(), "image/png");
    expect(up.status).toBe(201);
    expect((await upload(t, "/internal/blobs", {}, await png(), "image/png")).status).toBe(401);
    const imp = await call(t, "POST", "/internal/edu/submissions/import", ai, { assignmentId: asgId, files: [{ blob: up.body.key, studentName: "Test User" }] });
    expect(imp.status).toBe(200);
    expect(imp.body.submissions).toHaveLength(1);
    expect(imp.body.submissions[0].studentId).toBe(bob.auth.user.id); // signup name "Test User"; the only student
    expect((await call(t, "POST", "/internal/edu/submissions/import", bi, { assignmentId: asgId, files: [{ blob: up.body.key }] })).status).toBe(404);
    const subs = await call(t, "GET", `/internal/edu/classes/${classId}/submissions?status=submitted`, ai);
    expect(subs.body).toHaveLength(1);
    expect(subs.body[0].pages[0].url).toContain("sig=");
    expect((await call(t, "GET", `/internal/edu/classes/${classId}/submissions`, bi)).status).toBe(403);
    const job = await call(t, "POST", "/internal/edu/grade", ai, { assignmentId: asgId });
    expect(job.status).toBe(202);
    expect(job.body).toMatchObject({
      jobId: expect.any(String), job: { status: "queued", total: 1, assignmentId: asgId },
      assignment: { id: asgId, title: "Energy worksheet", url: `https://www.test/app/learn/assignments/${asgId}` },
      cardMarkdown: `[Energy worksheet](tavix-assignment:${asgId})`,
    });
    expect(job.body.job.id).toBe(job.body.jobId);
    jobId = job.body.jobId;
    expect((await call(t, "GET", `/internal/edu/insights/${classId}`, ai)).status).toBe(200);
    expect((await call(t, "GET", `/internal/edu/insights/${classId}`, bi)).status).toBe(403);
  });

  it("grading job progress: GET /internal/edu/grading-jobs/:id with a summary (teacher only)", async () => {
    const before = await call(t, "GET", `/internal/edu/grading-jobs/${jobId}`, ai);
    expect(before.body).toMatchObject({ jobId, job: { status: "queued" }, summary: { submissions: 1, graded: 0, avgScore: null, maxPoints: 4 } });
    const items = (await call(t, "GET", `/v1/edu/assignments/${asgId}/rubric`, alice)).body;
    const itemId = (Array.isArray(items) ? items : items.items)[0].id;
    const prev = t.chat.handler;
    t.chat.handler = () => JSON.stringify({ applied_item_ids: [itemId], item_anchors: [{ item_id: itemId, page: 1, box: [0.1, 0.2, 0.5, 0.1] }], adjustments: [], feedback_md: "Good.", confidence: 0.4 });
    try { await t.ctx.edu.grader.runJob(jobId); } finally { t.chat.handler = prev; }
    const after = await call(t, "GET", `/internal/edu/grading-jobs/${jobId}`, ai);
    expect(after.body).toMatchObject({
      job: { status: "done", done: 1, total: 1 },
      summary: { submissions: 1, graded: 1, avgScore: 4, maxPoints: 4, lowConfidence: 1, pending: 0, topItems: [{ itemId, label: "Mentions energy", count: 1, kind: "credit" }] },
    });
    const subs = await call(t, "GET", `/internal/edu/classes/${classId}/submissions`, ai);
    expect(subs.body[0].grades[0].anchors).toEqual([{ itemId, page: 1, box: [0.1, 0.2, 0.5, 0.1] }]);
    expect((await call(t, "GET", `/internal/edu/grading-jobs/${jobId}`, bi)).status).toBe(404);
    expect((await call(t, "GET", `/internal/edu/grading-jobs/${crypto.randomUUID()}`, ai)).status).toBe(404);
  });

  it("whole-class scans: bulk proposal (split + roster match), then confirm", async () => {
    const a = (await call(t, "POST", "/internal/edu/assignments", ai, { classId, title: "Scan day", kind: "written", questions: [{ id: "q1", label: "1", prompt_md: "?", points: 2 }] })).body.id;
    const k1 = (await upload(t, "/internal/blobs", ai, await png(), "image/png")).body.key;
    const k2 = (await upload(t, "/internal/blobs", ai, await png(60, 60), "image/png")).body.key;
    const p = await call(t, "POST", "/internal/edu/submissions/bulk", ai, { assignmentId: a, files: [{ blob: k1, filename: "test_user.png" }, { blob: k2, filename: "zed_nobody.png" }] });
    expect(p.status).toBe(200);
    expect(p.body).toMatchObject({ matched: 1, unmatched: 1, allMatched: false, roster: [{ id: bob.auth.user.id, name: "Test User" }], assignment: { id: a } });
    expect(p.body.draft[0]).toMatchObject({ studentId: bob.auth.user.id, matchedBy: "filename" });
    expect(p.body.draft[1]).toMatchObject({ studentId: null, studentName: "zed nobody" });
    expect(p.body.draft[0].pages[0].url).toContain("sig=");
    expect((await call(t, "POST", "/internal/edu/submissions/bulk", bi, { assignmentId: a, files: [{ blob: k1 }] })).status).toBe(404);
    expect((await call(t, "POST", "/internal/edu/submissions/bulk", ai, { assignmentId: a, files: [{ blob: k1 }], split: "pages_per_student" })).status).toBe(400);
    const c = await call(t, "POST", "/internal/edu/submissions/bulk/confirm", ai, { assignmentId: a, draft: p.body.draft });
    expect(c.status).toBe(200);
    expect(c.body).toMatchObject({ unmatched: 1, assignment: { id: a } });
    expect(c.body.submissions.map((x: { studentId: string | null }) => x.studentId)).toEqual([bob.auth.user.id, null]);
    expect((await call(t, "POST", "/internal/edu/submissions/bulk/confirm", bi, { assignmentId: a, draft: p.body.draft })).status).toBe(404);
  });

  it("events: tutor turns are logged; class must be the user's", async () => {
    expect((await call(t, "POST", "/internal/edu/events", bi, { kind: "tutor_turn", classId, payload: { guard: "final_answer_blocked" } })).status).toBe(204);
    const rows = await t.ctx.db.execute<{ kind: string }>(sql`select kind from edu_events where user_id = ${bob.auth.user.id} and kind = 'tutor_turn'`);
    expect(rows).toHaveLength(1);
    const stranger = await signup(t);
    const si = instHeaders(instanceToken(t, stranger.auth.user.id));
    expect((await call(t, "POST", "/internal/edu/events", si, { kind: "tutor_turn", classId })).status).toBe(404);
    expect((await call(t, "POST", "/internal/edu/events", si, { kind: "release" })).status).toBe(400);
  });
});

describe("agent reads: saved objects by id and the user's mistakes", () => {
  let setId: string, quizId: string, deckId: string, notesId: string, planId: string;
  beforeAll(async () => {
    setId = (await call(t, "POST", "/internal/edu/sets", ai, { title: "Chem" })).body.id;
    quizId = (await call(t, "POST", "/internal/edu/quizzes", ai, { title: "Moles", setId, questions: [
      { id: "m1", kind: "numeric", prompt_md: "Moles in 18 g of water?", answer: 1, topic: "moles", explanation_md: "18 g/mol" },
      { id: "m2", kind: "truefalse", prompt_md: "NaCl is ionic", answer: true },
    ] })).body.id;
    deckId = (await call(t, "POST", "/internal/edu/decks", ai, { title: "Ions", setId, cards: [{ front_md: "Na+?", back_md: "sodium ion" }, { front_md: "Cl-?", back_md: "chloride" }] })).body.id;
    notesId = (await call(t, "POST", "/internal/edu/notes", ai, { setId, title: "Mole notes", bodyMd: "$n = m/M$", depth: "summary" })).body.id;
    planId = (await call(t, "POST", "/internal/edu/plans", ai, { title: "Week", setId, items: [{ id: "p1", title: "Cards", topicKeys: [], minutes: 20, activity: "cards" }] })).body.id;
  });

  it("quizzes include the key for the owner (key=0 strips it); others get 404", async () => {
    const q = await call(t, "GET", `/internal/edu/quizzes/${quizId}?key=1`, ai);
    expect(q.status).toBe(200);
    expect(q.body).toMatchObject({ id: quizId, title: "Moles", hasKey: true });
    expect(q.body.questions[0].answer).toBe(1);
    const stripped = await call(t, "GET", `/internal/edu/quizzes/${quizId}?key=0`, ai);
    expect(stripped.body.questions[0].answer).toBeUndefined();
    expect((await call(t, "GET", `/internal/edu/quizzes/${quizId}`, bi)).status).toBe(404);
  });

  it("decks with cards, notes, plans and sets", async () => {
    const d = await call(t, "GET", `/internal/edu/decks/${deckId}`, ai);
    expect(d.body.cards.map((c: { front_md: string }) => c.front_md)).toEqual(["Na+?", "Cl-?"]);
    expect((await call(t, "GET", `/internal/edu/notes/${notesId}`, ai)).body).toMatchObject({ title: "Mole notes", bodyMd: "$n = m/M$" });
    expect((await call(t, "GET", `/internal/edu/plans/${planId}`, ai)).body.items).toHaveLength(1);
    const s = await call(t, "GET", `/internal/edu/sets/${setId}`, ai);
    expect(s.body).toMatchObject({ id: setId, title: "Chem" });
    expect(s.body.quizzes[0]).toMatchObject({ id: quizId, questionCount: 2 });
    expect(s.body.decks[0].id).toBe(deckId);
    expect(s.body.notes[0].id).toBe(notesId);
    for (const path of [`decks/${deckId}`, `notes/${notesId}`, `plans/${planId}`, `sets/${setId}`]) expect((await call(t, "GET", `/internal/edu/${path}`, bi)).status).toBe(404);
  });

  it("mistakes: wrong practice answers with the expected answer, plus lapsed / again cards", async () => {
    const att = (await call(t, "POST", `/v1/edu/quizzes/${quizId}/attempts`, alice, {})).body;
    await call(t, "POST", `/v1/edu/attempts/${att.id}/answer`, alice, { questionId: "m1", response: 2 });
    await call(t, "POST", `/v1/edu/attempts/${att.id}/answer`, alice, { questionId: "m2", response: true });
    const due = await call(t, "GET", `/v1/edu/review/due?deckId=${deckId}`, alice);
    await call(t, "POST", "/v1/edu/review", alice, { cardId: due.body.cards[0].card.id, rating: 1, durationMs: 1000 });
    const m = await call(t, "GET", `/internal/edu/mistakes?setId=${setId}&limit=10`, ai);
    expect(m.status).toBe(200);
    expect(m.body.mistakes).toEqual([expect.objectContaining({ questionId: "m1", quizId, quizTitle: "Moles", prompt_md: "Moles in 18 g of water?", expected: "1", response: 2, topic: "moles", explanation_md: "18 g/mol" })]);
    expect(m.body.cards).toEqual([expect.objectContaining({ deckId, deckTitle: "Ions", front_md: due.body.cards[0].card.front_md, lastRating: 1 })]);
    expect((await call(t, "GET", "/internal/edu/mistakes", ai)).body.mistakes).toHaveLength(1);
    expect((await call(t, "GET", "/internal/edu/mistakes", bi)).body).toEqual({ mistakes: [], cards: [] });
    expect((await call(t, "GET", `/internal/edu/mistakes?setId=${setId}`, bi)).status).toBe(404);
    expect((await call(t, "GET", "/internal/edu/mistakes?limit=0", ai)).status).toBe(400);
  });
});
