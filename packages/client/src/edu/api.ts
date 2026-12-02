// Typed helpers for the education control routes (contract §2). Usage: `const edu = eduApi(client); await edu.home()`.
import type {
  Adjustment, Assignment, BatchPassbackResult, BatchSummary, BlobUploaded, LmsWork, PersonalBatch, ClassAssignment, ItemAnchor, AssignmentKind, AssignmentQuestion, AttemptFinish, BulkDraftItem, CaptureCreated, CapturePublic,
  CaptureSession, CaptureTarget, Card, CardInput, ClassInsights, ClassMaterial, ClassMember, ClassPolicy, ClassRole, Deck,
  DeckDetail, EduClass, EduHome, ExportFormat, ExportKind, GradingJob, LmsCourse, LmsProvider, LmsRosterEntry, LmsStatus, LmsSyncKind, LmsSyncRun, MasteryEntry, Notes,
  PlanItem, QuestionGrade, Quiz, QuizAttempt, QuizQuestion, QuizResponse, Rating, RegradeRequest, ReviewDue, ReviewResult,
  PublishResult, ReleaseResult, RubricItem, SourceKind, StudyPlan, StudySet, StudySetDetail, StudySource, Submission, QuizAnswerResult,
  EduProfile, EduProfilePatch, GuardianDigest, GuardianLink, OrgCurrent, Role, SchoolAuditEntry, SchoolClassRow, SchoolOverview, SchoolPerson, SchoolPolicy, SchoolPolicyPatch,
} from "@hermes/protocol";
import type { HermesClient } from "../index.ts";

type Client = Pick<HermesClient, "request" | "raw">;
const enc = encodeURIComponent;
const qs = (q: Record<string, string | number | boolean | undefined | null>) => {
  const s = Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => `${enc(k)}=${enc(String(v))}`).join("&");
  return s ? `?${s}` : "";
};

export interface NewStudySet { title: string; subject?: string; level?: StudySet["level"]; description?: string; color?: string | null; emoji?: string | null; classId?: string | null }
export interface NewQuiz { title: string; setId?: string | null; classId?: string | null; mode?: Quiz["mode"]; timeLimitSec?: number | null; examFormat?: string | null; shuffle?: boolean; questions: QuizQuestion[] }
export interface NewClass { name: string; subject?: string; gradeLevel?: string; section?: string; color?: string | null; policy?: Partial<ClassPolicy> }
export interface NewAssignment {
  title: string; instructionsMd?: string; kind: AssignmentKind; dueAt?: string | null; points?: number;
  questions?: AssignmentQuestion[]; quizId?: string | null; policy?: Partial<ClassPolicy> | null;
}
/** A personal grading batch (contract §2.9): no class, owned by the caller. */
export interface NewBatch { title: string; kind: "written" | "quiz" | "essay"; instructionsMd?: string; points?: number; questions?: AssignmentQuestion[] }
export interface SubmitBody { pages?: { blob: string; questionIds: string[] }[]; textMd?: string; captureSessionId?: string }
export interface BulkBody { blobs: string[]; split: "per_file" | "pages_per_student"; pagesPerStudent?: number; matchBy: "name_box" | "filename" }
export interface QuestionGradePatch { appliedItems?: string[]; adjustments?: Adjustment[]; anchors?: ItemAnchor[]; feedbackMd?: string; status: "approved" | "edited" }
export type AnswerReply = QuizAnswerResult & { needsJudge?: boolean };
/** `finish` on a student's assignment quiz: the attempt became the submission (contract notes, "Answer reveal"). */
export interface AssignmentSubmitted { submitted: true; submissionId?: string; max: number }
export const isSubmitted = (f: unknown): f is AssignmentSubmitted => !!f && typeof f === "object" && (f as { submitted?: unknown }).submitted === true;
/** `answer` on a test-mode or assignment quiz may only acknowledge the answer. */
export const isRecorded = (r: unknown): r is { recorded: true; max: number } => !!r && typeof r === "object" && (r as { recorded?: unknown }).recorded === true;

const subList = (r: Submission[] | { submissions: Submission[] }) => (Array.isArray(r) ? r : r.submissions);
const rubricList = (r: RubricItem[] | { items: RubricItem[] }) => (Array.isArray(r) ? r : r.items);

/** Every education route as a typed method. Paths and bodies follow docs/education/CONTRACT.md §2. */
export function eduApi(client: Client) {
  const get = <T>(path: string) => client.request<T>("api", `/v1${path}`);
  const send = <T>(method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, json?: unknown) =>
    client.request<T>("api", `/v1${path}`, { method, ...(json !== undefined || method !== "DELETE" ? { json: json ?? {} } : {}) });

  return {
    // ── 2.1 study ──
    home: () => get<EduHome>("/edu/home"),
    sets: () => get<StudySet[]>("/edu/sets"),
    createSet: (b: NewStudySet) => send<StudySet>("POST", "/edu/sets", b),
    set: (id: string) => get<StudySetDetail>(`/edu/sets/${enc(id)}`),
    updateSet: (id: string, b: Partial<NewStudySet> & { archived?: boolean }) => send<StudySet>("PATCH", `/edu/sets/${enc(id)}`, b),
    deleteSet: (id: string) => send<void>("DELETE", `/edu/sets/${enc(id)}`),
    addSource: (setId: string, b: { kind: SourceKind; ref: string; title: string }) => send<StudySource>("POST", `/edu/sets/${enc(setId)}/sources`, b),
    deleteSource: (setId: string, sourceId: string) => send<void>("DELETE", `/edu/sets/${enc(setId)}/sources/${enc(sourceId)}`),

    notes: (id: string) => get<Notes>(`/edu/notes/${enc(id)}`),
    updateNotes: (id: string, b: Partial<Pick<Notes, "title" | "bodyMd" | "depth" | "level">>) => send<Notes>("PATCH", `/edu/notes/${enc(id)}`, b),
    deleteNotes: (id: string) => send<void>("DELETE", `/edu/notes/${enc(id)}`),

    deck: (id: string) => get<DeckDetail>(`/edu/decks/${enc(id)}`),
    createDeck: (b: { title: string; description?: string; setId?: string | null; classId?: string | null; cards: CardInput[] }) => send<DeckDetail>("POST", "/edu/decks", b),
    updateDeck: (id: string, b: Partial<Pick<Deck, "title" | "description">>) => send<Deck>("PATCH", `/edu/decks/${enc(id)}`, b),
    deleteDeck: (id: string) => send<void>("DELETE", `/edu/decks/${enc(id)}`),
    /** Replace or reorder: cards with an `id` are kept (in this order), others are created, missing ones removed. */
    putCards: (id: string, cards: Array<CardInput & { id?: string; suspended?: boolean }>) => send<Card[]>("PUT", `/edu/decks/${enc(id)}/cards`, { cards }),
    importCards: (id: string, b: { format: "quizlet" | "anki" | "csv"; text: string; delimiter?: string }) =>
      send<{ added: number; skipped: number; warnings: string[]; deck: DeckDetail }>("POST", `/edu/decks/${enc(id)}/import`, b),

    reviewDue: (q: { deckId?: string; limit?: number } = {}) => get<ReviewDue>(`/edu/review/due${qs(q)}`),
    review: (b: { cardId: string; rating: Rating; durationMs?: number }) => send<ReviewResult>("POST", "/edu/review", b),

    /** `key: true` asks for answers (owner / class teacher only). */
    quiz: (id: string, opts: { key?: boolean } = {}) => get<Quiz>(`/edu/quizzes/${enc(id)}${opts.key ? "?key=1" : ""}`),
    createQuiz: (b: NewQuiz) => send<Quiz>("POST", "/edu/quizzes", b),
    updateQuiz: (id: string, b: Partial<NewQuiz>) => send<Quiz>("PATCH", `/edu/quizzes/${enc(id)}`, b),
    deleteQuiz: (id: string) => send<void>("DELETE", `/edu/quizzes/${enc(id)}`),
    startAttempt: (quizId: string) => send<{ id: string; startedAt: string; timeLimitSec: number | null }>("POST", `/edu/quizzes/${enc(quizId)}/attempts`),
    answer: (attemptId: string, b: { questionId: string; response: QuizResponse; confidence?: 1 | 2 | 3 }) => send<AnswerReply>("POST", `/edu/attempts/${enc(attemptId)}/answer`, b),
    finishAttempt: (attemptId: string) => send<AttemptFinish | AssignmentSubmitted>("POST", `/edu/attempts/${enc(attemptId)}/finish`),
    attempt: (attemptId: string) => get<QuizAttempt>(`/edu/attempts/${enc(attemptId)}`),

    plan: (id: string) => get<StudyPlan>(`/edu/plans/${enc(id)}`),
    updatePlan: (id: string, b: { title?: string; examAt?: string | null; items?: PlanItem[] }) => send<StudyPlan>("PATCH", `/edu/plans/${enc(id)}`, b),
    planToCalendar: (id: string, provider: "google" | "outlook") => send<{ ok: boolean; events: number; message?: string }>("POST", `/edu/plans/${enc(id)}/calendar`, { provider }),
    mastery: (q: { setId?: string; classId?: string }) => get<MasteryEntry[]>(`/edu/mastery${qs(q)}`),

    /** csv/anki/md/html return text; pdf returns `{printUrl}`. */
    exportUrl: (kind: ExportKind, id: string, format: ExportFormat, key = false) => `/v1/edu/export/${kind}/${enc(id)}${qs({ format, key: key ? 1 : 0 })}`,
    exportText: async (kind: ExportKind, id: string, format: Exclude<ExportFormat, "pdf">, key = false) =>
      (await client.raw("api", `/v1/edu/export/${kind}/${enc(id)}${qs({ format, key: key ? 1 : 0 })}`)).text(),
    exportPdf: (kind: ExportKind, id: string, key = false) => get<{ printUrl: string }>(`/edu/export/${kind}/${enc(id)}${qs({ format: "pdf", key: key ? 1 : 0 })}`),

    // ── 2.2 classes ──
    classes: () => get<EduClass[]>("/edu/classes"),
    createClass: (b: NewClass) => send<EduClass>("POST", "/edu/classes", b),
    class: (id: string) => get<EduClass>(`/edu/classes/${enc(id)}`),
    updateClass: (id: string, b: Partial<NewClass> & { joinEnabled?: boolean; archived?: boolean }) => send<EduClass>("PATCH", `/edu/classes/${enc(id)}`, b),
    deleteClass: (id: string) => send<void>("DELETE", `/edu/classes/${enc(id)}`),
    rotateJoinCode: (id: string) => send<{ joinCode: string }>("POST", `/edu/classes/${enc(id)}/join-code/rotate`),
    join: (code: string) => send<EduClass>("POST", "/edu/join", { code }),
    members: (classId: string) => get<ClassMember[]>(`/edu/classes/${enc(classId)}/members`),
    /** Existing accounts are invited (`invited`) and join only when they accept; `pending` addresses join with the code. */
    invite: (classId: string, emails: string[], role: ClassRole = "student") => send<{ invited: string[]; pending: string[]; joinCode: string | null }>("POST", `/edu/classes/${enc(classId)}/invites`, { emails, role }),
    invites: () => get<Array<{ classId: string; name: string; role: ClassRole }>>("/edu/invites"),
    answerInvite: (classId: string, answer: "accept" | "decline") => send<EduClass | void>("POST", `/edu/classes/${enc(classId)}/invite/${answer}`),
    removeMember: (classId: string, userId: string) => send<void>("DELETE", `/edu/classes/${enc(classId)}/members/${enc(userId)}`),

    materials: (classId: string) => get<ClassMaterial[]>(`/edu/classes/${enc(classId)}/materials`),
    addMaterial: (classId: string, b: { title: string; kind: ClassMaterial["kind"]; ref: string; published?: boolean }) => send<ClassMaterial>("POST", `/edu/classes/${enc(classId)}/materials`, b),
    setMaterialPublished: (id: string, published: boolean) => send<ClassMaterial>("PATCH", `/edu/materials/${enc(id)}`, { published }),

    /** Students also get `submission` (their own, or null) on each assignment. */
    assignments: (classId: string) => get<ClassAssignment[]>(`/edu/classes/${enc(classId)}/assignments`),
    createAssignment: (classId: string, b: NewAssignment) => send<Assignment>("POST", `/edu/classes/${enc(classId)}/assignments`, b),
    assignment: (id: string) => get<Assignment>(`/edu/assignments/${enc(id)}`),
    updateAssignment: (id: string, b: Partial<NewAssignment>) => send<Assignment>("PATCH", `/edu/assignments/${enc(id)}`, b),
    deleteAssignment: (id: string) => send<void>("DELETE", `/edu/assignments/${enc(id)}`),
    publishAssignment: (id: string, b: { lms?: boolean } = {}) => send<PublishResult>("POST", `/edu/assignments/${enc(id)}/publish`, b),
    /** Printable template (name box + answer regions). */
    templatePdf: (id: string) => client.raw("api", `/v1/edu/assignments/${enc(id)}/template.pdf`),

    // Control answers `{items}` (and `affected` on PUT); the mock answers a bare array. Both unwrap to the list.
    rubric: (assignmentId: string) => get<RubricItem[] | { items: RubricItem[] }>(`/edu/assignments/${enc(assignmentId)}/rubric`).then(rubricList),
    putRubric: (assignmentId: string, items: Array<Omit<RubricItem, "id" | "ord"> & { id?: string }>) =>
      send<RubricItem[] | { items: RubricItem[] }>("PUT", `/edu/assignments/${enc(assignmentId)}/rubric`, { items }).then(rubricList),
    updateRubricItem: (id: string, b: Partial<Pick<RubricItem, "label" | "points" | "description" | "kind">>) => send<{ affected: number; item: RubricItem }>("PATCH", `/edu/rubric-items/${enc(id)}`, b),

    // Control answers `{assignment, questions, rubric, submissions}`, the mock a bare array: both unwrap to the list.
    submissions: (assignmentId: string) => get<Submission[] | { submissions: Submission[] }>(`/edu/assignments/${enc(assignmentId)}/submissions`).then(subList),
    submit: (assignmentId: string, b: SubmitBody) => send<Submission>("POST", `/edu/assignments/${enc(assignmentId)}/submissions`, b),
    bulkUpload: (assignmentId: string, b: BulkBody) => send<{ draft: BulkDraftItem[] }>("POST", `/edu/assignments/${enc(assignmentId)}/bulk`, b),
    bulkConfirm: (assignmentId: string, draft: BulkDraftItem[]) => send<Submission[] | { submissions: Submission[] }>("POST", `/edu/assignments/${enc(assignmentId)}/bulk/confirm`, { draft }).then(subList),

    grade: (assignmentId: string, b: { submissionIds?: string[]; questionIds?: string[] } = {}) => send<GradingJob>("POST", `/edu/assignments/${enc(assignmentId)}/grade`, b),
    gradingJob: (id: string) => get<GradingJob>(`/edu/grading-jobs/${enc(id)}`),
    updateQuestionGrade: (id: string, b: QuestionGradePatch) => send<QuestionGrade & { total: number | null }>("PATCH", `/edu/question-grades/${enc(id)}`, b),
    /** Grades one question by hand when it has no grade yet (no AI pass); the server creates the grade on this first edit. */
    gradeByHand: (submissionId: string, questionId: string, b: QuestionGradePatch) => send<QuestionGrade & { total: number | null }>("PUT", `/edu/submissions/${enc(submissionId)}/question-grades/${enc(questionId)}`, b),
    regradeWithAi: (id: string) => send<QuestionGrade>("POST", `/edu/question-grades/${enc(id)}/regrade`),
    release: (assignmentId: string, b: { submissionIds?: string[]; lms?: boolean } = {}) => send<ReleaseResult>("POST", `/edu/assignments/${enc(assignmentId)}/release`, b),

    submission: (id: string) => get<Submission>(`/edu/submissions/${enc(id)}`),
    requestRegrade: (submissionId: string, b: { questionId: string; message: string }) => send<RegradeRequest>("POST", `/edu/submissions/${enc(submissionId)}/regrade-requests`, b),
    regradeRequests: (classId: string) => get<RegradeRequest[]>(`/edu/classes/${enc(classId)}/regrade-requests`),
    resolveRegrade: (id: string, b: { status: "resolved" | "rejected"; responseMd?: string }) => send<RegradeRequest>("PATCH", `/edu/regrade-requests/${enc(id)}`, b),

    insights: (classId: string) => get<ClassInsights>(`/edu/classes/${enc(classId)}/insights`),
    assignPractice: (classId: string, b: { topicKeys: string[]; studentIds: string[]; kind: "deck" | "quiz" }) => send<{ ok?: boolean; message?: string; requested?: boolean; prompt?: string }>("POST", `/edu/classes/${enc(classId)}/practice`, b),

    // ── 2.9 personal grading batches (no class) ──
    createBatch: (b: NewBatch) => send<PersonalBatch>("POST", "/edu/assignments", b),
    batches: () => get<PersonalBatch[]>("/edu/assignments?personal=1"),
    batchSummary: (assignmentId: string) => get<BatchSummary>(`/edu/assignments/${enc(assignmentId)}/summary`),
    /** CSV: student, one column per question, total. */
    gradesCsvUrl: (assignmentId: string) => `/v1/edu/assignments/${enc(assignmentId)}/grades.csv`,
    gradesCsv: async (assignmentId: string) => (await client.raw("api", `/v1/edu/assignments/${enc(assignmentId)}/grades.csv`)).text(),
    /** Feedback PDF for one submission, or every submission of an assignment (one section per student). */
    feedbackPdfUrl: (o: { submissionId: string } | { assignmentId: string }) =>
      "submissionId" in o ? `/v1/edu/submissions/${enc(o.submissionId)}/feedback.pdf` : `/v1/edu/assignments/${enc(o.assignmentId)}/feedback.pdf`,
    feedbackPdf: (o: { submissionId: string } | { assignmentId: string }) =>
      client.raw("api", "submissionId" in o ? `/v1/edu/submissions/${enc(o.submissionId)}/feedback.pdf` : `/v1/edu/assignments/${enc(o.assignmentId)}/feedback.pdf`),
    lmsWork: (provider: LmsProvider, courseId: string) => get<LmsWork[]>(`/edu/lms/${provider}/courses/${enc(courseId)}/work`),
    lmsImport: (provider: LmsProvider, b: { courseId: string; workId: string }) => send<PersonalBatch>("POST", `/edu/lms/${provider}/import`, b),
    passback: (assignmentId: string, b: { submissionIds?: string[] } = {}) => send<BatchPassbackResult>("POST", `/edu/assignments/${enc(assignmentId)}/passback`, b),

    // ── 2.3 capture ──
    createCapture: (target: CaptureTarget) => send<CaptureCreated>("POST", "/capture", { target }),
    capture: (id: string) => get<CaptureSession>(`/capture/${enc(id)}`),
    closeCapture: (id: string) => send<void>("DELETE", `/capture/${enc(id)}`),
    consumeCapture: (id: string, itemIds: string[]) => send<{ blobs: string[] }>("POST", `/capture/${enc(id)}/consume`, { itemIds }),
    /** Phone side: public, the token is the credential. */
    capturePublic: (token: string) => client.request<CapturePublic>("api", `/v1/capture/t/${enc(token)}`, { auth: false }),
    captureUpload: (token: string, image: Blob | ArrayBuffer | Uint8Array, mime: string, signal?: AbortSignal) =>
      client.request<{ itemId: string }>("api", `/v1/capture/t/${enc(token)}/items`, {
        method: "POST", auth: false, signal, headers: { "content-type": mime },
        body: image instanceof Uint8Array ? (image.buffer.slice(image.byteOffset, image.byteOffset + image.byteLength) as ArrayBuffer) : image,
      }),
    captureDelete: (token: string, itemId: string) => client.request<void>("api", `/v1/capture/t/${enc(token)}/items/${enc(itemId)}`, { method: "DELETE", auth: false }),
    captureDone: (token: string) => client.request<{ ok: true }>("api", `/v1/capture/t/${enc(token)}/done`, { method: "POST", auth: false, json: {} }),
    /** GET /blobs/:key (owner or class teacher; signed URLs carry `sig` and `exp`). */
    /** POST /blobs: upload one page image (JPEG/PNG/WebP/HEIC) or PDF (≤ 20 MB) for a submission or bulk upload. */
    uploadBlob: (data: Blob | ArrayBuffer, mime: string, name?: string, signal?: AbortSignal) =>
      client.request<BlobUploaded>("api", `/v1/blobs${qs({ name })}`, { method: "POST", signal, headers: { "content-type": mime }, body: data }),
    blob: (key: string, signed?: { sig: string; exp: number }) =>
      client.raw("api", `/v1/blobs/${key.split("/").map(enc).join("/")}${signed ? qs(signed) : ""}`, signed ? { auth: false } : {}),

    // ── 2.5 LMS ──
    lmsStatus: () => get<LmsStatus>("/edu/lms/status"),
    lmsCourses: (provider: LmsProvider) => get<LmsCourse[]>(`/edu/lms/${provider}/courses`),
    lmsLink: (classId: string, b: { provider: LmsProvider; courseId: string }) => send<EduClass>("POST", `/edu/classes/${enc(classId)}/lms/link`, b),
    lmsSync: (classId: string, kinds: LmsSyncKind[]) => send<{ runs: LmsSyncRun[] }>("POST", `/edu/classes/${enc(classId)}/lms/sync`, { kinds }),
    lmsRoster: (classId: string) => get<LmsRosterEntry[]>(`/edu/classes/${enc(classId)}/lms/roster`),

    // ── 2.8 learner profile (own) ──
    profile: () => get<EduProfile>("/edu/profile"),
    updateProfile: (patch: EduProfilePatch) => send<EduProfile>("PATCH", "/edu/profile", patch),

    // ── 2.6 school (org kind 'school'; admin routes need edu.school.admin) ──
    school: () => get<SchoolOverview>("/edu/school"),
    updateSchoolPolicy: (patch: SchoolPolicyPatch) => send<{ policy: SchoolPolicy }>("PATCH", "/edu/school/policy", patch),
    schoolClasses: () => get<SchoolClassRow[]>("/edu/school/classes"),
    schoolPeople: (what: "teachers" | "students", q?: string) => get<SchoolPerson[]>(`/edu/school/${what}${qs({ q })}`),
    setUnder13: (userId: string, under13: boolean) => send<SchoolPerson>("PATCH", `/edu/school/students/${enc(userId)}`, { under13 }),
    schoolAudit: (limit = 50) => get<SchoolAuditEntry[]>(`/edu/school/audit${qs({ limit })}`),
    schoolExport: () => get<Record<string, unknown>>("/edu/school/export"),
    guardians: () => get<GuardianLink[]>("/edu/school/guardians"),
    addGuardian: (studentId: string, email: string) => send<GuardianLink>("POST", "/edu/school/guardians", { studentId, email }),
    resendGuardian: (id: string) => send<GuardianLink>("POST", `/edu/school/guardians/${enc(id)}/resend`),
    removeGuardian: (id: string) => send<void>("DELETE", `/edu/school/guardians/${enc(id)}`),
    guardianDigestPreview: (id: string) => get<GuardianDigest>(`/edu/school/guardians/${enc(id)}/digest`),
    /** Guardian side: accept the emailed link, then read the weekly summaries. */
    verifyGuardian: (token: string) => send<GuardianLink>("POST", "/edu/guardians/verify", { token }),
    guardianSummary: () => get<GuardianDigest[]>("/edu/guardian/summary"),
    // Org plumbing (enterprise routes) used by the school console and the "Set up your school" flow.
    orgCurrent: () => client.request<OrgCurrent>("api", "/v1/orgs/current"),
    createSchool: (name: string, domain?: string) => client.request<OrgCurrent>("api", "/v1/orgs", { method: "POST", json: { name, kind: "school", ...(domain ? { domain } : {}) } }),
    inviteToSchool: (emails: string[], role: Role) => client.request<unknown>("api", "/v1/orgs/current/invites", { method: "POST", json: { emails, role, groupIds: [] } }),
    setSchoolRole: (userId: string, role: Role) => client.request<unknown>("api", `/v1/orgs/current/members/${enc(userId)}`, { method: "PATCH", json: { role } }),
  };
}

export type EduApi = ReturnType<typeof eduApi>;
