// Class insights (contract §2.2): per-question averages, rubric-item hit rates, misconceptions, reteach list and
// at-risk students. Reads grades, mastery and edu_events; no model calls.
import { and, eq, inArray, ne } from "drizzle-orm";
import { sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { assignments, submissions } from "../../db/schema";
import { classRoster } from "./grader";
import { assignmentQuestions } from "./grading";

export const AT_RISK = { lowAvg: 0.6, decline: 0.1 } as const;
export const RETEACH_BELOW = 0.6;

export async function classInsights(ctx: Ctx, classId: string) {
  const now = new Date(ctx.clock.now());
  const asg = await ctx.db.select().from(assignments).where(and(eq(assignments.classId, classId), ne(assignments.status, "draft")));
  const labels = new Map<string, { label: string; topic?: string; title: string }>();
  for (const a of asg) for (const q of await assignmentQuestions(ctx.db, a)) labels.set(`${a.id}:${q.id}`, { label: q.label, topic: q.topic, title: a.title });

  const qRows = await ctx.db.execute<{ assignment_id: string; question_id: string; avg: number; max: number; n: number }>(sql`
    select s.assignment_id, qg.question_id, avg(qg.score)::float8 as avg, max(qg.max)::float8 as max, count(*)::int as n
    from question_grades qg join submissions s on s.id = qg.submission_id join assignments a on a.id = s.assignment_id
    where a.class_id = ${classId} and qg.score is not null group by s.assignment_id, qg.question_id`);
  const byQuestion = qRows.map((r) => {
    const l = labels.get(`${r.assignment_id}:${r.question_id}`);
    return { assignmentId: r.assignment_id, assignmentTitle: l?.title ?? "", questionId: r.question_id, label: l?.label ?? r.question_id, topic: l?.topic ?? null,
      avg: Math.round(r.avg * 100) / 100, max: r.max, pct: r.max ? Math.round((r.avg / r.max) * 1000) / 1000 : 0, n: r.n };
  }).sort((a, b) => a.pct - b.pct);

  const iRows = await ctx.db.execute<{ id: string; label: string; question_id: string; assignment_id: string; kind: string; points: number; n: number; hits: number }>(sql`
    select ri.id, ri.label, ri.question_id, ri.assignment_id, ri.kind, ri.points::float8 as points,
      count(qg.id)::int as n, (count(qg.id) filter (where ri.id = any(qg.applied_items)))::int as hits
    from rubric_items ri join assignments a on a.id = ri.assignment_id and a.class_id = ${classId}
    left join submissions s on s.assignment_id = ri.assignment_id
    left join question_grades qg on qg.submission_id = s.id and qg.question_id = ri.question_id and qg.score is not null
    group by ri.id`);
  const byRubricItem = iRows.map((r) => ({ itemId: r.id, label: r.label, assignmentId: r.assignment_id, questionId: r.question_id, kind: r.kind, points: r.points, n: r.n, hits: r.hits, hitRate: r.n ? Math.round((r.hits / r.n) * 1000) / 1000 : 0 }));
  const misconceptions = byRubricItem.filter((i) => i.kind === "deduction" && i.n >= 2 && i.hitRate >= 0.3).sort((a, b) => b.hitRate - a.hitRate).slice(0, 10)
    .map((i) => ({ itemId: i.itemId, label: i.label, assignmentId: i.assignmentId, questionId: i.questionId, hitRate: i.hitRate, students: i.hits }));

  const mRows = await ctx.db.execute<{ topic_key: string; avg: number; students: number; below: number }>(sql`
    select m.topic_key, avg(m.score)::float8 as avg, count(distinct m.user_id)::int as students,
      (count(*) filter (where m.score < ${RETEACH_BELOW}))::int as below
    from mastery m join class_members cm on cm.user_id = m.user_id and cm.class_id = ${classId} and cm.role = 'student' and cm.status = 'active'
    where m.class_id = ${classId} group by m.topic_key`); // personal study (class_id null) stays the student's own
  const reteach = mRows.map((r) => ({ topicKey: r.topic_key, avg: Math.round(r.avg * 1000) / 1000, students: r.students, below: r.below, weight: Math.round((1 - r.avg) * r.students * 1000) / 1000 }))
    .filter((r) => r.avg < 0.8).sort((a, b) => b.weight - a.weight).slice(0, 10);

  const roster = await classRoster(ctx, classId);
  const subs = asg.length ? await ctx.db.select().from(submissions).where(inArray(submissions.assignmentId, asg.map((a) => a.id))) : [];
  const aById = new Map(asg.map((a) => [a.id, a]));
  const atRisk = roster.flatMap((st) => {
    const mine = subs.filter((s) => s.studentId === st.id);
    const graded = mine.filter((s) => s.total !== null && (aById.get(s.assignmentId)?.points ?? 0) > 0)
      .map((s) => { const a = aById.get(s.assignmentId)!; return { at: (a.dueAt ?? a.publishedAt ?? a.createdAt).getTime(), pct: s.total! / a.points }; })
      .sort((x, y) => x.at - y.at);
    const missing = mine.filter((s) => s.status === "missing" && (aById.get(s.assignmentId)?.dueAt?.getTime() ?? Infinity) < now.getTime()).length;
    const avgPct = graded.length ? graded.reduce((a, g) => a + g.pct, 0) / graded.length : null;
    const trend = graded.slice(-3).map((g) => Math.round(g.pct * 1000) / 1000);
    const flags: string[] = [];
    if (avgPct !== null && avgPct < AT_RISK.lowAvg) flags.push("low_average");
    if (missing > 0) flags.push("missing_work");
    if (trend.length >= 2 && trend[trend.length - 1]! < trend[0]! - AT_RISK.decline) flags.push("declining");
    return flags.length >= 2 ? [{ studentId: st.id, name: st.name, avgPct: avgPct === null ? null : Math.round(avgPct * 1000) / 1000, missing, trend, flags }] : [];
  });

  const since = new Date(now.getTime() - 30 * 86_400_000);
  const uRows = await ctx.db.execute<{ kind: string; n: number; users: number }>(sql`
    select kind, count(*)::int as n, count(distinct user_id)::int as users from edu_events
    where class_id = ${classId} and at >= ${since.toISOString()}::timestamptz group by kind`);
  const usage = { since: since.toISOString(), students: roster.length, byKind: Object.fromEntries(uRows.map((r) => [r.kind, { events: r.n, users: r.users }])) };

  return { byQuestion, byRubricItem, misconceptions, reteach, atRisk, usage };
}
