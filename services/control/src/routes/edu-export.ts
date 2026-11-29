// GET /v1/edu/export/:kind/:id?format=csv|anki|md|html|pdf&key=0|1 (contract §2.1 Exports).
// pdf → {printUrl} (web print view /app/learn/print/<kind>/<id>?key=); html is the same print page, standalone.
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { assignments, cards, decks, notes, questionGrades, quizzes, studySets, submissions, users } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { forbidden, invalid, notFound } from "../lib/errors";
import { parse } from "../lib/validate";
import { assignmentRole, canReadObject, isStaff } from "../services/edu/access";
import { appOrigin } from "../services/edu/deps";
import {
  deckAnki, deckCsv, deckHtmlBody, deckMarkdown, esc, mdToHtml, PRINT_CSP, printPage, quizCsv, quizHtmlBody, quizMarkdown,
} from "../services/edu/export";
import { qCol } from "../services/edu/batches";
import { assignmentQuestions, rubricFor } from "../services/edu/grading";
import { toCsv } from "../services/edu/importer";

const Kind = z.enum(["quiz", "deck", "notes", "test", "feedback", "grades"]);
const Format = z.enum(["csv", "anki", "md", "html", "pdf"]);
type Out = { title: string; subtitle?: string; md?: string; csv?: string; anki?: string; html?: string; hasKey: boolean };

const slug = (s: string) => s.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "export";

export function eduExportRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  app.get<{ Params: { kind: string; id: string }; Querystring: { format?: string; key?: string } }>("/v1/edu/export/:kind/:id", { preHandler: hooks.requireUser }, async (req, reply) => {
    const kind = parse(Kind, req.params.kind);
    const idv = parse(z.string().uuid(), req.params.id);
    const format = parse(Format, req.query.format ?? "html");
    const wantKey = req.query.key === "1";
    const u = userAuth(req).user.id;

    const out = await build(kind, idv, u, wantKey);
    if (format === "pdf") {
      return { printUrl: `${appOrigin(ctx.env)}/app/learn/print/${kind}/${idv}?key=${wantKey && out.hasKey ? 1 : 0}` };
    }
    const name = slug(out.title);
    const send = (r: FastifyReply, type: string, ext: string, bodyText: string) =>
      r.header("content-type", type).header("content-disposition", `attachment; filename="${name}.${ext}"`).header("cache-control", "private, no-store").send(bodyText);
    if (format === "html") {
      if (!out.html) throw invalid(`html is not available for ${kind}`);
      return reply.header("content-type", "text/html; charset=utf-8").header("content-security-policy", PRINT_CSP).header("cache-control", "private, no-store")
        .send(printPage({ title: out.title, subtitle: out.subtitle, bodyHtml: out.html, hasKey: out.hasKey, keyOn: wantKey }));
    }
    if (format === "md") { if (!out.md) throw invalid(`md is not available for ${kind}`); return send(reply, "text/markdown; charset=utf-8", "md", out.md); }
    if (format === "csv") { if (!out.csv) throw invalid(`csv is not available for ${kind}`); return send(reply, "text/csv; charset=utf-8", "csv", out.csv); }
    if (!out.anki) throw invalid(`anki is not available for ${kind}`);
    return send(reply, "text/plain; charset=utf-8", "txt", out.anki);
  });

  async function build(kind: z.infer<typeof Kind>, id: string, u: string, wantKey: boolean): Promise<Out> {
    if (kind === "quiz" || kind === "test") {
      const [q] = await ctx.db.select().from(quizzes).where(eq(quizzes.id, id));
      const access = q ? await canReadObject(ctx.db, q, u) : null;
      if (!q || !access) throw notFound("Quiz not found");
      if (q.assignmentId && !access.owner && !isStaff(access.role)) {
        const [a] = await ctx.db.select({ status: assignments.status }).from(assignments).where(eq(assignments.id, q.assignmentId));
        if (!a || a.status === "draft") throw notFound("Quiz not found");
      }
      const canKey = access.owner || isStaff(access.role);
      const key = wantKey && canKey;
      const sub = `${q.questions.length} questions · ${q.questions.reduce((s, x) => s + (x.points ?? 1), 0)} points${q.timeLimitSec ? ` · ${Math.round(q.timeLimitSec / 60)} min` : ""}`;
      return {
        title: q.title, subtitle: sub, hasKey: canKey,
        md: quizMarkdown(q.title, q.questions, key), csv: quizCsv(q.questions, key),
        anki: key ? deckAnki(q.questions.map((x) => ({ front_md: [x.prompt_md, ...(x.choices ?? []).map((c, j) => `${String.fromCharCode(97 + j)}) ${c.md}`)].join("\n"), back_md: [String(x.answer ?? x.expected_md ?? ""), x.explanation_md ?? ""].filter(Boolean).join("\n"), tags: x.topic ? [x.topic.replace(/\s+/g, "_")] : [] }))) : undefined,
        // Print always carries the key when the caller may see it; the toolbar toggles it (default from ?key).
        html: quizHtmlBody(q.questions, canKey, { nameBox: kind === "test" || q.mode === "test" }),
      };
    }
    if (kind === "deck") {
      const [d] = await ctx.db.select().from(decks).where(eq(decks.id, id));
      if (!d || !(await canReadObject(ctx.db, d, u))) throw notFound("Deck not found");
      const list = (await ctx.db.select().from(cards).where(eq(cards.deckId, d.id)).orderBy(asc(cards.ord))).map((c) => ({ front_md: c.frontMd, back_md: c.backMd, tags: c.tags }));
      return { title: d.title, subtitle: `${list.length} cards`, hasKey: true, md: deckMarkdown(d.title, list), csv: deckCsv(list), anki: deckAnki(list), html: deckHtmlBody(list) };
    }
    if (kind === "notes") {
      const [n] = await ctx.db.select().from(notes).where(eq(notes.id, id));
      const [s] = n ? await ctx.db.select().from(studySets).where(eq(studySets.id, n.setId)) : [];
      if (!n || !s || !(await canReadObject(ctx.db, s, u))) throw notFound("Notes not found");
      return { title: n.title, subtitle: s.title, hasKey: false, md: `# ${n.title}\n\n${n.bodyMd}\n`, html: mdToHtml(n.bodyMd) };
    }
    if (kind === "feedback") {
      const [s] = await ctx.db.select().from(submissions).where(eq(submissions.id, id));
      const [a] = s ? await ctx.db.select().from(assignments).where(eq(assignments.id, s.assignmentId)) : [];
      const staff = a ? isStaff(await assignmentRole(ctx.db, a, u)) : false;
      if (!s || !a || (!staff && s.studentId !== u)) throw notFound("Submission not found");
      if (!staff && s.status !== "released" && s.status !== "returned") throw forbidden("Grades are not released yet");
      const qs = await assignmentQuestions(ctx.db, a);
      const grades = await ctx.db.select().from(questionGrades).where(eq(questionGrades.submissionId, s.id));
      const rubric = await rubricFor(ctx.db, a.id);
      const label = (id: string) => rubric.find((r) => r.id === id);
      const rows = qs.map((q) => {
        const g = grades.find((x) => x.questionId === q.id);
        const items = (g?.appliedItems ?? []).map(label).filter(Boolean).map((r) => `${r!.label} (${r!.points > 0 ? "+" : ""}${r!.points})`);
        const adj = (g?.adjustments ?? []).map((x) => `${x.reason} (${x.points > 0 ? "+" : ""}${x.points})`);
        return { q, g, notes: [...items, ...adj] };
      });
      const title = `${a.title}: feedback for ${s.studentName || "student"}`;
      const total = `${s.total ?? "—"} / ${a.points}`;
      const md = [`# ${title}`, "", `**Total:** ${total}`, "", ...rows.flatMap((r) => [`## ${qCol(r.q.label)}. ${r.g?.score ?? "—"} / ${r.q.points}`, "", ...r.notes.map((x) => `- ${x}`), "", r.g?.feedbackMd ?? "", ""])].join("\n");
      const html = `<p><strong>Total:</strong> ${esc(total)}</p>` + rows.map((r) => `<section class="q"><h3><span>${esc(qCol(r.q.label))}.</span><span class="pts">${r.g?.score ?? "—"} / ${r.q.points}</span></h3>${mdToHtml(r.q.prompt_md)}${r.notes.length ? `<ul>${r.notes.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}${r.g?.feedbackMd ? mdToHtml(r.g.feedbackMd) : ""}</section>`).join("\n");
      const csv = toCsv([["question", "score", "max", "rubric", "feedback"], ...rows.map((r) => [r.q.label, r.g?.score ?? "", r.q.points, r.notes.join("; "), r.g?.feedbackMd ?? ""])]);
      return { title, subtitle: total, hasKey: false, md, html, csv };
    }
    // grades: the assignment's grade sheet (teachers)
    const [a] = await ctx.db.select().from(assignments).where(eq(assignments.id, id));
    if (!a || !isStaff(await assignmentRole(ctx.db, a, u))) throw notFound("Assignment not found");
    const qs = await assignmentQuestions(ctx.db, a);
    const subs = await ctx.db.select({ s: submissions, email: users.email }).from(submissions).leftJoin(users, eq(users.id, submissions.studentId)).where(eq(submissions.assignmentId, a.id)).orderBy(submissions.studentName);
    const grades = subs.length ? await ctx.db.select().from(questionGrades).innerJoin(submissions, and(eq(submissions.id, questionGrades.submissionId), eq(submissions.assignmentId, a.id))) : [];
    const score = (sid: string, qid: string) => grades.find((g) => g.question_grades.submissionId === sid && g.question_grades.questionId === qid)?.question_grades.score ?? "";
    const head = ["student", "email", "status", "late", "total", "points", ...qs.map((q) => `${qCol(q.label)} (${q.points})`)];
    const rows = subs.map(({ s, email }) => [s.studentName, email ?? "", s.status, s.late ? "yes" : "", s.total ?? "", a.points, ...qs.map((q) => score(s.id, q.id))]);
    const md = [`# ${a.title}: grades`, "", `| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map((c) => String(c).replace(/\|/g, "\\|")).join(" | ")} |`)].join("\n") + "\n";
    const html = `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(String(c))}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
    return { title: `${a.title}: grades`, subtitle: `${subs.length} students · ${a.points} points`, hasKey: false, md, html, csv: toCsv([head, ...rows]) };
  }
}
