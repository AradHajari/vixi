// Fake Google Classroom (+ Drive, + Google token endpoint) and Canvas HTTP APIs for LMS adapter tests and demos
// (docs/education/CONTRACT.md §2.5). In memory. Never use in production.
//
// Paths (under `prefix`, "" standalone, "/lms" inside the mock-api control server):
//   POST /google/token                                   refresh_token | authorization_code (mock-code) → access token
//   /classroom/v1/courses[/:id/students|/courseWork[/:cw/studentSubmissions[/:id[:return]]]]
//   /drive/v3/files/:id[?alt=media] · /drive/v3/files/:id/export?mimeType=application/pdf
//   /canvas/api/v1/courses[/:id/users|/assignments[/:a/submissions[/:user_id|/update_grades]]] · /progress/:id · /files/:id
//   /canvas/files/:id/download?verifier=… → 302 → /filestore/:id?sig=…
//   POST /_mock/reset · POST /_mock/turn-in {provider, courseId, courseworkId}
//
// Seed: "Period 3 Algebra" (Classroom c-alg3, Canvas 101) with 6 students and a "Quadratics quiz" with 6 turned-in
// submissions carrying PDF/PNG attachments (Classroom: one is a Google Doc, exported as PDF). The seeded Classroom
// coursework was made in the Classroom UI (associatedWithDeveloper=false), so grade patches answer 403
// ProjectPermissionDenied; coursework created through the API is ours and gradable.
import http from "node:http";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { chartPng, samplePdf } from "./files";

export const LMS_MOCK_TOKENS = {
  classroom: "mock-classroom-token", canvas: "mock-canvas-token", refresh: "mock-refresh-token", /** authorization code the token endpoint accepts */ code: "mock-code",
} as const;
/** Scopes the fake Google token endpoint reports as granted (Classroom + Drive read, like a full google_classroom consent). */
const GOOGLE_GRANT = ["openid", "email", "classroom.courses.readonly", "classroom.rosters.readonly", "classroom.coursework.students",
  "classroom.coursework.me", "classroom.profile.emails", "drive.readonly"].map((s) => (s.includes(".") ? `https://www.googleapis.com/auth/${s}` : s)).join(" ");

const STUDENTS = [
  ["Ava Chen", "ava.chen"], ["Liam Patel", "liam.patel"], ["Sofia Garcia", "sofia.garcia"],
  ["Noah Kim", "noah.kim"], ["Mia Johnson", "mia.johnson"], ["Ethan Brown", "ethan.brown"],
] as const;

export interface DriveFile { id: string; name: string; mimeType: string; data: Buffer }
export interface GCourse { id: string; name: string; section: string; ownerId: string; courseState: string; alternateLink: string }
export interface GStudent { courseId: string; userId: string; profile: { id: string; name: { fullName: string }; emailAddress: string } }
export interface GCourseWork {
  courseId: string; id: string; title: string; description?: string; maxPoints?: number; workType: string; state: string;
  dueDate?: { year: number; month: number; day: number }; dueTime?: { hours?: number; minutes?: number };
  alternateLink: string; associatedWithDeveloper: boolean; materials?: unknown[]; creationTime: string; updateTime: string;
}
export interface GSubmission {
  courseId: string; courseWorkId: string; id: string; userId: string; state: string; late: boolean;
  draftGrade?: number; assignedGrade?: number; updateTime: string;
  assignmentSubmission: { attachments: Array<{ driveFile?: { id: string; title: string; alternateLink: string }; link?: { url: string } }> };
}
export interface CFile { id: number; display_name: string; filename: string; "content-type": string; size: number; data: Buffer }
export interface CSubmission {
  id: number; assignment_id: number; user_id: number; workflow_state: string; late: boolean; submitted_at: string | null;
  score: number | null; grade: string | null; body: string | null; attachment_ids: number[];
  submission_comments: Array<{ id: number; comment: string; author_id: number }>; rubric_assessment: Record<string, unknown> | null;
}
export interface CAssignment {
  id: number; course_id: number; name: string; description: string; points_possible: number; due_at: string | null;
  submission_types: string[]; published: boolean; rubric?: Array<{ id: string; description: string; points: number }>;
}
export interface CProgress { id: number; workflow_state: "queued" | "running" | "completed" | "failed"; polls: number; apply: () => void; message: string | null }

export interface LmsFakeOptions {
  /** Path prefix the fake is mounted under ("" standalone, "/lms" in the mock-api server). */
  prefix?: string;
  /** Default page size when the client doesn't send one (Classroom pageSize / Canvas per_page). */
  defaultPageSize?: number;
  /** Progress polls before a Canvas bulk grade job completes (default 2). */
  progressPolls?: number;
}

export interface FailRule { method?: string; path: RegExp; status: number; times: number; retryAfter?: number; body?: unknown }

export function createLmsFake(opts: LmsFakeOptions = {}) {
  const prefix = (opts.prefix ?? "").replace(/\/$/, "");
  const defaultPage = opts.defaultPageSize ?? 30;
  const progressPolls = opts.progressPolls ?? 2;

  let tokens = new Set<string>();
  let failRules: FailRule[] = [];
  const requests: Array<{ method: string; path: string; auth: string | null }> = [];
  const st = {
    g: { courses: [] as GCourse[], students: [] as GStudent[], courseWork: [] as GCourseWork[], submissions: [] as GSubmission[], files: new Map<string, DriveFile>() },
    c: { courses: [] as Array<{ id: number; name: string; course_code: string }>, users: [] as Array<{ id: number; name: string; email: string | null; login_id: string; course_ids: number[] }>,
      assignments: [] as CAssignment[], submissions: [] as CSubmission[], files: new Map<number, CFile>(), progress: new Map<number, CProgress>() },
    seq: 1000,
  };
  const now = () => new Date().toISOString();

  function seed() {
    tokens = new Set([LMS_MOCK_TOKENS.classroom, LMS_MOCK_TOKENS.canvas]);
    failRules = [];
    requests.length = 0;
    st.seq = 1000;
    Object.assign(st.g, { courses: [], students: [], courseWork: [], submissions: [], files: new Map() });
    Object.assign(st.c, { courses: [], users: [], assignments: [], submissions: [], files: new Map(), progress: new Map() });
    const pdf = (who: string) => samplePdf(`Quadratics quiz - ${who}`);
    const png = chartPng(48, 32);

    // ---- Classroom
    const courses: Array<[string, string, string]> = [["c-alg3", "Period 3 Algebra", "Period 3"], ["c-geo5", "Period 5 Geometry", "Period 5"], ["c-calc", "AP Calculus", "Period 1"]];
    for (const [id, name, section] of courses) {
      st.g.courses.push({ id, name, section, ownerId: "t-1", courseState: "ACTIVE", alternateLink: `https://classroom.google.com/c/${id}` });
    }
    st.g.courses.push({ id: "c-old", name: "Algebra (2025)", section: "Archived", ownerId: "t-1", courseState: "ARCHIVED", alternateLink: "https://classroom.google.com/c/c-old" });
    STUDENTS.forEach(([fullName, handle], i) => {
      st.g.students.push({ courseId: "c-alg3", userId: `s-${i + 1}`, profile: { id: `s-${i + 1}`, name: { fullName }, emailAddress: `${handle}@school.test` } });
    });
    const cw = gCourseWork("c-alg3", { title: "Quadratics quiz", description: "Solve problems 1-6. Show your work.", maxPoints: 20 }, false, "cw-quad");
    cw.dueDate = { year: 2026, month: 10, day: 20 }; cw.dueTime = { hours: 23, minutes: 59 };
    STUDENTS.forEach(([fullName], i) => {
      const fid = `drv-${i + 1}`;
      const kind = i === 2 ? "gdoc" : i % 3 === 1 ? "png" : "pdf";
      const file: DriveFile = kind === "gdoc"
        ? { id: fid, name: `${fullName} - Quadratics`, mimeType: "application/vnd.google-apps.document", data: Buffer.alloc(0) }
        : kind === "png"
          ? { id: fid, name: `${fullName.split(" ")[0]}-page1.png`, mimeType: "image/png", data: png }
          : { id: fid, name: `${fullName.split(" ")[0]}-quadratics.pdf`, mimeType: "application/pdf", data: pdf(fullName) };
      st.g.files.set(fid, file);
      st.g.submissions.push({
        courseId: "c-alg3", courseWorkId: cw.id, id: `sub-${i + 1}`, userId: `s-${i + 1}`, state: "TURNED_IN", late: i === 4, updateTime: now(),
        assignmentSubmission: { attachments: [{ driveFile: { id: fid, title: file.name, alternateLink: `https://drive.google.com/file/d/${fid}` } }] },
      });
    });
    st.g.files.set("drv-form", { id: "drv-form", name: "Quiz form", mimeType: "application/vnd.google-apps.form", data: Buffer.alloc(0) });

    // ---- Canvas
    st.c.courses.push({ id: 101, name: "Period 3 Algebra", course_code: "ALG-P3" }, { id: 102, name: "Period 5 Geometry", course_code: "GEO-P5" });
    STUDENTS.forEach(([name, handle], i) => {
      // One student hides their email (Canvas returns null); their login_id is still an email.
      st.c.users.push({ id: 201 + i, name, email: i === 5 ? null : `${handle}@school.test`, login_id: i === 5 ? `${handle}@school.test` : handle, course_ids: [101] });
    });
    st.c.users.push({ id: 299, name: "Ms. Rivera", email: "rivera@school.test", login_id: "rivera", course_ids: [] });
    st.c.assignments.push({
      id: 301, course_id: 101, name: "Quadratics quiz", description: "<p>Solve problems 1-6. Show your work.</p>", points_possible: 20,
      due_at: "2026-10-20T23:59:00Z", submission_types: ["online_upload"], published: true,
      rubric: [{ id: "_c1", description: "Method", points: 10 }, { id: "_c2", description: "Answer", points: 10 }],
    });
    STUDENTS.forEach(([name], i) => {
      const id = 401 + i;
      const isPng = i % 3 === 1;
      const first = name.split(" ")[0]!;
      const data = isPng ? png : pdf(name);
      st.c.files.set(id, { id, display_name: isPng ? `${first}-page1.png` : `${first}-quadratics.pdf`, filename: isPng ? `${first.toLowerCase()}-page1.png` : `${first.toLowerCase()}-quadratics.pdf`,
        "content-type": isPng ? "image/png" : "application/pdf", size: data.length, data });
      st.c.submissions.push({
        id: 501 + i, assignment_id: 301, user_id: 201 + i, workflow_state: "submitted", late: i === 4, submitted_at: "2026-10-19T18:00:00Z",
        score: null, grade: null, body: null, attachment_ids: [id], submission_comments: [], rubric_assessment: null,
      });
    });
  }

  function gCourseWork(courseId: string, b: Record<string, unknown>, ours: boolean, id = `cw-${++st.seq}`): GCourseWork {
    const c: GCourseWork = {
      courseId, id, title: String(b.title ?? ""), description: b.description as string | undefined, maxPoints: b.maxPoints as number | undefined,
      workType: String(b.workType ?? "ASSIGNMENT"), state: String(b.state ?? "PUBLISHED"), alternateLink: `https://classroom.google.com/c/${courseId}/a/${id}`,
      associatedWithDeveloper: ours, materials: b.materials as unknown[] | undefined, creationTime: now(), updateTime: now(),
      ...(b.dueDate ? { dueDate: b.dueDate as GCourseWork["dueDate"] } : {}), ...(b.dueTime ? { dueTime: b.dueTime as GCourseWork["dueTime"] } : {}),
    };
    st.g.courseWork.push(c);
    return c;
  }

  /** Students hand in work for a coursework item (demo/test helper: Classroom creates CREATED rows for new work). */
  function turnIn(provider: "classroom" | "canvas", courseId: string, courseworkId: string) {
    const png = chartPng(48, 32);
    if (provider === "classroom") {
      for (const s of st.g.submissions.filter((x) => x.courseId === courseId && x.courseWorkId === courseworkId && x.state !== "TURNED_IN")) {
        const fid = `drv-${++st.seq}`;
        st.g.files.set(fid, { id: fid, name: `${s.userId}-work.png`, mimeType: "image/png", data: png });
        s.state = "TURNED_IN"; s.updateTime = now();
        s.assignmentSubmission.attachments = [{ driveFile: { id: fid, title: `${s.userId}-work.png`, alternateLink: `https://drive.google.com/file/d/${fid}` } }];
      }
    } else {
      for (const s of st.c.submissions.filter((x) => x.assignment_id === Number(courseworkId) && x.workflow_state === "unsubmitted")) {
        const fid = ++st.seq;
        st.c.files.set(fid, { id: fid, display_name: `work-${s.user_id}.png`, filename: `work-${s.user_id}.png`, "content-type": "image/png", size: png.length, data: png });
        Object.assign(s, { workflow_state: "submitted", submitted_at: now(), attachment_ids: [fid] });
      }
    }
  }

  // ---------- http helpers
  const send = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };
  const gErr = (res: http.ServerResponse, code: number, status: string, message: string) => send(res, code, { error: { code, message, status } });
  const readBody = async (req: http.IncomingMessage): Promise<Record<string, unknown>> => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString();
    if (!raw) return {};
    if (String(req.headers["content-type"] ?? "").includes("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(raw));
    try { return JSON.parse(raw) as Record<string, unknown>; } catch { return {}; }
  };
  function page<T>(items: T[], size: number, token: string | null) {
    const start = Number(token ?? 0) || 0;
    const slice = items.slice(start, start + size);
    return { slice, next: start + size < items.length ? String(start + size) : null };
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
    if (!url.pathname.startsWith(`${prefix}/`)) return false;
    const p = url.pathname.slice(prefix.length);
    const m = req.method ?? "GET";
    const auth = typeof req.headers.authorization === "string" ? req.headers.authorization : null;
    requests.push({ method: m, path: p + url.search, auth });

    if (m === "POST" && p === "/_mock/reset") { seed(); send(res, 200, { ok: true }); return true; }
    if (m === "POST" && p === "/_mock/turn-in") {
      const b = await readBody(req);
      turnIn(b.provider === "canvas" ? "canvas" : "classroom", String(b.courseId), String(b.courseworkId));
      send(res, 200, { ok: true }); return true;
    }

    const rule = failRules.find((r) => r.times > 0 && (!r.method || r.method === m) && r.path.test(p));
    if (rule) {
      rule.times--;
      send(res, rule.status, rule.body ?? { error: { code: rule.status, message: "injected failure" } },
        rule.retryAfter !== undefined ? { "retry-after": String(rule.retryAfter) } : {});
      return true;
    }

    if (m === "POST" && p === "/google/token") {
      const b = await readBody(req);
      const code = b.grant_type === "authorization_code" && b.code === LMS_MOCK_TOKENS.code;
      if (!code && (b.grant_type !== "refresh_token" || b.refresh_token !== LMS_MOCK_TOKENS.refresh)) { send(res, 400, { error: "invalid_grant" }); return true; }
      const t = `mock-g-${randomBytes(6).toString("hex")}`;
      tokens.add(t);
      send(res, 200, {
        access_token: t, expires_in: 3599, token_type: "Bearer", scope: GOOGLE_GRANT,
        ...(code ? { refresh_token: LMS_MOCK_TOKENS.refresh } : {}),
      });
      return true;
    }

    // Canvas file store: no token, the signature is the credential (like inst-fs / S3).
    let mm = p.match(/^\/filestore\/(\d+)$/);
    if (m === "GET" && mm) {
      const f = st.c.files.get(Number(mm[1]));
      if (!f || url.searchParams.get("sig") !== `sig-${f.id}`) { send(res, 403, { message: "bad signature" }); return true; }
      res.writeHead(200, { "content-type": f["content-type"], "content-disposition": `attachment; filename="${f.filename}"`, "content-length": String(f.data.length) });
      res.end(f.data); return true;
    }
    mm = p.match(/^\/canvas\/files\/(\d+)\/download$/);
    if (m === "GET" && mm) {
      const f = st.c.files.get(Number(mm[1]));
      if (!f || url.searchParams.get("verifier") !== `v-${f.id}`) { send(res, 404, { errors: [{ message: "The specified resource does not exist." }] }); return true; }
      res.writeHead(302, { location: `${prefix}/filestore/${f.id}?sig=sig-${f.id}` }); res.end(); return true;
    }

    const bearer = auth?.startsWith("Bearer ") ? auth.slice(7) : null;
    if (p.startsWith("/classroom/") || p.startsWith("/drive/")) {
      if (!bearer || !tokens.has(bearer)) { gErr(res, 401, "UNAUTHENTICATED", "Request had invalid authentication credentials."); return true; }
      await classroom(req, res, url, p.startsWith("/drive/") ? p : p.slice("/classroom/v1".length), m, p.startsWith("/drive/"));
      return true;
    }
    if (p.startsWith("/canvas/api/v1/")) {
      if (!bearer || !tokens.has(bearer)) {
        send(res, 401, { errors: [{ message: "Invalid access token." }] }, { "www-authenticate": 'Bearer realm="canvas-lms"' }); return true;
      }
      await canvas(req, res, url, p.slice("/canvas/api/v1".length), m);
      return true;
    }
    send(res, 404, { error: { code: 404, message: `No fake for ${m} ${p}` } });
    return true;
  }

  // ---------- Google Classroom + Drive
  async function classroom(req: http.IncomingMessage, res: http.ServerResponse, url: URL, p: string, m: string, drive: boolean) {
    const q = url.searchParams;
    const size = Math.min(Number(q.get("pageSize")) || defaultPage, 1000);
    let mm: RegExpMatchArray | null;
    if (drive) {
      if (m === "GET" && (mm = p.match(/^\/drive\/v3\/files\/([^/]+)(\/export)?$/))) {
        const f = st.g.files.get(mm[1]!);
        if (!f) return gErr(res, 404, "NOT_FOUND", `File not found: ${mm[1]}.`);
        if (mm[2]) {
          if (!f.mimeType.startsWith("application/vnd.google-apps.") || f.mimeType.endsWith(".form")) return gErr(res, 403, "PERMISSION_DENIED", "Export only supports Docs Editors files.");
          if (q.get("mimeType") !== "application/pdf") return gErr(res, 400, "INVALID_ARGUMENT", "Unsupported export mimeType");
          const out = samplePdf(f.name);
          res.writeHead(200, { "content-type": "application/pdf", "content-length": String(out.length) }); res.end(out); return;
        }
        if (q.get("alt") === "media") {
          if (f.mimeType.startsWith("application/vnd.google-apps.")) return gErr(res, 403, "PERMISSION_DENIED", "Only files with binary content can be downloaded. Use Export with Docs Editors files.");
          res.writeHead(200, { "content-type": f.mimeType, "content-length": String(f.data.length) }); res.end(f.data); return;
        }
        return send(res, 200, { kind: "drive#file", id: f.id, name: f.name, mimeType: f.mimeType });
      }
      return gErr(res, 404, "NOT_FOUND", "Unknown Drive path");
    }
    if (m === "GET" && p === "/courses") {
      let rows = st.g.courses;
      if (q.get("courseStates")) rows = rows.filter((c) => q.getAll("courseStates").includes(c.courseState));
      const { slice, next } = page(rows, size, q.get("pageToken"));
      return send(res, 200, { courses: slice, ...(next ? { nextPageToken: next } : {}) });
    }
    if ((mm = p.match(/^\/courses\/([^/]+)(.*)$/))) {
      const course = st.g.courses.find((c) => c.id === decodeURIComponent(mm![1]!));
      if (!course) return gErr(res, 404, "NOT_FOUND", "Requested entity was not found.");
      const rest = mm[2]!;
      if (m === "GET" && rest === "/students") {
        const { slice, next } = page(st.g.students.filter((s) => s.courseId === course.id), size, q.get("pageToken"));
        return send(res, 200, { students: slice, ...(next ? { nextPageToken: next } : {}) });
      }
      if (rest === "/courseWork") {
        if (m === "GET") {
          const { slice, next } = page(st.g.courseWork.filter((c) => c.courseId === course.id).slice().reverse(), size, q.get("pageToken"));
          return send(res, 200, { courseWork: slice, ...(next ? { nextPageToken: next } : {}) });
        }
        if (m === "POST") {
          const b = await readBody(req);
          if (!b.title || !b.workType) return gErr(res, 400, "INVALID_ARGUMENT", "title and workType are required");
          if (b.dueTime && !b.dueDate) return gErr(res, 400, "INVALID_ARGUMENT", "dueTime requires dueDate");
          const c = gCourseWork(course.id, b, true);
          for (const s of st.g.students.filter((x) => x.courseId === course.id)) {
            st.g.submissions.push({ courseId: course.id, courseWorkId: c.id, id: `sub-${++st.seq}`, userId: s.userId, state: "CREATED", late: false, updateTime: now(), assignmentSubmission: { attachments: [] } });
          }
          return send(res, 200, c);
        }
      }
      if ((mm = rest.match(/^\/courseWork\/([^/]+)\/studentSubmissions(?:\/([^/:]+)(:return)?)?$/))) {
        const cwId = decodeURIComponent(mm[1]!);
        const cw = cwId === "-" ? null : st.g.courseWork.find((c) => c.courseId === course.id && c.id === cwId);
        if (cwId !== "-" && !cw) return gErr(res, 404, "NOT_FOUND", "Requested entity was not found.");
        if (!mm[2] && m === "GET") {
          const { slice, next } = page(st.g.submissions.filter((s) => s.courseId === course.id && (cwId === "-" || s.courseWorkId === cwId)), size, q.get("pageToken"));
          return send(res, 200, { studentSubmissions: slice, ...(next ? { nextPageToken: next } : {}) });
        }
        const sub = st.g.submissions.find((s) => s.courseId === course.id && s.courseWorkId === cwId && s.id === mm![2]);
        if (!sub || !cw) return gErr(res, 404, "NOT_FOUND", "Requested entity was not found.");
        const denied = () => gErr(res, 403, "PERMISSION_DENIED", "@ProjectPermissionDenied The Developer Console project is not permitted to make this request.");
        if (m === "PATCH" && !mm[3]) {
          const mask = (q.get("updateMask") ?? "").split(",").filter(Boolean);
          if (!mask.length || mask.some((f) => f !== "draftGrade" && f !== "assignedGrade")) return gErr(res, 400, "INVALID_ARGUMENT", "updateMask must name draftGrade and/or assignedGrade");
          if (!cw.associatedWithDeveloper) return denied();
          const b = await readBody(req);
          for (const f of mask) {
            const v = b[f];
            if (typeof v !== "number" || v < 0) return gErr(res, 400, "INVALID_ARGUMENT", `${f} must be a non-negative number`);
            (sub as unknown as Record<string, number>)[f] = v;
          }
          sub.updateTime = now();
          return send(res, 200, sub);
        }
        if (m === "POST" && mm[3]) {
          if (!cw.associatedWithDeveloper) return denied();
          sub.state = "RETURNED"; sub.updateTime = now();
          return send(res, 200, {});
        }
      }
    }
    return gErr(res, 404, "NOT_FOUND", `No fake for ${m} ${p}`);
  }

  // ---------- Canvas
  async function canvas(req: http.IncomingMessage, res: http.ServerResponse, url: URL, p: string, m: string) {
    const q = url.searchParams;
    const per = Math.min(Number(q.get("per_page")) || defaultPage, 100);
    const origin = `http://${req.headers.host ?? "127.0.0.1"}`;
    const notFound = () => send(res, 404, { errors: [{ message: "The specified resource does not exist." }] });
    const list = <T>(items: T[]) => {
      const pg = Math.max(1, Number(q.get("page")) || 1);
      const slice = items.slice((pg - 1) * per, pg * per);
      const link = (n: number, rel: string) => {
        const u = new URL(url.toString(), origin);
        const out = new URL(`${origin}${u.pathname}`);
        for (const [k, v] of q) if (k !== "page") out.searchParams.append(k, v);
        out.searchParams.set("page", String(n));
        return `<${out}>; rel="${rel}"`;
      };
      const last = Math.max(1, Math.ceil(items.length / per));
      const links = [link(pg, "current"), link(1, "first"), link(last, "last")];
      if (pg < last) links.push(link(pg + 1, "next"));
      if (pg > 1) links.push(link(pg - 1, "prev"));
      send(res, 200, slice, { link: links.join(",") });
    };
    const fileJson = (f: CFile) => ({
      id: f.id, display_name: f.display_name, filename: f.filename, "content-type": f["content-type"], size: f.size,
      url: `${origin}${prefix}/canvas/files/${f.id}/download?download_frd=1&verifier=v-${f.id}`,
    });
    const subJson = (s: CSubmission, includeUser: boolean) => ({
      id: s.id, assignment_id: s.assignment_id, user_id: s.user_id, workflow_state: s.workflow_state, late: s.late, submitted_at: s.submitted_at,
      score: s.score, grade: s.grade, body: s.body, submission_type: s.attachment_ids.length ? "online_upload" : null,
      attachments: s.attachment_ids.map((id) => st.c.files.get(id)).filter(Boolean).map((f) => fileJson(f!)),
      submission_comments: s.submission_comments, rubric_assessment: s.rubric_assessment,
      ...(includeUser ? { user: st.c.users.find((u) => u.id === s.user_id) } : {}),
    });
    const applyGrade = (a: CAssignment, s: CSubmission, g: { posted_grade?: unknown; text_comment?: unknown; rubric_assessment?: unknown }) => {
      if (g.posted_grade !== undefined && g.posted_grade !== null && g.posted_grade !== "") {
        const raw = String(g.posted_grade);
        const n = raw.endsWith("%") ? (Number(raw.slice(0, -1)) / 100) * a.points_possible : Number(raw);
        if (!Number.isFinite(n)) throw new Error(`bad posted_grade ${raw}`);
        s.score = n; s.grade = String(n); s.workflow_state = "graded";
      }
      if (typeof g.text_comment === "string" && g.text_comment) s.submission_comments.push({ id: ++st.seq, comment: g.text_comment, author_id: 299 });
      if (g.rubric_assessment && typeof g.rubric_assessment === "object") {
        const ids = new Set((a.rubric ?? []).map((r) => r.id));
        for (const k of Object.keys(g.rubric_assessment)) if (!ids.has(k)) throw new Error(`unknown rubric criterion ${k}`);
        s.rubric_assessment = { ...(s.rubric_assessment ?? {}), ...(g.rubric_assessment as Record<string, unknown>) };
      }
    };
    let mm: RegExpMatchArray | null;

    if (m === "GET" && p === "/courses") {
      if (q.get("enrollment_type") && q.get("enrollment_type") !== "teacher") return list([]);
      const inclStudents = q.getAll("include[]").includes("total_students");
      return list(st.c.courses.map((c) => ({ ...c, ...(inclStudents ? { total_students: st.c.users.filter((u) => u.course_ids.includes(c.id)).length } : {}) })));
    }
    if (m === "GET" && (mm = p.match(/^\/progress\/(\d+)$/))) {
      const pr = st.c.progress.get(Number(mm[1]));
      if (!pr) return notFound();
      pr.polls++;
      if (pr.workflow_state !== "completed" && pr.workflow_state !== "failed") {
        if (pr.polls >= progressPolls) {
          try { pr.apply(); pr.workflow_state = "completed"; } catch (e) { pr.workflow_state = "failed"; pr.message = (e as Error).message; }
        } else pr.workflow_state = "running";
      }
      return send(res, 200, { id: pr.id, workflow_state: pr.workflow_state, message: pr.message, completion: pr.workflow_state === "completed" ? 100 : 50, url: `${origin}${prefix}/canvas/api/v1/progress/${pr.id}` });
    }
    if (m === "GET" && (mm = p.match(/^\/files\/(\d+)$/))) {
      const f = st.c.files.get(Number(mm[1]));
      return f ? send(res, 200, fileJson(f)) : notFound();
    }
    if (!(mm = p.match(/^\/courses\/(\d+)(.*)$/))) return notFound();
    const course = st.c.courses.find((c) => c.id === Number(mm![1]));
    if (!course) return notFound();
    const rest = mm[2]!;
    if (m === "GET" && rest === "/users") {
      const roles = q.getAll("enrollment_type[]");
      if (roles.length && !roles.includes("student")) return list([]);
      return list(st.c.users.filter((u) => u.course_ids.includes(course.id)).map((u) => ({ id: u.id, name: u.name, sortable_name: u.name.split(" ").reverse().join(", "), login_id: u.login_id, ...(u.email ? { email: u.email } : {}) })));
    }
    if (rest === "/assignments") {
      if (m === "GET") return list(st.c.assignments.filter((a) => a.course_id === course.id).map((a) => ({ ...a, html_url: `${origin}/courses/${course.id}/assignments/${a.id}` })));
      if (m === "POST") {
        const b = (await readBody(req)).assignment as Record<string, unknown> | undefined;
        if (!b?.name) return send(res, 400, { errors: { name: [{ message: "name is required" }] } });
        const a: CAssignment = {
          id: ++st.seq, course_id: course.id, name: String(b.name), description: String(b.description ?? ""), points_possible: Number(b.points_possible ?? 0),
          due_at: (b.due_at as string | null) ?? null, submission_types: (b.submission_types as string[]) ?? ["none"], published: !!b.published,
        };
        st.c.assignments.push(a);
        for (const u of st.c.users.filter((x) => x.course_ids.includes(course.id))) {
          st.c.submissions.push({ id: ++st.seq, assignment_id: a.id, user_id: u.id, workflow_state: "unsubmitted", late: false, submitted_at: null, score: null, grade: null, body: null, attachment_ids: [], submission_comments: [], rubric_assessment: null });
        }
        return send(res, 201, { ...a, html_url: `${origin}/courses/${course.id}/assignments/${a.id}` });
      }
    }
    if ((mm = rest.match(/^\/assignments\/(\d+)\/submissions(?:\/([^/]+))?$/))) {
      const a = st.c.assignments.find((x) => x.course_id === course.id && x.id === Number(mm![1]));
      if (!a) return notFound();
      const subs = st.c.submissions.filter((s) => s.assignment_id === a.id);
      if (m === "GET" && !mm[2]) return list(subs.map((s) => subJson(s, q.getAll("include[]").includes("user"))));
      if (m === "POST" && mm[2] === "update_grades") {
        const gd = ((await readBody(req)).grade_data ?? {}) as Record<string, Record<string, unknown>>;
        const pr: CProgress = { id: ++st.seq, workflow_state: "queued", polls: 0, message: null, apply: () => {
          for (const [uid, g] of Object.entries(gd)) {
            const s = subs.find((x) => x.user_id === Number(uid));
            if (!s) throw new Error(`no submission for user ${uid}`);
            applyGrade(a, s, g);
          }
        } };
        st.c.progress.set(pr.id, pr);
        return send(res, 200, { id: pr.id, workflow_state: pr.workflow_state, message: null, url: `${origin}${prefix}/canvas/api/v1/progress/${pr.id}` });
      }
      if (m === "PUT" && mm[2]) {
        const s = subs.find((x) => x.user_id === Number(mm![2]));
        if (!s) return notFound();
        const b = await readBody(req);
        try {
          applyGrade(a, s, {
            posted_grade: (b.submission as Record<string, unknown> | undefined)?.posted_grade,
            text_comment: (b.comment as Record<string, unknown> | undefined)?.text_comment,
            rubric_assessment: b.rubric_assessment,
          });
        } catch (e) { return send(res, 400, { errors: [{ message: (e as Error).message }] }); }
        return send(res, 200, subJson(s, false));
      }
    }
    return notFound();
  }

  seed();

  let server: http.Server | null = null;
  return {
    handle,
    reset: seed,
    turnIn,
    /** Live state (tests inspect grades, comments, rubric assessments). */
    state: st,
    /** Every request seen: method, path+query, Authorization header. */
    requests,
    /** Make a token valid/invalid (simulate expiry). */
    revokeToken: (t: string) => tokens.delete(t),
    addToken: (t: string) => tokens.add(t),
    /** Answer the next `times` matching requests with `status` (429/5xx backoff tests). */
    failNext: (r: FailRule) => { failRules.push({ ...r }); },
    /** Standalone server (tests): returns its base URL. */
    async listen(port = 0, host = "127.0.0.1"): Promise<string> {
      server = http.createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://fake");
        handle(req, res, url).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } })
          .catch((e) => { if (!res.headersSent) { res.writeHead(500); res.end(String(e)); } });
      });
      await new Promise<void>((r) => server!.listen(port, host, r));
      return `http://${host}:${(server.address() as AddressInfo).port}${prefix}`;
    },
    async close() {
      if (!server) return;
      server.closeAllConnections();
      await new Promise((r) => server!.close(r));
      server = null;
    },
  };
}
export type LmsFake = ReturnType<typeof createLmsFake>;
