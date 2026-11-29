// L1.8 exports: csv / anki / md / html (print page) / pdf (print URL), with answer-key rules.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { instanceToken, instHeaders, signup } from "./helpers";
import { call, type EduTestApp, makeEduApp, type User } from "./edu-helpers";

let t: EduTestApp;
let teacher: User, student: User, outsider: User;
let quizId: string, deckId: string, notesId: string, classId: string;

const get = (url: string, u: User) => t.app.inject({ method: "GET", url, headers: u.headers });

beforeAll(async () => {
  t = await makeEduApp({ env: { EDU_CLASSES_ENABLED: "1" } });
  teacher = await signup(t); student = await signup(t); outsider = await signup(t);
  const cls = await call(t, "POST", "/v1/edu/classes", teacher, { name: "Calc" });
  classId = cls.body.id;
  await call(t, "POST", "/v1/edu/join", student, { code: cls.body.joinCode });
  const q = await call(t, "POST", "/v1/edu/quizzes", teacher, { title: "Derivatives <script>alert(1)</script>", classId, questions: [
    { id: "1", kind: "mcq", prompt_md: "$\\frac{d}{dx} x^2$ = ?", points: 2, topic: "Derivatives", choices: [{ id: "a", md: "$2x$" }, { id: "b", md: "$x$" }], answer: "a", explanation_md: "Power rule." },
    { id: "2", kind: "numeric", prompt_md: "f'(1) for f = x^3", points: 1, answer: 3 },
  ] });
  quizId = q.body.id;
  const d = await call(t, "POST", "/v1/edu/decks", teacher, { title: "Rules", classId, cards: [{ front_md: "d/dx sin x", back_md: "cos x", tags: ["trig"] }, { front_md: "=SUM(A1)", back_md: "formula, tab\there", tags: [] }] });
  deckId = d.body.id;
  const s = await call(t, "POST", "/v1/edu/sets", teacher, { title: "Calc set" });
  const n = await call(t, "POST", "/internal/edu/notes", instHeaders(instanceToken(t, teacher.auth.user.id)), { setId: s.body.id, title: "Limits", bodyMd: "## Limits\n\n$\\lim_{x\\to0} \\frac{\\sin x}{x} = 1$\n\n<img src=x onerror=alert(1)>" });
  notesId = n.body.id;
});
afterAll(async () => { await t?.close(); });

describe("quiz exports", () => {
  it("md/csv: the key only with ?key=1 for those who may see it", async () => {
    const md = await get(`/v1/edu/export/quiz/${quizId}?format=md`, teacher);
    expect(md.headers["content-type"]).toContain("text/markdown");
    expect(md.headers["content-disposition"]).toMatch(/attachment; filename="Derivatives-scriptalert1script\.md"/);
    expect(md.body).not.toContain("Answer key");
    const mdKey = await get(`/v1/edu/export/quiz/${quizId}?format=md&key=1`, teacher);
    expect(mdKey.body).toContain("## Answer key");
    expect(mdKey.body).toContain("**1.** $2x$ — Power rule.");
    const csv = await get(`/v1/edu/export/quiz/${quizId}?format=csv&key=1`, teacher);
    expect(csv.body.split("\r\n")[0]).toBe("#,kind,points,topic,question,choices,answer,explanation");
    expect(csv.body).toContain("2,numeric,1,,f'(1) for f = x^3,,3,");
    const stu = await get(`/v1/edu/export/quiz/${quizId}?format=csv&key=1`, student);
    expect(stu.statusCode).toBe(200);
    expect(stu.body.split("\r\n")[0]).toBe("#,kind,points,topic,question,choices");
    expect((await get(`/v1/edu/export/quiz/${quizId}?format=md&key=1`, student)).body).not.toContain("Answer key");
    expect((await get(`/v1/edu/export/quiz/${quizId}?format=md`, outsider)).statusCode).toBe(404);
    expect((await get(`/v1/edu/export/quiz/${quizId}?format=anki&key=1`, teacher)).body).toMatch(/^#separator:tab/);
    expect((await get(`/v1/edu/export/quiz/${quizId}?format=anki`, student)).statusCode).toBe(400);
  });

  it("html: standalone print page, escaped, KaTeX pinned on jsDelivr, key toggle only with the key, strict CSP", async () => {
    const h = await get(`/v1/edu/export/test/${quizId}?format=html&key=1`, teacher);
    expect(h.statusCode).toBe(200);
    expect(h.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(h.headers["content-security-policy"]).toMatch(/script-src 'sha256-[A-Za-z0-9+/=]+' https:\/\/cdn\.jsdelivr\.net/);
    expect(h.body).toContain("https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js");
    expect(h.body).toContain("https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/mhchem.min.js");
    expect(h.body).not.toContain("<script>alert(1)</script>");
    expect(h.body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(h.body).toContain('id="showkey" checked');
    expect(h.body).toContain('<body class="show-key">');
    expect(h.body).toContain("Power rule.");
    expect(h.body).toContain("Name: ____"); // tests get a name line
    expect(h.body).toContain("$\\frac{d}{dx} x^2$");
    const s = await get(`/v1/edu/export/quiz/${quizId}?format=html&key=1`, student);
    expect(s.body).not.toContain(`id="showkey"`);
    expect(s.body).not.toContain("Power rule.");
    expect(s.body).not.toContain('class="key"');
  });

  it("pdf returns the web print URL", async () => {
    expect((await call(t, "GET", `/v1/edu/export/quiz/${quizId}?format=pdf&key=1`, teacher)).body).toEqual({ printUrl: `https://www.test/app/learn/print/quiz/${quizId}?key=1` });
    expect((await call(t, "GET", `/v1/edu/export/quiz/${quizId}?format=pdf&key=1`, student)).body).toEqual({ printUrl: `https://www.test/app/learn/print/quiz/${quizId}?key=0` });
    expect((await call(t, "GET", `/v1/edu/export/quiz/${quizId}?format=docx`, teacher)).status).toBe(400);
    expect((await call(t, "GET", `/v1/edu/export/movie/${quizId}?format=md`, teacher)).status).toBe(400);
  });
});

describe("deck, notes, feedback and grades", () => {
  it("deck: csv (formula-safe), anki plain text, md, html", async () => {
    const csv = await get(`/v1/edu/export/deck/${deckId}?format=csv`, student);
    expect(csv.body).toBe(`front,back,tags\r\nd/dx sin x,cos x,trig\r\n"'=SUM(A1)","formula, tab\there",\r\n`);
    const anki = await get(`/v1/edu/export/deck/${deckId}?format=anki`, student);
    expect(anki.headers["content-disposition"]).toContain('filename="Rules.txt"');
    expect(anki.body).toBe("#separator:tab\n#html:false\n#tags column:3\nd/dx sin x\tcos x\ttrig\n=SUM(A1)\tformula, tab here\t\n");
    expect((await get(`/v1/edu/export/deck/${deckId}?format=md`, student)).body).toContain("> cos x");
    expect((await get(`/v1/edu/export/deck/${deckId}?format=html`, student)).body).toContain('<div class="card">');
    expect((await get(`/v1/edu/export/deck/${deckId}?format=csv`, outsider)).statusCode).toBe(404);
  });

  it("notes: md and html (escaped)", async () => {
    const md = await get(`/v1/edu/export/notes/${notesId}?format=md`, teacher);
    expect(md.body).toMatch(/^# Limits\n\n## Limits/);
    const html = await get(`/v1/edu/export/notes/${notesId}?format=html`, teacher);
    expect(html.body).not.toContain("<img src=x");
    expect(html.body).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect((await get(`/v1/edu/export/notes/${notesId}?format=csv`, teacher)).statusCode).toBe(400);
    expect((await get(`/v1/edu/export/notes/${notesId}?format=md`, student)).statusCode).toBe(404);
  });

  it("feedback (student after release, teacher anytime) and grades (teacher only)", async () => {
    const a = await call(t, "POST", `/v1/edu/classes/${classId}/assignments`, teacher, { title: "HW 1", kind: "written", questions: [{ id: "q1", label: "1", prompt_md: "Differentiate $x^2$", points: 2 }] });
    await call(t, "PUT", `/v1/edu/assignments/${a.body.id}/rubric`, teacher, { items: [{ questionId: "q1", label: "Forgot the 2", points: -1, kind: "deduction" }] });
    const rubric = (await call(t, "GET", `/v1/edu/assignments/${a.body.id}/rubric`, teacher)).body.items;
    await call(t, "POST", `/v1/edu/assignments/${a.body.id}/publish`, teacher, {});
    const sub = await call(t, "POST", `/v1/edu/assignments/${a.body.id}/submissions`, student, { textMd: "x" });
    // Grade by hand (no worker in this app): create the grade through the teacher PATCH path.
    const { questionGrades } = await import("../src/db/schema");
    const [g] = await t.ctx.db.insert(questionGrades).values({ submissionId: sub.body.id, questionId: "q1", max: 2, status: "ai", score: 2 }).returning();
    await call(t, "PATCH", `/v1/edu/question-grades/${g!.id}`, teacher, { appliedItems: [rubric[0].id], feedbackMd: "Bring down the exponent.", status: "approved" });
    expect((await get(`/v1/edu/export/feedback/${sub.body.id}?format=md`, student)).statusCode).toBe(403);
    const tmd = await get(`/v1/edu/export/feedback/${sub.body.id}?format=md`, teacher);
    expect(tmd.body).toContain("Forgot the 2 (-1)");
    await call(t, "POST", `/v1/edu/assignments/${a.body.id}/release`, teacher, {});
    const smd = await get(`/v1/edu/export/feedback/${sub.body.id}?format=md`, student);
    expect(smd.statusCode).toBe(200);
    expect(smd.body).toContain("**Total:** 1 / 2");
    expect(smd.body).toContain("Bring down the exponent.");
    expect((await get(`/v1/edu/export/feedback/${sub.body.id}?format=html`, student)).body).toContain("Forgot the 2 (-1)");
    expect((await get(`/v1/edu/export/feedback/${sub.body.id}?format=md`, outsider)).statusCode).toBe(404);
    const grades = await get(`/v1/edu/export/grades/${a.body.id}?format=csv`, teacher);
    expect(grades.body.split("\r\n")[0]).toBe("student,email,status,late,total,points,Q1 (2)");
    expect(grades.body.split("\r\n")[1]).toBe(`Test User,${student.email},released,,1,2,1`);
    expect((await get(`/v1/edu/export/grades/${a.body.id}?format=md`, teacher)).body).toContain("| student | email |");
    expect((await get(`/v1/edu/export/grades/${a.body.id}?format=csv`, student)).statusCode).toBe(404);
  });
});
