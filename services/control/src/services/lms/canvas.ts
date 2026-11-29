// Canvas LMS REST adapter (research doc §3.2): school host + teacher personal access token (v1).
// Link-header pagination (same host only), 403 "Rate Limit Exceeded" throttling retried, grades/comments/rubric via
// PUT submissions/:user_id, bulk via POST update_grades + Progress polling. Any teacher token can grade any
// assignment in their course (no creator lock as in Classroom).
import { filenameFrom, LmsHttp, mimeFromName, type HttpOptions } from "./http";
import {
  LmsError, type LmsAdapter, type LmsCourse, type LmsCoursework, type LmsDownload, type LmsGrade, type LmsGradeResult,
  type LmsStudent, type LmsSubmission, type LmsSubmissionState, type NewCoursework,
} from "./types";

export interface CanvasOptions extends Omit<HttpOptions, "provider" | "isThrottle"> {
  /** https://school.instructure.com (the mock: http://127.0.0.1:port/canvas). `/api/v1` is appended. */
  baseUrl: string;
  pageSize?: number;
  /** Progress polling for bulk grades: interval (default 1 s) and max polls (default 60). */
  progressIntervalMs?: number;
  progressMaxPolls?: number;
}

interface CAttachment { id: number; display_name?: string; filename?: string; "content-type"?: string; url?: string }
interface CSubmission {
  id: number; user_id: number; workflow_state?: string; late?: boolean; attachments?: CAttachment[]; body?: string | null;
  url?: string | null; score?: number | null; submitted_at?: string | null; submission_type?: string | null;
}
interface CAssignment { id: number; name: string; description?: string | null; points_possible?: number | null; due_at?: string | null; html_url?: string }
interface CProgress { id: number; workflow_state: "queued" | "running" | "completed" | "failed"; message?: string | null; url?: string }

const STATE: Record<string, LmsSubmissionState> = {
  unsubmitted: "unsubmitted", submitted: "turned_in", pending_review: "turned_in", graded: "graded",
};

/** Normalizes what a teacher typed ("school", "school.instructure.com", "https://canvas.school.edu/") to an origin. */
export function canvasOrigin(domain: string): string {
  let raw = domain.trim().toLowerCase();
  if (!raw) throw new LmsError("canvas", "invalid", "Canvas domain is empty");
  if (!raw.includes("://")) raw = `https://${raw}`;
  const u = new URL(raw);
  let host = u.hostname;
  if (!host.includes(".")) host += ".instructure.com";
  if (!/^[a-z0-9.-]+$/.test(host)) throw new LmsError("canvas", "invalid", `Not a Canvas domain: ${domain}`);
  return `https://${host}${u.port && u.port !== "443" ? `:${u.port}` : ""}`;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export class CanvasAdapter implements LmsAdapter {
  readonly provider = "canvas" as const;
  private http: LmsHttp;
  private api: string;
  private origin: string;
  private pageSize: number;
  private sleep: (ms: number) => Promise<void>;

  constructor(private o: CanvasOptions) {
    this.http = new LmsHttp({
      ...o, provider: "canvas",
      isThrottle: (_res, body) => /rate limit exceeded/i.test(body),
    });
    const base = o.baseUrl.replace(/\/$/, "");
    this.api = `${base}/api/v1`;
    this.origin = new URL(base).origin;
    this.pageSize = o.pageSize ?? 100;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async all<T>(path: string, params: Array<[string, string]> = []): Promise<T[]> {
    const q = new URLSearchParams([...params, ["per_page", String(this.pageSize)]]);
    let url: string | null = `${this.api}${path}?${q}`;
    const out: T[] = [];
    for (let page = 0; url && page < 500; page++) {
      const { data, res }: { data: T[]; res: Response } = await this.http.json<T[]>(url);
      out.push(...data);
      url = nextLink(res.headers.get("link"));
      // Only follow pagination on the same Canvas host (never send the token elsewhere).
      if (url && new URL(url).origin !== this.origin) throw new LmsError("canvas", "upstream", "Canvas pagination pointed to another host");
    }
    return out;
  }

  async courses(): Promise<LmsCourse[]> {
    const rows = await this.all<{ id: number; name: string; course_code?: string; total_students?: number }>("/courses", [
      ["enrollment_type", "teacher"], ["state[]", "available"], ["state[]", "unpublished"], ["include[]", "total_students"],
    ]);
    return rows.map((c) => ({
      id: String(c.id), name: c.name, section: c.course_code ?? null, url: `${this.origin}/courses/${c.id}`,
      ...(c.total_students !== undefined ? { studentCount: c.total_students } : {}),
    }));
  }

  async roster(courseId: string): Promise<LmsStudent[]> {
    const rows = await this.all<{ id: number; name: string; email?: string | null; login_id?: string | null }>(
      `/courses/${enc(courseId)}/users`, [["enrollment_type[]", "student"], ["include[]", "email"]]);
    // Email is only returned when the token's user may see it; login_id is often the email.
    return rows.map((u) => ({
      id: String(u.id), name: u.name,
      email: u.email ?? (u.login_id && u.login_id.includes("@") ? u.login_id : null),
    }));
  }

  async listCoursework(courseId: string): Promise<LmsCoursework[]> {
    return (await this.all<CAssignment>(`/courses/${enc(courseId)}/assignments`, [["order_by", "due_at"]])).map((a) => this.assignment(a));
  }

  async createCoursework(courseId: string, input: NewCoursework): Promise<LmsCoursework> {
    let description = input.description ? `<p>${esc(input.description).replace(/\n/g, "<br>")}</p>` : "";
    if (input.materials?.length) {
      description += `<ul>${input.materials.map((m) => `<li><a href="${esc(m.url)}">${esc(m.title ?? m.url)}</a></li>`).join("")}</ul>`;
    }
    const { data } = await this.http.json<CAssignment>(`${this.api}/courses/${enc(courseId)}/assignments`, {
      method: "POST",
      body: { assignment: {
        name: input.title, description, points_possible: input.maxPoints, due_at: input.dueAt ?? null,
        submission_types: ["online_upload", "online_text_entry"], grading_type: "points", published: true,
      } },
    });
    return this.assignment(data);
  }

  async listSubmissions(courseId: string, courseworkId: string): Promise<LmsSubmission[]> {
    const rows = await this.all<CSubmission>(`/courses/${enc(courseId)}/assignments/${enc(courseworkId)}/submissions`, [
      ["include[]", "user"], ["include[]", "submission_comments"], ["include[]", "rubric_assessment"],
    ]);
    return rows.map((s) => ({
      id: String(s.user_id), userId: String(s.user_id), state: STATE[s.workflow_state ?? ""] ?? "unsubmitted", late: !!s.late,
      attachments: (s.attachments ?? []).map((a) => {
        const name = a.display_name ?? a.filename ?? `file-${a.id}`;
        return { ref: `file:${a.id}`, name, mime: a["content-type"] ?? mimeFromName(name) };
      }),
      ...(s.body ? { text: s.body } : {}),
      ...(s.url ? { links: [s.url] } : {}),
      grade: s.score ?? null, submittedAt: s.submitted_at ?? null,
    }));
  }

  async downloadAttachment(ref: string): Promise<LmsDownload> {
    const m = /^file:(\d+)$/.exec(ref);
    if (!m) throw new LmsError("canvas", "invalid", `Not a Canvas attachment ref: ${ref}`);
    const { data: f } = await this.http.json<{ id: number; display_name?: string; filename?: string; "content-type"?: string; url: string }>(
      `${this.api}/files/${m[1]}`);
    // Canvas download URLs carry a verifier and often redirect to a file store on another host: follow redirects by
    // hand and only send the token to the Canvas host.
    let url = new URL(f.url, this.origin).toString();
    let res: Response | null = null;
    for (let hop = 0; hop < 5; hop++) {
      const same = new URL(url).origin === this.origin;
      res = await this.http.raw(url, { headers: { accept: "*/*" }, redirect: "manual" }, same);
      const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!loc) break;
      await res.body?.cancel().catch(() => {});
      url = new URL(loc, url).toString();
    }
    if (!res || !res.ok) throw new LmsError("canvas", "upstream", `Canvas file download failed (${res?.status})`, res?.status);
    const name = f.display_name ?? filenameFrom(res.headers.get("content-disposition")) ?? f.filename ?? `file-${f.id}`;
    return { bytes: Buffer.from(await res.arrayBuffer()), mime: f["content-type"] ?? res.headers.get("content-type") ?? mimeFromName(name), name };
  }

  private gradeBody(g: LmsGrade) {
    const posted = g.assigned ?? g.draft;
    const rubric = g.rubric && Object.keys(g.rubric).length
      ? Object.fromEntries(Object.entries(g.rubric).map(([k, v]) => [k, {
        ...(v.points !== undefined ? { points: v.points } : {}), ...(v.ratingId ? { rating_id: v.ratingId } : {}), ...(v.comments ? { comments: v.comments } : {}),
      }]))
      : undefined;
    return { posted, rubric };
  }

  async postGrade(courseId: string, courseworkId: string, submissionId: string, g: LmsGrade): Promise<LmsGradeResult> {
    const { posted, rubric } = this.gradeBody(g);
    const body: Record<string, unknown> = {};
    if (posted !== undefined) body.submission = { posted_grade: String(posted) };
    if (g.comment) body.comment = { text_comment: g.comment };
    if (rubric) body.rubric_assessment = rubric;
    if (!Object.keys(body).length) return { commentPosted: false, rubricPosted: false };
    await this.http.json(`${this.api}/courses/${enc(courseId)}/assignments/${enc(courseworkId)}/submissions/${enc(submissionId)}`, { method: "PUT", body });
    return { commentPosted: !!g.comment, rubricPosted: !!rubric };
  }

  async postGrades(courseId: string, courseworkId: string, grades: Array<{ submissionId: string; grade: LmsGrade }>): Promise<LmsGradeResult> {
    if (!grades.length) return { commentPosted: false, rubricPosted: false };
    const grade_data: Record<string, Record<string, unknown>> = {};
    for (const { submissionId, grade } of grades) {
      const { posted, rubric } = this.gradeBody(grade);
      grade_data[submissionId] = {
        ...(posted !== undefined ? { posted_grade: String(posted) } : {}),
        ...(grade.comment ? { text_comment: grade.comment } : {}),
        ...(rubric ? { rubric_assessment: rubric } : {}),
      };
    }
    const { data: p0 } = await this.http.json<CProgress>(
      `${this.api}/courses/${enc(courseId)}/assignments/${enc(courseworkId)}/submissions/update_grades`, { method: "POST", body: { grade_data } });
    await this.waitProgress(p0);
    return { commentPosted: grades.some((g) => !!g.grade.comment), rubricPosted: grades.some((g) => !!g.grade.rubric && Object.keys(g.grade.rubric).length > 0) };
  }

  private async waitProgress(p: CProgress): Promise<void> {
    const max = this.o.progressMaxPolls ?? 60;
    for (let i = 0; ; i++) {
      if (p.workflow_state === "completed") return;
      if (p.workflow_state === "failed") throw new LmsError("canvas", "upstream", `Canvas bulk grading failed: ${p.message ?? "unknown error"}`);
      if (i >= max) throw new LmsError("canvas", "upstream", "Canvas bulk grading did not finish in time; check the gradebook");
      await this.sleep(this.o.progressIntervalMs ?? 1000);
      p = (await this.http.json<CProgress>(`${this.api}/progress/${p.id}`)).data;
    }
  }

  /** Canvas has no "return": students see grades per the assignment's posting policy. */
  async returnSubmission(): Promise<void> {}

  private assignment(a: CAssignment): LmsCoursework {
    return {
      id: String(a.id), title: a.name, description: a.description ?? null, maxPoints: a.points_possible ?? null, dueAt: a.due_at ?? null,
      url: a.html_url ?? null, passback: true,
    };
  }
}

const enc = encodeURIComponent;

/** `<https://…?page=2>; rel="next", <…>; rel="last"` → the next URL. */
export function nextLink(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(",")) {
    const m = /<([^>]+)>\s*;\s*rel="?([^";]+)"?/.exec(part.trim());
    if (m && m[2]!.split(/\s+/).includes("next")) return m[1]!;
  }
  return null;
}
