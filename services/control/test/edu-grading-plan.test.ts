// AI grading plan gate (docs/runbooks/education-release.md "Grading and plans"): grading is billed to the teacher's own
// model key, whose models are the plan's. Free → 403 upgrade_required before anything is queued (and no name reads),
// Plus → EDU_GRADER_FALLBACK_MODEL (Sonnet), Pro → EDU_GRADER_MODEL (Opus). Hand grading and exports stay free.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChatRequest } from "../src/services/edu/llm";
import { GRADING_UPGRADE_MESSAGE } from "../src/services/edu/llm";
import { call, type EduTestApp, FakeChat, jpegWithExif, makeEduApp, until, upload, type User } from "./edu-helpers";
import { grantPlan, instanceToken, instHeaders, signup } from "./helpers";

const text = (r: ChatRequest) => r.messages.map((m) => (typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "[image]")).join(" "))).join("\n");
const chat = new FakeChat((req) => (text(req).includes("handwritten name")
  ? JSON.stringify({ name: "Ava Chen" })
  : JSON.stringify({ applied_item_ids: [], adjustments: [{ points: 2, reason: "ok" }], feedback_md: "Good.", confidence: 0.9 })));

let t: EduTestApp;
let free: User, plus: User, pro: User;
const Q = [{ id: "q1", label: "1", prompt_md: "2 + 2?", points: 2, expected_md: "4" }];

async function batchWithWork(u: User) {
  const a = await call(t, "POST", "/v1/edu/assignments", u, { title: "Sums", kind: "written", questions: Q });
  expect(a.status).toBe(201);
  const img = await upload(t, "/v1/blobs", u.headers, await jpegWithExif(300, 400, 1));
  const c = await call(t, "POST", `/v1/edu/assignments/${a.body.id}/bulk/confirm`, u, { draft: [{ studentId: null, studentName: "Ava Chen", pages: [{ blob: img.body.key, w: 300, h: 400, questionIds: [] }] }] });
  expect(c.status).toBe(200);
  return { id: a.body.id as string, blob: img.body.key as string };
}

beforeAll(async () => {
  t = await makeEduApp({ chat, grader: true, env: { EDU_GRADING_MIN_PLAN: "plus", EDU_NAME_READ_CONCURRENCY: "1" } });
  free = await signup(t); plus = await signup(t); pro = await signup(t);
  await grantPlan(t, plus.auth.user.id, "plus");
  await grantPlan(t, pro.auth.user.id, "pro");
});
afterAll(async () => { await t?.app.close(); });

describe("AI grading needs Plus or Pro", () => {
  it("Free: 403 upgrade_required with the card message, nothing queued, no model call; the agent context says so", async () => {
    const b = await batchWithWork(free);
    const before = chat.calls.length;
    const g = await call(t, "POST", `/v1/edu/assignments/${b.id}/grade`, free, {});
    expect(g.status).toBe(403);
    expect(g.body.error).toEqual({ code: "upgrade_required", message: GRADING_UPGRADE_MESSAGE });
    const subs = await call(t, "GET", `/v1/edu/assignments/${b.id}/submissions`, free);
    expect((subs.body.submissions ?? subs.body).map((s: { status: string }) => s.status)).toEqual(["submitted"]);
    // Bulk name reading is a vision call too: rows come back unread for the teacher to name.
    const d = await call(t, "POST", `/v1/edu/assignments/${b.id}/bulk`, free, { blobs: [b.blob], split: "per_file", matchBy: "name_box" });
    expect(d.status).toBe(200);
    expect(d.body.draft[0].readName ?? null).toBeNull();
    expect(chat.calls.length).toBe(before);
    const ctx = await call(t, "GET", "/internal/edu/context", instHeaders(instanceToken(t, free.auth.user.id)));
    expect(ctx.body.features).toEqual({ classes: false, aiGrading: false });
    // The batch card knows: it offers the upgrade and keeps grading by hand (fix spec edu-agent-cards E3).
    const sum = await call(t, "GET", `/v1/edu/assignments/${b.id}/summary`, free);
    expect(sum.body).toMatchObject({ aiGrading: false, upgradePlan: "plus" });
    const isum = await call(t, "GET", `/internal/edu/assignments/${b.id}/summary`, instHeaders(instanceToken(t, free.auth.user.id)));
    expect(isum.body).toMatchObject({ aiGrading: false, upgradePlan: "plus" });
    // Hand review and exports stay available.
    expect((await call(t, "GET", `/v1/edu/assignments/${b.id}/grades.csv`, free)).status).toBe(200);
  });

  // Review on the batch card of a Free teacher (recheck 2026-11-02, rc-platform UX-EDU-6): the work has no AI grades, so the
  // teacher grades it by hand: the first edit of a question creates its grade.
  it("Free: grades a batch nobody AI-graded by hand; the grade is created by the first edit and finishes the submission", async () => {
    const b = await batchWithWork(free);
    const rub = await call(t, "PUT", `/v1/edu/assignments/${b.id}/rubric`, free, { items: [{ questionId: "q1", label: "Slip", points: -1, description: "", kind: "deduction" }] });
    expect(rub.status).toBe(200);
    const item = (rub.body.items ?? rub.body)[0].id as string;
    const sub = ((await call(t, "GET", `/v1/edu/assignments/${b.id}/submissions`, free)).body.submissions)[0];
    expect(sub.grades).toEqual([]);
    expect((await call(t, "PUT", `/v1/edu/submissions/${sub.id}/question-grades/nope`, free, { status: "edited" })).status).toBe(404);
    expect((await call(t, "PUT", `/v1/edu/submissions/${sub.id}/question-grades/q1`, plus, { status: "edited" })).status).toBe(404);
    expect((await call(t, "PUT", `/v1/edu/submissions/${sub.id}/question-grades/q1`, free, { appliedItems: ["2f1c2c0e-aaaa-4bbb-8ccc-1234567890ab"], status: "edited" })).status).toBe(400);
    const ok = await call(t, "PUT", `/v1/edu/submissions/${sub.id}/question-grades/q1`, free, { appliedItems: [item], status: "edited" });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ questionId: "q1", score: 1, max: 2, status: "edited", appliedItems: [item] });
    // Editing it again goes to the same grade (one row per submission and question).
    const again = await call(t, "PUT", `/v1/edu/submissions/${sub.id}/question-grades/q1`, free, { appliedItems: [], status: "approved" });
    expect(again.body).toMatchObject({ id: ok.body.id, score: 2, status: "approved" });
    const after = ((await call(t, "GET", `/v1/edu/assignments/${b.id}/submissions`, free)).body.submissions)[0];
    expect(after).toMatchObject({ total: 2, status: "reviewed" });
    expect(after.grades).toHaveLength(1);
    const sum = await call(t, "GET", `/v1/edu/assignments/${b.id}/summary`, free);
    expect(sum.body.rows[0]).toMatchObject({ total: 2, max: 2, status: "reviewed" });
    expect(sum.body.stats).toMatchObject({ graded: 1, total: 1 });
  });

  // TST-billing-009: EDU_GRADER_MODEL (Opus) is used only when the teacher's plan allows it. Opus isn't deployed and Pro's
  // allow-list is the same as Plus's, so both grade with Sonnet today; the day Pro gets a stronger model this flips.
  it("grading uses the best model the teacher's plan allows (Plus and Pro: Sonnet)", async () => {
    for (const [u, model] of [[plus, "gemini-3.8-flash"], [pro, "gemini-4-neon"]] as const) {
      const b = await batchWithWork(u);
      const g = await call(t, "POST", `/v1/edu/assignments/${b.id}/grade`, u, {});
      expect(g.status).toBe(202);
      await until(async () => (await call(t, "GET", `/v1/edu/grading-jobs/${g.body.id}`, u)).body.status === "done", 20_000);
      const mine = chat.calls.filter((c) => c.userId === u.auth.user.id && text(c.req).includes("Rubric items"));
      expect(mine.length).toBe(1);
      expect(mine[0]!.req.model).toBe(model);
      const ctx = await call(t, "GET", "/internal/edu/context", instHeaders(instanceToken(t, u.auth.user.id)));
      expect(ctx.body.features.aiGrading).toBe(true);
      expect((await call(t, "GET", `/v1/edu/assignments/${b.id}/summary`, u)).body).toMatchObject({ aiGrading: true, upgradePlan: null });
    }
  });
});
