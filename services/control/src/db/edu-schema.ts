// Education tables (docs/education/CONTRACT.md §1). Migrations 0040–0049 (0045 links them to enterprise orgs/spaces). `study_chunks.embedding vector(1024)` is
// added by hand in 0040 only when pgvector is available, so it is not declared here (read it with raw SQL).
import { sql } from "drizzle-orm";
import {
  bigserial, boolean, date, index, integer, jsonb, pgTable, primaryKey, real, smallint, text, timestamp, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import { blobs, documents, groups, orgs, sources, spaces, users } from "./schema";
import type { AssignmentQuestion, ClassPolicy, PlanItem, QuizQuestion, SourceRef } from "@hermes/protocol";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();
const owner = (name = "owner_id") => uuid(name).notNull().references(() => users.id, { onDelete: "cascade" });

// ── 0040_edu_core ──────────────────────────────────────────────────────────────
export const studySets = pgTable("study_sets", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: owner(),
  orgId: uuid("org_id").references(() => orgs.id, { onDelete: "set null" }),
  classId: uuid("class_id"),
  title: text("title").notNull(),
  subject: text("subject").notNull().default(""),
  level: text("level", { enum: ["middle", "high", "college", "grad", "pro"] }),
  description: text("description").notNull().default(""),
  color: text("color"),
  emoji: text("emoji"),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("study_sets_owner_idx").on(t.ownerId, t.updatedAt), index("study_sets_class_idx").on(t.classId)]);

export const studySources = pgTable("study_sources", {
  id: uuid("id").primaryKey().defaultRandom(),
  setId: uuid("set_id").notNull().references(() => studySets.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["file", "url", "youtube", "topic", "class_material", "capture"] }).notNull(),
  title: text("title").notNull().default(""),
  ref: text("ref").notNull().default(""),
  pages: integer("pages"),
  textChars: integer("text_chars").notNull().default(0),
  status: text("status", { enum: ["pending", "ready", "error"] }).notNull().default("pending"),
  error: text("error"),
  createdAt: createdAt(),
}, (t) => [index("study_sources_set_idx").on(t.setId)]);

export const studyChunks = pgTable("study_chunks", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  setId: uuid("set_id").notNull().references(() => studySets.id, { onDelete: "cascade" }),
  sourceId: uuid("source_id").notNull().references(() => studySources.id, { onDelete: "cascade" }),
  ord: integer("ord").notNull(),
  page: integer("page"),
  text: text("text").notNull(),
  createdAt: createdAt(),
}, (t) => [
  index("study_chunks_set_idx").on(t.setId, t.sourceId, t.ord),
  index("study_chunks_tsv_idx").using("gin", sql`to_tsvector('simple', ${t.text})`),
]);

export const notes = pgTable("notes", {
  id: uuid("id").primaryKey().defaultRandom(),
  setId: uuid("set_id").notNull().references(() => studySets.id, { onDelete: "cascade" }),
  ownerId: owner(),
  title: text("title").notNull(),
  depth: text("depth", { enum: ["summary", "standard", "comprehensive"] }).notNull().default("standard"),
  level: text("level", { enum: ["middle", "high", "college", "grad", "pro"] }),
  bodyMd: text("body_md").notNull().default(""),
  citations: jsonb("citations").$type<SourceRef[]>().notNull().default([]),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("notes_set_idx").on(t.setId)]);

export const decks = pgTable("decks", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: owner(),
  setId: uuid("set_id").references(() => studySets.id, { onDelete: "set null" }),
  classId: uuid("class_id"),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  cardCount: integer("card_count").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("decks_owner_idx").on(t.ownerId), index("decks_set_idx").on(t.setId), index("decks_class_idx").on(t.classId)]);

export const cards = pgTable("cards", {
  id: uuid("id").primaryKey().defaultRandom(),
  deckId: uuid("deck_id").notNull().references(() => decks.id, { onDelete: "cascade" }),
  ord: integer("ord").notNull(),
  kind: text("kind", { enum: ["basic", "cloze", "mcq", "image"] }).notNull().default("basic"),
  frontMd: text("front_md").notNull(),
  backMd: text("back_md").notNull(),
  choices: jsonb("choices").$type<{ id: string; md: string }[]>(),
  imageBlob: text("image_blob"),
  tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
  source: jsonb("source").$type<SourceRef>(),
  suspended: boolean("suspended").notNull().default(false),
  createdAt: createdAt(),
}, (t) => [index("cards_deck_idx").on(t.deckId, t.ord)]);

const cardState = (name: string) => text(name, { enum: ["new", "learning", "review", "relearning"] });
export const cardStates = pgTable("card_states", {
  cardId: uuid("card_id").notNull().references(() => cards.id, { onDelete: "cascade" }),
  userId: owner("user_id"),
  due: ts("due").notNull(),
  stability: real("stability").notNull(),
  difficulty: real("difficulty").notNull(),
  elapsedDays: integer("elapsed_days").notNull().default(0),
  scheduledDays: integer("scheduled_days").notNull().default(0),
  reps: integer("reps").notNull().default(0),
  lapses: integer("lapses").notNull().default(0),
  state: cardState("state").notNull(),
  /** Index into the (re)learning steps (0046); null outside learning/relearning. */
  step: smallint("step"),
  lastReview: ts("last_review"),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.cardId, t.userId] }), index("card_states_user_due_idx").on(t.userId, t.due)]);

export const reviewLog = pgTable("review_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  cardId: uuid("card_id").notNull().references(() => cards.id, { onDelete: "cascade" }),
  userId: owner("user_id"),
  rating: smallint("rating").notNull(),
  state: cardState("state").notNull(),
  due: ts("due").notNull(),
  stability: real("stability").notNull(),
  difficulty: real("difficulty").notNull(),
  elapsedDays: integer("elapsed_days").notNull(),
  scheduledDays: integer("scheduled_days").notNull(),
  reviewedAt: ts("reviewed_at").notNull(),
  durationMs: integer("duration_ms"),
  createdAt: createdAt(),
}, (t) => [index("review_log_user_idx").on(t.userId, t.reviewedAt)]);

export const quizzes = pgTable("quizzes", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: owner(),
  setId: uuid("set_id").references(() => studySets.id, { onDelete: "set null" }),
  classId: uuid("class_id"),
  assignmentId: uuid("assignment_id"),
  title: text("title").notNull(),
  mode: text("mode", { enum: ["practice", "test"] }).notNull().default("practice"),
  timeLimitSec: integer("time_limit_sec"),
  examFormat: text("exam_format"),
  shuffle: boolean("shuffle").notNull().default(false),
  questions: jsonb("questions").$type<QuizQuestion[]>().notNull().default([]),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("quizzes_owner_idx").on(t.ownerId), index("quizzes_set_idx").on(t.setId), index("quizzes_class_idx").on(t.classId)]);

export interface StoredAnswer { questionId: string; response: unknown; correct: boolean; score: number; max: number; confidence?: number; at: string; feedback?: string; /** The short-answer judge failed: not a zero, a teacher has to grade it. */ unjudged?: boolean }
export const quizAttempts = pgTable("quiz_attempts", {
  id: uuid("id").primaryKey().defaultRandom(),
  quizId: uuid("quiz_id").notNull().references(() => quizzes.id, { onDelete: "cascade" }),
  userId: owner("user_id"),
  startedAt: ts("started_at").notNull(),
  finishedAt: ts("finished_at"),
  answers: jsonb("answers").$type<StoredAnswer[]>().notNull().default([]),
  score: real("score"),
  maxScore: real("max_score").notNull().default(0),
  byTopic: jsonb("by_topic").$type<Record<string, { score: number; max: number }>>(),
  createdAt: createdAt(),
}, (t) => [index("quiz_attempts_quiz_user_idx").on(t.quizId, t.userId)]);

export const studyPlans = pgTable("study_plans", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: owner(),
  setId: uuid("set_id").references(() => studySets.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  examAt: ts("exam_at"),
  items: jsonb("items").$type<PlanItem[]>().notNull().default([]),
  calendar: jsonb("calendar"),
  createdAt: createdAt(),
}, (t) => [index("study_plans_owner_idx").on(t.ownerId)]);

export const mastery = pgTable("mastery", {
  userId: owner("user_id"),
  topicKey: text("topic_key").notNull(),
  setId: uuid("set_id"),
  classId: uuid("class_id"),
  score: real("score").notNull(),
  evidence: integer("evidence").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [primaryKey({ columns: [t.userId, t.topicKey] }), index("mastery_class_idx").on(t.classId)]);

export const streaks = pgTable("streaks", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  current: integer("current").notNull().default(0),
  best: integer("best").notNull().default(0),
  lastDay: date("last_day"),
  tz: text("tz").notNull().default("UTC"),
  createdAt: createdAt(),
});

// ── 0041_edu_classes ───────────────────────────────────────────────────────────
export interface ClassLms { provider: "classroom" | "canvas"; courseId: string; host?: string; linkedAt: string }
export const classes = pgTable("classes", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: owner(),
  orgId: uuid("org_id").references(() => orgs.id, { onDelete: "set null" }),
  /** Class space (kind 'class') holding published material; its audience is `groupId` (0045). */
  spaceId: uuid("space_id").references(() => spaces.id, { onDelete: "set null" }),
  /** Org group mirroring the active roster (space_members principal_type 'group'). */
  groupId: uuid("group_id").references(() => groups.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  subject: text("subject").notNull().default(""),
  gradeLevel: text("grade_level").notNull().default(""),
  section: text("section").notNull().default(""),
  color: text("color"),
  joinCode: text("join_code").notNull(),
  joinEnabled: boolean("join_enabled").notNull().default(true),
  policy: jsonb("policy").$type<ClassPolicy>().notNull(),
  lms: jsonb("lms").$type<ClassLms>(),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("classes_join_code_uq").on(t.joinCode), index("classes_owner_idx").on(t.ownerId), index("classes_org_idx").on(t.orgId).where(sql`${t.orgId} is not null`)]);

export const classMembers = pgTable("class_members", {
  classId: uuid("class_id").notNull().references(() => classes.id, { onDelete: "cascade" }),
  userId: owner("user_id"),
  role: text("role", { enum: ["teacher", "student", "ta"] }).notNull(),
  status: text("status", { enum: ["active", "invited", "removed"] }).notNull().default("active"),
  lmsUserId: text("lms_user_id"),
  joinedAt: ts("joined_at"),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.classId, t.userId] }), index("class_members_user_idx").on(t.userId)]);

export const guardianLinks = pgTable("guardian_links", {
  id: uuid("id").primaryKey().defaultRandom(),
  guardianUserId: uuid("guardian_user_id").references(() => users.id, { onDelete: "cascade" }),
  guardianEmail: text("guardian_email").notNull(),
  studentUserId: owner("student_user_id"),
  classId: uuid("class_id").references(() => classes.id, { onDelete: "cascade" }),
  verifiedAt: ts("verified_at"),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  /** School that invited the guardian (0045). */
  orgId: uuid("org_id").references(() => orgs.id, { onDelete: "cascade" }),
  /** sha256 of the emailed verification token (cleared once verified). */
  tokenHash: text("token_hash"),
  tokenExpiresAt: ts("token_expires_at"),
  lastDigestAt: ts("last_digest_at"),
  createdAt: createdAt(),
}, (t) => [
  index("guardian_links_student_idx").on(t.studentUserId),
  uniqueIndex("guardian_links_token_uq").on(t.tokenHash).where(sql`${t.tokenHash} is not null`),
  uniqueIndex("guardian_links_pair_uq").on(t.studentUserId, sql`lower(${t.guardianEmail})`),
  index("guardian_links_org_idx").on(t.orgId),
]);

export const classMaterials = pgTable("class_materials", {
  id: uuid("id").primaryKey().defaultRandom(),
  classId: uuid("class_id").notNull().references(() => classes.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  kind: text("kind", { enum: ["file", "url", "drive"] }).notNull(),
  ref: text("ref").notNull(),
  published: boolean("published").notNull().default(false),
  /** Knowledge source / document in the class space while published (0045). */
  sourceId: uuid("source_id").references(() => sources.id, { onDelete: "set null" }),
  documentId: uuid("document_id").references(() => documents.id, { onDelete: "set null" }),
  createdAt: createdAt(),
}, (t) => [index("class_materials_class_idx").on(t.classId)]);

export const assignments = pgTable("assignments", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Null = a personal grading batch (0049, contract §2.9): visible to `created_by` only. */
  classId: uuid("class_id").references(() => classes.id, { onDelete: "cascade" }),
  createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  instructionsMd: text("instructions_md").notNull().default(""),
  kind: text("kind", { enum: ["quiz", "written", "essay"] }).notNull(),
  status: text("status", { enum: ["draft", "published", "closed"] }).notNull().default("draft"),
  dueAt: ts("due_at"),
  points: real("points").notNull().default(0),
  questions: jsonb("questions").$type<AssignmentQuestion[]>().notNull().default([]),
  quizId: uuid("quiz_id").references(() => quizzes.id, { onDelete: "set null" }),
  policy: jsonb("policy").$type<Partial<ClassPolicy>>(),
  templateBlob: text("template_blob"),
  /**
   * Classroom courseWorkId / Canvas assignmentId. `origin`: "tavix" (created by publish, Classroom allows passback)
   * or "lms" (imported by coursework sync, or by a personal LMS import, which also stores `courseId`); `passback` and
   * `url` come from the LMS.
   */
  lms: jsonb("lms").$type<{ provider: "classroom" | "canvas"; courseId?: string; courseWorkId?: string; assignmentId?: string; passback?: boolean; url?: string | null; origin?: "tavix" | "lms" }>(),
  publishedAt: ts("published_at"),
  createdAt: createdAt(),
}, (t) => [
  index("assignments_class_idx").on(t.classId, t.dueAt),
  index("assignments_personal_idx").on(t.createdBy, t.createdAt).where(sql`${t.classId} is null`),
]);

export const rubricItems = pgTable("rubric_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  assignmentId: uuid("assignment_id").notNull().references(() => assignments.id, { onDelete: "cascade" }),
  questionId: text("question_id").notNull(),
  ord: integer("ord").notNull().default(0),
  label: text("label").notNull(),
  points: real("points").notNull(),
  description: text("description").notNull().default(""),
  kind: text("kind", { enum: ["deduction", "credit"] }).notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("rubric_items_assignment_idx").on(t.assignmentId, t.questionId, t.ord)]);

export interface StoredPage { blob: string; w: number; h: number; questionIds: string[] }
export const submissions = pgTable("submissions", {
  id: uuid("id").primaryKey().defaultRandom(),
  assignmentId: uuid("assignment_id").notNull().references(() => assignments.id, { onDelete: "cascade" }),
  studentId: uuid("student_id").references(() => users.id, { onDelete: "cascade" }),
  studentName: text("student_name").notNull().default(""),
  status: text("status", { enum: ["missing", "submitted", "grading", "graded", "reviewed", "released", "returned"] }).notNull().default("missing"),
  source: text("source", { enum: ["tavix", "upload", "capture", "classroom", "canvas"] }).notNull().default("tavix"),
  submittedAt: ts("submitted_at"),
  late: boolean("late").notNull().default(false),
  pages: jsonb("pages").$type<StoredPage[]>().notNull().default([]),
  textMd: text("text_md"),
  quizAttemptId: uuid("quiz_attempt_id").references(() => quizAttempts.id, { onDelete: "set null" }),
  lmsSubmissionId: text("lms_submission_id"),
  releasedAt: ts("released_at"),
  total: real("total"),
  createdAt: createdAt(),
}, (t) => [
  index("submissions_assignment_idx").on(t.assignmentId), index("submissions_student_idx").on(t.studentId),
  // 0046: one Vixi AI submission per LMS submission (idempotent submission sync).
  uniqueIndex("submissions_lms_uq").on(t.assignmentId, t.lmsSubmissionId).where(sql`${t.lmsSubmissionId} is not null`),
]);

export interface StoredAdjustment { points: number; reason: string; page?: number; box?: [number, number, number, number] }
/** Where an applied rubric item was seen on the student's pages (0047; grader output or a teacher's pin). */
export interface StoredAnchor { itemId: string; page: number; box: [number, number, number, number] }
export const questionGrades = pgTable("question_grades", {
  id: uuid("id").primaryKey().defaultRandom(),
  submissionId: uuid("submission_id").notNull().references(() => submissions.id, { onDelete: "cascade" }),
  questionId: text("question_id").notNull(),
  score: real("score"),
  max: real("max").notNull(),
  status: text("status", { enum: ["pending", "ai", "approved", "edited"] }).notNull().default("pending"),
  appliedItems: uuid("applied_items").array().notNull().default(sql`'{}'::uuid[]`),
  adjustments: jsonb("adjustments").$type<StoredAdjustment[]>().notNull().default([]),
  itemAnchors: jsonb("item_anchors").$type<StoredAnchor[]>().notNull().default([]),
  feedbackMd: text("feedback_md").notNull().default(""),
  aiConfidence: real("ai_confidence"),
  aiModel: text("ai_model"),
  gradedBy: uuid("graded_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("question_grades_sub_q_uq").on(t.submissionId, t.questionId),
  index("question_grades_items_idx").using("gin", t.appliedItems),
]);

export const regradeRequests = pgTable("regrade_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  submissionId: uuid("submission_id").notNull().references(() => submissions.id, { onDelete: "cascade" }),
  questionId: text("question_id").notNull(),
  studentId: owner("student_id"),
  message: text("message").notNull(),
  status: text("status", { enum: ["open", "resolved", "rejected"] }).notNull().default("open"),
  responseMd: text("response_md"),
  aiSuggestion: jsonb("ai_suggestion"),
  resolvedBy: uuid("resolved_by").references(() => users.id, { onDelete: "set null" }),
  resolvedAt: ts("resolved_at"),
  createdAt: createdAt(),
}, (t) => [index("regrade_requests_submission_idx").on(t.submissionId)]);

export const gradingJobs = pgTable("grading_jobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  assignmentId: uuid("assignment_id").notNull().references(() => assignments.id, { onDelete: "cascade" }),
  requestedBy: owner("requested_by"),
  scope: jsonb("scope").$type<{ submissionIds?: string[]; questionIds?: string[] }>().notNull().default({}),
  status: text("status", { enum: ["queued", "running", "done", "failed", "cancelled"] }).notNull().default("queued"),
  total: integer("total").notNull().default(0),
  done: integer("done").notNull().default(0),
  failed: integer("failed").notNull().default(0),
  error: text("error"),
  startedAt: ts("started_at"),
  finishedAt: ts("finished_at"),
  createdAt: createdAt(),
}, (t) => [index("grading_jobs_assignment_idx").on(t.assignmentId)]);

// ── 0042_edu_capture_blobs ─────────────────────────────────────────────────────
// `blobs` is the shared store's table (schema.ts, enterprise 0021_blobs); capture_items.blob_key references it.

export type CaptureTargetRow = { kind: "chat" | "study_set" | "submission" | "bulk"; id?: string };
export const captureSessions = pgTable("capture_sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: owner("user_id"),
  tokenHash: text("token_hash").notNull(),
  target: jsonb("target").$type<CaptureTargetRow>().notNull(),
  status: text("status", { enum: ["open", "closed", "expired"] }).notNull().default("open"),
  maxItems: integer("max_items").notNull().default(30),
  expiresAt: ts("expires_at").notNull(),
  lastActivityAt: ts("last_activity_at").notNull(),
  deviceHint: text("device_hint"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("capture_sessions_token_uq").on(t.tokenHash), index("capture_sessions_user_idx").on(t.userId)]);

export const captureItems = pgTable("capture_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  sessionId: uuid("session_id").notNull().references(() => captureSessions.id, { onDelete: "cascade" }),
  blobKey: text("blob_key").notNull().references(() => blobs.key, { onDelete: "cascade" }),
  ord: integer("ord").notNull(),
  w: integer("w").notNull().default(0),
  h: integer("h").notNull().default(0),
  createdAt: createdAt(),
  consumedAt: ts("consumed_at"),
}, (t) => [index("capture_items_session_idx").on(t.sessionId, t.ord)]);

// ── 0043_edu_lms ───────────────────────────────────────────────────────────────
export const lmsLinks = pgTable("lms_links", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: owner("user_id"),
  provider: text("provider", { enum: ["classroom", "canvas"] }).notNull(),
  host: text("host"),
  externalUserId: text("external_user_id").notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("lms_links_user_provider_uq").on(t.userId, t.provider, t.host)]);

export const lmsSyncRuns = pgTable("lms_sync_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  classId: uuid("class_id").notNull().references(() => classes.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["roster", "coursework", "submissions", "grades"] }).notNull(),
  status: text("status", { enum: ["running", "done", "failed"] }).notNull().default("running"),
  counts: jsonb("counts").$type<Record<string, number>>().notNull().default({}),
  error: text("error"),
  startedAt: ts("started_at").notNull(),
  finishedAt: ts("finished_at"),
  createdAt: createdAt(),
}, (t) => [index("lms_sync_runs_class_idx").on(t.classId, t.startedAt)]);

// ── 0046_edu_lms_roster ─────────────────────────────────────────────────────────
/**
 * The LMS roster of a linked class (roster sync). `user_id` is the matched Vixi AI account (also a class member with
 * `class_members.lms_user_id`); null = a roster-only student who has no Vixi AI account yet. LMS submissions of
 * roster-only students are imported with `student_id` null and `student_name` (like unmatched bulk uploads) and get
 * attached once a later roster sync matches the account.
 */
export const lmsRoster = pgTable("lms_roster", {
  id: uuid("id").primaryKey().defaultRandom(),
  classId: uuid("class_id").notNull().references(() => classes.id, { onDelete: "cascade" }),
  provider: text("provider", { enum: ["classroom", "canvas"] }).notNull(),
  lmsUserId: text("lms_user_id").notNull(),
  email: text("email"),
  name: text("name").notNull().default(""),
  userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("lms_roster_class_user_uq").on(t.classId, t.lmsUserId)]);

// ── 0044_edu_events ────────────────────────────────────────────────────────────
export const EDU_EVENT_KINDS = ["card_review", "quiz_answer", "quiz_done", "tutor_turn", "submission", "release", "capture"] as const;
export const eduEvents = pgTable("edu_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: owner("user_id"),
  classId: uuid("class_id"),
  setId: uuid("set_id"),
  kind: text("kind", { enum: EDU_EVENT_KINDS }).notNull(),
  topicKey: text("topic_key"),
  payload: jsonb("payload").notNull().default({}),
  at: ts("at").notNull(),
  createdAt: createdAt(),
}, (t) => [index("edu_events_class_at_idx").on(t.classId, t.at), index("edu_events_user_at_idx").on(t.userId, t.at)]);

/** Per-school student flags (0045). Kept out of `memberships` on purpose (enterprise owns it). */
export const eduStudentFlags = pgTable("edu_student_flags", {
  orgId: uuid("org_id").notNull().references(() => orgs.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  under13: boolean("under13").notNull().default(false),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: updatedAt(),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.orgId, t.userId] })]);

/** Learner profile (0048): what someone is here for (student / teacher / school / guardian), chosen at sign-up. */
export const eduProfiles = pgTable("edu_profiles", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  role: text("role", { enum: ["student", "teacher", "school", "guardian"] }),
  level: text("level", { enum: ["middle", "high", "college", "grad", "pro"] }),
  subjects: text("subjects").array().notNull().default(sql`'{}'::text[]`),
  under13: boolean("under13").notNull().default(false),
  onboardedAt: ts("onboarded_at"),
  updatedAt: updatedAt(),
  createdAt: createdAt(),
});
