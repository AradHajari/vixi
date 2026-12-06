import type { ConnectorDef, ToolDef } from "../types";
import { int, need, opt, s } from "./util";

// ── Google Tasks ──────────────────────────────────────────────────────────────────────────────────

const TASKS = "https://www.googleapis.com/tasks/v1";
const list = (a: Record<string, unknown>) => encodeURIComponent(s(a.tasklist_id) ?? "@default");

interface GTask {
  id?: string;
  title?: string;
  notes?: string;
  status?: string;
  due?: string;
  completed?: string;
}
const task = (t: GTask) => ({ id: t.id, title: t.title, notes: t.notes, status: t.status, due: t.due, completed: t.completed });

const tasksTools: ToolDef[] = [
  {
    slug: "GOOGLETASKS_LIST_TASKLISTS",
    name: "List task lists",
    description: "List the user's Google Tasks lists with their ids.",
    facet: "read",
    input: { type: "object", properties: {} },
    async run(ctx) {
      const res = await ctx.json<{ items?: { id?: string; title?: string }[] }>(`${TASKS}/users/@me/lists`, { query: { maxResults: 100 } });
      return { tasklists: (res.items ?? []).map((l) => ({ id: l.id, title: l.title })) };
    },
  },
  {
    slug: "GOOGLETASKS_LIST_TASKS",
    name: "List tasks",
    description: "List tasks in a list (the default list unless tasklist_id is given); open tasks only unless show_completed.",
    facet: "read",
    keywords: ["todo", "to-do", "due"],
    input: {
      type: "object",
      properties: {
        tasklist_id: { type: "string", description: "Defaults to the user's default list." },
        show_completed: { type: "boolean", default: false },
        max_results: { type: "integer", default: 50 },
      },
    },
    async run(ctx, a) {
      const res = await ctx.json<{ items?: GTask[] }>(`${TASKS}/lists/${list(a)}/tasks`, {
        query: { showCompleted: a.show_completed === true || a.show_completed === "true", showHidden: false, maxResults: int(a.max_results, 50, 1, 100) },
      });
      return { tasks: (res.items ?? []).map(task) };
    },
  },
  {
    slug: "GOOGLETASKS_CREATE_TASK",
    name: "Create task",
    description: "Add a task, optionally with notes and a due date (YYYY-MM-DD).",
    facet: "write",
    keywords: ["todo", "remind", "add"],
    input: {
      type: "object",
      properties: { tasklist_id: { type: "string" }, title: { type: "string" }, notes: { type: "string" }, due: { type: "string", description: "YYYY-MM-DD" } },
      required: ["title"],
    },
    async run(ctx, a) {
      const due = s(a.due);
      const created = await ctx.json<GTask>(`${TASKS}/lists/${list(a)}/tasks`, {
        method: "POST",
        body: { title: need(a.title), ...opt("notes", s(a.notes)), ...opt("due", due ? `${due.slice(0, 10)}T00:00:00.000Z` : undefined) },
      });
      return task(created);
    },
  },
  {
    slug: "GOOGLETASKS_COMPLETE_TASK",
    name: "Complete task",
    description: "Mark a task done.",
    facet: "write",
    keywords: ["done", "finish", "check off"],
    input: { type: "object", properties: { tasklist_id: { type: "string" }, task_id: { type: "string" } }, required: ["task_id"] },
    async run(ctx, a) {
      const done = await ctx.json<GTask>(`${TASKS}/lists/${list(a)}/tasks/${encodeURIComponent(need(a.task_id))}`, {
        method: "PATCH",
        body: { status: "completed" },
      });
      return task(done);
    },
  },
];

// ── Google Classroom ──────────────────────────────────────────────────────────────────────────────

const CLASSROOM = "https://classroom.googleapis.com/v1";

const classroomTools: ToolDef[] = [
  {
    slug: "GOOGLECLASSROOM_LIST_COURSES",
    name: "List courses",
    description: "List the active Google Classroom courses the user is a student in.",
    facet: "read",
    keywords: ["class", "school", "course"],
    input: { type: "object", properties: {} },
    async run(ctx) {
      const res = await ctx.json<{ courses?: Record<string, unknown>[] }>(`${CLASSROOM}/courses`, {
        query: { studentId: "me", courseStates: "ACTIVE", pageSize: 100 },
      });
      return { courses: (res.courses ?? []).map((c) => ({ id: c.id, name: c.name, section: c.section, link: c.alternateLink })) };
    },
  },
  {
    slug: "GOOGLECLASSROOM_LIST_COURSEWORK",
    name: "List coursework",
    description: "List assignments in a course with their due dates and the user's submission state.",
    facet: "read",
    keywords: ["assignment", "homework", "due", "deadline"],
    input: { type: "object", properties: { course_id: { type: "string" } }, required: ["course_id"] },
    async run(ctx, a) {
      const course = encodeURIComponent(need(a.course_id));
      const [work, subs] = await Promise.all([
        ctx.json<{ courseWork?: Record<string, unknown>[] }>(`${CLASSROOM}/courses/${course}/courseWork`, { query: { orderBy: "dueDate asc", pageSize: 100 } }),
        ctx.json<{ studentSubmissions?: Record<string, unknown>[] }>(`${CLASSROOM}/courses/${course}/courseWork/-/studentSubmissions`, {
          query: { userId: "me", pageSize: 100 },
        }),
      ]);
      const byWork = new Map((subs.studentSubmissions ?? []).map((x) => [x.courseWorkId, x]));
      return {
        coursework: (work.courseWork ?? []).map((w) => {
          const sub = byWork.get(w.id);
          return { id: w.id, title: w.title, due_date: w.dueDate, due_time: w.dueTime, max_points: w.maxPoints, state: sub?.state, late: sub?.late === true, link: w.alternateLink };
        }),
      };
    },
  },
];

export const GOOGLE_MORE_CONNECTORS: ConnectorDef[] = [
  {
    slug: "googletasks",
    name: "Google Tasks",
    description: "See, add and complete to-dos in Google Tasks.",
    category: "productivity",
    provider: "google",
    scopes: ["https://www.googleapis.com/auth/tasks"],
    keywords: ["tasks", "todo", "to-do", "google"],
    tools: tasksTools,
  },
  {
    slug: "googleclassroom",
    name: "Google Classroom",
    description: "See your classes and assignments in Google Classroom.",
    category: "education",
    provider: "google",
    scopes: ["https://www.googleapis.com/auth/classroom.courses.readonly", "https://www.googleapis.com/auth/classroom.coursework.me.readonly"],
    keywords: ["classroom", "school", "assignments", "homework", "google"],
    tools: classroomTools,
  },
];
