// LMS adapters (contract §2.5, EDUCATION.md §3.5): one interface over Google Classroom and Canvas, normalized types.
import type { LmsProvider } from "@hermes/protocol";

export type { LmsProvider };

export interface LmsCourse {
  id: string;
  name: string;
  section: string | null;
  url: string | null;
  studentCount?: number;
}

export interface LmsStudent { id: string; email: string | null; name: string }

export interface LmsCoursework {
  id: string;
  title: string;
  description: string | null;
  maxPoints: number | null;
  /** ISO 8601 (UTC) or null. */
  dueAt: string | null;
  url: string | null;
  /**
   * Whether grades can be written back. Classroom: only coursework created by our Cloud project
   * (`associatedWithDeveloper`); Canvas: always.
   */
  passback: boolean;
}

export interface LmsAttachment {
  /** Opaque, provider-scoped; pass to `downloadAttachment`. Classroom `drive:<fileId>`, Canvas `file:<id>`. */
  ref: string;
  name: string;
  /** Best known type; Classroom Drive attachments only know it after download (Google Docs export as PDF). */
  mime: string;
}

export type LmsSubmissionState = "new" | "turned_in" | "returned" | "reclaimed" | "graded" | "unsubmitted";

export interface LmsSubmission {
  /**
   * Id to grade/return with. Classroom: the studentSubmission id. Canvas: the student's user id (Canvas addresses
   * submissions by `assignments/:id/submissions/:user_id`).
   */
  id: string;
  userId: string;
  state: LmsSubmissionState;
  late: boolean;
  attachments: LmsAttachment[];
  /** Typed answer (Classroom short answer, Canvas online_text_entry body). */
  text?: string;
  /** Links the student attached (Classroom link/YouTube/Forms; Canvas online_url). */
  links?: string[];
  grade: number | null;
  submittedAt: string | null;
}

export interface NewCoursework {
  title: string;
  description?: string;
  maxPoints: number;
  dueAt?: string | null;
  materials?: Array<{ url: string; title?: string }>;
}

export interface LmsRubricScore { points?: number; ratingId?: string; comments?: string }

export interface LmsGrade {
  /** Classroom draftGrade (teacher-only). Canvas has no draft grade: `assigned ?? draft` is posted. */
  draft?: number;
  /** Classroom assignedGrade (visible once returned); Canvas posted_grade. */
  assigned?: number;
  /** Canvas submission comment. Classroom has no API for private comments: reported as `commentPosted:false`. */
  comment?: string;
  /** Canvas rubric assessment by criterion id. Classroom rubric grades are read-only: ignored. */
  rubric?: Record<string, LmsRubricScore>;
}

export interface LmsGradeResult { commentPosted: boolean; rubricPosted: boolean }

export interface LmsDownload { bytes: Buffer; mime: string; name: string }

export interface LmsAdapter {
  readonly provider: LmsProvider;
  courses(): Promise<LmsCourse[]>;
  roster(courseId: string): Promise<LmsStudent[]>;
  listCoursework(courseId: string): Promise<LmsCoursework[]>;
  createCoursework(courseId: string, input: NewCoursework): Promise<LmsCoursework>;
  listSubmissions(courseId: string, courseworkId: string): Promise<LmsSubmission[]>;
  downloadAttachment(ref: string): Promise<LmsDownload>;
  postGrade(courseId: string, courseworkId: string, submissionId: string, grade: LmsGrade): Promise<LmsGradeResult>;
  /** Many grades at once. Canvas: bulk `update_grades` + progress polling; Classroom: one patch each. */
  postGrades(courseId: string, courseworkId: string, grades: Array<{ submissionId: string; grade: LmsGrade }>): Promise<LmsGradeResult>;
  /** Classroom `:return` (makes assignedGrade visible). Canvas: no-op (visibility follows the posting policy). */
  returnSubmission(courseId: string, courseworkId: string, submissionId: string): Promise<void>;
}

/** Access token source. `force` asks for a new token (the provider rejected the current one with 401). */
export type TokenProvider = (opts?: { force?: boolean }) => Promise<string>;

// ---- errors

export type LmsErrorCode =
  | "not_connected" | "missing_scopes" | "auth" | "forbidden" | "not_found" | "passback_not_allowed" | "rate_limited"
  | "invalid" | "upstream";

export class LmsError extends Error {
  constructor(public provider: LmsProvider, public code: LmsErrorCode, message: string, public status?: number) {
    super(message);
    this.name = "LmsError";
  }
}

/** Classroom refuses grade writes for coursework another Cloud project created (403 ProjectPermissionDenied). */
export class LmsPassbackNotAllowed extends LmsError {
  readonly guidance =
    "Google Classroom only lets the app that created an assignment write its grades. Create the assignment from "
    + "Vixi AI (it is posted to Classroom for you), or export the grades as CSV and enter them in Classroom.";
  constructor(message = "This Classroom assignment was not created by Vixi AI, so its grades can't be sent back") {
    super("classroom", "passback_not_allowed", message, 403);
    this.name = "LmsPassbackNotAllowed";
  }
}

export class LmsNotConnected extends LmsError {
  constructor(provider: LmsProvider, public missingScopes: string[] = []) {
    super(provider, missingScopes.length ? "missing_scopes" : "not_connected", missingScopes.length
      ? "Reconnect Google Classroom to grant the permissions Vixi AI needs"
      : provider === "classroom" ? "Connect Google Classroom in Connections" : "Connect Canvas in Connections");
    this.name = "LmsNotConnected";
  }
}
