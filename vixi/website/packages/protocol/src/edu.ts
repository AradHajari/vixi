// Education: study objects, classes, grading, capture. Contract: docs/education/CONTRACT.md.
import { z } from "zod";
import { partialPatch } from "./partial.ts";
import type { PaidPlanId } from "./billing.ts";
import { mergeRolePermissions } from "./org.ts";

// ── Chat link schemes (contract §4) ───────────────────────────────────────────
export const EDU_LINK_KINDS = ["quiz", "deck", "notes", "test", "plan", "set", "assignment", "batch"] as const;
export type EduLinkKind = (typeof EDU_LINK_KINDS)[number];
/** `[label](tavix-quiz:<uuid>)` etc. `tavix-batch:<assignmentId>` is a personal grading batch (results card, §2.9). */
export const EDU_LINK_RE = /^tavix-(quiz|deck|notes|test|plan|set|assignment|batch):([0-9a-f-]{36})$/;
export function parseEduLink(href: string): { kind: EduLinkKind; id: string } | null {
  const m = EDU_LINK_RE.exec(href.trim());
  return m ? { kind: m[1] as EduLinkKind, id: m[2]! } : null;
}
export const eduLink = (kind: EduLinkKind, id: string) => `tavix-${kind}:${id}`;
/** Fenced block language for interactive graphs. */
export const GRAPH_LANG = "graph";

// ── Graphs (contract §3) ──────────────────────────────────────────────────────
const Range = z.tuple([z.number(), z.number()]);
const Color = z.string().max(32).optional();
const Label = z.string().max(80).optional();
export const GraphItem = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("fn"), expr: z.string().max(400), color: Color, label: Label, domain: Range.optional(), dashed: z.boolean().optional() }),
  z.object({ kind: z.literal("param"), x: z.string().max(400), y: z.string().max(400), t: Range, color: Color, label: Label }),
  z.object({ kind: z.literal("polar"), r: z.string().max(400), theta: Range.optional(), color: Color, label: Label }),
  z.object({ kind: z.literal("point"), x: z.union([z.number(), z.string().max(200)]), y: z.union([z.number(), z.string().max(200)]), label: Label, color: Color }),
  z.object({ kind: z.literal("segment"), from: Range, to: Range, color: Color, label: Label }),
  z.object({ kind: z.literal("vector"), from: Range, to: Range, color: Color, label: Label }),
  z.object({ kind: z.literal("ineq"), expr: z.string().max(400), op: z.enum(["<", "<=", ">", ">="]), color: Color }),
  z.object({ kind: z.literal("vline"), x: z.number(), color: Color, label: Label }),
]);
export type GraphItem = z.infer<typeof GraphItem>;
export const GraphSlider = z.object({
  name: z.string().regex(/^[a-zA-Z]\w{0,11}$/), min: z.number(), max: z.number(), step: z.number().positive().optional(), value: z.number(),
});
export type GraphSlider = z.infer<typeof GraphSlider>;
export const GraphSpec = z.object({
  version: z.literal(1).default(1),
  title: z.string().max(120).optional(),
  x: Range.optional(), y: Range.optional(),
  grid: z.boolean().optional(), axes: z.boolean().optional(),
  items: z.array(GraphItem).min(1).max(24),
  sliders: z.array(GraphSlider).max(8).optional(),
});
export type GraphSpec = z.infer<typeof GraphSpec>;

// ── Quizzes (contract §3) ─────────────────────────────────────────────────────
export const QUESTION_KINDS = ["mcq", "multi", "truefalse", "fill", "numeric", "math", "short", "order"] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];
export const Choice = z.object({ id: z.string().max(16), md: z.string().max(2000) });
export const SourceRef = z.object({ sourceId: z.string(), page: z.number().int().optional(), quote: z.string().max(500).optional() });
export type SourceRef = z.infer<typeof SourceRef>;
export const QuizQuestion = z.object({
  id: z.string().max(40),
  kind: z.enum(QUESTION_KINDS),
  prompt_md: z.string().max(8000),
  points: z.number().min(0).default(1),
  topic: z.string().max(120).optional(),
  choices: z.array(Choice).max(12).optional(),
  answer: z.union([z.string(), z.array(z.string()), z.number(), z.boolean()]).optional(),
  tolerance: z.number().min(0).optional(),
  unit: z.string().max(24).optional(),
  accept: z.array(z.string().max(200)).max(20).optional(),
  expected_md: z.string().max(4000).optional(),
  rubric_md: z.string().max(4000).optional(),
  explanation_md: z.string().max(8000).optional(),
  source: SourceRef.optional(),
  difficulty: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
});
export type QuizQuestion = z.infer<typeof QuizQuestion>;
/** Keys removed before a quiz is sent to a student who may not see answers. */
export const ANSWER_KEYS = ["answer", "tolerance", "accept", "expected_md", "rubric_md", "explanation_md"] as const;
export function stripAnswers(q: QuizQuestion): QuizQuestion {
  const out: Record<string, unknown> = { ...q };
  for (const k of ANSWER_KEYS) delete out[k];
  // order questions: the client shows choices shuffled, the server keeps the order as the answer.
  return out as QuizQuestion;
}
export type QuizResponse = string | string[] | number | boolean;
export interface QuizAnswerResult {
  correct: boolean; score: number; max: number;
  explanation_md?: string; expected?: string; feedback_md?: string;
}
export interface AttemptAnswer { questionId: string; response: QuizResponse; correct: boolean; score: number; confidence?: 1 | 2 | 3; at: string }

export interface Quiz {
  id: string; ownerId: string; setId: string | null; classId: string | null; assignmentId: string | null;
  title: string; mode: "practice" | "test"; timeLimitSec: number | null; examFormat: string | null; shuffle: boolean;
  questions: QuizQuestion[]; updatedAt: string; hasKey: boolean;
}

// ── Flashcards ────────────────────────────────────────────────────────────────
export const CARD_KINDS = ["basic", "cloze", "mcq", "image"] as const;
export type CardKind = (typeof CARD_KINDS)[number];
export const CardInput = z.object({
  kind: z.enum(CARD_KINDS).default("basic"),
  front_md: z.string().max(4000), back_md: z.string().max(8000),
  choices: z.array(Choice).max(8).optional(),
  tags: z.array(z.string().max(60)).max(20).optional(),
  source: SourceRef.optional(),
});
export type CardInput = z.infer<typeof CardInput>;
export interface Card extends CardInput { id: string; deckId: string; ord: number; imageUrl?: string | null; suspended: boolean }
export type Rating = 1 | 2 | 3 | 4; // Again, Hard, Good, Easy
export type CardStateName = "new" | "learning" | "review" | "relearning";
export interface CardState {
  due: string; stability: number; difficulty: number; elapsedDays: number; scheduledDays: number;
  reps: number; lapses: number; state: CardStateName; lastReview: string | null;
  /** Index into the (re)learning steps while state is learning/relearning (FSRS-5 learning steps 1m, 10m). */
  step?: number;
}
export interface Deck { id: string; ownerId: string; setId: string | null; classId: string | null; title: string; description: string; cardCount: number; updatedAt: string }

// ── Study sets, notes, plans ──────────────────────────────────────────────────
export const LEVELS = ["middle", "high", "college", "grad", "pro"] as const;
export type Level = (typeof LEVELS)[number];
export type SourceKind = "file" | "url" | "youtube" | "topic" | "class_material" | "capture";
export interface StudySource { id: string; kind: SourceKind; title: string; ref: string; pages: number | null; status: "pending" | "ready" | "error"; error?: string | null }
export interface StudySet {
  id: string; title: string; subject: string; level: Level | null; description: string; color: string | null; emoji: string | null;
  classId: string | null; updatedAt: string;
  counts?: { sources: number; notes: number; decks: number; quizzes: number; dueCards: number };
}
export interface Notes { id: string; setId: string; title: string; depth: "summary" | "standard" | "comprehensive"; level: Level | null; bodyMd: string; citations: SourceRef[]; updatedAt: string }
export const PlanItem = z.object({
  id: z.string(), title: z.string().max(200), topicKeys: z.array(z.string()).default([]),
  at: z.string().optional(), minutes: z.number().int().min(5).max(480),
  activity: z.enum(["notes", "cards", "quiz", "test", "tutor"]), done: z.boolean().optional(), ref: z.string().optional(),
});
export type PlanItem = z.infer<typeof PlanItem>;
export interface StudyPlan { id: string; setId: string | null; title: string; examAt: string | null; items: PlanItem[] }

// ── Classes and grading ───────────────────────────────────────────────────────
export const TUTOR_MODES = ["explain", "socratic", "cram"] as const;
export type TutorMode = (typeof TUTOR_MODES)[number];
export const ClassPolicy = z.object({
  tutorMode: z.enum(["explain", "socratic", "cram", "student_choice"]).default("student_choice"),
  allowFinalAnswers: z.boolean().default(true),
  transcriptsVisible: z.boolean().default(false),
  aiGradingRequiresApproval: z.literal(true).default(true),
  lateGraceMinutes: z.number().int().min(0).max(10080).optional(),
});
export type ClassPolicy = z.infer<typeof ClassPolicy>;
export const DEFAULT_CLASS_POLICY: ClassPolicy = { tutorMode: "student_choice", allowFinalAnswers: true, transcriptsVisible: false, aiGradingRequiresApproval: true };

export type ClassRole = "teacher" | "student" | "ta";
export interface EduClass {
  id: string; name: string; subject: string; gradeLevel: string; section: string; color: string | null;
  role: ClassRole; joinCode?: string; joinEnabled?: boolean; policy: ClassPolicy;
  /** School classes: the org, and which policy fields the school locked (the class can only be stricter there). */
  orgId?: string | null; locks?: PolicyLocks;
  lms: { provider: LmsProvider; courseId: string; host?: string; linkedAt: string } | null;
  counts?: { students: number; assignments: number; toGrade: number };
}
const QUESTION_PREFIX = /^(?:q(?:u(?:estion)?)?\.?|#)\s*[.:)\-]?\s*(?=\d)/i;
/**
 * The canonical question label is the bare number as printed ("1", "2a", "3(ii)"); every UI adds its own localized
 * prefix ("Q1", "F1", "問1"). Strips the "Q1" / "Question 2a" / "Qu.3" / "#4" forms models write. Idempotent.
 */
export function questionLabel(raw: string): string {
  const s = raw.trim();
  return s.replace(QUESTION_PREFIX, "") || s;
}
export const AssignmentQuestion = z.object({
  id: z.string().max(40), label: z.string().max(40).transform(questionLabel), prompt_md: z.string().max(8000), points: z.number().min(0),
  expected_md: z.string().max(8000).optional(), topic: z.string().max(120).optional(),
  region: z.object({ page: z.number().int().min(1), box: z.tuple([z.number(), z.number(), z.number(), z.number()]) }).optional(),
});
export type AssignmentQuestion = z.infer<typeof AssignmentQuestion>;
export type AssignmentKind = "quiz" | "written" | "essay";
export interface Assignment {
  /** `classId` null = a personal grading batch (contract §2.9): owned by its creator, no class, no student accounts. */
  id: string; classId: string | null; title: string; instructionsMd: string; kind: AssignmentKind;
  status: "draft" | "published" | "closed"; dueAt: string | null; points: number;
  questions: AssignmentQuestion[]; quizId: string | null; policy: Partial<ClassPolicy> | null;
  lms: AssignmentLms | null; publishedAt: string | null;
}
/**
 * `passback`: grades can be written back (Classroom: only coursework Vixi AI created). `url`: open in the LMS.
 * Personal batches imported from an LMS (§2.9) also carry `courseId`, `courseWorkId` (Classroom) or `assignmentId`
 * (Canvas) and `origin: 'lms'`.
 */
export interface AssignmentLms {
  provider: LmsProvider; id: string; passback?: boolean; url?: string | null;
  courseId?: string; courseWorkId?: string; assignmentId?: string; origin?: "tavix" | "lms";
}
export const RubricItem = z.object({
  id: z.string().optional(), questionId: z.string(), label: z.string().max(200), points: z.number(),
  description: z.string().max(2000).default(""), kind: z.enum(["deduction", "credit"]),
});
export type RubricItem = z.infer<typeof RubricItem> & { id: string; ord: number };
export const Adjustment = z.object({
  points: z.number(), reason: z.string().max(1000), page: z.number().int().min(1).optional(),
  box: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)]).optional(),
});
export type Adjustment = z.infer<typeof Adjustment>;
export type SubmissionStatus = "missing" | "submitted" | "grading" | "graded" | "reviewed" | "released" | "returned";
export interface SubmissionPage { blob: string; url?: string; w: number; h: number; questionIds: string[] }
/** Where on the student's pages an applied rubric item was found (grader output or a teacher's pin). */
export const ItemAnchor = z.object({
  itemId: z.string(), page: z.number().int().min(1),
  box: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)]),
});
export type ItemAnchor = z.infer<typeof ItemAnchor>;
export interface QuestionGrade {
  id: string; submissionId: string; questionId: string; score: number | null; max: number;
  status: "pending" | "ai" | "approved" | "edited"; appliedItems: string[]; adjustments: Adjustment[];
  feedbackMd: string; aiConfidence: number | null;
  /** Page locations of applied rubric items (at most one per item; items without one show unpinned). */
  anchors?: ItemAnchor[];
}
export interface Submission {
  id: string; assignmentId: string; studentId: string | null; studentName: string; status: SubmissionStatus;
  source: "tavix" | "upload" | "capture" | "classroom" | "canvas"; submittedAt: string | null; late: boolean;
  pages: SubmissionPage[]; textMd: string | null; quizAttemptId: string | null; total: number | null; releasedAt: string | null;
  grades?: QuestionGrade[];
}

/** Score rule (contract §1.2), shared by control (authoritative) and clients (optimistic UI). */
export function questionScore(max: number, items: Pick<RubricItem, "points" | "kind">[], applied: Pick<RubricItem, "points">[], adjustments: Pick<Adjustment, "points">[]): number {
  const base = items.some((i) => i.kind === "deduction") ? max : 0;
  const raw = base + applied.reduce((s, i) => s + i.points, 0) + adjustments.reduce((s, a) => s + a.points, 0);
  return Math.round(Math.min(max, Math.max(0, raw)) * 100) / 100;
}

// ── Capture ───────────────────────────────────────────────────────────────────
export type CaptureTarget = { kind: "chat" } | { kind: "study_set"; id: string } | { kind: "submission"; id: string } | { kind: "bulk"; id: string };
export interface CaptureSession { id: string; token?: string; url?: string; target: CaptureTarget; status: "open" | "closed" | "expired"; expiresAt: string; items: CaptureItem[]; max: number }
export interface CaptureItem { id: string; blob: string; url: string; w: number; h: number; ord: number; createdAt: string }
export const CAPTURE_MAX_ITEMS = 30;
export const CAPTURE_MAX_BYTES = 20 * 1024 * 1024;
export const CAPTURE_TTL_SEC = 600;

// ── LMS ───────────────────────────────────────────────────────────────────────
export type LmsProvider = "classroom" | "canvas";
export const CLASSROOM_SCOPES = [
  "classroom.courses.readonly", "classroom.rosters.readonly", "classroom.coursework.students",
  "classroom.coursework.me", "classroom.profile.emails",
] as const;

// ── Events (contract §8) ──────────────────────────────────────────────────────
export type EduEvent =
  | { type: "grading"; jobId: string; assignmentId: string; done: number; total: number; failed: number; status: "running" | "done" | "failed" | "cancelled" }
  | { type: "released"; assignmentId: string; submissionId: string }
  | { type: "regrade"; requestId: string; assignmentId: string }
  | { type: "assigned"; assignmentId: string; classId: string }
  | { type: "card_due"; count: number };
export type CaptureEvent = { sessionId: string; type: "item" | "deleted" | "done" | "closed"; item?: CaptureItem; itemId?: string };

// ── Chat metadata (contract §4) ───────────────────────────────────────────────
export interface EduChatMeta { mode?: TutorMode; setId?: string; classId?: string; assignmentId?: string }

// ── Permissions (merged into enterprise ROLE_PERMISSIONS when it lands) ──────
export const EDU_PERMISSIONS = [
  "edu.study", "edu.class.create", "edu.class.manage", "edu.assign", "edu.grade", "edu.release",
  "edu.insights", "edu.submit", "edu.school.admin", "edu.guardian.view",
] as const;
export type EduPermission = (typeof EDU_PERMISSIONS)[number];
export const EDU_ROLE_PERMISSIONS: Record<"school_admin" | "teacher" | "student" | "guardian", readonly EduPermission[]> = {
  school_admin: EDU_PERMISSIONS,
  teacher: ["edu.study", "edu.class.create", "edu.class.manage", "edu.assign", "edu.grade", "edu.release", "edu.insights"],
  student: ["edu.study", "edu.submit"],
  guardian: ["edu.guardian.view"],
};
// Enterprise roles (packages/protocol/src/org.ts): school roles get theirs; owners and admins hold every edu permission
// so they can grant any school role (no self-escalation compares permission sets).
mergeRolePermissions({
  ...Object.fromEntries(Object.entries(EDU_ROLE_PERMISSIONS).map(([r, p]) => [r, [...p]])),
  owner: [...EDU_PERMISSIONS], admin: [...EDU_PERMISSIONS],
});

// ── Learner profile (GET|PATCH /edu/profile): who someone is on Vixi AI for Education, chosen at sign-up ─
/** What a person said they're here for. `school` = setting up a school; `guardian` = a parent/guardian. */
export const EDU_PROFILE_ROLES = ["student", "teacher", "school", "guardian"] as const;
export type EduProfileRole = (typeof EDU_PROFILE_ROLES)[number];
export const isEduProfileRole = (v: unknown): v is EduProfileRole => typeof v === "string" && (EDU_PROFILE_ROLES as readonly string[]).includes(v);
export interface EduProfile {
  /** null until the person picks one (sign-up with ?for=…, or the Learn first-run). */
  role: EduProfileRole | null;
  level: Level | null;
  subjects: string[];
  /** Self-declared on an individual account; a school's own flag (edu_student_flags) still wins. */
  under13: boolean;
  /** When the Learn first-run was finished or skipped; null = show it. */
  onboardedAt: string | null;
  updatedAt: string | null;
}
export const EduProfilePatch = z.object({
  role: z.enum(EDU_PROFILE_ROLES).nullable().optional(),
  level: z.enum(LEVELS).nullable().optional(),
  subjects: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
  under13: z.boolean().optional(),
  /** true marks the first-run done (sets onboardedAt); false shows it again. */
  onboarded: z.boolean().optional(),
}).strict();
export type EduProfilePatch = z.infer<typeof EduProfilePatch>;
/** Where someone with this profile starts in the app. */
export const eduProfileHome = (role: EduProfileRole | null | undefined): string | null =>
  role === "guardian" ? "/app/learn/guardian" : role ? "/app/learn" : null;

// ── Route responses (contract §2; shapes shared by control, mock-api and clients) ─
export interface Streak { current: number; best: number; lastDay: string | null }
export interface MasteryEntry { topicKey: string; score: number; evidence: number; setId: string | null; classId: string | null; updatedAt: string }
export interface EduHome {
  dueCards: number; streak: Streak; sets: StudySet[]; classes: EduClass[];
  assignmentsDue: Array<Assignment & { className: string; submissionStatus: SubmissionStatus | null }>;
  upcoming: Array<{ kind: "plan" | "assignment" | "exam"; title: string; at: string; ref: string }>;
  weakTopics: MasteryEntry[];
}
export interface StudySetDetail extends StudySet {
  sources: StudySource[]; notes: Notes[]; decks: Deck[]; quizzes: Array<Omit<Quiz, "questions"> & { questionCount: number }>; plans: StudyPlan[];
}
export interface DeckDetail extends Deck { cards: Card[];
  /** The server omits this (or an entry) for never-reviewed cards: read it through `stateFor`. */
  states?: Record<string, CardState>;
}
export interface ReviewDue { cards: Array<{ card: Card; /** null: never reviewed (a new card). */ state: CardState | null; deckId: string }>; counts: { new: number; learning: number; review: number } }
/** POST /edu/review: the new state and, per rating, when the card would next be due if reviewed on time. */
export interface ReviewResult { state: CardState; next: Record<Rating, string> }
export interface QuizAttempt {
  id: string; quizId: string; userId: string; startedAt: string; finishedAt: string | null; answers: AttemptAnswer[];
  score: number | null; maxScore: number; byTopic: Record<string, { score: number; max: number }>;
}
export interface AttemptFinish { score: number; max: number; byTopic: Record<string, { score: number; max: number }>; missed: string[] }
export interface ClassMember { userId: string; name: string; email: string; role: ClassRole; status: "active" | "invited" | "declined" | "removed"; joinedAt: string | null }
/** GET /edu/invites: a class a teacher invited me to; I join only when I accept. */
export interface ClassInvite { classId: string; name: string; role: ClassRole; subject: string | null; teacher: string | null; invitedAt: string }
export interface ClassMaterial { id: string; classId: string; title: string; kind: "file" | "url" | "drive"; ref: string; published: boolean; createdAt: string }
export interface RegradeRequest {
  id: string; submissionId: string; assignmentId: string; questionId: string; studentId: string; studentName: string; message: string;
  status: "open" | "resolved" | "rejected"; responseMd: string | null; createdAt: string;
}
/** POST /blobs (raw image or PDF body): an uploaded page or scan, referenced by key in submissions and bulk uploads. */
export interface BlobUploaded { key: string; mime: string; bytes: number; w: number | null; h: number | null; url: string }
/** A student's own submission on an assignment, as listed in GET /edu/classes/:id/assignments (students only). */
export interface SubmissionSummary { id: string; status: SubmissionStatus; total: number | null; late: boolean }
export type ClassAssignment = Assignment & { submission?: SubmissionSummary | null };
export interface BulkDraftItem { studentId: string | null; studentName: string; pages: SubmissionPage[]; confidence?: number }
export interface ClassInsights {
  byQuestion: Array<{ questionId: string; label: string; assignmentId: string; mean: number; max: number; graded: number }>;
  byRubricItem: Array<{ itemId: string; label: string; questionId: string; count: number; share: number }>;
  misconceptions: Array<{ topic: string; summary: string; students: number }>;
  reteach: Array<{ topic: string; reason: string }>;
  atRisk: Array<{ studentId: string; name: string; reason: string }>;
  usage: { activeStudents: number; tutorTurns: number; cardReviews: number; quizzes: number };
}
export interface CaptureCreated { id: string; token: string; url: string; expiresAt: string }
export interface CapturePublic { targetLabel: string; count: number; max: number; expiresAt: string; status: CaptureSession["status"] }
export interface LmsStatus { classroom: { connected: boolean; missingScopes: string[] }; canvas: { connected: boolean; host: string | null } }
export interface LmsCourse { id: string; name: string; section?: string; students?: number; url?: string | null }
export type LmsSyncKind = "roster" | "coursework" | "submissions";
/** One `lms_sync_runs` row (contract §2.5). Kind `grades` is the passback on release. */
export interface LmsSyncRun {
  id: string; kind: LmsSyncKind | "grades"; status: "running" | "done" | "failed"; counts: Record<string, number>;
  error: string | null; startedAt: string; finishedAt: string | null;
}
/** A student on the linked LMS course; `userId` null = no Vixi AI account yet (roster-only). */
export interface LmsRosterEntry { lmsUserId: string; name: string; email: string | null; userId: string | null }
export interface LmsPassbackResult {
  submissionId: string; ok: boolean;
  /** `passback_not_allowed` | `no_lms_student` | an LmsError code (`auth`, `not_found`, `upstream`, ...). */
  error?: string;
  commentPosted?: boolean;
}
export interface LmsPassback {
  provider: LmsProvider; status: "posted" | "partial" | "failed" | "not_allowed"; posted: number; failed: number;
  results: LmsPassbackResult[];
  /** What to tell the teacher when Classroom refuses grades (coursework Vixi AI didn't create). */
  guidance?: string;
}
/** A piece of coursework in the teacher's own LMS course (`GET /edu/lms/:provider/courses/:courseId/work`, §2.9). */
export interface LmsWork {
  id: string; title: string; dueAt: string | null; maxPoints: number | null;
  /** Handed-in submissions (turned in, returned or graded) with work attached. */
  submissionCount: number;
  passback?: boolean; url?: string | null;
}
/** `lmsStatus` on publish: created | exists | not_linked | not_connected | failed (null = not requested). */
export type PublishResult = Assignment & { lmsStatus: string | null; lmsError?: string };
export type ExportKind = "quiz" | "deck" | "notes" | "test" | "feedback" | "grades";
export type ExportFormat = "pdf" | "csv" | "anki" | "md" | "html";

// ── Limits ────────────────────────────────────────────────────────────────────
export const EDU_FREE_LIMITS = { studySets: 3, generationsPerMonth: 50, teacherClasses: 3, gradedPerMonth: 100 } as const;
export const JOIN_CODE_RE = /^[A-HJ-NP-Z2-9]{8}$/;

// ── Control responses (contract §2.7) ─────────────────────────────────────────
/** Test-mode and assignment quizzes withhold correctness until finish / release. */
export interface AnswerRecorded { recorded: true; max: number }
export type FinishResult =
  | { score: number; max: number; byTopic: Record<string, { score: number; max: number }>; missed: { questionId: string; expected?: string; explanation_md?: string }[] }
  | { submitted: true; submissionId?: string; max: number };
export interface BulkDraftEntry {
  studentId: string | null; studentName: string; pages: SubmissionPage[];
  matchedBy: "name_box" | "filename" | "name" | null; readName?: string | null;
}
/**
 * `lmsStatus` (when `lms:true`): posted | partial | failed | not_allowed | not_linked | not_in_lms | not_connected.
 * `lms` holds the per-submission passback results.
 */
export interface ReleaseResult { released: string[]; skipped: { id: string; reason: string }[]; lmsStatus: string | null; lms?: LmsPassback }
export interface GradingJob {
  id: string; assignmentId: string; status: "queued" | "running" | "done" | "failed" | "cancelled"; total: number; done: number; failed: number;
  error: string | null; scope: { submissionIds?: string[]; questionIds?: string[] }; startedAt: string | null; finishedAt: string | null; createdAt: string;
}
export interface BlobUpload { key: string; mime: string; bytes: number; w: number | null; h: number | null; url?: string }
export const EDU_EXPORT_KINDS = ["quiz", "deck", "notes", "test", "feedback", "grades"] as const;
export const EDU_EXPORT_FORMATS = ["pdf", "csv", "anki", "md", "html"] as const;
/** Agent create/update result (`/internal/edu/*`). */
export interface EduCardResult { id: string; url: string; cardMarkdown: string }

// ── Agent API additions (contract §2.4) ───────────────────────────────────────
/** Grading progress so far for a job's submissions (`GET /internal/edu/grading-jobs/:id`). */
export interface GradingSummary {
  submissions: number;
  /** Submissions with every question scored. */
  graded: number;
  /** Mean total of the graded submissions (null until one is graded), out of `maxPoints`. */
  avgScore: number | null;
  maxPoints: number;
  /** AI grades with confidence below 0.6 (review these first). */
  lowConfidence: number;
  /** Grades the model could not produce (left for the teacher). */
  pending: number;
  /** Most often applied rubric items. */
  topItems: { itemId: string; questionId: string; label: string; points: number; kind: "deduction" | "credit"; count: number }[];
}
/** `POST /internal/edu/grade` (202) and `GET /internal/edu/grading-jobs/:id` (with `summary`). */
export interface InternalGradingJob {
  jobId: string; job: GradingJob; assignment: { id: string; title: string; url: string }; cardMarkdown: string; summary?: GradingSummary;
}
/** A wrong quiz answer of the caller whose key they may see. */
export interface EduMistake {
  questionId: string; quizId: string; quizTitle: string; kind: QuestionKind; prompt_md: string; expected: string | null; response: unknown;
  topic: string | null; explanation_md?: string; at: string;
}
/** A card the caller lapsed on or rated "again" in the last 30 days. */
export interface EduLapsedCard {
  cardId: string; deckId: string; deckTitle: string; front_md: string; back_md: string; lapses: number; lastRating: number | null; lastReview: string | null;
}
/** `GET /internal/edu/mistakes?setId=&classId=&limit=` */
export interface EduMistakes { mistakes: EduMistake[]; cards: EduLapsedCard[] }
/** `POST /internal/edu/submissions/bulk`: the split + roster-match proposal (nothing is saved yet). */
export interface InternalBulkProposal {
  draft: BulkDraftEntry[]; matched: number; unmatched: number;
  /** A personal batch (no class): there is no roster, names stay as read; confirm at once. */
  personal?: boolean;
  /** Every chunk matched a distinct student (Jaro-Winkler ≥ 0.88 and unique): safe to confirm without asking. */
  allMatched: boolean;
  roster: { id: string; name: string }[]; assignment: { id: string; title: string; url: string }; cardMarkdown: string;
}
/** `POST /internal/edu/submissions/bulk/confirm` */
export interface InternalBulkConfirmed {
  submissions: { id: string; studentId: string | null; studentName: string; pages: number }[]; unmatched: number;
  assignment: { id: string; title: string; url: string }; cardMarkdown: string;
}

// ── Personal grading batches (contract §2.9) ─────────────────────────────────
/** Submission counts of a batch: `graded` = every question scored (graded or later), `approved` = reviewed or later. */
export interface BatchCounts { submissions: number; graded: number; approved: number }
/** `GET /edu/assignments?personal=1` (newest first), `POST /edu/assignments`, `POST /edu/lms/:provider/import`. */
export type PersonalBatch = Assignment & { counts: BatchCounts };
export interface BatchRow {
  submissionId: string; studentName: string; total: number | null; max: number; status: SubmissionStatus;
  /** A grade the model could not produce, or an AI grade with confidence < 0.6: review it first. */
  flagged: boolean;
}
/** `GET /edu/assignments/:id/summary`: what the chat results card (`tavix-batch:<id>`) shows. */
export interface BatchSummary {
  assignment: Assignment;
  rows: BatchRow[];
  /** `graded` / `total` submissions; `mean` and `median` of the graded totals (null before any). */
  stats: { graded: number; total: number; mean: number | null; median: number | null };
  lms?: AssignmentLms;
  /** The viewer's plan can start AI grading. false (Free): the card offers `upgradePlan` and grading stays by hand. */
  aiGrading: boolean;
  /** The plan that turns AI grading on (EDU_GRADING_MIN_PLAN) when `aiGrading` is false, else null. */
  upgradePlan: PaidPlanId | null;
}
/** `POST /edu/assignments/:id/passback`: approved totals (+ feedback where the LMS takes comments) sent to the LMS. */
export interface BatchPassbackResult { sent: number; failed: { submissionId: string; error: string }[] }

// ── Schools (org kind 'school', contract §2.6) ───────────────────────────────
/** Class policy fields a school sets defaults for and can lock. */
export const SCHOOL_POLICY_FIELDS = ["tutorMode", "allowFinalAnswers", "transcriptsVisible"] as const;
export type SchoolPolicyField = (typeof SCHOOL_POLICY_FIELDS)[number];
export type PolicyLocks = Partial<Record<SchoolPolicyField, boolean>>;
/** Higher = stricter. Socratic tutoring withholds the most; "student choice" the least. */
export const TUTOR_STRICTNESS: Record<ClassPolicy["tutorMode"], number> = { student_choice: 0, cram: 1, explain: 2, socratic: 3 };
const strictness = (f: SchoolPolicyField, v: unknown): number =>
  f === "tutorMode" ? TUTOR_STRICTNESS[v as ClassPolicy["tutorMode"]] ?? 0
    : f === "allowFinalAnswers" ? (v === false ? 1 : 0)
      : v === true ? 1 : 0; // transcriptsVisible: teachers seeing transcripts is the stricter setting
/** Is `a` at least as strict as `b` for this field? */
export const atLeastAsStrict = (f: SchoolPolicyField, a: unknown, b: unknown) => strictness(f, a) >= strictness(f, b);

export const SchoolPolicyDefaults = z.object({
  tutorMode: z.enum(["explain", "socratic", "cram", "student_choice"]).default("student_choice"),
  allowFinalAnswers: z.boolean().default(true),
  transcriptsVisible: z.boolean().default(false),
});
export const SchoolLms = z.object({
  /** Default provider for new classes (null = none). */
  provider: z.enum(["classroom", "canvas"]).nullable().default(null),
  /** Google Workspace for Education domain (Classroom domain-wide install). */
  classroomDomain: z.string().trim().toLowerCase().max(253).nullable().default(null),
  /** Canvas instance host and developer key client id (the secret is never stored here). */
  canvasHost: z.string().trim().toLowerCase().max(253).nullable().default(null),
  canvasClientId: z.string().trim().max(120).nullable().default(null),
  /** Grade passback on by default for new LMS-linked assignments. */
  passback: z.boolean().default(false),
});
export const SchoolPolicy = z.object({
  defaults: SchoolPolicyDefaults.prefault({}),
  locks: z.object({ tutorMode: z.boolean().default(false), allowFinalAnswers: z.boolean().default(false), transcriptsVisible: z.boolean().default(false) }).prefault({}),
  /** Content filter on Vixi's replies to students (always on for students flagged under 13). */
  contentFilter: z.boolean().default(true),
  /** Student activity (events, capture photos) older than this is deleted. */
  retentionDays: z.number().int().min(30).max(3650).default(365),
  /** Weekly guardian summaries (and guardian invites) on or off. */
  guardiansEnabled: z.boolean().default(false),
  lms: SchoolLms.prefault({}),
});
export type SchoolPolicy = z.infer<typeof SchoolPolicy>;
export const DEFAULT_SCHOOL_POLICY: SchoolPolicy = SchoolPolicy.parse({});
/** `PATCH /edu/school/policy`: any subset, nested objects merged. */
export const SchoolPolicyPatch = z.object({
  defaults: partialPatch(SchoolPolicyDefaults).optional(),
  locks: z.object({ tutorMode: z.boolean(), allowFinalAnswers: z.boolean(), transcriptsVisible: z.boolean() }).partial().optional(),
  contentFilter: z.boolean().optional(),
  retentionDays: z.number().int().min(30).max(3650).optional(),
  guardiansEnabled: z.boolean().optional(),
  lms: partialPatch(SchoolLms).optional(),
});
export type SchoolPolicyPatch = z.infer<typeof SchoolPolicyPatch>;
/** Reads `orgs.settings.edu` (missing or partial → defaults). */
export function schoolPolicyFrom(settings: Record<string, unknown> | null | undefined): SchoolPolicy {
  const r = SchoolPolicy.safeParse((settings as { edu?: unknown } | null | undefined)?.edu ?? {});
  return r.success ? r.data : DEFAULT_SCHOOL_POLICY;
}
export function mergeSchoolPolicy(cur: SchoolPolicy, p: SchoolPolicyPatch): SchoolPolicy {
  return SchoolPolicy.parse({
    ...cur, ...p, defaults: { ...cur.defaults, ...p.defaults }, locks: { ...cur.locks, ...p.locks }, lms: { ...cur.lms, ...p.lms },
  });
}
/** A new class in a school starts from the school defaults (then the teacher's choices, clamped by locks). */
export function initialClassPolicy(school: SchoolPolicy | null, input: Partial<ClassPolicy> = {}): ClassPolicy {
  return effectiveClassPolicy(school, { ...DEFAULT_CLASS_POLICY, ...(school?.defaults ?? {}), ...input }).policy;
}
/** Applies school locks: a locked field is never looser than the school default. */
export function effectiveClassPolicy(school: SchoolPolicy | null, cls: Partial<ClassPolicy>): { policy: ClassPolicy; locks: PolicyLocks } {
  const policy = { ...DEFAULT_CLASS_POLICY, ...cls } as ClassPolicy;
  const locks: PolicyLocks = {};
  if (!school) return { policy, locks };
  for (const f of SCHOOL_POLICY_FIELDS) {
    if (!school.locks[f]) continue;
    locks[f] = true;
    if (!atLeastAsStrict(f, policy[f], school.defaults[f])) (policy as Record<string, unknown>)[f] = school.defaults[f];
  }
  return { policy, locks };
}
/** Fields of `patch` that would loosen a school-locked setting (the API refuses them with 403 `policy_locked`). */
export function lockedViolations(school: SchoolPolicy | null, patch: Partial<ClassPolicy>): SchoolPolicyField[] {
  if (!school) return [];
  return SCHOOL_POLICY_FIELDS.filter((f) => school.locks[f] && patch[f] !== undefined && !atLeastAsStrict(f, patch[f], school.defaults[f]));
}

export type SchoolRole = "school_admin" | "teacher" | "student" | "guardian";
/** `GET /edu/school` */
export interface SchoolOverview {
  org: { id: string; name: string; slug: string; kind: "school" | "company" };
  role: string;
  counts: { classes: number; teachers: number; students: number; guardians: number; admins: number; under13: number };
  usage: {
    /** People with any learning activity in the last 7 days. */
    weeklyActive: number;
    /** Estimated minutes studied in the last 7 days (card reviews, quizzes, tutor turns). */
    studyMinutes: number;
    /** Median hours from submission to released grade (last 30 days); null when nothing was released. */
    gradingTurnaroundHours: number | null;
    submissions7d: number;
    /** Activity by tool over the last 7 days (edu_events kinds). */
    byTool: { tool: string; count: number }[];
    /** Daily active learners for the last 7 days, oldest first. */
    daily: { day: string; active: number }[];
  };
  policy: SchoolPolicy;
  lms: { classroom: { domain: string | null; linkedClasses: number }; canvas: { host: string | null; keyConfigured: boolean; linkedClasses: number } };
}
/** `GET /edu/school/classes` */
export interface SchoolClassRow {
  id: string; name: string; subject: string; gradeLevel: string; section: string; color: string | null;
  teacher: { id: string; name: string; email: string } | null;
  students: number; assignments: number; spaceId: string | null; policy: ClassPolicy; locks: PolicyLocks;
  lms: LmsProvider | null; archived: boolean; createdAt: string;
}
/** `GET /edu/school/teachers|students` */
export interface SchoolPerson {
  userId: string; name: string; email: string; role: string; status: string;
  classes: number; lastActiveAt: string | null;
  /** Students only. */
  under13?: boolean; guardians?: number;
}
/** `GET|POST /edu/school/guardians` */
export interface GuardianLink {
  id: string; studentId: string; studentName: string; guardianEmail: string; guardianUserId: string | null;
  status: "invited" | "verified"; verifiedAt: string | null; lastDigestAt: string | null; createdAt: string;
}
/** `GET /edu/school/audit` (policy, release and roster entries from the enterprise audit log). */
export interface SchoolAuditEntry { id: string; action: string; actor: string; actorName: string | null; target: string | null; meta: Record<string, unknown>; at: string }
/** The weekly guardian summary (also `GET /edu/guardian/summary` for a verified guardian). */
export interface GuardianDigest {
  studentId: string; studentName: string; schoolName: string; weekOf: string;
  due: { assignmentId: string; title: string; className: string; dueAt: string | null; status: string }[];
  released: { assignmentId: string; title: string; className: string; total: number | null; points: number; releasedAt: string }[];
  streak: { current: number; best: number }; studyMinutes: number;
}
/** Safety settings the agent applies (`GET /internal/edu/context` → `safety`). */
export interface EduSafety {
  /** School org the user belongs to, if any. */
  schoolId: string | null;
  under13: boolean;
  /** Content filter on replies (school policy, always on under 13). */
  contentFilter: boolean;
  /** External browsing / web tools allowed (off under 13). */
  browsing: boolean;
}
