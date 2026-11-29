// Google Classroom REST v1 adapter (research doc §3.1). Drive attachments come through the Drive API v3
// (drive.readonly, already on the Google connection); Google Docs/Sheets/Slides are exported as PDF.
//
// Gotchas handled here:
// - Grades can only be patched on coursework created by our Cloud project; otherwise 403 "@ProjectPermissionDenied"
//   → LmsPassbackNotAllowed. Coursework created through `createCoursework` is ours (`associatedWithDeveloper`).
// - draftGrade is always set together with assignedGrade (setting only assignedGrade confuses the Classroom UI).
// - Grades become visible to the student only after `:return`.
// - No API for private comments; rubric grades are read-only. Both are reported back as not posted.
import { filenameFrom, httpError, LmsHttp, mimeFromName, type HttpOptions } from "./http";
import {
  LmsError, LmsPassbackNotAllowed, type LmsAdapter, type LmsAttachment, type LmsCourse, type LmsCoursework, type LmsDownload,
  type LmsGrade, type LmsGradeResult, type LmsStudent, type LmsSubmission, type LmsSubmissionState, type NewCoursework,
} from "./types";

export interface ClassroomOptions extends Omit<HttpOptions, "provider"> {
  /** Default https://classroom.googleapis.com/v1 */
  classroomBase?: string;
  /** Default https://www.googleapis.com/drive/v3 */
  driveBase?: string;
  pageSize?: number;
}

interface GDate { year: number; month: number; day: number }
interface GTime { hours?: number; minutes?: number }
interface GCourseWork {
  id: string; title: string; description?: string; maxPoints?: number; dueDate?: GDate; dueTime?: GTime;
  alternateLink?: string; associatedWithDeveloper?: boolean;
}
interface GAttachment {
  driveFile?: { id: string; title?: string; alternateLink?: string };
  link?: { url: string; title?: string }; youTubeVideo?: { alternateLink?: string }; form?: { formUrl?: string };
}
interface GSubmission {
  id: string; userId: string; state?: string; late?: boolean; assignedGrade?: number; draftGrade?: number; updateTime?: string;
  assignmentSubmission?: { attachments?: GAttachment[] }; shortAnswerSubmission?: { answer?: string };
  submissionHistory?: Array<{ stateHistory?: { state?: string; stateTimestamp?: string } }>;
}

const STATE: Record<string, LmsSubmissionState> = {
  NEW: "new", CREATED: "new", TURNED_IN: "turned_in", RETURNED: "returned", RECLAIMED_BY_STUDENT: "reclaimed",
};
/** Google Workspace editor types → PDF export. */
const EXPORTABLE = /^application\/vnd\.google-apps\.(document|spreadsheet|presentation|drawing)$/;

function dueIso(d?: GDate, t?: GTime): string | null {
  if (!d) return null;
  return new Date(Date.UTC(d.year, d.month - 1, d.day, t?.hours ?? 23, t?.minutes ?? 59)).toISOString();
}

export class ClassroomAdapter implements LmsAdapter {
  readonly provider = "classroom" as const;
  private http: LmsHttp;
  private base: string;
  private drive: string;
  private pageSize: number;

  constructor(o: ClassroomOptions) {
    this.http = new LmsHttp({ ...o, provider: "classroom" });
    this.base = (o.classroomBase ?? "https://classroom.googleapis.com/v1").replace(/\/$/, "");
    this.drive = (o.driveBase ?? "https://www.googleapis.com/drive/v3").replace(/\/$/, "");
    this.pageSize = o.pageSize ?? 100;
  }

  private async all<T>(path: string, key: string, params: Record<string, string> = {}): Promise<T[]> {
    const out: T[] = [];
    let pageToken: string | undefined;
    do {
      const q = new URLSearchParams({ ...params, pageSize: String(this.pageSize), ...(pageToken ? { pageToken } : {}) });
      const { data } = await this.http.json<Record<string, unknown> & { nextPageToken?: string }>(`${this.base}${path}?${q}`);
      out.push(...((data[key] as T[] | undefined) ?? []));
      pageToken = data.nextPageToken || undefined;
    } while (pageToken);
    return out;
  }

  async courses(): Promise<LmsCourse[]> {
    const rows = await this.all<{ id: string; name: string; section?: string; alternateLink?: string }>(
      "/courses", "courses", { teacherId: "me", courseStates: "ACTIVE" });
    return rows.map((c) => ({ id: c.id, name: c.name, section: c.section ?? null, url: c.alternateLink ?? null }));
  }

  async roster(courseId: string): Promise<LmsStudent[]> {
    const rows = await this.all<{ userId: string; profile?: { name?: { fullName?: string }; emailAddress?: string } }>(
      `/courses/${enc(courseId)}/students`, "students");
    return rows.map((s) => ({ id: s.userId, email: s.profile?.emailAddress ?? null, name: s.profile?.name?.fullName ?? s.profile?.emailAddress ?? s.userId }));
  }

  async listCoursework(courseId: string): Promise<LmsCoursework[]> {
    const rows = await this.all<GCourseWork>(`/courses/${enc(courseId)}/courseWork`, "courseWork", { orderBy: "updateTime desc" });
    return rows.map(cw);
  }

  async createCoursework(courseId: string, input: NewCoursework): Promise<LmsCoursework> {
    const body: Record<string, unknown> = {
      title: input.title, description: input.description ?? "", maxPoints: input.maxPoints, workType: "ASSIGNMENT", state: "PUBLISHED",
    };
    if (input.dueAt) {
      const d = new Date(input.dueAt);
      if (Number.isNaN(d.getTime())) throw new LmsError("classroom", "invalid", "dueAt is not a valid date");
      body.dueDate = { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
      body.dueTime = { hours: d.getUTCHours(), minutes: d.getUTCMinutes() };
    }
    if (input.materials?.length) body.materials = input.materials.map((m) => ({ link: { url: m.url, ...(m.title ? { title: m.title } : {}) } }));
    const { data } = await this.http.json<GCourseWork>(`${this.base}/courses/${enc(courseId)}/courseWork`, { method: "POST", body });
    return cw(data);
  }

  async listSubmissions(courseId: string, courseworkId: string): Promise<LmsSubmission[]> {
    const rows = await this.all<GSubmission>(`/courses/${enc(courseId)}/courseWork/${enc(courseworkId)}/studentSubmissions`, "studentSubmissions");
    return rows.map((s) => {
      const attachments: LmsAttachment[] = [];
      const links: string[] = [];
      for (const a of s.assignmentSubmission?.attachments ?? []) {
        if (a.driveFile?.id) {
          const name = a.driveFile.title ?? a.driveFile.id;
          attachments.push({ ref: `drive:${a.driveFile.id}`, name, mime: mimeFromName(name) });
        } else if (a.link?.url) links.push(a.link.url);
        else if (a.youTubeVideo?.alternateLink) links.push(a.youTubeVideo.alternateLink);
        else if (a.form?.formUrl) links.push(a.form.formUrl);
      }
      const turnedIn = s.submissionHistory?.map((h) => h.stateHistory).filter((h) => h?.state === "TURNED_IN").at(-1)?.stateTimestamp;
      return {
        id: s.id, userId: s.userId, state: STATE[s.state ?? "NEW"] ?? "new", late: !!s.late, attachments,
        ...(s.shortAnswerSubmission?.answer ? { text: s.shortAnswerSubmission.answer } : {}),
        ...(links.length ? { links } : {}),
        grade: s.assignedGrade ?? null,
        submittedAt: turnedIn ?? (s.state === "TURNED_IN" ? s.updateTime ?? null : null),
      };
    });
  }

  async downloadAttachment(ref: string): Promise<LmsDownload> {
    const m = /^drive:([A-Za-z0-9_-]+)$/.exec(ref);
    if (!m) throw new LmsError("classroom", "invalid", `Not a Classroom attachment ref: ${ref}`);
    const id = m[1]!;
    const { data: meta } = await this.http.json<{ id: string; name: string; mimeType: string }>(
      `${this.drive}/files/${id}?fields=id,name,mimeType&supportsAllDrives=true`);
    const exporting = EXPORTABLE.test(meta.mimeType);
    if (meta.mimeType.startsWith("application/vnd.google-apps.") && !exporting)
      throw new LmsError("classroom", "invalid", `${meta.name} is a Google ${meta.mimeType.split(".").pop()} and can't be downloaded`);
    const url = exporting
      ? `${this.drive}/files/${id}/export?mimeType=${encodeURIComponent("application/pdf")}`
      : `${this.drive}/files/${id}?alt=media&supportsAllDrives=true`;
    const res = await this.http.raw(url, { headers: { accept: "*/*" } });
    if (!res.ok) throw httpError("classroom", res.status, await res.text());
    const bytes = Buffer.from(await res.arrayBuffer());
    const name = exporting ? `${meta.name.replace(/\.pdf$/i, "")}.pdf` : (filenameFrom(res.headers.get("content-disposition")) ?? meta.name);
    const mime = exporting ? "application/pdf" : (meta.mimeType || res.headers.get("content-type") || mimeFromName(name));
    return { bytes, mime, name };
  }

  async postGrade(courseId: string, courseworkId: string, submissionId: string, g: LmsGrade): Promise<LmsGradeResult> {
    const body: Record<string, number> = {};
    const mask: string[] = [];
    const draft = g.draft ?? g.assigned;
    if (draft !== undefined) { body.draftGrade = draft; mask.push("draftGrade"); }
    if (g.assigned !== undefined) { body.assignedGrade = g.assigned; mask.push("assignedGrade"); }
    if (mask.length) {
      const url = `${this.base}/courses/${enc(courseId)}/courseWork/${enc(courseworkId)}/studentSubmissions/${enc(submissionId)}`
        + `?updateMask=${mask.join(",")}`;
      await this.http.json(url, { method: "PATCH", body }, passbackError);
    }
    return { commentPosted: false, rubricPosted: false };
  }

  async postGrades(courseId: string, courseworkId: string, grades: Array<{ submissionId: string; grade: LmsGrade }>): Promise<LmsGradeResult> {
    for (const g of grades) await this.postGrade(courseId, courseworkId, g.submissionId, g.grade);
    return { commentPosted: false, rubricPosted: false };
  }

  async returnSubmission(courseId: string, courseworkId: string, submissionId: string): Promise<void> {
    await this.http.json(
      `${this.base}/courses/${enc(courseId)}/courseWork/${enc(courseworkId)}/studentSubmissions/${enc(submissionId)}:return`,
      { method: "POST", body: {} }, passbackError);
  }
}

const enc = encodeURIComponent;

function cw(c: GCourseWork): LmsCoursework {
  return {
    id: c.id, title: c.title, description: c.description ?? null, maxPoints: c.maxPoints ?? null, dueAt: dueIso(c.dueDate, c.dueTime),
    url: c.alternateLink ?? null, passback: !!c.associatedWithDeveloper,
  };
}

function passbackError(res: Response, body: string): void {
  if (res.status === 403 && /ProjectPermissionDenied/i.test(body)) throw new LmsPassbackNotAllowed();
}
