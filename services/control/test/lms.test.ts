// LMS adapters (L1.9) against the mock-api HTTP fakes of Google Classroom/Drive and Canvas, over real HTTP.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createLmsFake, LMS_MOCK_TOKENS } from "../../../packages/mock-api/src/lms";
import { CanvasAdapter, canvasOrigin, nextLink } from "../src/services/lms/canvas";
import { ClassroomAdapter } from "../src/services/lms/classroom";
import { LmsError, LmsPassbackNotAllowed, type TokenProvider } from "../src/services/lms/types";

const fake = createLmsFake();
let base = "";
const sleeps: number[] = [];
const sleep = async (ms: number) => { sleeps.push(ms); };

beforeAll(async () => { base = await fake.listen(); });
afterAll(() => fake.close());
beforeEach(() => { fake.reset(); sleeps.length = 0; });

const classroom = (o: { token?: TokenProvider; pageSize?: number } = {}) => new ClassroomAdapter({
  token: o.token ?? (async () => LMS_MOCK_TOKENS.classroom), classroomBase: `${base}/classroom/v1`, driveBase: `${base}/drive/v3`,
  pageSize: o.pageSize, sleep,
});
const canvas = (o: { token?: TokenProvider; pageSize?: number } = {}) => new CanvasAdapter({
  token: o.token ?? (async () => LMS_MOCK_TOKENS.canvas), baseUrl: `${base}/canvas`, pageSize: o.pageSize, sleep, progressIntervalMs: 1,
});

describe("Google Classroom adapter", () => {
  it("lists active courses across pages and the roster with emails", async () => {
    const a = classroom({ pageSize: 2 });
    const courses = await a.courses();
    expect(courses.map((c) => c.name)).toEqual(["Period 3 Algebra", "Period 5 Geometry", "AP Calculus"]);
    expect(courses[0]).toMatchObject({ id: "c-alg3", section: "Period 3", url: "https://classroom.google.com/c/c-alg3" });
    const pages = fake.requests.filter((r) => r.path.startsWith("/classroom/v1/courses?"));
    expect(pages).toHaveLength(2);
    expect(pages[0]!.path).toContain("teacherId=me");
    expect(pages[1]!.path).toContain("pageToken=2");
    const roster = await a.roster("c-alg3");
    expect(roster).toHaveLength(6);
    expect(roster[0]).toEqual({ id: "s-1", email: "ava.chen@school.test", name: "Ava Chen" });
  });

  it("lists coursework and six submissions with Drive attachments", async () => {
    const a = classroom({ pageSize: 4 });
    const [cw] = await a.listCoursework("c-alg3");
    expect(cw).toMatchObject({ id: "cw-quad", title: "Quadratics quiz", maxPoints: 20, dueAt: "2026-10-20T23:59:00.000Z", passback: false });
    const subs = await a.listSubmissions("c-alg3", "cw-quad");
    expect(subs).toHaveLength(6);
    expect(subs.every((s) => s.state === "turned_in" && s.attachments.length === 1)).toBe(true);
    expect(subs.filter((s) => s.late).map((s) => s.userId)).toEqual(["s-5"]);
    expect(subs[0]!.attachments[0]).toEqual({ ref: "drive:drv-1", name: "Ava-quadratics.pdf", mime: "application/pdf" });
    expect(subs[1]!.attachments[0]!.mime).toBe("image/png");
  });

  it("downloads Drive files, exporting Google Docs as PDF", async () => {
    const a = classroom();
    const pdf = await a.downloadAttachment("drive:drv-1");
    expect(pdf.mime).toBe("application/pdf");
    expect(pdf.name).toBe("Ava-quadratics.pdf");
    expect(pdf.bytes.subarray(0, 5).toString()).toBe("%PDF-");
    const png = await a.downloadAttachment("drive:drv-2");
    expect(png.mime).toBe("image/png");
    expect([...png.bytes.subarray(1, 4)].map((c) => String.fromCharCode(c)).join("")).toBe("PNG");
    const doc = await a.downloadAttachment("drive:drv-3");
    expect(doc).toMatchObject({ mime: "application/pdf", name: "Sofia Garcia - Quadratics.pdf" });
    expect(doc.bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(fake.requests.some((r) => r.path.startsWith("/drive/v3/files/drv-3/export?mimeType=application%2Fpdf"))).toBe(true);
    await expect(a.downloadAttachment("drive:drv-form")).rejects.toMatchObject({ code: "invalid" });
    await expect(a.downloadAttachment("file:1")).rejects.toBeInstanceOf(LmsError);
  });

  it("refuses passback on coursework another project created (403 ProjectPermissionDenied)", async () => {
    const a = classroom();
    const err = await a.postGrade("c-alg3", "cw-quad", "sub-1", { assigned: 18 }).catch((e) => e);
    expect(err).toBeInstanceOf(LmsPassbackNotAllowed);
    expect(err.code).toBe("passback_not_allowed");
    expect(err.guidance).toMatch(/Create the assignment from Vixi AI/);
    await expect(a.returnSubmission("c-alg3", "cw-quad", "sub-1")).rejects.toBeInstanceOf(LmsPassbackNotAllowed);
  });

  it("creates coursework (ours), then sets draft+assigned grades with updateMask and returns", async () => {
    const a = classroom();
    const cw = await a.createCoursework("c-alg3", {
      title: "Factoring practice", description: "Problems 1-10", maxPoints: 10, dueAt: "2026-11-01T15:30:00Z",
      materials: [{ url: "https://vixi.example/s/abc", title: "Worksheet" }],
    });
    expect(cw).toMatchObject({ title: "Factoring practice", maxPoints: 10, dueAt: "2026-11-01T15:30:00.000Z", passback: true });
    const created = fake.state.g.courseWork.find((c) => c.id === cw.id)!;
    expect(created).toMatchObject({ workType: "ASSIGNMENT", state: "PUBLISHED", dueTime: { hours: 15, minutes: 30 }, materials: [{ link: { url: "https://vixi.example/s/abc", title: "Worksheet" } }] });
    fake.turnIn("classroom", "c-alg3", cw.id);
    const subs = await a.listSubmissions("c-alg3", cw.id);
    expect(subs).toHaveLength(6);
    const s = subs[0]!;

    const draftOnly = await a.postGrade("c-alg3", cw.id, s.id, { draft: 7, comment: "Nice", rubric: { x: { points: 1 } } });
    expect(draftOnly).toEqual({ commentPosted: false, rubricPosted: false });
    expect(fake.requests.at(-1)!.path).toMatch(/updateMask=draftGrade$/);
    await a.postGrade("c-alg3", cw.id, s.id, { assigned: 8 });
    expect(fake.requests.at(-1)!.path).toMatch(/updateMask=draftGrade,assignedGrade$/);
    let rec = fake.state.g.submissions.find((x) => x.id === s.id)!;
    expect(rec).toMatchObject({ draftGrade: 8, assignedGrade: 8 });
    await a.returnSubmission("c-alg3", cw.id, s.id);
    rec = fake.state.g.submissions.find((x) => x.id === s.id)!;
    expect(rec.state).toBe("RETURNED");
    expect(fake.requests.at(-1)!.path).toMatch(/:return$/);

    await a.postGrades("c-alg3", cw.id, subs.slice(1).map((x, i) => ({ submissionId: x.id, grade: { assigned: i + 1 } })));
    expect(fake.state.g.submissions.filter((x) => x.courseWorkId === cw.id).map((x) => x.assignedGrade)).toEqual([8, 1, 2, 3, 4, 5]);
    const after = await a.listSubmissions("c-alg3", cw.id);
    expect(after[0]).toMatchObject({ state: "returned", grade: 8 });
  });

  it("refreshes the token once on 401 and retries", async () => {
    const calls: Array<boolean> = [];
    let current = "expired-token";
    const token: TokenProvider = async (o) => {
      calls.push(!!o?.force);
      if (o?.force) {
        const r = await fetch(`${base}/google/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: LMS_MOCK_TOKENS.refresh }) });
        current = ((await r.json()) as { access_token: string }).access_token;
      }
      return current;
    };
    const courses = await classroom({ token }).courses();
    expect(courses).toHaveLength(3);
    expect(calls).toEqual([false, true]);
    expect(current).toMatch(/^mock-g-/);
    // A token the provider keeps rejecting surfaces as an auth error (reconnect), not a loop.
    const dead = classroom({ token: async () => "dead" });
    await expect(dead.courses()).rejects.toMatchObject({ code: "auth", status: 401 });
  });

  it("backs off on 429/503 honoring Retry-After, then gives up with a typed error", async () => {
    fake.failNext({ path: /^\/classroom\/v1\/courses$/, status: 429, times: 1, retryAfter: 2 });
    fake.failNext({ path: /^\/classroom\/v1\/courses$/, status: 503, times: 1 });
    expect(await classroom().courses()).toHaveLength(3);
    expect(sleeps).toEqual([2000, 1000]);
    fake.failNext({ path: /^\/classroom\/v1\/courses$/, status: 503, times: 10 });
    await expect(classroom().courses()).rejects.toMatchObject({ code: "upstream", status: 503 });
  });
});

describe("Canvas adapter", () => {
  it("normalizes the school domain", () => {
    expect(canvasOrigin("myschool")).toBe("https://myschool.instructure.com");
    expect(canvasOrigin("School.Instructure.com")).toBe("https://school.instructure.com");
    expect(canvasOrigin("https://canvas.school.edu/courses/1")).toBe("https://canvas.school.edu");
    expect(() => canvasOrigin("")).toThrow(LmsError);
    expect(nextLink('<https://x/api/v1/courses?page=1>; rel="current",<https://x/api/v1/courses?page=2>; rel="next"')).toBe("https://x/api/v1/courses?page=2");
    expect(nextLink('<https://x/a?page=3>; rel="last"')).toBeNull();
  });

  it("lists teacher courses and the student roster via Link pagination", async () => {
    const a = canvas({ pageSize: 4 });
    const courses = await a.courses();
    expect(courses).toEqual([
      { id: "101", name: "Period 3 Algebra", section: "ALG-P3", url: `${new URL(base).origin}/courses/101`, studentCount: 6 },
      { id: "102", name: "Period 5 Geometry", section: "GEO-P5", url: `${new URL(base).origin}/courses/102`, studentCount: 0 },
    ]);
    expect(fake.requests.find((r) => r.path.startsWith("/canvas/api/v1/courses?"))!.path).toContain("enrollment_type=teacher");
    const roster = await a.roster("101");
    expect(roster).toHaveLength(6);
    expect(fake.requests.filter((r) => r.path.startsWith("/canvas/api/v1/courses/101/users")).length).toBe(2);
    expect(roster[0]).toEqual({ id: "201", name: "Ava Chen", email: "ava.chen@school.test" });
    expect(roster[5]).toEqual({ id: "206", name: "Ethan Brown", email: "ethan.brown@school.test" }); // from login_id
    expect(fake.requests.every((r) => r.auth === `Bearer ${LMS_MOCK_TOKENS.canvas}`)).toBe(true);
  });

  it("lists assignments and submissions with attachments, and downloads through the redirect", async () => {
    const a = canvas({ pageSize: 4 });
    const [asg] = await a.listCoursework("101");
    expect(asg).toMatchObject({ id: "301", title: "Quadratics quiz", maxPoints: 20, dueAt: "2026-10-20T23:59:00Z", passback: true });
    const subs = await a.listSubmissions("101", "301");
    expect(subs).toHaveLength(6);
    expect(subs[0]).toMatchObject({ id: "201", userId: "201", state: "turned_in", late: false, attachments: [{ ref: "file:401", name: "Ava-quadratics.pdf", mime: "application/pdf" }] });
    expect(subs[4]!.late).toBe(true);
    expect(fake.requests.find((r) => r.path.includes("/submissions?"))!.path).toContain("include%5B%5D=user");
    const pdf = await a.downloadAttachment("file:401");
    expect(pdf).toMatchObject({ mime: "application/pdf", name: "Ava-quadratics.pdf" });
    expect(pdf.bytes.subarray(0, 5).toString()).toBe("%PDF-");
    const png = await a.downloadAttachment("file:402");
    expect(png.mime).toBe("image/png");
    expect(fake.requests.some((r) => r.path.startsWith("/filestore/402?sig="))).toBe(true);
    await expect(a.downloadAttachment("file:999")).rejects.toMatchObject({ code: "not_found" });
  });

  it("posts a grade, comment and rubric assessment with PUT", async () => {
    const a = canvas();
    const r = await a.postGrade("101", "301", "201", { assigned: 17, comment: "Check step 3", rubric: { _c1: { points: 8, comments: "ok" }, _c2: { points: 9 } } });
    expect(r).toEqual({ commentPosted: true, rubricPosted: true });
    const s = fake.state.c.submissions.find((x) => x.user_id === 201 && x.assignment_id === 301)!;
    expect(s).toMatchObject({ score: 17, workflow_state: "graded", rubric_assessment: { _c1: { points: 8, comments: "ok" }, _c2: { points: 9 } } });
    expect(s.submission_comments.map((c) => c.comment)).toEqual(["Check step 3"]);
    await a.returnSubmission(); // no-op on Canvas
    await expect(a.postGrade("101", "301", "201", { rubric: { nope: { points: 1 } } })).rejects.toMatchObject({ code: "invalid" });
  });

  it("bulk update_grades polls Progress until completed", async () => {
    const a = canvas();
    await a.postGrades("101", "301", [201, 202, 203, 204, 205, 206].map((u, i) => ({ submissionId: String(u), grade: { assigned: 10 + i, ...(i === 0 ? { comment: "Great" } : {}) } })));
    expect(fake.state.c.submissions.filter((x) => x.assignment_id === 301).map((x) => x.score)).toEqual([10, 11, 12, 13, 14, 15]);
    const polls = fake.requests.filter((r) => r.path.startsWith("/canvas/api/v1/progress/"));
    expect(polls.length).toBe(2);
    expect(sleeps.length).toBe(2);
    // A failed job surfaces as an error.
    await expect(a.postGrades("101", "301", [{ submissionId: "999", grade: { assigned: 1 } }])).rejects.toMatchObject({ code: "upstream" });
  });

  it("creates an assignment and grades it", async () => {
    const a = canvas();
    const cw = await a.createCoursework("101", { title: "Factoring <practice>", description: "Do 1-10", maxPoints: 10, dueAt: "2026-11-01T15:30:00Z", materials: [{ url: "https://vixi.example/s/abc", title: "Worksheet" }] });
    expect(cw).toMatchObject({ title: "Factoring <practice>", maxPoints: 10, passback: true });
    expect(cw.description).toContain('<a href="https://vixi.example/s/abc">Worksheet</a>');
    fake.turnIn("canvas", "101", cw.id);
    const subs = await a.listSubmissions("101", cw.id);
    expect(subs.every((s) => s.state === "turned_in" && s.attachments.length === 1)).toBe(true);
    await a.postGrade("101", cw.id, subs[0]!.id, { draft: 6 });
    expect(fake.state.c.submissions.find((x) => x.assignment_id === Number(cw.id) && x.user_id === 201)!.score).toBe(6);
  });

  it("maps 401 to an auth error and retries Canvas 403 rate limiting", async () => {
    await expect(canvas({ token: async () => "bad" }).courses()).rejects.toMatchObject({ code: "auth", status: 401 });
    fake.failNext({ path: /^\/canvas\/api\/v1\/courses$/, status: 403, times: 1, body: "403 Forbidden (Rate Limit Exceeded)" });
    expect(await canvas().courses()).toHaveLength(2);
    expect(sleeps).toEqual([500]);
    fake.failNext({ path: /^\/canvas\/api\/v1\/courses$/, status: 403, times: 1, body: { errors: [{ message: "user not authorized to perform that action" }] } });
    await expect(canvas().courses()).rejects.toMatchObject({ code: "forbidden" });
  });
});
