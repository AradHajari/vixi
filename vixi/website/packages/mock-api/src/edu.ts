// Mock of the education control API (docs/education/CONTRACT.md §2): /v1/edu/*, /v1/capture/*, /v1/blobs/*.
// In memory, shared by the web mock (server.ts) and the mobile mock (apps/mobile/e2e/mock-server.ts), so imports are
// relative `.ts` paths (Node type stripping). Grading is simulated: an "AI" picks rubric items deterministically.
import type http from "node:http";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { deflateSync } from "node:zlib";
import { checkAnswer, expectedText, summarizeAttempt } from "../../client/src/edu/check.ts";
import { dueCounts, newCardState, next as fsrsNext, preview as fsrsPreview } from "../../client/src/edu/fsrs.ts";
import { cardsToCsv, gradesToCsv, importCards, toAnkiTsv } from "../../client/src/edu/io.ts";
import { samplePdf } from "./files.ts";
import {
  CAPTURE_MAX_BYTES, CAPTURE_MAX_ITEMS, CAPTURE_TTL_SEC, CLASSROOM_SCOPES, DEFAULT_CLASS_POLICY, eduLink, questionScore, stripAnswers,
  type Adjustment, type Assignment, type AssignmentQuestion, type AttemptAnswer, type BulkDraftItem, type CaptureItem, type CaptureTarget,
  type Card, type CardInput, type CardState, type ClassMaterial, type ClassMember, type ClassPolicy, type ClassRole, type Deck, type EduClass,
  type EduMistakes, type GradingJob, type GradingSummary, type InternalBulkConfirmed, type InternalBulkProposal, type InternalGradingJob, type ItemAnchor, type MasteryEntry, type Notes, type PlanItem, type QuestionGrade, type Quiz, type QuizAttempt, type QuizQuestion,
  type AssignmentLms, type BatchPassbackResult, type BatchSummary, type LmsWork, type PersonalBatch,
  type QuizResponse, type Rating, type RegradeRequest, type RubricItem, type StudyPlan, type StudySet, type StudySource, type Submission,
  SchoolPolicyPatch, effectiveClassPolicy, initialClassPolicy, lockedViolations, mergeSchoolPolicy, schoolPolicyFrom,
  EduProfilePatch, type EduProfile,
  type GuardianDigest, type GuardianLink, type SchoolAuditEntry, type SchoolClassRow, type SchoolOverview, type SchoolPerson, type SchoolPolicy, type SchoolPolicyField,
} from "../../protocol/src/edu.ts";

type Frame = { ch: string; kind: string; body?: unknown };
export interface EduMockDeps {
  push(userId: string, frame: Frame): void;
  /** Name and email of a real mock account (null for roster-only students). */
  user(userId: string): { id: string; email: string; name: string } | null;
  apiUrl(): string;
  /** Web app origin (capture URLs: `${webUrl}/c/${token}`, print views). */
  webUrl(): string;
  /** Whole grading job duration (default 3000 ms). */
  gradingMs?: number;
  /** Courses from the Classroom/Canvas fakes (server.ts lmsCourses), so link/sync ids match. */
  lmsCourses?(provider: "classroom" | "canvas"): Array<{ id: string; name: string; section?: string; url?: string | null }>;
  /** Whether the user has the `google_classroom` / `canvas` connection connected (LMS status follows the connections). */
  connected?(userId: string, connectionId: "google_classroom" | "canvas"): boolean;
  /** Org membership (the Vixi AI for Work mock, work.ts `school`). Without it nobody is in a school (school routes 403). */
  org?: EduOrgBridge;
  /**
   * Classes enabled for everyone (control EDU_CLASSES_ENABLED; mock MOCK_EDU_CLASSES=1). Off: classes are Vixi AI for
   * schools, as in control: school-org members create classes and a school's classes are joinable; anything else is
   * 403 schools_only. Seeded (sales-provisioned) classes stay.
   */
  classesEnabled?: boolean;
  /**
   * AI grading plan gate (control `gradingModel`, EDU_GRADING_MIN_PLAN=plus): false → 403 upgrade_required on grade /
   * regrade with AI, and the chat says so instead of grading. Omitted = everyone may grade.
   */
  canGrade?(userId: string): boolean;
}
/** Same text as control's GRADING_UPGRADE_MESSAGE (services/control/src/services/edu/llm.ts). */
export const GRADING_UPGRADE_MESSAGE = "Grading student work with Vixi is on Plus and Pro. Upgrade to grade this batch; you can still review, grade by hand and export for free.";
interface OrgLite { id: string; name: string; slug: string; kind: "school" | "company"; settings: Record<string, unknown> }
type OrgRole = "owner" | "admin" | "security_admin" | "billing_admin" | "member" | "guest" | "viewer" | "school_admin" | "teacher" | "student" | "guardian";
export interface EduOrgBridge {
  of(uid: string): { org: OrgLite; role: string; permissions: string[] } | null;
  org(orgId: string): OrgLite | null;
  members(orgId: string): Array<{ id: string; email: string; name: string; role: string; status: string; createdAt: string }>;
  setSettings(orgId: string, settings: Record<string, unknown>): void;
  audit(orgId: string, actorId: string, action: string, summary: string, extra?: { target?: string | null; targetLabel?: string | null; meta?: Record<string, unknown>; at?: string }): void;
  auditOf(orgId: string): Array<{ id: string; at: string; actor: { id: string; name: string }; action: string; target: string | null; summary: string; meta: Record<string, unknown> }>;
  create(name: string, admin: { id: string; email: string; name: string; role: OrgRole }, people: Array<{ id: string; email: string; name: string; role: OrgRole }>, settings?: Record<string, unknown>, domain?: string): string;
}
export interface EduChatReply { tools: string[]; text: string; slow: boolean; wait?: () => Promise<string> }

const nowIso = () => new Date().toISOString();
const DAY = 86_400_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const json = (res: http.ServerResponse, status: number, body?: unknown) => {
  if (status === 204 || body === undefined) { res.writeHead(status === 200 ? 204 : status); res.end(); return; }
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const err = (res: http.ServerResponse, status: number, code: string, message: string, details?: Record<string, unknown>) => json(res, status, { error: { code, message, ...(details ? { details } : {}) } });
class EduError extends Error {
  status: number; code: string; details?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) { super(message); this.status = status; this.code = code; this.details = details; }
}
const notFound = (what: string) => new EduError(404, "not_found", `No such ${what}.`);
/** Control's lib/errors SCHOOLS_ONLY_MESSAGE (403 schools_only: classes outside a school). */
export const SCHOOLS_ONLY_MESSAGE = "Classes are part of Vixi AI for schools. Contact our team to set one up for your school.";
const schoolsOnly = () => new EduError(403, "schools_only", SCHOOLS_ONLY_MESSAGE, { contactPath: "/for/schools" });
const forbidden = (msg = "You don't have access to this.") => new EduError(403, "forbidden", msg);
const invalid = (msg: string) => new EduError(400, "invalid", msg);

async function rawBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > limit) throw new EduError(413, "too_large", "The image is larger than 20 MB.");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}
async function jsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const b = await rawBody(req, 1 << 22);
  if (!b.length) return {};
  try { return JSON.parse(b.toString("utf8")) as Record<string, unknown>; } catch { throw invalid("Body must be JSON."); }
}
const str = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback);

// ── PNG fixtures (worksheet scans), generated deterministically ───────────────
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** 8-bit grayscale PNG from a w*h pixel buffer. */
export function grayPng(w: number, h: number, px: Uint8Array): Buffer {
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w + 1)] = 0; Buffer.from(px.buffer, px.byteOffset + y * w, w).copy(raw, y * (w + 1) + 1); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** A letter-size worksheet scan: name box, three answer regions with ruled lines and pencil "handwriting". */
export function worksheetPng(seed: number, w = 340, h = 440): Buffer {
  const px = new Uint8Array(w * h).fill(246);
  const r = rng(seed * 7919 + 1);
  const set = (x: number, y: number, v: number) => { if (x >= 0 && y >= 0 && x < w && y < h) px[(y | 0) * w + (x | 0)] = Math.min(px[(y | 0) * w + (x | 0)]!, v); };
  const rect = (x0: number, y0: number, x1: number, y1: number, v: number) => { for (let x = x0; x <= x1; x++) { set(x, y0, v); set(x, y1, v); } for (let y = y0; y <= y1; y++) { set(x0, y, v); set(x1, y, v); } };
  rect(20, 16, 170, 44, 90); // name box
  for (let x = 190; x < w - 20; x += 3) set(x, 30, 150); // title rule
  const regions = [[60, 160], [175, 285], [300, 425]] as const;
  for (const [top, bottom] of regions) {
    for (let x = 20; x < 70; x++) set(x, top - 8, 70); // question label
    for (let y = top + 22; y < bottom; y += 22) for (let x = 20; x < w - 20; x++) set(x, y, 205);
    // handwriting: a few wobbly strokes per ruled line
    for (let y = top + 18; y < bottom - 6; y += 22) {
      let x = 26 + r() * 20, yy = y;
      const end = 80 + r() * (w - 140);
      while (x < end) { x += 0.6; yy = y - 6 + Math.sin(x / (2 + r() * 2)) * 4 + r() * 1.5; set(x, yy, 40); set(x, yy + 1, 60); }
    }
  }
  // name scribble
  for (let x = 28; x < 150; x += 0.5) set(x, 32 + Math.sin(x / 3 + seed) * 5, 35);
  return grayPng(w, h, px);
}

/** Width and height of a PNG or JPEG, or null. */
export function imageSize(b: Buffer): { w: number; h: number } | null {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1]!;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}

// ── seed content ──────────────────────────────────────────────────────────────
const PHOTO_CARDS: CardInput[] = [
  ["Photosynthesis", "The process plants, algae and some bacteria use to turn light energy, CO₂ and water into glucose and oxygen."],
  ["Overall equation", "$6CO_2 + 6H_2O \\xrightarrow{light} C_6H_{12}O_6 + 6O_2$"],
  ["Chloroplast", "The organelle where photosynthesis happens."],
  ["Chlorophyll a", "The main pigment; absorbs red and blue light and reflects green."],
  ["Thylakoid", "Membrane sacs inside the chloroplast where the light-dependent reactions happen."],
  ["Stroma", "The fluid around the thylakoids where the Calvin cycle happens."],
  ["Light-dependent reactions", "Use light to split water, release O₂ and make ATP and NADPH."],
  ["Photolysis", "Splitting water with light energy: $2H_2O \\to 4H^+ + 4e^- + O_2$."],
  ["Calvin cycle", "Light-independent reactions that use ATP and NADPH to fix CO₂ into sugar."],
  ["RuBisCO", "The enzyme that fixes CO₂ to RuBP in the Calvin cycle."],
  ["Stomata", "Pores in the leaf that let CO₂ in and O₂ and water vapour out."],
  ["Limiting factors", "Light intensity, CO₂ concentration and temperature limit the rate of photosynthesis."],
].map(([front_md, back_md], i) => ({ kind: "basic", front_md: front_md!, back_md: back_md!, tags: [i < 3 ? "overview" : i < 8 ? "light-reactions" : "calvin-cycle"] }));

const PHOTO_QUIZ: QuizQuestion[] = [
  { id: "q1", kind: "mcq", topic: "Pigments", points: 1, prompt_md: "Which pigment absorbs most of the light used in photosynthesis?",
    choices: [{ id: "a", md: "Chlorophyll a" }, { id: "b", md: "Carotene" }, { id: "c", md: "Xanthophyll" }, { id: "d", md: "Anthocyanin" }], answer: "a",
    explanation_md: "Chlorophyll a is the primary pigment; the others are accessory pigments." },
  { id: "q2", kind: "multi", topic: "Light reactions", points: 2, prompt_md: "Which are products of the light-dependent reactions? Select all that apply.",
    choices: [{ id: "a", md: "ATP" }, { id: "b", md: "NADPH" }, { id: "c", md: "O₂" }, { id: "d", md: "Glucose" }], answer: ["a", "b", "c"],
    explanation_md: "Glucose is made later, in the Calvin cycle." },
  { id: "q3", kind: "truefalse", topic: "Calvin cycle", points: 1, prompt_md: "The Calvin cycle uses light directly.", answer: false,
    explanation_md: "It uses ATP and NADPH from the light reactions, not light itself." },
  { id: "q4", kind: "fill", topic: "Calvin cycle", points: 1, prompt_md: "The enzyme that fixes CO₂ in the Calvin cycle is ____.", answer: "RuBisCO",
    accept: ["rubisco", "ribulose bisphosphate carboxylase"], explanation_md: "RuBisCO attaches CO₂ to RuBP." },
  { id: "q5", kind: "numeric", topic: "Equation", points: 1, prompt_md: "How many CO₂ molecules are needed to make one glucose molecule?", answer: 6,
    explanation_md: "$6CO_2 + 6H_2O \\to C_6H_{12}O_6 + 6O_2$" },
  { id: "q6", kind: "math", topic: "Rates", points: 2, prompt_md: "A leaf releases $V(t) = 2t^2 + 3t$ mL of oxygen after $t$ minutes. Write $V'(t)$.",
    answer: "4t + 3", explanation_md: "Differentiate term by term: $V'(t) = 4t + 3$." },
  { id: "q7", kind: "order", topic: "Light reactions", points: 2, prompt_md: "Put these steps in order.",
    choices: [{ id: "a", md: "Light is absorbed by chlorophyll" }, { id: "b", md: "Water is split (photolysis)" }, { id: "c", md: "ATP and NADPH are made" }, { id: "d", md: "CO₂ is fixed in the Calvin cycle" }],
    answer: ["a", "b", "c", "d"] },
  { id: "q8", kind: "short", topic: "Ecology", points: 3, prompt_md: "Explain why photosynthesis matters for animals.",
    expected_md: "It releases oxygen that animals breathe and makes glucose, the food energy at the base of food chains.",
    rubric_md: "1 pt oxygen, 1 pt food/glucose, 1 pt food chains/energy." },
];

const DERIV_QUIZ: QuizQuestion[] = [
  { id: "d1", kind: "math", topic: "Power rule", points: 1, prompt_md: "Find $\\frac{d}{dx} x^3$.", answer: "3x^2", explanation_md: "Power rule: $nx^{n-1}$." },
  { id: "d2", kind: "math", topic: "Trig derivatives", points: 1, prompt_md: "Find $\\frac{d}{dx} \\sin(x)$.", answer: "cos(x)" },
  { id: "d3", kind: "numeric", topic: "Slope", points: 1, prompt_md: "What is the slope of $y = x^2$ at $x = 3$?", answer: 6, explanation_md: "$y' = 2x = 6$." },
  { id: "d4", kind: "mcq", topic: "Rules", points: 1, prompt_md: "Which rule differentiates $f(g(x))$?",
    choices: [{ id: "a", md: "Product rule" }, { id: "b", md: "Chain rule" }, { id: "c", md: "Quotient rule" }], answer: "b" },
  { id: "d5", kind: "truefalse", topic: "Rules", points: 1, prompt_md: "The derivative of a constant is 0.", answer: true },
  { id: "d6", kind: "math", topic: "Chain rule", points: 2, prompt_md: "Find $\\frac{d}{dx} (2x+1)^2$.", answer: "8x + 4" },
];

const NOTES_MD = `# Photosynthesis

Plants turn light energy into chemical energy stored in glucose.

$$6CO_2 + 6H_2O \\xrightarrow{\\text{light}} C_6H_{12}O_6 + 6O_2$$

## 1. Light-dependent reactions (thylakoids)
- Chlorophyll absorbs red and blue light [1].
- Water is split (photolysis), releasing **O₂**.
- The energy makes **ATP** and **NADPH**.

## 2. Calvin cycle (stroma)
- **RuBisCO** fixes CO₂ onto RuBP [1, p. 7].
- ATP and NADPH power the reduction to G3P, which builds glucose.

## 3. Limiting factors
Light intensity, CO₂ concentration and temperature. The slowest one sets the rate.
`;

const SCHOOL_ROSTER = ["Amara Okafor", "Ben Tanaka", "Chloe Martin", "Diego Alvarez", "Emma Novak", "Felix Wagner", "Grace Liu", "Hassan Ali", "Isla Murphy", "Jonah Reyes", "Kira Sato"];
const ROSTER = ["Liam Chen", "Sofia Garcia", "Noah Williams", "Ava Johnson", "Ethan Brown"];
const WORKSHEET_QS: AssignmentQuestion[] = [
  { id: "w1", label: "1", points: 5, topic: "Solving equations", prompt_md: "Solve $3x + 5 = 20$. Show your work.", expected_md: "$3x = 15$, so $x = 5$.", region: { page: 1, box: [0.05, 0.12, 0.9, 0.24] } },
  { id: "w2", label: "2", points: 4, topic: "Slope-intercept form", prompt_md: "For $y = 2x - 1$, give the slope and the y-intercept.", expected_md: "Slope 2, y-intercept −1.", region: { page: 1, box: [0.05, 0.39, 0.9, 0.26] } },
  { id: "w3", label: "3", points: 6, topic: "Word problems", prompt_md: "A phone plan costs \\$15 plus \\$0.10 per text. Write an equation and find how many texts cost \\$27.",
    expected_md: "$C = 15 + 0.10t$; $27 = 15 + 0.10t$ so $t = 120$ texts.", region: { page: 1, box: [0.05, 0.67, 0.9, 0.29] } },
];
const WORKSHEET_RUBRIC: Array<Omit<RubricItem, "id" | "ord">> = [
  { questionId: "w1", label: "Arithmetic error", points: -2, description: "A slip when subtracting or dividing.", kind: "deduction" },
  { questionId: "w1", label: "No work shown", points: -1, description: "Answer without steps.", kind: "deduction" },
  { questionId: "w1", label: "Wrong final answer", points: -3, description: "", kind: "deduction" },
  { questionId: "w2", label: "Wrong slope", points: -2, description: "", kind: "deduction" },
  { questionId: "w2", label: "Wrong intercept (sign)", points: -2, description: "Often +1 instead of −1.", kind: "deduction" },
  { questionId: "w3", label: "Correct equation set up", points: 3, description: "C = 15 + 0.10t or equivalent.", kind: "credit" },
  { questionId: "w3", label: "Correct solution", points: 2, description: "t = 120.", kind: "credit" },
  { questionId: "w3", label: "Answer in context (texts)", points: 1, description: "", kind: "credit" },
];

// ── records ───────────────────────────────────────────────────────────────────
interface SetRec extends StudySet { ownerId: string; sources: StudySource[]; archivedAt: string | null }
interface NotesRec extends Notes { ownerId: string }
interface DeckRec extends Deck { cards: Card[] }
interface PlanRec extends StudyPlan { ownerId: string }
interface ClassRec {
  id: string; ownerId: string; name: string; subject: string; gradeLevel: string; section: string; color: string | null;
  joinCode: string; joinEnabled: boolean; policy: ClassPolicy; lms: EduClass["lms"]; archivedAt: string | null; members: ClassMember[];
  /** School org the class belongs to (its policy defaults and locks apply). */
  orgId: string | null; createdAt: string;
}
interface GuardianRec extends GuardianLink { orgId: string; token: string }
const POLICY_FIELD_LABEL: Record<SchoolPolicyField, string> = { tutorMode: "Vixi's tutor mode", allowFinalAnswers: "Final answers", transcriptsVisible: "Transcript visibility" };
const ADMIN_ROLES = ["owner", "admin", "school_admin"];
interface SubRec extends Submission { grades: QuestionGrade[]; lmsSubmissionId?: string }
interface JobRec extends GradingJob { requestedBy: string; queue: Array<[string, string]>; subIds: string[] }
const jobView = ({ queue: _q, requestedBy: _r, subIds: _s, ...view }: JobRec): GradingJob => view;
interface BlobRec { key: string; ownerId: string; mime: string; data: Buffer; w: number | null; h: number | null; name: string }
interface CaptureRec { id: string; userId: string; token: string; target: CaptureTarget; status: "open" | "closed" | "expired"; expiresAt: number; items: CaptureItem[]; consumed: Set<string> }

const JOIN_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const joinCode = () => Array.from(randomBytes(8), (b) => JOIN_ALPHABET[b % JOIN_ALPHABET.length]).join("");
const round2 = (n: number) => Math.round(n * 100) / 100;
/** Names the mock "reads" from name boxes in a personal batch (no roster to match). */
const BATCH_NAMES = ["Ava Chen", "Liam Patel", "Sofia Garcia", "Noah Kim", "Mia Johnson", "Ethan Brown", "Zoe Martin", "Lucas Rossi"];
/** Students on the fake LMS courses (personal LMS import). */
const LMS_STUDENTS = ["Ava Chen", "Liam Patel", "Sofia Garcia", "Noah Kim", "Mia Johnson", "Ethan Brown"];
const fileStem = (f: string) => f.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[_\-.]+/g, " ").replace(/\d+/g, " ").replace(/\b(worksheet|quiz|test|scan|page)\b/gi, " ").replace(/\s+/g, " ").trim()
  .replace(/\b\w/g, (c) => c.toUpperCase());
const hashOf = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

export function createEduMock(deps: EduMockDeps) {
  const secret = randomBytes(16);
  const sets = new Map<string, SetRec>();
  const notes = new Map<string, NotesRec>();
  const decks = new Map<string, DeckRec>();
  const cardStates = new Map<string, CardState>(); // `${cardId}:${userId}`
  const reviewLog: Array<{ cardId: string; userId: string; rating: Rating; at: string; durationMs: number }> = [];
  const quizzes = new Map<string, Quiz>();
  const attempts = new Map<string, QuizAttempt>();
  const plans = new Map<string, PlanRec>();
  const mastery = new Map<string, Map<string, MasteryEntry>>();
  const streaks = new Map<string, { current: number; best: number; lastDay: string | null }>();
  const classes = new Map<string, ClassRec>();
  const materials = new Map<string, ClassMaterial>();
  const assignments = new Map<string, Assignment>();
  const rubrics = new Map<string, RubricItem[]>();
  const submissions = new Map<string, SubRec>();
  const regrades = new Map<string, RegradeRequest>();
  const jobs = new Map<string, JobRec>();
  const blobs = new Map<string, BlobRec>();
  const captures = new Map<string, CaptureRec>();
  const lms = new Map<string, { classroom: boolean; canvas: string | null }>();
  // Schools: learning activity (the edu_events the overview counts), under-13 flags, guardian links.
  const activity: Array<{ userId: string; kind: string; at: number; minutes: number }> = [];
  const under13 = new Map<string, boolean>();
  const guardianLinks = new Map<string, GuardianRec>();
  /** Learner profiles (GET|PATCH /v1/edu/profile), by user id. */
  const profiles = new Map<string, EduProfile>();
  /** Personal grading batches (§2.9): assignment id → owner (classId null). */
  const batchOwners = new Map<string, string>();
  /** Grades personal batches sent to the fake LMS (GET /__mock/edu/passbacks). */
  const passbacks: Array<{ provider: "classroom" | "canvas"; courseId: string; workId: string; lmsSubmissionId: string; submissionId: string; total: number; comment: string }> = [];
  const classesOn = () => deps.classesEnabled ?? process.env.MOCK_EDU_CLASSES === "1";
  /** A school's class is joinable (code, invites, new code) with classes off; a personal one only when they are on. */
  const joinable = (c: { orgId: string | null }) => classesOn() || !!c.orgId;
  const logActivity = (userId: string, kind: string, minutes: number, at = Date.now()) => { activity.push({ userId, kind, at, minutes }); };
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (ms: number, fn: () => void) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); };
  const event = (userId: string, body: unknown) => deps.push(userId, { ch: "events", kind: "edu", body });

  // ── blobs ──
  function putBlob(ownerId: string, data: Buffer, mime: string, name = "image"): BlobRec {
    const ext = mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : mime === "application/pdf" ? "pdf" : "bin";
    const size = imageSize(data);
    const rec: BlobRec = { key: `edu/${randomUUID()}.${ext}`, ownerId, mime, data, w: size?.w ?? null, h: size?.h ?? null, name };
    blobs.set(rec.key, rec);
    return rec;
  }
  const sign = (key: string, exp: number) => createHmac("sha256", secret).update(`${key}:${exp}`).digest("base64url");
  /** 15-minute signed URL, like control's `/blobs/:key?sig&exp`. */
  const blobUrl = (key: string) => { const exp = Math.floor(Date.now() / 1000) + 900; return `${deps.apiUrl()}/v1/blobs/${key}?sig=${sign(key, exp)}&exp=${exp}`; };

  // ── access ──
  const roleIn = (classId: string | null, uid: string): ClassRole | null => {
    const c = classId ? classes.get(classId) : null;
    if (!c) return null;
    if (c.ownerId === uid) return "teacher";
    return c.members.find((m) => m.userId === uid && m.status === "active")?.role ?? null;
  };
  const isTeacher = (classId: string | null, uid: string) => { const r = roleIn(classId, uid); return r === "teacher" || r === "ta"; };
  const canRead = (o: { ownerId: string; classId?: string | null }, uid: string) => o.ownerId === uid || !!roleIn(o.classId ?? null, uid);
  const canEdit = (o: { ownerId: string; classId?: string | null }, uid: string) => o.ownerId === uid || isTeacher(o.classId ?? null, uid);
  function need<T>(v: T | undefined | null, what: string): T { if (!v) throw notFound(what); return v; }
  function teacherClass(id: string, uid: string): ClassRec {
    const c = need(classes.get(id), "class");
    if (!isTeacher(c.id, uid)) throw roleIn(c.id, uid) ? forbidden("Only teachers can do this.") : notFound("class");
    return c;
  }
  function readableClass(id: string, uid: string): ClassRec {
    const c = need(classes.get(id), "class");
    if (!roleIn(c.id, uid)) throw notFound("class");
    return c;
  }
  const classOfAssignment = (a: Assignment) => need(a.classId ? classes.get(a.classId) : null, "class");
  /** The caller's role on an assignment: class role, or "teacher" for the owner of a personal batch. */
  const asgRole = (a: Assignment, uid: string): ClassRole | null => (a.classId ? roleIn(a.classId, uid) : batchOwners.get(a.id) === uid ? "teacher" : null);
  const asgTeacher = (a: Assignment, uid: string) => { const r = asgRole(a, uid); return r === "teacher" || r === "ta"; };
  function teacherOfAssignment(a: Assignment, uid: string) {
    if (!asgTeacher(a, uid)) throw asgRole(a, uid) ? forbidden("Only teachers can do this.") : notFound("assignment");
  }

  // ── schools ──
  const schoolPolicyOf = (orgId: string): SchoolPolicy | null => { const o = deps.org?.org(orgId); return o?.kind === "school" ? schoolPolicyFrom(o.settings) : null; };
  const classSchoolPolicy = (c: ClassRec) => (c.orgId ? schoolPolicyOf(c.orgId) : null);
  /** Writes an enterprise audit entry for a school class (policy, release and roster events). */
  const classAudit = (c: ClassRec, uid: string, action: string, summary: string, meta: Record<string, unknown> = {}) => {
    if (c.orgId) deps.org?.audit(c.orgId, uid, action, summary, { target: c.id, targetLabel: c.name, meta: { classId: c.id, ...meta } });
  };

  // ── views ──
  function setView(s: SetRec, uid: string): StudySet {
    const { ownerId: _o, sources, archivedAt: _a, ...rest } = s;
    const setDecks = [...decks.values()].filter((d) => d.setId === s.id);
    const due = setDecks.flatMap((d) => d.cards.map((c) => stateOf(c.id, uid))).filter((st) => Date.parse(st.due) <= Date.now()).length;
    return {
      ...rest, counts: {
        sources: sources.length, notes: [...notes.values()].filter((n) => n.setId === s.id).length, decks: setDecks.length,
        quizzes: [...quizzes.values()].filter((q) => q.setId === s.id).length, dueCards: due,
      },
    };
  }
  function classView(c: ClassRec, uid: string): EduClass {
    const role = roleIn(c.id, uid)!;
    const teacher = role === "teacher" || role === "ta";
    const as = [...assignments.values()].filter((a) => a.classId === c.id);
    const eff = effectiveClassPolicy(classSchoolPolicy(c), c.policy);
    return {
      id: c.id, name: c.name, subject: c.subject, gradeLevel: c.gradeLevel, section: c.section, color: c.color, role, policy: eff.policy, lms: c.lms,
      orgId: c.orgId, locks: eff.locks,
      ...(teacher ? { joinCode: c.joinCode, joinEnabled: c.joinEnabled } : {}),
      counts: {
        students: c.members.filter((m) => m.role === "student" && m.status === "active").length,
        assignments: teacher ? as.length : as.filter((a) => a.status !== "draft").length,
        toGrade: teacher ? [...submissions.values()].filter((s) => as.some((a) => a.id === s.assignmentId) && (s.status === "submitted" || s.status === "graded")).length : 0,
      },
    };
  }
  /** The published assignment this quiz belongs to, when `uid` takes it as a student (not its teacher). */
  const studentAssignment = (q: Quiz, uid: string): Assignment | null => {
    const a = q.assignmentId ? assignments.get(q.assignmentId) : [...assignments.values()].find((x) => x.quizId === q.id);
    return a && asgRole(a, uid) === "student" ? a : null;
  };
  const quizView = (q: Quiz, withKey: boolean): Quiz => ({ ...q, hasKey: withKey, questions: withKey ? q.questions : q.questions.map(stripAnswers) });
  function subView(s: SubRec, uid: string): Submission {
    const a = assignments.get(s.assignmentId);
    const teacher = !!a && asgTeacher(a, uid);
    const pages = s.pages.map((p) => ({ ...p, url: blobUrl(p.blob) }));
    if (teacher || s.status === "released" || s.status === "returned") return { ...s, pages, grades: s.grades.map((g) => ({ ...g })) };
    const { grades: _g, ...rest } = s;
    return { ...rest, pages, total: null };
  }
  const stateOf = (cardId: string, uid: string) => cardStates.get(`${cardId}:${uid}`) ?? newCardState(new Date(0));
  function deckView(d: DeckRec, uid: string) {
    const states: Record<string, CardState> = {};
    for (const c of d.cards) states[c.id] = stateOf(c.id, uid);
    return { ...d, cardCount: d.cards.length, cards: d.cards.map((c) => ({ ...c })), states };
  }

  // ── creation helpers (also used by chat scenarios and seeding) ──
  function createSet(ownerId: string, b: Partial<StudySet>): SetRec {
    const s: SetRec = {
      id: randomUUID(), ownerId, title: b.title || "Untitled set", subject: b.subject ?? "", level: b.level ?? null, description: b.description ?? "",
      color: b.color ?? null, emoji: b.emoji ?? null, classId: b.classId ?? null, updatedAt: nowIso(), sources: [], archivedAt: null,
    };
    sets.set(s.id, s);
    return s;
  }
  function makeCards(deckId: string, inputs: Array<CardInput & { id?: string; suspended?: boolean }>, existing: Card[] = []): Card[] {
    return inputs.map((c, ord) => {
      const prev = c.id ? existing.find((x) => x.id === c.id) : undefined;
      return { ...prev, kind: c.kind ?? "basic", front_md: c.front_md, back_md: c.back_md, choices: c.choices, tags: c.tags ?? [], source: c.source,
        id: prev?.id ?? randomUUID(), deckId, ord, imageUrl: null, suspended: c.suspended ?? prev?.suspended ?? false };
    });
  }
  function createDeck(ownerId: string, title: string, cards: CardInput[], opts: { setId?: string | null; classId?: string | null; description?: string } = {}): DeckRec {
    const id = randomUUID();
    const d: DeckRec = { id, ownerId, setId: opts.setId ?? null, classId: opts.classId ?? null, title, description: opts.description ?? "", cardCount: cards.length, updatedAt: nowIso(), cards: makeCards(id, cards) };
    decks.set(id, d);
    return d;
  }
  function createQuiz(ownerId: string, b: Partial<Quiz> & { questions: QuizQuestion[] }): Quiz {
    const q = {
      id: randomUUID(), ownerId, setId: b.setId ?? null, classId: b.classId ?? null, assignmentId: b.assignmentId ?? null, title: b.title || "Quiz",
      mode: b.mode ?? "practice", timeLimitSec: b.timeLimitSec ?? null, examFormat: b.examFormat ?? null, shuffle: b.shuffle ?? false,
      questions: b.questions.map((x, i) => ({ ...x, id: x.id || `q${i + 1}`, points: x.points ?? 1 })), updatedAt: nowIso(), hasKey: true,
    };
    quizzes.set(q.id, q);
    return q;
  }
  function createClass(ownerId: string, b: { name: string; subject?: string; gradeLevel?: string; section?: string; color?: string | null; policy?: Partial<ClassPolicy>; orgId?: string | null }): ClassRec {
    const owner = deps.user(ownerId);
    // A teacher (or admin) in a school creates school classes: they start from the school's defaults, clamped by its locks.
    const mem = deps.org?.of(ownerId);
    const orgId = b.orgId !== undefined ? b.orgId : mem?.org.kind === "school" ? mem.org.id : null;
    const school = orgId ? schoolPolicyOf(orgId) : null;
    const policy = school ? initialClassPolicy(school, b.policy ?? {}) : { ...DEFAULT_CLASS_POLICY, ...b.policy };
    const c: ClassRec = {
      id: randomUUID(), ownerId, name: b.name, subject: b.subject ?? "", gradeLevel: b.gradeLevel ?? "", section: b.section ?? "", color: b.color ?? null,
      joinCode: joinCode(), joinEnabled: true, policy: { ...policy, aiGradingRequiresApproval: true }, lms: null, archivedAt: null, orgId, createdAt: nowIso(),
      members: [{ userId: ownerId, name: owner?.name ?? "Teacher", email: owner?.email ?? "", role: "teacher", status: "active", joinedAt: nowIso() }],
    };
    classes.set(c.id, c);
    return c;
  }
  function createAssignment(c: ClassRec, b: Partial<Assignment>): Assignment {
    const questions = (b.questions ?? []).map((q, i) => ({ ...q, id: q.id || `q${i + 1}`, label: q.label || String(i + 1) }));
    const a: Assignment = {
      id: randomUUID(), classId: c.id, title: b.title || "Assignment", instructionsMd: b.instructionsMd ?? "", kind: b.kind ?? "written", status: "draft",
      dueAt: b.dueAt ?? null, points: b.points ?? questions.reduce((s, q) => s + q.points, 0), questions, quizId: b.quizId ?? null,
      policy: b.policy ?? null, lms: null, publishedAt: null,
    };
    assignments.set(a.id, a);
    rubrics.set(a.id, []);
    return a;
  }
  function setRubric(assignmentId: string, items: Array<Omit<RubricItem, "id" | "ord"> & { id?: string }>): RubricItem[] {
    const prev = rubrics.get(assignmentId) ?? [];
    const out = items.map((it, ord) => ({ ...it, description: it.description ?? "", id: it.id && prev.some((p) => p.id === it.id) ? it.id : randomUUID(), ord }));
    rubrics.set(assignmentId, out);
    for (const s of submissions.values()) if (s.assignmentId === assignmentId) rescore(s);
    return out;
  }
  function addSubmission(a: Assignment, b: { studentId: string | null; studentName: string; pages: Submission["pages"]; source: Submission["source"]; textMd?: string | null }): SubRec {
    const late = !!a.dueAt && Date.now() > Date.parse(a.dueAt);
    const s: SubRec = {
      id: randomUUID(), assignmentId: a.id, studentId: b.studentId, studentName: b.studentName, status: "submitted", source: b.source,
      submittedAt: nowIso(), late, pages: b.pages, textMd: b.textMd ?? null, quizAttemptId: null, total: null, releasedAt: null,
      grades: a.questions.map((q) => ({ id: randomUUID(), submissionId: "", questionId: q.id, score: null, max: q.points, status: "pending", appliedItems: [], adjustments: [], feedbackMd: "", aiConfidence: null })),
    };
    s.grades.forEach((g) => { g.submissionId = s.id; });
    submissions.set(s.id, s);
    return s;
  }
  function scoreOf(a: Assignment, g: QuestionGrade): number {
    const items = (rubrics.get(a.id) ?? []).filter((i) => i.questionId === g.questionId);
    return questionScore(g.max, items, items.filter((i) => g.appliedItems.includes(i.id)), g.adjustments);
  }
  function rescore(s: SubRec) {
    const a = assignments.get(s.assignmentId);
    if (!a) return;
    for (const g of s.grades) if (g.status !== "pending") g.score = scoreOf(a, g);
    s.total = s.grades.every((g) => g.score !== null) ? round2(s.grades.reduce((t, g) => t + (g.score ?? 0), 0)) : null;
  }
  /** The mock "vision model": picks rubric items from a hash of the submission and question. */
  function aiGrade(s: SubRec, g: QuestionGrade) {
    const a = assignments.get(s.assignmentId)!;
    const items = (rubrics.get(a.id) ?? []).filter((i) => i.questionId === g.questionId);
    const h = hashOf(`${s.id}:${g.questionId}:${g.status}`);
    const deductions = items.filter((i) => i.kind === "deduction");
    const credits = items.filter((i) => i.kind === "credit");
    g.appliedItems = deductions.length
      ? (h % 3 === 0 ? [deductions[h % deductions.length]!.id] : [])
      : credits.filter((_, k) => k === 0 || (h >> k) % 4 !== 0).map((i) => i.id);
    const q = a.questions.find((x) => x.id === g.questionId);
    // Anchors use the submission's page numbers: the template region's page, else the first page handed in for it.
    const firstPage = s.pages.findIndex((p) => p.questionIds.includes(g.questionId)) + 1;
    const anchorPage = q?.region?.page ?? (firstPage || 1);
    g.adjustments = h % 7 === 0 ? [{ points: -0.5, reason: "Answer not boxed clearly.", page: anchorPage, box: [0.62, 0.2 + (h % 5) / 10, 0.3, 0.06] }] : [];
    // Where the "model" saw each applied item: a line inside the question's answer region (or the page's middle).
    const [rx, ry, rw, rh] = q?.region?.box ?? [0.05, 0.3, 0.9, 0.4];
    g.anchors = g.appliedItems.map((itemId, k): ItemAnchor => ({
      itemId, page: anchorPage,
      // One line per applied item (stacked, so two pins never cover each other).
      box: [round2(rx + 0.04 + ((h >>> (k + 2)) % 3) * 0.08), round2(Math.min(0.94, ry + 0.04 + ((k % 4) * rh) / 4 + (((h >>> (k + 5)) % 2) * rh) / 12)), round2(Math.min(0.3, rw / 2)), 0.06],
    }));
    const applied = items.filter((i) => g.appliedItems.includes(i.id));
    g.feedbackMd = applied.length && deductions.length
      ? `Check this step: ${applied.map((i) => i.label.toLowerCase()).join(", ")}.${q?.expected_md ? ` Expected: ${q.expected_md}` : ""}`
      : `Good work${q?.topic ? ` on ${q.topic.toLowerCase()}` : ""}.`;
    g.aiConfidence = round2(0.72 + (h % 25) / 100);
    g.status = "ai";
    g.score = scoreOf(a, g);
  }
  /** PATCH /question-grades/:id and PUT /submissions/:id/question-grades/:qid: the teacher's edit of one grade. */
  function patchGradeMock(s: SubRec, a: Assignment, g: QuestionGrade, b: Record<string, unknown>) {
    if (b.status !== "approved" && b.status !== "edited") throw invalid("status must be approved or edited.");
    const valid = new Set((rubrics.get(a.id) ?? []).filter((i) => i.questionId === g.questionId).map((i) => i.id));
    if (Array.isArray(b.appliedItems)) {
      if (b.appliedItems.some((x) => !valid.has(String(x)))) throw invalid("appliedItems must be rubric items of this question.");
      g.appliedItems = b.appliedItems.map(String);
    }
    if (Array.isArray(b.anchors)) {
      g.anchors = (b.anchors as ItemAnchor[]).filter((x) => g.appliedItems.includes(String(x.itemId)) && Array.isArray(x.box) && x.box.length === 4 && x.box.every((v) => typeof v === "number" && v >= 0 && v <= 1))
        .map((x) => ({ itemId: String(x.itemId), page: Math.max(1, Math.floor(Number(x.page) || 1)), box: x.box }));
    } else if (g.anchors) g.anchors = g.anchors.filter((x) => g.appliedItems.includes(x.itemId));
    if (Array.isArray(b.adjustments)) g.adjustments = (b.adjustments as Adjustment[]).map((x) => ({ points: Number(x.points) || 0, reason: str(x.reason), ...(x.page ? { page: x.page } : {}), ...(x.box ? { box: x.box } : {}) }));
    if (typeof b.feedbackMd === "string") g.feedbackMd = b.feedbackMd;
    g.status = b.status;
    g.score = scoreOf(a, g);
    refreshStatus(s);
    return { ...g, total: s.total };
  }
  function refreshStatus(s: SubRec) {
    rescore(s);
    if (s.status === "released" || s.status === "returned") return;
    // Graded or reviewed once every question has a grade (a hand-graded question gets its grade on the first edit).
    if (s.grades.length < (assignments.get(s.assignmentId)?.questions.length ?? 0)) return;
    if (s.grades.every((g) => g.status === "approved" || g.status === "edited")) s.status = "reviewed";
    else if (s.grades.every((g) => g.status !== "pending")) s.status = "graded";
  }

  // ── personal grading batches (contract §2.9) ──
  function createBatch(ownerId: string, b: Partial<Assignment>): Assignment {
    const questions = (b.questions ?? []).map((q, i) => ({ ...q, id: q.id || `q${i + 1}`, label: q.label || String(i + 1) }));
    const a: Assignment = {
      id: randomUUID(), classId: null, title: b.title || "Grading batch", instructionsMd: b.instructionsMd ?? "", kind: b.kind ?? "written", status: "published",
      dueAt: null, points: b.points ?? questions.reduce((t, q) => t + q.points, 0), questions, quizId: null, policy: null, lms: null, publishedAt: nowIso(),
    };
    assignments.set(a.id, a);
    rubrics.set(a.id, []);
    batchOwners.set(a.id, ownerId);
    return a;
  }
  const subsOf = (a: Assignment) => [...submissions.values()].filter((s) => s.assignmentId === a.id && s.status !== "missing");
  const GRADED = new Set(["graded", "reviewed", "released", "returned"]);
  const APPROVED = new Set(["reviewed", "released", "returned"]);
  function batchView(a: Assignment): PersonalBatch {
    const subs = subsOf(a);
    return { ...a, counts: { submissions: subs.length, graded: subs.filter((s) => GRADED.has(s.status)).length, approved: subs.filter((s) => APPROVED.has(s.status)).length } };
  }
  function batchSummary(a: Assignment, viewer: string): BatchSummary {
    const aiGrading = !deps.canGrade || deps.canGrade(viewer);
    const subs = subsOf(a).sort((x, y) => x.studentName.localeCompare(y.studentName));
    const totals = subs.filter((s) => GRADED.has(s.status) && s.total !== null).map((s) => s.total!).sort((x, y) => x - y);
    const mid = Math.floor(totals.length / 2);
    const median = !totals.length ? null : totals.length % 2 ? totals[mid]! : (totals[mid - 1]! + totals[mid]!) / 2;
    return {
      assignment: a,
      rows: subs.map((s) => ({
        submissionId: s.id, studentName: s.studentName, total: s.total, max: a.points, status: s.status,
        flagged: s.grades.some((g) => g.status === "pending" && GRADED.has(s.status)) || s.grades.some((g) => g.status === "ai" && g.aiConfidence !== null && g.aiConfidence < 0.6),
      })),
      stats: { graded: totals.length, total: subs.length, mean: totals.length ? round2(totals.reduce((t, x) => t + x, 0) / totals.length) : null, median: median === null ? null : round2(median) },
      ...(a.lms ? { lms: a.lms } : {}),
      aiGrading, upgradePlan: aiGrading ? null : "plus",
    };
  }
  const csvCell = (v: unknown) => { const t = v === null || v === undefined ? "" : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  function gradesCsv(a: Assignment): string {
    const rows = subsOf(a).sort((x, y) => x.studentName.localeCompare(y.studentName))
      .map((s) => [s.studentName, ...a.questions.map((q) => s.grades.find((g) => g.questionId === q.id)?.score ?? ""), s.total ?? ""]);
    return [["student", ...a.questions.map((q) => q.label), "total"], ...rows].map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
  }
  function feedbackText(a: Assignment, s: SubRec): string {
    return [`${a.title}: ${s.studentName}`, `Total: ${s.total ?? "-"} / ${a.points}`,
      ...a.questions.map((q) => { const g = s.grades.find((x) => x.questionId === q.id); return `Question ${q.label}: ${g?.score ?? "-"} / ${q.points}. ${g?.feedbackMd ?? ""}`; })].join("\n");
  }
  function sendPdf(res: http.ServerResponse, title: string, text: string) {
    res.writeHead(200, { "content-type": "application/pdf", "content-disposition": `inline; filename="${title.replace(/[^\w .-]/g, "_").slice(0, 60) || "feedback"}.pdf"` });
    res.end(samplePdf(`${title}\n${text}`.slice(0, 2000)));
    return true;
  }

  // ── LMS through the teacher's own login (fixed fake coursework + handed-in work) ──
  function lmsCourseIds(provider: "classroom" | "canvas"): string[] {
    const fromFake = deps.lmsCourses?.(provider);
    return fromFake ? fromFake.map((c) => c.id) : provider === "classroom" ? ["gc_101", "gc_102"] : ["cv_2001"];
  }
  interface FakeWork { id: string; title: string; description: string; dueAt: string | null; maxPoints: number | null; passback: boolean; url: string | null; subs: Array<{ id: string; name: string; text?: string; pages: number }> }
  function lmsWorkOf(provider: "classroom" | "canvas", courseId: string): FakeWork[] {
    if (!lmsCourseIds(provider).includes(courseId)) throw notFound("course");
    const host = provider === "classroom" ? "https://classroom.google.com/c" : "https://school.instructure.com/courses";
    const sid = (w: number, i: number) => (provider === "classroom" ? `sub-${courseId}-${w}-${i + 1}` : String(5000 + w * 100 + i + 1));
    return [
      { id: provider === "classroom" ? `cw-${courseId}-1` : `${courseId}01`, title: "Quadratics quiz", description: "Solve each equation. Show your work.", dueAt: new Date(Date.now() - 2 * DAY).toISOString(), maxPoints: 10, passback: true,
        url: `${host}/${courseId}/a/1`, subs: LMS_STUDENTS.map((name, i) => ({ id: sid(1, i), name, pages: 1 })) },
      { id: provider === "classroom" ? `cw-${courseId}-2` : `${courseId}02`, title: "Exit ticket: slope", description: "In two sentences, explain what slope means.", dueAt: new Date(Date.now() + 3 * DAY).toISOString(), maxPoints: 4, passback: true,
        url: `${host}/${courseId}/a/2`, subs: LMS_STUDENTS.slice(0, 3).map((name, i) => ({ id: sid(2, i), name, pages: 0, text: `${name.split(" ")[0]}: slope is how much y changes when x goes up by one.` })) },
    ];
  }
  function importLmsWork(uid: string, provider: "classroom" | "canvas", courseId: string, workId: string): Assignment {
    const w = lmsWorkOf(provider, courseId).find((x) => x.id === workId);
    if (!w) throw notFound("coursework");
    const lmsRef: AssignmentLms = { provider, id: w.id, courseId, ...(provider === "classroom" ? { courseWorkId: w.id } : { assignmentId: w.id }), passback: true, origin: "lms", url: w.url };
    let a = [...assignments.values()].find((x) => !x.classId && batchOwners.get(x.id) === uid && x.lms?.provider === provider && x.lms.courseId === courseId && x.lms.id === w.id);
    if (!a) {
      a = createBatch(uid, { title: w.title, kind: "written", instructionsMd: w.description, points: w.maxPoints ?? 0,
        questions: [{ id: "q1", label: "1", prompt_md: w.description, points: w.maxPoints ?? 0 }] });
      a.lms = lmsRef;
    }
    for (const [i, sub] of w.subs.entries()) {
      if ([...submissions.values()].some((s) => s.assignmentId === a!.id && s.lmsSubmissionId === sub.id)) continue;
      const pages = sub.pages ? [(() => { const bl = putBlob(uid, worksheetPng(i + 1), "image/png", `${sub.name.replace(/\s+/g, "_")}.png`); return { blob: bl.key, w: bl.w ?? 0, h: bl.h ?? 0, questionIds: ["q1"] }; })()] : [];
      const s = addSubmission(a, { studentId: null, studentName: sub.name, pages, source: provider, textMd: sub.text ?? null });
      s.lmsSubmissionId = sub.id;
    }
    return a;
  }
  function passback(a: Assignment, b: Record<string, unknown>): BatchPassbackResult {
    if (!a.lms?.courseId) throw new EduError(409, "not_in_lms", "This batch was not imported from Google Classroom or Canvas: export the grades instead.");
    const ids = Array.isArray(b.submissionIds) ? b.submissionIds.map(String) : null;
    const list = ids ? ids.map((x) => submissions.get(x)).filter((s): s is SubRec => !!s && s.assignmentId === a.id) : subsOf(a).filter((s) => APPROVED.has(s.status));
    const failed: BatchPassbackResult["failed"] = ids ? ids.filter((x) => !list.some((s) => s.id === x)).map((submissionId) => ({ submissionId, error: "not_found" })) : [];
    let sent = 0;
    for (const s of list) {
      if (!APPROVED.has(s.status)) { failed.push({ submissionId: s.id, error: "not_reviewed" }); continue; }
      if (!s.lmsSubmissionId) { failed.push({ submissionId: s.id, error: "no_lms_submission" }); continue; }
      const comment = a.lms.provider === "canvas" ? s.grades.map((g) => g.feedbackMd).filter(Boolean).join("\n") : "";
      passbacks.push({ provider: a.lms.provider, courseId: a.lms.courseId, workId: a.lms.id, lmsSubmissionId: s.lmsSubmissionId, submissionId: s.id, total: s.total ?? 0, comment });
      s.status = "returned";
      s.releasedAt ??= nowIso();
      sent++;
    }
    return { sent, failed };
  }

  const gradeGate = (uid: string) => { if (deps.canGrade && !deps.canGrade(uid)) throw new EduError(403, "upgrade_required", GRADING_UPGRADE_MESSAGE); };
  function startGrading(a: Assignment, requestedBy: string, scope: { submissionIds?: string[]; questionIds?: string[] }): JobRec {
    gradeGate(requestedBy); // 403 before anything is queued
    const subs = [...submissions.values()].filter((s) => s.assignmentId === a.id && s.pages.length + (s.textMd ? 1 : 0) > 0
      && (scope.submissionIds ? scope.submissionIds.includes(s.id) : s.status === "submitted"));
    const queue: Array<[string, string]> = [];
    for (const s of subs) {
      for (const g of s.grades) if (!scope.questionIds || scope.questionIds.includes(g.questionId)) queue.push([s.id, g.id]);
      s.status = "grading";
    }
    const job: JobRec = { id: randomUUID(), assignmentId: a.id, status: queue.length ? "queued" : "done", total: queue.length, done: 0, failed: 0, error: null, startedAt: null, finishedAt: queue.length ? null : nowIso(), scope, createdAt: nowIso(), requestedBy, queue, subIds: subs.map((x) => x.id) };
    jobs.set(job.id, job);
    const emit = () => event(requestedBy, { type: "grading", jobId: job.id, assignmentId: a.id, done: job.done, total: job.total, failed: job.failed, status: job.status === "queued" ? "running" : job.status });
    if (!queue.length) { emit(); return job; }
    const step = Math.max(20, Math.floor((deps.gradingMs ?? 3000) / queue.length));
    const tick = () => {
      if (job.status === "cancelled") return;
      job.status = "running";
      job.startedAt ??= nowIso();
      const [sid, gid] = job.queue.shift()!;
      const s = submissions.get(sid);
      const g = s?.grades.find((x) => x.id === gid);
      if (s && g) aiGrade(s, g); else job.failed++;
      job.done++;
      if (!job.queue.length) {
        job.status = "done";
        job.finishedAt = nowIso();
        for (const id of job.subIds) { const sub = submissions.get(id); if (sub) { sub.status = "submitted"; refreshStatus(sub); } }
      }
      emit();
      if (job.queue.length) later(step, tick);
    };
    later(step, tick);
    return job;
  }

  // ── study bookkeeping ──
  function bumpStreak(uid: string) {
    const today = nowIso().slice(0, 10);
    const s = streaks.get(uid) ?? { current: 0, best: 0, lastDay: null };
    if (s.lastDay !== today) {
      const yesterday = new Date(Date.now() - DAY).toISOString().slice(0, 10);
      s.current = s.lastDay === yesterday ? s.current + 1 : 1;
      s.best = Math.max(s.best, s.current);
      s.lastDay = today;
    }
    streaks.set(uid, s);
  }
  function addMastery(uid: string, topic: string, score: number, ctx: { setId?: string | null; classId?: string | null }) {
    const m = mastery.get(uid) ?? new Map<string, MasteryEntry>();
    const prev = m.get(topic);
    const evidence = (prev?.evidence ?? 0) + 1;
    const value = prev ? (prev.score * prev.evidence + score) / evidence : score;
    m.set(topic, { topicKey: topic, score: round2(value), evidence, setId: ctx.setId ?? prev?.setId ?? null, classId: ctx.classId ?? prev?.classId ?? null, updatedAt: nowIso() });
    mastery.set(uid, m);
  }
  function judgeShort(q: QuizQuestion, response: string) {
    const key = `${q.expected_md ?? ""} ${typeof q.answer === "string" ? q.answer : ""}`.toLowerCase();
    const words = [...new Set(key.match(/[a-z]{5,}/g) ?? [])];
    const r = response.toLowerCase();
    const hits = words.filter((w) => r.includes(w.slice(0, 5))).length;
    const fraction = words.length ? Math.min(1, hits / Math.min(3, words.length)) : 0;
    return { fraction, feedback: fraction >= 1 ? "Complete answer." : fraction > 0 ? "Partly there: add more detail from the notes." : "This doesn't answer the question yet." };
  }

  function userDecks(uid: string) {
    return [...decks.values()].filter((d) => canRead(d, uid));
  }
  function dueFor(uid: string, deckId: string | null, limit: number) {
    const now = new Date();
    const list = (deckId ? [need(decks.get(deckId), "deck")] : userDecks(uid)).flatMap((d) => d.cards.filter((c) => !c.suspended).map((card) => ({ card, state: stateOf(card.id, uid), deckId: d.id })));
    const due = list.filter((x) => Date.parse(x.state.due) <= now.getTime());
    const rank = (s: CardState) => (s.state === "learning" || s.state === "relearning" ? 0 : s.state === "review" ? 1 : 2);
    due.sort((x, y) => rank(x.state) - rank(y.state) || Date.parse(x.state.due) - Date.parse(y.state.due));
    return { cards: due.slice(0, limit), counts: dueCounts(due.map((x) => x.state), now) };
  }

  function exportDoc(kind: string, id: string, format: string, key: boolean, uid: string): { type: string; body: string; name: string } | { printUrl: string } {
    if (format === "pdf") return { printUrl: `${deps.webUrl()}/app/learn/print/${kind}/${id}${key ? "?key=1" : ""}` };
    const esc = (s: string) => s.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`);
    const html = (title: string, md: string) => `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><body><pre style="white-space:pre-wrap;font:14px system-ui">${esc(md)}</pre></body>`;
    if (kind === "deck") {
      const d = need(decks.get(id), "deck");
      if (!canRead(d, uid)) throw notFound("deck");
      if (format === "csv") return { type: "text/csv", body: cardsToCsv(d.cards), name: `${d.title}.csv` };
      if (format === "anki") return { type: "text/tab-separated-values", body: toAnkiTsv(d.cards), name: `${d.title}.txt` };
      const md = `# ${d.title}\n\n${d.cards.map((c) => `**${c.front_md}**\n\n${c.back_md}`).join("\n\n---\n\n")}\n`;
      return format === "html" ? { type: "text/html", body: html(d.title, md), name: `${d.title}.html` } : { type: "text/markdown", body: md, name: `${d.title}.md` };
    }
    if (kind === "quiz" || kind === "test") {
      const q = need(quizzes.get(id), "quiz");
      if (!canRead(q, uid)) throw notFound("quiz");
      const withKey = key && canEdit(q, uid);
      const md = `# ${q.title}\n\n${q.questions.map((x, i) => `${i + 1}. ${x.prompt_md}${x.choices ? `\n${x.choices.map((c) => `   - (${c.id}) ${c.md}`).join("\n")}` : ""}${withKey && x.answer !== undefined ? `\n\n   **Answer:** ${Array.isArray(x.answer) ? x.answer.join(", ") : String(x.answer)}` : ""}`).join("\n\n")}\n`;
      if (format === "csv") return { type: "text/csv", body: cardsToCsv(q.questions.map((x) => ({ front_md: x.prompt_md, back_md: withKey ? String(x.answer ?? x.expected_md ?? "") : "" }))), name: `${q.title}.csv` };
      return format === "html" ? { type: "text/html", body: html(q.title, md), name: `${q.title}.html` } : { type: "text/markdown", body: md, name: `${q.title}.md` };
    }
    if (kind === "notes") {
      const n = need(notes.get(id), "notes");
      if (n.ownerId !== uid && !canRead(sets.get(n.setId) ?? { ownerId: n.ownerId }, uid)) throw notFound("notes");
      return format === "html" ? { type: "text/html", body: html(n.title, n.bodyMd), name: `${n.title}.html` } : { type: "text/markdown", body: n.bodyMd, name: `${n.title}.md` };
    }
    if (kind === "grades") {
      const a = need(assignments.get(id), "assignment");
      if (!asgTeacher(a, uid)) throw notFound("assignment");
      const subs = [...submissions.values()].filter((s) => s.assignmentId === a.id).sort((x, y) => x.studentName.localeCompare(y.studentName));
      return { type: "text/csv", body: gradesToCsv(a.questions, subs), name: `${a.title} grades.csv` };
    }
    if (kind === "feedback") {
      const s = need(submissions.get(id), "submission");
      const a = need(assignments.get(s.assignmentId), "assignment");
      const view = subView(s, uid);
      if (s.studentId !== uid && !asgTeacher(a, uid)) throw notFound("submission");
      const md = `# ${a.title}: ${s.studentName}\n\n${a.questions.map((q) => {
        const g = view.grades?.find((x) => x.questionId === q.id);
        return `## Q${q.label}. ${g?.score ?? "–"} / ${q.points}\n\n${g?.feedbackMd ?? "Not released yet."}`;
      }).join("\n\n")}\n\n**Total:** ${view.total ?? "–"}/${a.points}\n`;
      return format === "html" ? { type: "text/html", body: html(a.title, md), name: "feedback.html" } : { type: "text/markdown", body: md, name: "feedback.md" };
    }
    throw invalid(`Unknown export kind: ${kind}`);
  }

  function home(uid: string) {
    const mySets = [...sets.values()].filter((s) => s.ownerId === uid && !s.archivedAt).map((s) => setView(s, uid));
    const myClasses = [...classes.values()].filter((c) => roleIn(c.id, uid) && !c.archivedAt);
    const due = dueFor(uid, null, 10_000);
    const assignmentsDue = myClasses.filter((c) => roleIn(c.id, uid) === "student").flatMap((c) =>
      [...assignments.values()].filter((a) => a.classId === c.id && a.status === "published").map((a) => {
        const sub = [...submissions.values()].find((s) => s.assignmentId === a.id && s.studentId === uid);
        return { ...a, className: c.name, submissionStatus: sub?.status ?? null };
      }));
    const upcoming = [
      ...[...plans.values()].filter((p) => p.ownerId === uid).flatMap((p) => p.items.filter((i) => i.at && !i.done && Date.parse(i.at) > Date.now() - DAY).map((i) => ({ kind: "plan" as const, title: i.title, at: i.at!, ref: eduLink("plan", p.id) }))),
      ...assignmentsDue.filter((a) => a.dueAt && Date.parse(a.dueAt) > Date.now()).map((a) => ({ kind: "assignment" as const, title: a.title, at: a.dueAt!, ref: eduLink("assignment", a.id) })),
      ...[...plans.values()].filter((p) => p.ownerId === uid && p.examAt).map((p) => ({ kind: "exam" as const, title: p.title, at: p.examAt!, ref: eduLink("plan", p.id) })),
    ].sort((x, y) => Date.parse(x.at) - Date.parse(y.at)).slice(0, 10);
    const weakTopics = [...(mastery.get(uid)?.values() ?? [])].filter((m) => m.score < 0.7).sort((x, y) => x.score - y.score).slice(0, 5);
    return {
      dueCards: due.cards.length, streak: streaks.get(uid) ?? { current: 0, best: 0, lastDay: null }, sets: mySets,
      classes: myClasses.map((c) => classView(c, uid)), assignmentsDue, upcoming, weakTopics,
    };
  }

  function insights(c: ClassRec) {
    const as = [...assignments.values()].filter((a) => a.classId === c.id);
    const subs = [...submissions.values()].filter((s) => as.some((a) => a.id === s.assignmentId));
    const byQuestion = as.flatMap((a) => a.questions.map((q) => {
      const gs = subs.filter((s) => s.assignmentId === a.id).flatMap((s) => s.grades.filter((g) => g.questionId === q.id && g.score !== null));
      return { questionId: q.id, label: `${a.title} · Q${q.label}`, assignmentId: a.id, mean: gs.length ? round2(gs.reduce((t, g) => t + g.score!, 0) / gs.length) : 0, max: q.points, graded: gs.length };
    }));
    const byRubricItem = as.flatMap((a) => (rubrics.get(a.id) ?? []).map((it) => {
      const graded = subs.filter((s) => s.assignmentId === a.id && s.grades.some((g) => g.questionId === it.questionId && g.status !== "pending"));
      const count = graded.filter((s) => s.grades.some((g) => g.appliedItems.includes(it.id))).length;
      return { itemId: it.id, label: it.label, questionId: it.questionId, count, share: graded.length ? round2(count / graded.length) : 0 };
    }));
    const deductions = byRubricItem.filter((r) => r.count > 0 && as.some((a) => (rubrics.get(a.id) ?? []).some((i) => i.id === r.itemId && i.kind === "deduction"))).sort((x, y) => y.count - x.count);
    const topicOf = (qid: string) => as.flatMap((a) => a.questions).find((q) => q.id === qid)?.topic ?? "General";
    const students = c.members.filter((m) => m.role === "student");
    const atRisk = students.flatMap((m) => {
      const mine = subs.filter((s) => s.studentId === m.userId && s.total !== null);
      const pct = mine.length ? mine.reduce((t, s) => t + s.total!, 0) / mine.reduce((t, s) => t + (assignments.get(s.assignmentId)?.points ?? 1), 0) : null;
      const missing = as.filter((a) => a.status !== "draft" && !subs.some((s) => s.assignmentId === a.id && s.studentId === m.userId)).length;
      if (pct !== null && pct < 0.6) return [{ studentId: m.userId, name: m.name, reason: `Averaging ${Math.round(pct * 100)}% on graded work.` }];
      if (missing) return [{ studentId: m.userId, name: m.name, reason: `${missing} assignment${missing === 1 ? "" : "s"} not submitted.` }];
      return [];
    });
    return {
      byQuestion, byRubricItem,
      misconceptions: deductions.slice(0, 3).map((d) => ({ topic: topicOf(d.questionId), summary: `${d.label} (${d.count} student${d.count === 1 ? "" : "s"})`, students: d.count })),
      reteach: byQuestion.filter((q) => q.graded && q.mean / q.max < 0.75).map((q) => ({ topic: topicOf(q.questionId), reason: `${q.label} averaged ${Math.round((q.mean / q.max) * 100)}%.` })),
      atRisk,
      usage: { activeStudents: students.filter((m) => m.status === "active").length, tutorTurns: 42, cardReviews: reviewLog.length, quizzes: attempts.size },
    };
  }

  // ── bulk paper work (public /v1 bulk and the agent's /internal/edu/submissions/bulk) ──
  function bulkDraft(a: Assignment, c: ClassRec | null, uid: string, b: Record<string, unknown>): Array<BulkDraftItem & { matchedBy: string | null; readName?: string | null }> {
    const keys = Array.isArray(b.blobs) ? b.blobs.map((x) => (typeof x === "string" ? x : str((x as { key?: unknown }).key)))
      : Array.isArray(b.files) ? b.files.map((f) => str((f as { blob?: unknown; fileId?: unknown }).blob ?? (f as { fileId?: unknown }).fileId)) : [];
    const recs = keys.map((k) => { const bl = blobs.get(k); if (!bl || bl.ownerId !== uid) throw invalid(`Unknown blob ${k}.`); return bl; });
    if (!recs.length) throw invalid("blobs must list at least one upload.");
    const per = b.split === "pages_per_student" ? Math.max(1, Number(b.pagesPerStudent) || 1) : 1;
    const chunks: BlobRec[][] = [];
    for (let i = 0; i < recs.length; i += per) chunks.push(recs.slice(i, i + per));
    const roster = c ? c.members.filter((mem) => mem.role === "student" && mem.status !== "removed") : [];
    const taken = new Set([...submissions.values()].filter((s) => s.assignmentId === a.id && s.studentId).map((s) => s.studentId!));
    if (!c) {
      // Personal batch: no roster. Names come from the file name, or the mock "reads" one from the name box.
      return chunks.map((ch, i) => {
        const byFile = b.matchBy === "filename" ? fileStem(ch[0]!.name) : "";
        const read = b.matchBy !== "filename" ? BATCH_NAMES[i % BATCH_NAMES.length]! : null;
        return {
          studentId: null, studentName: byFile || read || ch[0]!.name,
          pages: ch.map((bl) => ({ blob: bl.key, url: blobUrl(bl.key), w: bl.w ?? 0, h: bl.h ?? 0, questionIds: a.questions.map((q) => q.id) })),
          confidence: 0, matchedBy: null, ...(b.matchBy !== "filename" ? { readName: read } : {}),
        };
      });
    }
    return chunks.map((ch) => {
      const fname = ch[0]!.name.toLowerCase().replace(/[_-]+/g, " ");
      const byName = b.matchBy === "filename" ? roster.find((mem) => fname.includes(mem.name.toLowerCase()) || fname.includes(mem.name.split(" ")[0]!.toLowerCase())) : undefined;
      // name_box: the mock "reads" the next unsubmitted student's name.
      const match = byName ?? (b.matchBy !== "filename" ? roster.find((mem) => !taken.has(mem.userId)) : undefined);
      if (match) taken.add(match.userId);
      return {
        studentId: match?.userId ?? null, studentName: match?.name ?? ch[0]!.name,
        pages: ch.map((bl) => ({ blob: bl.key, url: blobUrl(bl.key), w: bl.w ?? 0, h: bl.h ?? 0, questionIds: a.questions.map((q) => q.id) })),
        confidence: match ? (byName ? 0.99 : 0.91) : 0, matchedBy: match ? (byName ? "filename" : "name_box") : null,
        ...(b.matchBy !== "filename" ? { readName: match?.name ?? null } : {}),
      };
    });
  }
  function confirmDraft(a: Assignment, c: ClassRec | null, draft: unknown): SubRec[] {
    if (!Array.isArray(draft)) throw invalid("draft must be an array.");
    if (!c && (draft as BulkDraftItem[]).some((d) => d.studentId)) throw invalid("A personal batch has no student accounts: leave studentId null.");
    return (draft as BulkDraftItem[]).map((d) => {
      const mem = d.studentId && c ? c.members.find((x) => x.userId === d.studentId) : undefined;
      const existing = d.studentId ? [...submissions.values()].find((s) => s.assignmentId === a.id && s.studentId === d.studentId) : undefined;
      if (existing) submissions.delete(existing.id);
      return addSubmission(a, { studentId: mem?.userId ?? null, studentName: mem?.name ?? d.studentName, pages: d.pages.map(({ url: _u, ...pg }) => pg), source: "upload" });
    });
  }

  // ── agent API (§2.4 /internal/edu/*): the mock authenticates the user's bearer instead of an instance token ──
  const assignmentRef = (a: Assignment) => ({
    assignment: { id: a.id, title: a.title, url: a.classId ? `${deps.webUrl()}/app/learn/assignments/${a.id}` : `${deps.webUrl()}/app/learn/batches/${a.id}` },
    cardMarkdown: `[${a.title.replace(/[[\]]/g, "")}](${eduLink(a.classId ? "assignment" : "batch", a.id)})`,
  });
  function gradingSummary(a: Assignment, job: JobRec): GradingSummary {
    const subs = job.subIds.map((id) => submissions.get(id)).filter((x): x is SubRec => !!x);
    const grades = subs.flatMap((s) => s.grades);
    const graded = subs.filter((s) => s.grades.length && s.grades.every((g) => g.score !== null && g.status !== "pending"));
    const counts = new Map<string, number>();
    for (const g of grades) for (const id of g.appliedItems) counts.set(id, (counts.get(id) ?? 0) + 1);
    const rubric = rubrics.get(a.id) ?? [];
    return {
      submissions: subs.length, graded: graded.length, maxPoints: round2(a.questions.reduce((t, q) => t + q.points, 0)),
      avgScore: graded.length ? round2(graded.reduce((t, s) => t + s.grades.reduce((x, g) => x + (g.score ?? 0), 0), 0) / graded.length) : null,
      lowConfidence: grades.filter((g) => g.status === "ai" && g.aiConfidence !== null && g.aiConfidence < 0.6).length,
      pending: graded.length === subs.length ? 0 : grades.filter((g) => g.status === "pending" && job.status === "done").length,
      topItems: [...counts.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5).flatMap(([itemId, count]) => {
        const it = rubric.find((r) => r.id === itemId);
        return it ? [{ itemId, questionId: it.questionId, label: it.label, points: it.points, kind: it.kind, count }] : [];
      }),
    };
  }
  function mistakesOf(uid: string, setId: string | null, classId: string | null, limit: number): EduMistakes {
    const inScope = (o: { setId?: string | null; classId?: string | null }) => (!setId || o.setId === setId) && (!classId || o.classId === classId);
    const out: EduMistakes["mistakes"] = [];
    const seen = new Set<string>();
    const mine = [...attempts.values()].filter((t) => t.userId === uid).sort((x, y) => (y.finishedAt ?? y.startedAt).localeCompare(x.finishedAt ?? x.startedAt));
    for (const att of mine) {
      const q = quizzes.get(att.quizId);
      if (!q || !inScope(q)) continue;
      const canKey = canEdit(q, uid);
      if (!canKey && (q.assignmentId || (q.mode === "test" && !att.finishedAt))) continue;
      for (const ans of att.answers) {
        const qq = q.questions.find((x) => x.id === ans.questionId);
        if (!qq || ans.correct !== false || seen.has(`${q.id}:${qq.id}`)) continue;
        seen.add(`${q.id}:${qq.id}`);
        out.push({ questionId: qq.id, quizId: q.id, quizTitle: q.title, kind: qq.kind, prompt_md: qq.prompt_md, expected: expectedText(qq) ?? null,
          response: ans.response, topic: qq.topic ?? null, ...(qq.explanation_md ? { explanation_md: qq.explanation_md } : {}), at: ans.at ?? att.startedAt });
      }
    }
    const recent = Date.now() - 30 * DAY;
    const cards = [...decks.values()].filter((d) => inScope(d) && canRead(d, uid)).flatMap((d) => d.cards.flatMap((c) => {
      const st = cardStates.get(`${c.id}:${uid}`);
      const last = [...reviewLog].reverse().find((r) => r.cardId === c.id && r.userId === uid);
      const again = reviewLog.some((r) => r.cardId === c.id && r.userId === uid && r.rating === 1 && Date.parse(r.at) > recent);
      if (!((st?.lapses ?? 0) > 0 || again)) return [];
      return [{ cardId: c.id, deckId: d.id, deckTitle: d.title, front_md: c.front_md, back_md: c.back_md, lapses: st?.lapses ?? 0, lastRating: last?.rating ?? null, lastReview: st?.lastReview ?? null }];
    }));
    return { mistakes: out.slice(0, limit), cards: cards.slice(0, limit) };
  }
  function staffAssignment(id: string, uid: string): { a: Assignment; c: ClassRec | null } {
    const a = need(assignments.get(id), "assignment");
    if (!asgTeacher(a, uid)) throw notFound("assignment");
    return { a, c: a.classId ? classOfAssignment(a) : null };
  }

  async function internalRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL, uid: string): Promise<boolean> {
    const p = url.pathname;
    const m = req.method ?? "GET";
    const ok = (b: unknown, status = 200) => { json(res, status, b); return true; };
    // object reads: the same views as the /v1 GETs (quizzes keep the key for owners / class teachers unless key=0)
    const read = p.match(/^\/internal\/edu\/(quizzes|decks|notes|plans|sets)\/([^/]+)$/);
    if (m === "GET" && read) {
      const u = new URL(url.toString());
      u.pathname = `/v1/edu/${read[1]}/${read[2]}`;
      return route(req, res, u, uid);
    }
    // Personal batches + LMS via the teacher's login: the same handlers as /v1 (contract §2.9).
    if (/^\/internal\/edu\/(lms\/(classroom|canvas)\/(courses(\/[^/]+\/work)?|import)|assignments\/[^/]+\/(summary|passback))$/.test(p)) {
      const u = new URL(url.toString());
      u.pathname = p.replace(/^\/internal\//, "/v1/");
      const out = await route(req, res, u, uid);
      return out;
    }
    if (m === "POST" && p === "/internal/edu/assignments") {
      const b = await jsonBody(req);
      if (b.classId) return false; // class assignments: not mocked on the agent API
      if (!str(b.title).trim()) throw invalid("title is required.");
      const a = createBatch(uid, b as Partial<Assignment>);
      const r = assignmentRef(a);
      return ok({ id: a.id, url: r.assignment.url, cardMarkdown: r.cardMarkdown, status: a.status, personal: true });
    }
    if (m === "POST" && p === "/internal/edu/rubric") {
      const b = await jsonBody(req);
      const { a } = staffAssignment(str(b.assignmentId), uid);
      const items = Array.isArray(b.items) ? (b.items as RubricItem[]) : [];
      for (const it of items) if (!a.questions.some((q) => q.id === it.questionId) || typeof it.points !== "number" || !it.label) throw invalid("Each item needs a questionId from this assignment, a label and points.");
      const out = setRubric(a.id, items.map((it) => ({ ...it, kind: it.kind ?? (it.points < 0 ? "deduction" : "credit") })));
      const r = assignmentRef(a);
      return ok({ id: a.id, url: r.assignment.url, cardMarkdown: r.cardMarkdown, items: out, affected: 0 });
    }
    if (m === "GET" && p === "/internal/edu/mistakes") {
      const limit = Number(url.searchParams.get("limit") ?? 30);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid("limit must be 1..100.");
      const setId = url.searchParams.get("setId"), classId = url.searchParams.get("classId");
      if (setId) { const s = sets.get(setId); if (!s || !canRead(s, uid)) throw notFound("study set"); }
      if (classId) readableClass(classId, uid);
      return ok(mistakesOf(uid, setId, classId, limit));
    }
    const jobM = p.match(/^\/internal\/edu\/grading-jobs\/([^/]+)$/);
    if (m === "GET" && jobM) {
      const job = jobs.get(decodeURIComponent(jobM[1]!));
      const a = job ? assignments.get(job.assignmentId) : undefined;
      if (!job || !a || !asgTeacher(a, uid)) throw notFound("grading job");
      return ok({ jobId: job.id, job: jobView(job), ...assignmentRef(a), summary: gradingSummary(a, job) } satisfies InternalGradingJob);
    }
    if (m !== "POST") return false;
    if (p === "/internal/edu/grade") {
      const b = await jsonBody(req);
      const { a } = staffAssignment(str(b.assignmentId), uid);
      const job = startGrading(a, uid, { submissionIds: Array.isArray(b.submissionIds) ? b.submissionIds.map(String) : undefined });
      return ok({ jobId: job.id, job: jobView(job), ...assignmentRef(a) } satisfies InternalGradingJob, 202);
    }
    if (p === "/internal/edu/submissions/bulk") {
      const b = await jsonBody(req);
      const { a, c } = staffAssignment(str(b.assignmentId), uid);
      if (b.split === "pages_per_student" && !b.pagesPerStudent) throw invalid("pagesPerStudent is required with split pages_per_student");
      const draft = bulkDraft(a, c, uid, b);
      const matched = draft.filter((d) => d.studentId).length;
      const roster = (c?.members ?? []).filter((x) => x.role === "student" && x.status === "active").map((x) => ({ id: x.userId, name: x.name }));
      return ok({ draft: draft.map(({ confidence: _c, ...d }) => d), matched, unmatched: draft.length - matched, allMatched: !!draft.length && matched === draft.length, roster, ...(c ? {} : { personal: true }), ...assignmentRef(a) } as InternalBulkProposal);
    }
    if (p === "/internal/edu/submissions/bulk/confirm") {
      const b = await jsonBody(req);
      const { a, c } = staffAssignment(str(b.assignmentId), uid);
      const rows = confirmDraft(a, c, b.draft);
      return ok({ submissions: rows.map((s) => ({ id: s.id, studentId: s.studentId, studentName: s.studentName, pages: s.pages.length })), unmatched: rows.filter((s) => !s.studentId).length, ...assignmentRef(a) } satisfies InternalBulkConfirmed);
    }
    return false;
  }

  // ── routes ──
  async function route(req: http.IncomingMessage, res: http.ServerResponse, url: URL, uid: string | null): Promise<boolean> {
    const p = url.pathname;
    const m = req.method ?? "GET";
    let mm: RegExpMatchArray | null = null;
    const is = (method: string, re: RegExp) => (m === method && (mm = p.match(re)) ? true : false);
    const id = (i = 1) => decodeURIComponent(mm![i]!);
    const ok = (body: unknown, status = 200) => { json(res, status, body); return true; };

    // ---- public: phone capture (token is the credential) and signed blob URLs ----
    if (p.startsWith("/v1/capture/t/")) {
      const tok = decodeURIComponent(p.split("/")[4] ?? "");
      const cap = [...captures.values()].find((c) => c.token === tok);
      if (!cap) throw new EduError(404, "not_found", "This capture link is not valid. Show a new QR code on your laptop.");
      if (cap.status === "open" && Date.now() > cap.expiresAt) cap.status = "expired";
      const send = (type: string, extra: Record<string, unknown> = {}) => deps.push(cap.userId, { ch: "events", kind: "capture", body: { sessionId: cap.id, type, ...extra } });
      if (is("GET", /^\/v1\/capture\/t\/[^/]+$/)) {
        return ok({ targetLabel: targetLabel(cap.target), count: cap.items.length, max: CAPTURE_MAX_ITEMS, expiresAt: new Date(cap.expiresAt).toISOString(), status: cap.status });
      }
      if (cap.status !== "open") throw new EduError(410, "capture_closed", cap.status === "expired" ? "This capture link expired. Show a new QR code on your laptop." : "This capture session was closed on your laptop.");
      if (is("POST", /^\/v1\/capture\/t\/[^/]+\/items$/)) {
        const mime = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
        if (!["image/jpeg", "image/png", "image/heic", "image/webp"].includes(mime)) throw new EduError(415, "unsupported_type", "Send a JPEG, PNG, HEIC or WebP image.");
        if (cap.items.length >= CAPTURE_MAX_ITEMS) throw new EduError(409, "capture_full", `This session already has ${CAPTURE_MAX_ITEMS} photos.`);
        const data = await rawBody(req, CAPTURE_MAX_BYTES);
        if (!data.length) throw invalid("Empty image.");
        const blob = putBlob(cap.userId, data, mime === "image/heic" ? "image/jpeg" : mime, `capture-${cap.items.length + 1}`);
        const item: CaptureItem = { id: randomUUID(), blob: blob.key, url: blobUrl(blob.key), w: blob.w ?? 0, h: blob.h ?? 0, ord: cap.items.length, createdAt: nowIso() };
        cap.items.push(item);
        cap.expiresAt = Math.max(cap.expiresAt, Date.now() + 120_000);
        send("item", { item });
        return ok({ itemId: item.id }, 201);
      }
      if (is("DELETE", /^\/v1\/capture\/t\/[^/]+\/items\/([^/]+)$/)) {
        const itemId = decodeURIComponent(p.split("/")[6]!);
        if (!cap.items.some((i) => i.id === itemId)) throw notFound("photo");
        cap.items = cap.items.filter((i) => i.id !== itemId);
        send("deleted", { itemId });
        json(res, 204);
        return true;
      }
      if (is("POST", /^\/v1\/capture\/t\/[^/]+\/done$/)) { send("done"); return ok({ ok: true }); }
      return false;
    }
    if (p.startsWith("/v1/blobs/") && m === "GET") {
      const key = decodeURIComponent(p.slice("/v1/blobs/".length));
      const b = need(blobs.get(key), "file");
      const sig = url.searchParams.get("sig"), exp = Number(url.searchParams.get("exp"));
      const signed = !!sig && exp * 1000 > Date.now() && sig === sign(key, exp);
      const teacherCanSee = !!uid && [...submissions.values()].some((s) => s.pages.some((pg) => pg.blob === key) && (() => { const a = assignments.get(s.assignmentId); return !!a && asgTeacher(a, uid); })());
      if (!signed && (!uid || (b.ownerId !== uid && !teacherCanSee))) {
        if (!uid && !sig) throw new EduError(401, "unauthorized", "Sign in required.");
        throw sig ? new EduError(403, "bad_signature", "This link expired.") : notFound("file");
      }
      res.writeHead(200, { "content-type": b.mime, "content-length": String(b.data.length), "cache-control": "private, max-age=900" });
      res.end(b.data);
      return true;
    }
    if (!p.startsWith("/v1/edu/") && p !== "/v1/capture" && !p.startsWith("/v1/capture/") && p !== "/v1/blobs") return false;
    if (!uid) throw new EduError(401, "unauthorized", "Sign in required.");
    const body = () => jsonBody(req);

    // ---- blobs: laptop/student uploads (page images and scans) ----
    if (is("POST", /^\/v1\/blobs$/)) {
      const mime = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
      if (!["image/jpeg", "image/png", "image/heic", "image/webp", "application/pdf"].includes(mime)) throw new EduError(415, "unsupported_type", "Upload a JPEG, PNG, HEIC or WebP image, or a PDF.");
      const data = await rawBody(req, CAPTURE_MAX_BYTES);
      if (!data.length) throw invalid("Empty upload.");
      const bl = putBlob(uid, data, mime === "image/heic" ? "image/jpeg" : mime, (url.searchParams.get("name") ?? "upload").slice(0, 200));
      return ok({ key: bl.key, mime: bl.mime, bytes: data.length, w: bl.w, h: bl.h, url: blobUrl(bl.key) }, 201);
    }

    // ---- 2.3 capture (laptop) ----
    if (is("POST", /^\/v1\/capture$/)) {
      const b = await body();
      const t = (b.target ?? { kind: "chat" }) as CaptureTarget;
      if (!["chat", "study_set", "submission", "bulk"].includes(t.kind)) throw invalid("target.kind must be chat, study_set, submission or bulk.");
      const cap: CaptureRec = { id: randomUUID(), userId: uid, token: randomBytes(32).toString("base64url"), target: t, status: "open", expiresAt: Date.now() + CAPTURE_TTL_SEC * 1000, items: [], consumed: new Set() };
      captures.set(cap.id, cap);
      return ok({ id: cap.id, token: cap.token, url: `${deps.webUrl()}/c/${cap.token}`, expiresAt: new Date(cap.expiresAt).toISOString() }, 201);
    }
    if (p.startsWith("/v1/capture/")) {
      const cap = captures.get(decodeURIComponent(p.split("/")[3] ?? ""));
      if (!cap || cap.userId !== uid) throw notFound("capture session");
      if (cap.status === "open" && Date.now() > cap.expiresAt) cap.status = "expired";
      if (is("GET", /^\/v1\/capture\/[^/]+$/)) {
        return ok({ id: cap.id, target: cap.target, status: cap.status, expiresAt: new Date(cap.expiresAt).toISOString(), max: CAPTURE_MAX_ITEMS, items: cap.items.map((i) => ({ ...i, url: blobUrl(i.blob) })) });
      }
      if (is("DELETE", /^\/v1\/capture\/[^/]+$/)) {
        cap.status = "closed";
        deps.push(uid, { ch: "events", kind: "capture", body: { sessionId: cap.id, type: "closed" } });
        json(res, 204);
        return true;
      }
      if (is("POST", /^\/v1\/capture\/[^/]+\/consume$/)) {
        const b = await body();
        const ids = Array.isArray(b.itemIds) ? b.itemIds.map(String) : cap.items.map((i) => i.id);
        const items = ids.map((x) => cap.items.find((i) => i.id === x));
        if (items.some((i) => !i)) throw invalid("Unknown item id.");
        ids.forEach((x) => cap.consumed.add(x));
        return ok({ blobs: items.map((i) => i!.blob) });
      }
      return false;
    }

    // ---- 2.1 study ----
    if (is("GET", /^\/v1\/edu\/home$/)) return ok(home(uid));
    if (is("GET", /^\/v1\/edu\/sets$/)) return ok([...sets.values()].filter((s) => (s.ownerId === uid || roleIn(s.classId, uid)) && !s.archivedAt).sort((x, y) => y.updatedAt.localeCompare(x.updatedAt)).map((s) => setView(s, uid)));
    if (is("POST", /^\/v1\/edu\/sets$/)) {
      const b = await body();
      if (!str(b.title).trim()) throw invalid("title is required.");
      if (b.classId && !isTeacher(str(b.classId), uid)) throw forbidden();
      return ok(setView(createSet(uid, b as Partial<StudySet>), uid), 201);
    }
    if (p.match(/^\/v1\/edu\/sets\/[^/]+/)) {
      const s = sets.get(decodeURIComponent(p.split("/")[4]!));
      if (!s || !canRead(s, uid)) throw notFound("study set");
      if (is("GET", /^\/v1\/edu\/sets\/[^/]+$/)) {
        return ok({
          ...setView(s, uid), sources: s.sources,
          notes: [...notes.values()].filter((n) => n.setId === s.id).map(({ ownerId: _o, ...n }) => n),
          decks: [...decks.values()].filter((d) => d.setId === s.id).map(({ cards, ...d }) => ({ ...d, cardCount: cards.length })),
          quizzes: [...quizzes.values()].filter((q) => q.setId === s.id).map(({ questions, ...q }) => ({ ...q, hasKey: canEdit(s, uid), questionCount: questions.length })),
          plans: [...plans.values()].filter((x) => x.setId === s.id).map(({ ownerId: _o, ...x }) => x),
        });
      }
      if (!canEdit(s, uid)) throw forbidden();
      if (is("PATCH", /^\/v1\/edu\/sets\/[^/]+$/)) {
        const b = await body();
        for (const k of ["title", "subject", "level", "description", "color", "emoji"] as const) if (k in b) (s as unknown as Record<string, unknown>)[k] = b[k];
        if (b.archived === true) s.archivedAt = nowIso();
        if (b.archived === false) s.archivedAt = null;
        s.updatedAt = nowIso();
        return ok(setView(s, uid));
      }
      if (is("DELETE", /^\/v1\/edu\/sets\/[^/]+$/)) { sets.delete(s.id); json(res, 204); return true; }
      if (is("POST", /^\/v1\/edu\/sets\/[^/]+\/sources$/)) {
        const b = await body();
        const kind = str(b.kind) as StudySource["kind"];
        if (!["file", "url", "youtube", "topic", "class_material", "capture"].includes(kind) || !str(b.ref)) throw invalid("kind and ref are required.");
        const src: StudySource = { id: randomUUID(), kind, title: str(b.title, str(b.ref)), ref: str(b.ref), pages: null, status: "pending", error: null };
        s.sources.push(src);
        s.updatedAt = nowIso();
        later(400, () => { src.status = "ready"; src.pages = kind === "file" || kind === "capture" ? 3 : null; });
        return ok(src, 201);
      }
      if (is("DELETE", /^\/v1\/edu\/sets\/[^/]+\/sources\/([^/]+)$/)) {
        const before = s.sources.length;
        s.sources = s.sources.filter((x) => x.id !== id());
        if (s.sources.length === before) throw notFound("source");
        json(res, 204);
        return true;
      }
      return false;
    }
    if (p.match(/^\/v1\/edu\/notes\/[^/]+$/)) {
      const n = notes.get(decodeURIComponent(p.split("/")[4]!));
      const set = n ? sets.get(n.setId) : undefined;
      if (!n || !(n.ownerId === uid || (set && canRead(set, uid)))) throw notFound("notes");
      const view = () => { const { ownerId: _o, ...x } = n; return x; };
      if (m === "GET") return ok(view());
      if (n.ownerId !== uid && !(set && canEdit(set, uid))) throw forbidden();
      if (m === "PATCH") {
        const b = await body();
        for (const k of ["title", "bodyMd", "depth", "level"] as const) if (k in b) (n as unknown as Record<string, unknown>)[k] = b[k];
        n.updatedAt = nowIso();
        return ok(view());
      }
      if (m === "DELETE") { notes.delete(n.id); json(res, 204); return true; }
      return false;
    }
    if (is("POST", /^\/v1\/edu\/decks$/)) {
      const b = await body();
      if (!str(b.title).trim()) throw invalid("title is required.");
      const d = createDeck(uid, str(b.title), Array.isArray(b.cards) ? (b.cards as CardInput[]) : [], { setId: (b.setId as string) ?? null, classId: (b.classId as string) ?? null, description: str(b.description) });
      return ok(deckView(d, uid), 201);
    }
    if (p.match(/^\/v1\/edu\/decks\/[^/]+/)) {
      const d = decks.get(decodeURIComponent(p.split("/")[4]!));
      if (!d || !canRead(d, uid)) throw notFound("deck");
      if (is("GET", /^\/v1\/edu\/decks\/[^/]+$/)) return ok(deckView(d, uid));
      if (!canEdit(d, uid)) throw forbidden();
      if (is("PATCH", /^\/v1\/edu\/decks\/[^/]+$/)) {
        const b = await body();
        if (typeof b.title === "string") d.title = b.title;
        if (typeof b.description === "string") d.description = b.description;
        d.updatedAt = nowIso();
        const { cards: _c, ...rest } = deckView(d, uid);
        return ok(rest);
      }
      if (is("DELETE", /^\/v1\/edu\/decks\/[^/]+$/)) { decks.delete(d.id); json(res, 204); return true; }
      if (is("PUT", /^\/v1\/edu\/decks\/[^/]+\/cards$/)) {
        const b = await body();
        if (!Array.isArray(b.cards)) throw invalid("cards must be an array.");
        d.cards = makeCards(d.id, b.cards as CardInput[], d.cards);
        d.cardCount = d.cards.length;
        d.updatedAt = nowIso();
        return ok(d.cards);
      }
      if (is("POST", /^\/v1\/edu\/decks\/[^/]+\/import$/)) {
        const b = await body();
        const format = str(b.format);
        if (!["quizlet", "anki", "csv"].includes(format)) throw invalid("format must be quizlet, anki or csv.");
        const r = importCards(format as "quizlet" | "anki" | "csv", str(b.text), typeof b.delimiter === "string" ? b.delimiter : undefined);
        d.cards = [...d.cards, ...makeCards(d.id, r.cards).map((c, i) => ({ ...c, ord: d.cards.length + i }))];
        d.cardCount = d.cards.length;
        d.updatedAt = nowIso();
        return ok({ added: r.cards.length, skipped: r.skipped, warnings: r.warnings, deck: deckView(d, uid) });
      }
      return false;
    }
    if (is("GET", /^\/v1\/edu\/review\/due$/)) {
      const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") ?? 50) || 50));
      const deckId = url.searchParams.get("deckId");
      if (deckId) { const d = decks.get(deckId); if (!d || !canRead(d, uid)) throw notFound("deck"); }
      return ok(dueFor(uid, deckId, limit));
    }
    if (is("POST", /^\/v1\/edu\/review$/)) {
      const b = await body();
      const rating = Number(b.rating) as Rating;
      if (![1, 2, 3, 4].includes(rating)) throw invalid("rating must be 1, 2, 3 or 4.");
      const deck = [...decks.values()].find((d) => d.cards.some((c) => c.id === b.cardId));
      if (!deck || !canRead(deck, uid)) throw notFound("card");
      const cardId = str(b.cardId);
      const now = new Date();
      const prev = cardStates.get(`${cardId}:${uid}`) ?? newCardState(now);
      const { state } = fsrsNext(prev, rating, now, { seed: cardId });
      cardStates.set(`${cardId}:${uid}`, state);
      reviewLog.push({ cardId, userId: uid, rating, at: now.toISOString(), durationMs: Number(b.durationMs) || 0 });
      bumpStreak(uid);
      logActivity(uid, "cards", Math.max(0.5, (Number(b.durationMs) || 30_000) / 60_000));
      const card = deck.cards.find((c) => c.id === cardId)!;
      addMastery(uid, card.tags?.[0] ?? deck.title, rating >= 3 ? 1 : rating === 2 ? 0.5 : 0, { setId: deck.setId, classId: deck.classId });
      const pv = fsrsPreview(state, new Date(state.due), { seed: cardId });
      return ok({ state, next: { 1: pv[1].due, 2: pv[2].due, 3: pv[3].due, 4: pv[4].due } });
    }
    if (is("POST", /^\/v1\/edu\/quizzes$/)) {
      const b = await body();
      if (!Array.isArray(b.questions) || !str(b.title)) throw invalid("title and questions are required.");
      if (b.classId && !isTeacher(str(b.classId), uid)) throw forbidden();
      return ok(quizView(createQuiz(uid, b as unknown as Quiz), true), 201);
    }
    if (p.match(/^\/v1\/edu\/quizzes\/[^/]+/)) {
      const q = quizzes.get(decodeURIComponent(p.split("/")[4]!));
      if (!q || !canRead(q, uid)) throw notFound("quiz");
      const editor = canEdit(q, uid);
      if (is("GET", /^\/v1\/edu\/quizzes\/[^/]+$/)) {
        // Answers are stripped unless the caller is the owner or a teacher of the class (?key=1 can't override that;
        // ?key=0 strips them for those too, contract §2.7).
        return ok(quizView(q, editor && url.searchParams.get("key") !== "0"));
      }
      if (is("POST", /^\/v1\/edu\/quizzes\/[^/]+\/attempts$/)) {
        const a: QuizAttempt = { id: randomUUID(), quizId: q.id, userId: uid, startedAt: nowIso(), finishedAt: null, answers: [], score: null, maxScore: q.questions.reduce((s, x) => s + (x.points ?? 1), 0), byTopic: {} };
        attempts.set(a.id, a);
        logActivity(uid, q.mode === "test" ? "test" : "quiz", 5);
        return ok({ id: a.id, startedAt: a.startedAt, timeLimitSec: q.timeLimitSec }, 201);
      }
      if (!editor) throw forbidden();
      if (is("PATCH", /^\/v1\/edu\/quizzes\/[^/]+$/)) {
        const b = await body();
        for (const k of ["title", "mode", "timeLimitSec", "examFormat", "shuffle", "questions"] as const) if (k in b) (q as unknown as Record<string, unknown>)[k] = b[k];
        q.updatedAt = nowIso();
        return ok(quizView(q, true));
      }
      if (is("DELETE", /^\/v1\/edu\/quizzes\/[^/]+$/)) { quizzes.delete(q.id); json(res, 204); return true; }
      return false;
    }
    if (p.match(/^\/v1\/edu\/attempts\/[^/]+/)) {
      const a = attempts.get(decodeURIComponent(p.split("/")[4]!));
      if (!a || a.userId !== uid) throw notFound("attempt");
      const q = need(quizzes.get(a.quizId), "quiz");
      if (is("GET", /^\/v1\/edu\/attempts\/[^/]+$/)) return ok(a);
      if (a.finishedAt) throw new EduError(409, "attempt_finished", "This attempt is already finished.");
      if (is("POST", /^\/v1\/edu\/attempts\/[^/]+\/answer$/)) {
        const b = await body();
        const question = q.questions.find((x) => x.id === b.questionId);
        if (!question) throw invalid("Unknown questionId.");
        if (b.response === undefined || b.response === null) throw invalid("response is required.");
        const checked = checkAnswer(question, b.response as QuizResponse);
        const { needsJudge, ...r } = checked;
        if (needsJudge) {
          // Mock short-answer judge (control asks a small model): key-word overlap with the expected answer.
          const j = judgeShort(question, Array.isArray(b.response) ? b.response.join(" ") : String(b.response));
          Object.assign(r, { correct: j.fraction >= 1, score: round2(j.fraction * r.max), feedback_md: j.feedback });
        }
        const ans: AttemptAnswer = { questionId: question.id, response: b.response as QuizResponse, correct: r.correct, score: r.score, at: nowIso(), ...([1, 2, 3].includes(Number(b.confidence)) ? { confidence: Number(b.confidence) as 1 | 2 | 3 } : {}) };
        a.answers = [...a.answers.filter((x) => x.questionId !== question.id), ans];
        // A student's assignment quiz: recorded only, nothing about correctness until the teacher releases it.
        if (studentAssignment(q, uid)) return ok({ recorded: true, max: r.max });
        // Practice mode shows the key right away; tests reveal it at the end.
        if (q.mode === "test") return ok({ correct: r.correct, score: r.score, max: r.max });
        return ok(r);
      }
      if (is("POST", /^\/v1\/edu\/attempts\/[^/]+\/finish$/)) {
        const sum = summarizeAttempt(q.questions, a.answers);
        a.finishedAt = nowIso();
        a.score = sum.score;
        a.maxScore = sum.max;
        a.byTopic = sum.byTopic;
        const asg = studentAssignment(q, uid);
        if (asg) {
          // The attempt becomes the submission: auto-graded drafts that wait for the teacher's review (contract notes).
          if (asg.status !== "published") throw new EduError(409, "closed", "This assignment is not open for submissions.");
          const me = deps.user(uid);
          let sub = [...submissions.values()].find((x) => x.assignmentId === asg.id && x.studentId === uid);
          if (sub && (sub.status === "released" || sub.status === "returned")) throw new EduError(409, "already_graded", "This work was already graded and returned.");
          if (!sub) sub = addSubmission(asg, { studentId: uid, studentName: me?.name ?? "Student", pages: [], source: "tavix" });
          sub.submittedAt = nowIso(); sub.late = !!asg.dueAt && Date.now() > Date.parse(asg.dueAt); sub.quizAttemptId = a.id; sub.status = "graded";
          sub.grades = asg.questions.map((aq, i) => {
            const qq = q.questions.find((x) => x.id === aq.id) ?? q.questions[i];
            const ans = qq ? a.answers.find((x) => x.questionId === qq.id) : undefined;
            const score = ans ? round2((ans.score / Math.max(1e-9, qq!.points ?? 1)) * aq.points) : 0;
            return { id: randomUUID(), submissionId: sub!.id, questionId: aq.id, score, max: aq.points, status: "ai" as const, appliedItems: [], adjustments: [], feedbackMd: ans ? (ans.correct ? "Correct." : "Not quite.") : "Not answered.", aiConfidence: 1 };
          });
          sub.total = round2(sub.grades.reduce((t, g) => t + (g.score ?? 0), 0));
          return ok({ submitted: true, submissionId: sub.id, max: asg.points });
        }
        for (const [topic, t] of Object.entries(sum.byTopic)) addMastery(uid, topic, t.max ? t.score / t.max : 0, { setId: q.setId, classId: q.classId });
        bumpStreak(uid);
        return ok(sum);
      }
      return false;
    }
    if (p.match(/^\/v1\/edu\/plans\/[^/]+/)) {
      const pl = plans.get(decodeURIComponent(p.split("/")[4]!));
      if (!pl || pl.ownerId !== uid) throw notFound("plan");
      const view = () => { const { ownerId: _o, ...x } = pl; return x; };
      if (is("GET", /^\/v1\/edu\/plans\/[^/]+$/)) return ok(view());
      if (is("PATCH", /^\/v1\/edu\/plans\/[^/]+$/)) {
        const b = await body();
        if (typeof b.title === "string") pl.title = b.title;
        if ("examAt" in b) pl.examAt = (b.examAt as string | null) ?? null;
        if (Array.isArray(b.items)) pl.items = b.items as PlanItem[];
        return ok(view());
      }
      if (is("POST", /^\/v1\/edu\/plans\/[^/]+\/calendar$/)) {
        const b = await body();
        if (!["google", "outlook"].includes(str(b.provider))) throw invalid("provider must be google or outlook.");
        const n = pl.items.filter((i) => i.at && !i.done).length;
        return ok({ ok: true, events: n, message: `Added ${n} study session${n === 1 ? "" : "s"} to your ${b.provider === "google" ? "Google" : "Outlook"} calendar.` });
      }
      return false;
    }
    if (is("GET", /^\/v1\/edu\/mastery$/)) {
      const setId = url.searchParams.get("setId"), classId = url.searchParams.get("classId");
      if (classId && isTeacher(classId, uid)) {
        // Teachers see the class average per topic.
        const byTopic = new Map<string, MasteryEntry[]>();
        for (const mem of classes.get(classId)!.members) for (const e of mastery.get(mem.userId)?.values() ?? []) if (e.classId === classId) byTopic.set(e.topicKey, [...(byTopic.get(e.topicKey) ?? []), e]);
        return ok([...byTopic.entries()].map(([topicKey, es]) => ({ topicKey, score: round2(es.reduce((t, e) => t + e.score, 0) / es.length), evidence: es.reduce((t, e) => t + e.evidence, 0), setId: null, classId, updatedAt: nowIso() })));
      }
      return ok([...(mastery.get(uid)?.values() ?? [])].filter((e) => (!setId || e.setId === setId) && (!classId || e.classId === classId)));
    }
    if (is("GET", /^\/v1\/edu\/export\/(quiz|deck|notes|test|feedback|grades)\/([^/]+)$/)) {
      const format = url.searchParams.get("format") ?? "md";
      if (!["pdf", "csv", "anki", "md", "html"].includes(format)) throw invalid("format must be pdf, csv, anki, md or html.");
      const r = exportDoc(id(1), id(2), format, url.searchParams.get("key") === "1", uid);
      if ("printUrl" in r) return ok(r);
      res.writeHead(200, { "content-type": `${r.type}; charset=utf-8`, "content-disposition": `attachment; filename="${r.name.replace(/[^\w .-]/g, "_")}"` });
      res.end(r.body);
      return true;
    }

    // ---- 2.2 classes ----
    if (is("GET", /^\/v1\/edu\/classes$/)) return ok([...classes.values()].filter((c) => roleIn(c.id, uid) && !c.archivedAt).map((c) => classView(c, uid)));
    if (is("POST", /^\/v1\/edu\/classes$/)) {
      if (!classesOn() && deps.org?.of(uid)?.org.kind !== "school") throw schoolsOnly();
      const b = await body();
      if (!str(b.name).trim()) throw invalid("name is required.");
      return ok(classView(createClass(uid, b as { name: string }), uid), 201);
    }
    if (is("POST", /^\/v1\/edu\/join$/)) {
      const b = await body();
      const code = str(b.code).trim().toUpperCase().replace(/[\s-]/g, "");
      const c = [...classes.values()].find((x) => x.joinCode === code && x.joinEnabled && !x.archivedAt);
      if (!c) throw new EduError(404, "bad_code", "No class has that code. Check it with your teacher.");
      if (!joinable(c)) throw schoolsOnly();
      const me = deps.user(uid);
      const existing = c.members.find((x) => x.userId === uid || (me && x.email === me.email));
      if (existing) { existing.userId = uid; if (existing.status !== "active") { existing.status = "active"; existing.joinedAt = nowIso(); } }
      else c.members.push({ userId: uid, name: me?.name ?? "Student", email: me?.email ?? "", role: "student", status: "active", joinedAt: nowIso() });
      classAudit(c, uid, "edu.roster.add", `${me?.name ?? "A student"} joined ${c.name} with the class code`, { userId: uid, via: "join_code" });
      return ok(classView(c, uid));
    }
    // Classes a teacher invited this person to (control routes/edu-classes.ts): they join only when they accept.
    const invitedTo = (c: ClassRec) => { const me = deps.user(uid); return c.archivedAt ? undefined : c.members.find((x) => x.status === "invited" && (x.userId === uid || (!!me && x.email === me.email))); };
    if (is("GET", /^\/v1\/edu\/invites$/)) {
      return ok([...classes.values()].flatMap((c) => { const mem = invitedTo(c); return mem ? [{ classId: c.id, name: c.name, role: mem.role, subject: c.subject || null, teacher: deps.user(c.ownerId)?.name ?? null, invitedAt: c.createdAt }] : []; }));
    }
    if (is("POST", /^\/v1\/edu\/classes\/[^/]+\/invite\/(accept|decline)$/)) {
      const c = classes.get(decodeURIComponent(p.split("/")[4]!));
      const mem = c && invitedTo(c);
      if (!c || !mem) throw new EduError(404, "not_found", "No invite to this class");
      if (p.endsWith("/decline")) { mem.status = "declined"; return ok(undefined, 204); }
      mem.userId = uid; mem.status = "active"; mem.joinedAt = nowIso();
      classAudit(c, uid, "edu.roster.add", `${mem.name} joined ${c.name} from an invite`, { userId: uid, via: "invite" });
      return ok(classView(c, uid));
    }
    if (p.match(/^\/v1\/edu\/classes\/[^/]+/)) {
      const c = readableClass(decodeURIComponent(p.split("/")[4]!), uid);
      if (is("GET", /^\/v1\/edu\/classes\/[^/]+$/)) return ok(classView(c, uid));
      if (is("GET", /^\/v1\/edu\/classes\/[^/]+\/assignments$/)) {
        const teacher = isTeacher(c.id, uid);
        const list = [...assignments.values()].filter((a) => a.classId === c.id && (teacher || a.status !== "draft"));
        if (teacher) return ok(list);
        return ok(list.map((a) => {
          const s = [...submissions.values()].find((x) => x.assignmentId === a.id && x.studentId === uid);
          return { ...a, submission: s ? { id: s.id, status: s.status, total: s.status === "released" || s.status === "returned" ? s.total : null, late: s.late } : null };
        }));
      }
      if (is("GET", /^\/v1\/edu\/classes\/[^/]+\/materials$/)) {
        const teacher = isTeacher(c.id, uid);
        return ok([...materials.values()].filter((x) => x.classId === c.id && (teacher || x.published)));
      }
      teacherClass(c.id, uid);
      if (is("PATCH", /^\/v1\/edu\/classes\/[^/]+$/)) {
        const b = await body();
        for (const k of ["name", "subject", "gradeLevel", "section", "color", "joinEnabled"] as const) if (k in b) (c as unknown as Record<string, unknown>)[k] = b[k];
        if (b.policy && typeof b.policy === "object") {
          const bad = lockedViolations(classSchoolPolicy(c), b.policy as Partial<ClassPolicy>);
          if (bad.length) throw new EduError(403, "policy_locked", `${POLICY_FIELD_LABEL[bad[0]!]} is set by your school. Ask your school admin to change it.`);
          c.policy = { ...c.policy, ...(b.policy as Partial<ClassPolicy>), aiGradingRequiresApproval: true };
        }
        if (b.archived === true) c.archivedAt = nowIso();
        return ok(classView(c, uid));
      }
      if (is("DELETE", /^\/v1\/edu\/classes\/[^/]+$/)) {
        if (c.ownerId !== uid) throw forbidden("Only the class owner can delete it.");
        classes.delete(c.id);
        json(res, 204);
        return true;
      }
      if (is("POST", /^\/v1\/edu\/classes\/[^/]+\/join-code\/rotate$/)) { if (!joinable(c)) throw schoolsOnly(); c.joinCode = joinCode(); return ok({ joinCode: c.joinCode }); }
      if (is("GET", /^\/v1\/edu\/classes\/[^/]+\/members$/)) return ok(c.members.filter((x) => x.status !== "removed"));
      if (is("POST", /^\/v1\/edu\/classes\/[^/]+\/invites$/)) {
        if (!joinable(c)) throw schoolsOnly();
        const b = await body();
        const emails = Array.isArray(b.emails) ? b.emails.map((e) => String(e).trim().toLowerCase()).filter((e) => /^[^@\s]+@[^@\s]+$/.test(e)) : [];
        if (!emails.length) throw invalid("emails must list at least one address.");
        const role = (["teacher", "student", "ta"].includes(str(b.role)) ? b.role : "student") as ClassRole;
        const added = emails.filter((e) => !c.members.some((x) => x.email === e && x.status !== "removed")).map((e) => {
          const mem: ClassMember = { userId: `inv_${randomUUID().slice(0, 8)}`, name: e.split("@")[0]!, email: e, role, status: "invited", joinedAt: null };
          c.members.push(mem);
          return mem;
        });
        if (added.length) classAudit(c, uid, "edu.roster.add", `Added ${added.length} ${role === "student" ? "student" : role}${added.length === 1 ? "" : "s"} to ${c.name}`, { emails: added.map((x) => x.email), role });
        // control's answer (routes/edu-classes.ts): the invited user ids, the addresses with no account yet, the join code.
        return ok({ invited: added.map((x) => x.userId), pending: [], joinCode: c.joinCode });
      }
      if (is("DELETE", /^\/v1\/edu\/classes\/[^/]+\/members\/([^/]+)$/)) {
        const mem = c.members.find((x) => x.userId === id(1));
        if (!mem || mem.userId === c.ownerId) throw notFound("member");
        mem.status = "removed";
        classAudit(c, uid, "edu.roster.remove", `Removed ${mem.name} from ${c.name}`, { userId: mem.userId });
        json(res, 204);
        return true;
      }
      if (is("POST", /^\/v1\/edu\/classes\/[^/]+\/materials$/)) {
        const b = await body();
        if (!str(b.title) || !str(b.ref)) throw invalid("title and ref are required.");
        const mat: ClassMaterial = { id: randomUUID(), classId: c.id, title: str(b.title), kind: (["file", "url", "drive"].includes(str(b.kind)) ? b.kind : "url") as ClassMaterial["kind"], ref: str(b.ref), published: b.published === true, createdAt: nowIso() };
        materials.set(mat.id, mat);
        return ok(mat, 201);
      }
      if (is("POST", /^\/v1\/edu\/classes\/[^/]+\/assignments$/)) {
        const b = await body();
        if (!str(b.title).trim()) throw invalid("title is required.");
        if (!["quiz", "written", "essay"].includes(str(b.kind, "written"))) throw invalid("kind must be quiz, written or essay.");
        return ok(createAssignment(c, b as Partial<Assignment>), 201);
      }
      if (is("GET", /^\/v1\/edu\/classes\/[^/]+\/regrade-requests$/)) return ok([...regrades.values()].filter((r) => assignments.get(r.assignmentId)?.classId === c.id));
      if (is("GET", /^\/v1\/edu\/classes\/[^/]+\/insights$/)) return ok(insights(c));
      if (is("POST", /^\/v1\/edu\/classes\/[^/]+\/practice$/)) {
        const b = await body();
        const topics = Array.isArray(b.topicKeys) ? b.topicKeys.map(String) : [];
        if (!topics.length) throw invalid("topicKeys is required.");
        const n = Array.isArray(b.studentIds) && b.studentIds.length ? b.studentIds.length : c.members.filter((x) => x.role === "student" && x.status === "active").length;
        return ok({ ok: true, message: `Vixi is making a ${b.kind === "deck" ? "flashcard deck" : "practice quiz"} on ${topics.join(", ")} for ${n} student${n === 1 ? "" : "s"}.` });
      }
      if (is("POST", /^\/v1\/edu\/classes\/[^/]+\/lms\/link$/)) {
        const b = await body();
        if (!["classroom", "canvas"].includes(str(b.provider)) || !str(b.courseId)) throw invalid("provider and courseId are required.");
        c.lms = { provider: b.provider as "classroom" | "canvas", courseId: str(b.courseId), ...(b.provider === "canvas" ? { host: "school.instructure.com" } : {}), linkedAt: nowIso() };
        return ok(classView(c, uid));
      }
      if (is("POST", /^\/v1\/edu\/classes\/[^/]+\/lms\/sync$/)) {
        if (!c.lms) throw new EduError(409, "not_linked", "Link this class to Google Classroom or Canvas first.");
        const b = await body();
        const kinds = Array.isArray(b.kinds) && b.kinds.length ? b.kinds.map(String) : ["roster"];
        const at = nowIso();
        return ok({ runs: kinds.map((kind) => ({ id: randomUUID(), kind, status: "done", error: null, startedAt: at, finishedAt: at, counts: kind === "roster" ? { added: 0, matched: c.members.filter((x) => x.role === "student").length } : { imported: 0 } })) });
      }
      return false;
    }
    if (is("PATCH", /^\/v1\/edu\/materials\/([^/]+)$/)) {
      const mat = need(materials.get(id()), "material");
      teacherClass(mat.classId, uid);
      const b = await body();
      if (typeof b.published === "boolean") mat.published = b.published;
      if (typeof b.title === "string") mat.title = b.title;
      return ok(mat);
    }
    // ---- 2.9 personal grading batches ----
    if (is("POST", /^\/v1\/edu\/assignments$/)) {
      const b = await body();
      if (!str(b.title).trim()) throw invalid("title is required.");
      if (!["quiz", "written", "essay"].includes(str(b.kind, "written"))) throw invalid("kind must be quiz, written or essay.");
      return ok(batchView(createBatch(uid, b as Partial<Assignment>)), 201);
    }
    if (is("GET", /^\/v1\/edu\/assignments$/)) {
      if (url.searchParams.get("personal") !== "1") throw invalid("Pass personal=1 (class assignments are listed per class).");
      return ok([...assignments.values()].filter((a) => !a.classId && batchOwners.get(a.id) === uid).reverse().map(batchView));
    }
    if (p.match(/^\/v1\/edu\/assignments\/[^/]+/)) {
      const a = need(assignments.get(decodeURIComponent(p.split("/")[4]!)), "assignment");
      const c = a.classId ? classOfAssignment(a) : null;
      const role = asgRole(a, uid);
      if (!role || (role === "student" && a.status === "draft")) throw notFound("assignment");
      const teacher = role !== "student";
      if (is("GET", /^\/v1\/edu\/assignments\/[^/]+$/)) return ok(a);
      if (is("GET", /^\/v1\/edu\/assignments\/[^/]+\/template\.pdf$/)) {
        const pdf = samplePdf(`${a.title} - Name: ____________`);
        res.writeHead(200, { "content-type": "application/pdf", "content-disposition": `inline; filename="${a.title.replace(/[^\w .-]/g, "_")}.pdf"` });
        res.end(pdf);
        return true;
      }
      if (is("POST", /^\/v1\/edu\/assignments\/[^/]+\/submissions$/)) {
        if (role !== "student") throw forbidden("Only students submit. Use bulk upload for paper work.");
        if (a.status !== "published") throw new EduError(409, "closed", "This assignment is not open for submissions.");
        const b = await body();
        let pages = Array.isArray(b.pages) ? (b.pages as Array<{ blob: string; questionIds?: string[] }>).map((pg) => {
          const bl = blobs.get(pg.blob);
          if (!bl || bl.ownerId !== uid) throw invalid(`Unknown blob ${pg.blob}.`);
          return { blob: bl.key, w: bl.w ?? 0, h: bl.h ?? 0, questionIds: pg.questionIds ?? [] };
        }) : [];
        if (typeof b.captureSessionId === "string") {
          const cap = captures.get(b.captureSessionId);
          if (!cap || cap.userId !== uid) throw invalid("Unknown capture session.");
          pages = [...pages, ...cap.items.map((i) => ({ blob: i.blob, w: i.w, h: i.h, questionIds: [] as string[] }))];
          cap.items.forEach((i) => cap.consumed.add(i.id));
        }
        if (!pages.length && !str(b.textMd).trim()) throw invalid("Add at least one page or some text.");
        const me = deps.user(uid);
        let s = [...submissions.values()].find((x) => x.assignmentId === a.id && x.studentId === uid);
        if (s && (s.status === "released" || s.status === "returned")) throw new EduError(409, "already_graded", "This work was already graded and returned.");
        if (s) { s.pages = pages; s.textMd = str(b.textMd) || null; s.submittedAt = nowIso(); s.status = "submitted"; s.source = typeof b.captureSessionId === "string" ? "capture" : "tavix"; }
        else s = addSubmission(a, { studentId: uid, studentName: me?.name ?? "Student", pages, source: typeof b.captureSessionId === "string" ? "capture" : "tavix", textMd: str(b.textMd) || null });
        return ok(subView(s, uid), 201);
      }
      if (!teacher && is("GET", /^\/v1\/edu\/assignments\/[^/]+\/rubric$/)) {
        // Students read the rubric once their own work is released (feedback names the items).
        const released = [...submissions.values()].some((x) => x.assignmentId === a.id && x.studentId === uid && (x.status === "released" || x.status === "returned"));
        if (!released) throw forbidden("The rubric is shared with your feedback.");
        return ok(rubrics.get(a.id) ?? []);
      }
      // Students get their own submission (0 or 1 rows, grades only once released), so they can open feedback.
      if (!teacher && is("GET", /^\/v1\/edu\/assignments\/[^/]+\/submissions$/)) {
        return ok([...submissions.values()].filter((s) => s.assignmentId === a.id && s.studentId === uid).map((s) => subView(s, uid)));
      }
      if (!teacher) throw forbidden("Only teachers can do this.");
      if (is("PATCH", /^\/v1\/edu\/assignments\/[^/]+$/)) {
        const b = await body();
        for (const k of ["title", "instructionsMd", "kind", "dueAt", "points", "questions", "quizId", "policy"] as const) if (k in b) (a as unknown as Record<string, unknown>)[k] = b[k];
        if (b.status === "closed" || b.status === "published") a.status = b.status;
        return ok(a);
      }
      if (is("DELETE", /^\/v1\/edu\/assignments\/[^/]+$/)) { assignments.delete(a.id); batchOwners.delete(a.id); json(res, 204); return true; }
      if (is("GET", /^\/v1\/edu\/assignments\/[^/]+\/summary$/)) return ok(batchSummary(a, uid));
      if (is("GET", /^\/v1\/edu\/assignments\/[^/]+\/grades\.csv$/)) {
        res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${a.title.replace(/[^\w .-]/g, "_")} grades.csv"` });
        res.end(gradesCsv(a));
        return true;
      }
      if (is("GET", /^\/v1\/edu\/assignments\/[^/]+\/feedback\.pdf$/)) {
        const subs = [...submissions.values()].filter((s) => s.assignmentId === a.id && s.status !== "missing");
        return sendPdf(res, `${a.title} feedback`, subs.map((s) => feedbackText(a, s)).join("\n\n"));
      }
      if (is("POST", /^\/v1\/edu\/assignments\/[^/]+\/passback$/)) return ok(passback(a, await body()));
      if (is("POST", /^\/v1\/edu\/assignments\/[^/]+\/publish$/)) {
        const b = await body();
        if (!c) return ok(a); // personal batches are always published

        a.status = "published";
        a.publishedAt ??= nowIso();
        if (b.lms === true && c.lms) a.lms = { provider: c.lms.provider, id: `cw_${randomBytes(4).toString("hex")}` };
        for (const mem of c.members) if (mem.role === "student" && mem.status === "active" && deps.user(mem.userId)) event(mem.userId, { type: "assigned", assignmentId: a.id, classId: c.id });
        return ok(a);
      }
      if (is("GET", /^\/v1\/edu\/assignments\/[^/]+\/rubric$/)) return ok(rubrics.get(a.id) ?? []);
      if (is("PUT", /^\/v1\/edu\/assignments\/[^/]+\/rubric$/)) {
        const b = await body();
        const items = Array.isArray(b.items) ? b.items : Array.isArray(b) ? b : null;
        if (!items) throw invalid("items must be an array.");
        for (const it of items as RubricItem[]) if (!a.questions.some((q) => q.id === it.questionId) || typeof it.points !== "number" || !it.label) throw invalid("Each item needs a questionId from this assignment, a label and points.");
        return ok(setRubric(a.id, (items as RubricItem[]).map((it) => ({ ...it, kind: it.kind ?? (it.points < 0 ? "deduction" : "credit") }))));
      }
      if (is("GET", /^\/v1\/edu\/assignments\/[^/]+\/submissions$/)) {
        const subs = [...submissions.values()].filter((s) => s.assignmentId === a.id).map((s) => subView(s, uid));
        // Students with no submission show as "missing" rows in the grid.
        const missing = (c?.members ?? []).filter((mem) => mem.role === "student" && mem.status === "active" && !subs.some((s) => s.studentId === mem.userId)).map((mem) => ({
          id: `missing:${mem.userId}`, assignmentId: a.id, studentId: mem.userId, studentName: mem.name, status: "missing", source: "tavix", submittedAt: null, late: false,
          pages: [], textMd: null, quizAttemptId: null, total: null, releasedAt: null, grades: [],
        }));
        return ok([...subs, ...missing].sort((x, y) => x.studentName.localeCompare(y.studentName)));
      }
      if (is("POST", /^\/v1\/edu\/assignments\/[^/]+\/bulk$/)) {
        if (!teacher) throw forbidden("Only teachers can do this.");
        return ok({ draft: bulkDraft(a, c, uid, await body()) });
      }
      if (is("POST", /^\/v1\/edu\/assignments\/[^/]+\/bulk\/confirm$/)) {
        if (!teacher) throw forbidden("Only teachers can do this.");
        const b = await body();
        return ok(confirmDraft(a, c, b.draft).map((s) => subView(s, uid)), 201);
      }
      if (is("POST", /^\/v1\/edu\/assignments\/[^/]+\/grade$/)) {
        const b = await body();
        const job = startGrading(a, uid, { submissionIds: Array.isArray(b.submissionIds) ? b.submissionIds.map(String) : undefined, questionIds: Array.isArray(b.questionIds) ? b.questionIds.map(String) : undefined });
        return ok(jobView(job), 202);
      }
      if (is("POST", /^\/v1\/edu\/assignments\/[^/]+\/release$/)) {
        if (!c) throw new EduError(409, "conflict", "No student accounts in a personal batch: export or pass back instead.");
        const b = await body();
        const ids = Array.isArray(b.submissionIds) ? b.submissionIds.map(String) : null;
        const ready = [...submissions.values()].filter((s) => s.assignmentId === a.id && (ids ? ids.includes(s.id) : true) && (s.status === "reviewed" || (ids !== null && s.status === "graded")));
        for (const s of ready) {
          s.status = "released";
          s.releasedAt = nowIso();
          if (s.studentId && deps.user(s.studentId)) event(s.studentId, { type: "released", assignmentId: a.id, submissionId: s.id });
        }
        if (ready.length) classAudit(c!, uid, "edu.release", `Released grades for ${ready.length} student${ready.length === 1 ? "" : "s"} on ${a.title}`, { assignmentId: a.id, submissions: ready.length });
        const lmsStatus = b.lms === true ? (c.lms ? (a.lms ? "posted" : "not_in_lms") : "not_linked") : null;
        return ok({ released: ready.map((s) => s.id), skipped: [], lmsStatus });
      }
      return false;
    }
    if (is("PATCH", /^\/v1\/edu\/rubric-items\/([^/]+)$/)) {
      const itemId = id();
      const a = [...assignments.values()].find((x) => (rubrics.get(x.id) ?? []).some((i) => i.id === itemId));
      if (!a) throw notFound("rubric item");
      teacherOfAssignment(a, uid);
      const b = await body();
      const item = rubrics.get(a.id)!.find((i) => i.id === itemId)!;
      if (typeof b.label === "string") item.label = b.label;
      if (typeof b.points === "number") item.points = b.points;
      if (typeof b.description === "string") item.description = b.description;
      if (b.kind === "deduction" || b.kind === "credit") item.kind = b.kind;
      let affected = 0;
      for (const s of submissions.values()) if (s.assignmentId === a.id) {
        if (s.grades.some((g) => g.appliedItems.includes(itemId))) affected++;
        rescore(s);
      }
      return ok({ affected, item });
    }
    if (p.match(/^\/v1\/edu\/question-grades\/[^/]+/)) {
      const gid = decodeURIComponent(p.split("/")[4]!);
      const s = [...submissions.values()].find((x) => x.grades.some((g) => g.id === gid));
      if (!s) throw notFound("grade");
      const a = assignments.get(s.assignmentId)!;
      teacherOfAssignment(a, uid);
      const g = s.grades.find((x) => x.id === gid)!;
      if (is("PATCH", /^\/v1\/edu\/question-grades\/[^/]+$/)) return ok(patchGradeMock(s, a, g, await body()));
      if (is("POST", /^\/v1\/edu\/question-grades\/[^/]+\/regrade$/)) {
        gradeGate(uid);
        g.status = "pending";
        aiGrade(s, g);
        refreshStatus(s);
        return ok(g);
      }
      return false;
    }
    if (is("GET", /^\/v1\/edu\/grading-jobs\/([^/]+)$/)) {
      const job = jobs.get(id());
      if (!job || job.requestedBy !== uid) throw notFound("grading job");
      return ok(jobView(job));
    }
    if (p.match(/^\/v1\/edu\/submissions\/[^/]+/)) {
      const s = submissions.get(decodeURIComponent(p.split("/")[4]!));
      const a = s ? assignments.get(s.assignmentId) : undefined;
      if (!s || !a || (s.studentId !== uid && !asgTeacher(a, uid))) throw notFound("submission");
      if (is("GET", /^\/v1\/edu\/submissions\/[^/]+$/)) return ok(subView(s, uid));
      if (is("PUT", /^\/v1\/edu\/submissions\/[^/]+\/question-grades\/[^/]+$/)) {
        teacherOfAssignment(a, uid);
        const qid = decodeURIComponent(p.split("/")[6]!);
        const q = a.questions.find((x) => x.id === qid);
        if (!q || s.status === "missing") throw notFound("question");
        let g = s.grades.find((x) => x.questionId === qid);
        if (!g) { g = { id: randomUUID(), submissionId: s.id, questionId: qid, score: null, max: q.points, status: "pending", appliedItems: [], adjustments: [], feedbackMd: "", aiConfidence: null, anchors: [] }; s.grades.push(g); }
        return ok(patchGradeMock(s, a, g, await body()));
      }
      if (is("GET", /^\/v1\/edu\/submissions\/[^/]+\/feedback\.pdf$/)) {
        if (!asgTeacher(a, uid) && s.status !== "released" && s.status !== "returned") throw forbidden("Grades are not released yet.");
        return sendPdf(res, `${a.title}: ${s.studentName}`, feedbackText(a, s));
      }
      if (is("POST", /^\/v1\/edu\/submissions\/[^/]+\/regrade-requests$/)) {
        if (s.studentId !== uid) throw forbidden("Only the student can ask for a regrade.");
        if (s.status !== "released") throw new EduError(409, "not_released", "You can ask for a regrade after grades are released.");
        const b = await body();
        if (!s.grades.some((g) => g.questionId === b.questionId) || !str(b.message).trim()) throw invalid("questionId and message are required.");
        const r: RegradeRequest = { id: randomUUID(), submissionId: s.id, assignmentId: a.id, questionId: str(b.questionId), studentId: uid, studentName: s.studentName, message: str(b.message), status: "open", responseMd: null, createdAt: nowIso() };
        regrades.set(r.id, r);
        const owner = a.classId ? classes.get(a.classId)?.ownerId : batchOwners.get(a.id);
        if (owner) event(owner, { type: "regrade", requestId: r.id, assignmentId: a.id });
        return ok(r, 201);
      }
      return false;
    }
    if (is("PATCH", /^\/v1\/edu\/regrade-requests\/([^/]+)$/)) {
      const r = need(regrades.get(id()), "regrade request");
      teacherOfAssignment(need(assignments.get(r.assignmentId), "regrade request"), uid);
      const b = await body();
      if (b.status !== "resolved" && b.status !== "rejected") throw invalid("status must be resolved or rejected.");
      r.status = b.status;
      r.responseMd = str(b.responseMd) || null;
      if (deps.user(r.studentId)) event(r.studentId, { type: "regrade", requestId: r.id, assignmentId: r.assignmentId });
      return ok(r);
    }

    // ---- 2.5 LMS (mock providers) ----
    if (is("GET", /^\/v1\/edu\/lms\/status$/)) {
      const set = lms.get(uid) ?? { classroom: false, canvas: null };
      const l = { classroom: set.classroom || !!deps.connected?.(uid, "google_classroom"), canvas: set.canvas ?? (deps.connected?.(uid, "canvas") ? "school.instructure.com" : null) };
      return ok({ classroom: { connected: l.classroom, missingScopes: l.classroom ? [] : [...CLASSROOM_SCOPES] }, canvas: { connected: !!l.canvas, host: l.canvas } });
    }
    if (is("GET", /^\/v1\/edu\/lms\/(classroom|canvas)\/courses$/)) {
      const provider = id() as "classroom" | "canvas";
      const fromFake = deps.lmsCourses?.(provider);
      if (fromFake) return ok(fromFake);
      return ok(provider === "classroom"
        ? [{ id: "gc_101", name: "Algebra 1 · Period 3", section: "P3", students: 6 }, { id: "gc_102", name: "Algebra 1 · Period 5", section: "P5", students: 28 }]
        : [{ id: "cv_2001", name: "MATH 101: Algebra", students: 31 }]);
    }
    if (is("GET", /^\/v1\/edu\/lms\/(classroom|canvas)\/courses\/([^/]+)\/work$/)) {
      const provider = id(1) as "classroom" | "canvas";
      return ok(lmsWorkOf(provider, id(2)).map(({ subs, description: _d, ...w }) => ({ ...w, submissionCount: subs.length }) satisfies LmsWork));
    }
    if (is("POST", /^\/v1\/edu\/lms\/(classroom|canvas)\/import$/)) {
      const provider = id(1) as "classroom" | "canvas";
      const b = await body();
      if (!str(b.courseId) || !str(b.workId)) throw invalid("courseId and workId are required.");
      const r = importLmsWork(uid, provider, str(b.courseId), str(b.workId));
      return ok(batchView(r), 201);
    }

    // ---- 2.8 learner profile (own) ----
    if (is("GET", /^\/v1\/edu\/profile$/)) {
      return ok(profiles.get(uid) ?? { role: null, level: null, subjects: [], under13: false, onboardedAt: null, updatedAt: null });
    }
    if (is("PATCH", /^\/v1\/edu\/profile$/)) {
      const r = EduProfilePatch.safeParse(await body());
      if (!r.success) throw invalid(r.error.issues[0]?.message ?? "Invalid profile");
      const b = r.data;
      const cur: EduProfile = profiles.get(uid) ?? { role: null, level: null, subjects: [], under13: false, onboardedAt: null, updatedAt: null };
      const at = nowIso();
      const next: EduProfile = {
        role: b.role !== undefined ? b.role : cur.role, level: b.level !== undefined ? b.level : cur.level,
        subjects: b.subjects ? [...new Set(b.subjects)] : cur.subjects, under13: b.under13 ?? cur.under13,
        onboardedAt: b.onboarded === undefined ? cur.onboardedAt : b.onboarded ? at : null, updatedAt: at,
      };
      profiles.set(uid, next);
      return ok(next);
    }

    // ---- 2.6 school (org kind 'school'; admin routes need edu.school.admin) ----
    if (is("POST", /^\/v1\/edu\/guardians\/verify$/)) {
      const b = await body();
      const link = [...guardianLinks.values()].find((g) => g.token === str(b.token));
      if (!link) throw new EduError(404, "not_found", "This guardian link is not valid. Ask the school to send a new one.");
      if (link.status === "verified" && link.guardianUserId && link.guardianUserId !== uid) throw new EduError(409, "conflict", "This link was already used by another account.");
      link.status = "verified"; link.guardianUserId = uid; link.verifiedAt ??= nowIso();
      return ok(guardianView(link));
    }
    if (is("GET", /^\/v1\/edu\/guardian\/summary$/)) {
      return ok([...guardianLinks.values()].filter((g) => g.status === "verified" && g.guardianUserId === uid).map((g) => guardianDigest(g)));
    }
    if (p === "/v1/edu/school" || p.startsWith("/v1/edu/school/")) {
      const adm = schoolAdmin(uid);
      const orgId = adm.org.id;
      const policy = () => schoolPolicyOf(orgId)!;
      if (is("GET", /^\/v1\/edu\/school$/)) return ok(schoolOverview(orgId, adm.role));
      if (is("PATCH", /^\/v1\/edu\/school\/policy$/)) {
        const parsed = SchoolPolicyPatch.safeParse(await body());
        if (!parsed.success) throw invalid(parsed.error.issues[0]?.message ?? "Invalid policy.");
        const before = policy();
        const next = mergeSchoolPolicy(before, parsed.data);
        deps.org!.setSettings(orgId, { edu: next });
        const changed = changedPaths(before, next);
        if (changed.length) deps.org!.audit(orgId, uid, "edu.school.policy", `Changed school policy: ${changed.join(", ")}`, { meta: { changed } });
        return ok({ policy: next });
      }
      if (is("GET", /^\/v1\/edu\/school\/classes$/)) return ok(schoolClasses(orgId));
      if (is("GET", /^\/v1\/edu\/school\/(teachers|students)$/)) {
        const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
        return ok(schoolPeople(orgId, id() as "teachers" | "students").filter((x) => !q || x.name.toLowerCase().includes(q) || x.email.toLowerCase().includes(q)));
      }
      if (is("PATCH", /^\/v1\/edu\/school\/students\/([^/]+)$/)) {
        const sid = id();
        if (!schoolPeople(orgId, "students").some((x) => x.userId === sid)) throw notFound("student");
        const b = await body();
        if (typeof b.under13 !== "boolean") throw invalid("under13 must be true or false.");
        under13.set(sid, b.under13);
        const person = schoolPeople(orgId, "students").find((x) => x.userId === sid)!;
        deps.org!.audit(orgId, uid, "edu.school.student.under13", `${b.under13 ? "Marked" : "Unmarked"} ${person.name} as under 13`, { target: sid, targetLabel: person.name, meta: { under13: b.under13 } });
        return ok(person);
      }
      if (is("GET", /^\/v1\/edu\/school\/audit$/)) {
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 50) || 50));
        return ok(schoolAuditOf(orgId).slice(0, limit));
      }
      if (is("GET", /^\/v1\/edu\/school\/export$/)) {
        const o = deps.org!.org(orgId)!;
        return ok({
          exportedAt: nowIso(), org: { id: o.id, name: o.name, slug: o.slug, kind: o.kind }, policy: policy(), classes: schoolClasses(orgId),
          people: [...schoolPeople(orgId, "teachers"), ...schoolPeople(orgId, "students")],
          guardians: [...guardianLinks.values()].filter((g) => g.orgId === orgId).map(guardianView),
        });
      }
      if (is("GET", /^\/v1\/edu\/school\/guardians$/)) {
        return ok([...guardianLinks.values()].filter((g) => g.orgId === orgId).sort((x, y) => y.createdAt.localeCompare(x.createdAt)).map(guardianView));
      }
      if (is("POST", /^\/v1\/edu\/school\/guardians$/)) {
        if (!policy().guardiansEnabled) throw new EduError(409, "conflict", "Turn on guardian summaries first.");
        const b = await body();
        const email = str(b.email).trim().toLowerCase();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw invalid("Enter the guardian's email address.");
        const student = schoolPeople(orgId, "students").find((x) => x.userId === str(b.studentId));
        if (!student) throw notFound("student");
        if ([...guardianLinks.values()].some((g) => g.orgId === orgId && g.studentId === student.userId && g.guardianEmail === email)) throw new EduError(409, "conflict", `${email} is already linked to ${student.name}.`);
        const link = addGuardian(orgId, student.userId, student.name, email);
        deps.org!.audit(orgId, uid, "edu.school.guardian.invite", `Invited ${email} as a guardian of ${student.name}`, { target: student.userId, targetLabel: student.name, meta: { email } });
        return ok(guardianView(link), 201);
      }
      if (p.match(/^\/v1\/edu\/school\/guardians\/[^/]+/)) {
        const g = guardianLinks.get(decodeURIComponent(p.split("/")[5]!));
        if (!g || g.orgId !== orgId) throw notFound("guardian link");
        if (is("POST", /^\/v1\/edu\/school\/guardians\/[^/]+\/resend$/)) {
          if (g.status === "verified") throw new EduError(409, "conflict", "This guardian already accepted.");
          g.token = randomBytes(24).toString("base64url");
          g.createdAt = nowIso();
          deps.org!.audit(orgId, uid, "edu.school.guardian.resend", `Resent the guardian invite to ${g.guardianEmail}`, { target: g.studentId, targetLabel: g.studentName, meta: { email: g.guardianEmail } });
          return ok(guardianView(g));
        }
        if (is("DELETE", /^\/v1\/edu\/school\/guardians\/[^/]+$/)) {
          guardianLinks.delete(g.id);
          deps.org!.audit(orgId, uid, "edu.school.guardian.remove", `Removed ${g.guardianEmail} as a guardian of ${g.studentName}`, { target: g.studentId, targetLabel: g.studentName, meta: { email: g.guardianEmail } });
          json(res, 204);
          return true;
        }
        if (is("GET", /^\/v1\/edu\/school\/guardians\/[^/]+\/digest$/)) return ok(guardianDigest(g));
      }
      return false;
    }
    return false;
  }

  // ── schools: views ──
  function schoolAdmin(uid: string) {
    const m = deps.org?.of(uid);
    if (!m) throw new EduError(403, "forbidden", "You're not in a school on Vixi AI.");
    if (m.org.kind !== "school") throw new EduError(403, "forbidden", "School tools need a school organization.");
    if (!m.permissions.includes("edu.school.admin")) throw new EduError(403, "forbidden", "Only school admins can open the school console.");
    return m;
  }
  function changedPaths(a: SchoolPolicy, b: SchoolPolicy): string[] {
    const out: string[] = [];
    const walk = (x: Record<string, unknown>, y: Record<string, unknown>, pre: string) => {
      for (const k of Object.keys(y)) {
        const xv = x[k], yv = y[k];
        if (yv && typeof yv === "object" && !Array.isArray(yv)) walk((xv ?? {}) as Record<string, unknown>, yv as Record<string, unknown>, `${pre}${k}.`);
        else if (xv !== yv) out.push(`${pre}${k}`);
      }
    };
    walk(a as unknown as Record<string, unknown>, b as unknown as Record<string, unknown>, "");
    return out;
  }
  const orgClasses = (orgId: string) => [...classes.values()].filter((c) => c.orgId === orgId && !c.archivedAt);
  const lastActive = (userId: string) => { let t = 0; for (const a of activity) if (a.userId === userId && a.at > t) t = a.at; return t ? new Date(t).toISOString() : null; };
  function schoolPeople(orgId: string, what: "teachers" | "students"): SchoolPerson[] {
    const cs = orgClasses(orgId);
    const out = new Map<string, SchoolPerson>();
    const want = what === "teachers" ? ["teacher"] : ["student"];
    for (const m of deps.org?.members(orgId) ?? []) {
      if (!want.includes(m.role)) continue;
      out.set(m.id, { userId: m.id, name: m.name, email: m.email, role: m.role, status: m.status, classes: 0, lastActiveAt: lastActive(m.id) });
    }
    for (const c of cs) {
      if (what === "teachers" && !out.has(c.ownerId)) {
        const u = deps.user(c.ownerId);
        const om = deps.org?.members(orgId).find((m) => m.id === c.ownerId);
        // Admins who also teach keep their admin role and are listed with the teachers.
        if (u) out.set(u.id, { userId: u.id, name: u.name, email: u.email, role: om?.role ?? "teacher", status: "active", classes: 0, lastActiveAt: lastActive(u.id) });
      }
      for (const m of c.members) {
        if (m.status === "removed") continue;
        const isTeacher = m.role === "teacher" || m.role === "ta";
        if ((what === "teachers") !== isTeacher) continue;
        if (!out.has(m.userId)) out.set(m.userId, { userId: m.userId, name: m.name, email: m.email, role: what === "teachers" ? "teacher" : "student", status: m.status, classes: 0, lastActiveAt: lastActive(m.userId) });
      }
    }
    for (const x of out.values()) {
      x.classes = cs.filter((c) => c.ownerId === x.userId || c.members.some((m) => m.userId === x.userId && m.status !== "removed")).length;
      if (what === "students") {
        x.under13 = under13.get(x.userId) ?? false;
        x.guardians = [...guardianLinks.values()].filter((g) => g.orgId === orgId && g.studentId === x.userId).length;
      }
    }
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  function schoolClasses(orgId: string): SchoolClassRow[] {
    const school = schoolPolicyOf(orgId);
    return orgClasses(orgId).map((c) => {
      const u = deps.user(c.ownerId);
      const eff = effectiveClassPolicy(school, c.policy);
      return {
        id: c.id, name: c.name, subject: c.subject, gradeLevel: c.gradeLevel, section: c.section, color: c.color,
        teacher: u ? { id: u.id, name: u.name, email: u.email } : null,
        students: c.members.filter((m) => m.role === "student" && m.status === "active").length,
        assignments: [...assignments.values()].filter((a) => a.classId === c.id).length,
        spaceId: null, policy: eff.policy, locks: eff.locks, lms: c.lms?.provider ?? null, archived: !!c.archivedAt, createdAt: c.createdAt,
      };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }
  function schoolOverview(orgId: string, role: string): SchoolOverview {
    const o = deps.org!.org(orgId)!;
    const policy = schoolPolicyOf(orgId)!;
    const teachers = schoolPeople(orgId, "teachers"), students = schoolPeople(orgId, "students");
    const cs = orgClasses(orgId);
    const people = new Set([...teachers, ...students].map((x) => x.userId));
    const now = Date.now();
    const week = activity.filter((a) => people.has(a.userId) && a.at > now - 7 * DAY);
    const byTool = new Map<string, number>();
    for (const a of week) byTool.set(a.kind, (byTool.get(a.kind) ?? 0) + 1);
    const classIds = new Set(cs.map((c) => c.id));
    const subs = [...submissions.values()].filter((s) => classIds.has(assignments.get(s.assignmentId)?.classId ?? ""));
    const turn = subs.filter((s) => s.releasedAt && Date.parse(s.releasedAt) > now - 30 * DAY).map((s) => (Date.parse(s.releasedAt!) - Date.parse(s.submittedAt ?? s.releasedAt!)) / 3_600_000).sort((a, b) => a - b);
    const median = turn.length ? (turn.length % 2 ? turn[(turn.length - 1) / 2]! : (turn[turn.length / 2 - 1]! + turn[turn.length / 2]!) / 2) : null;
    const startOfDay = (t: number) => { const d = new Date(t); d.setUTCHours(0, 0, 0, 0); return d.getTime(); };
    const daily = Array.from({ length: 7 }, (_, i) => {
      const from = startOfDay(now) - (6 - i) * DAY;
      return { day: new Date(from).toISOString().slice(0, 10), active: new Set(week.filter((a) => a.at >= from && a.at < from + DAY).map((a) => a.userId)).size };
    });
    const members = deps.org!.members(orgId);
    return {
      org: { id: o.id, name: o.name, slug: o.slug, kind: o.kind }, role,
      counts: {
        classes: cs.length, teachers: teachers.length, students: students.length,
        guardians: [...guardianLinks.values()].filter((g) => g.orgId === orgId).length,
        admins: members.filter((m) => ADMIN_ROLES.includes(m.role) && m.status === "active").length,
        under13: students.filter((x) => x.under13).length,
      },
      usage: {
        weeklyActive: new Set(week.map((a) => a.userId)).size,
        studyMinutes: Math.round(week.reduce((t, a) => t + a.minutes, 0)),
        gradingTurnaroundHours: median === null ? null : Math.round(median * 10) / 10,
        submissions7d: subs.filter((s) => !!s.submittedAt && Date.parse(s.submittedAt) > now - 7 * DAY).length,
        byTool: [...byTool.entries()].map(([tool, count]) => ({ tool, count })).sort((a, b) => b.count - a.count),
        daily,
      },
      policy,
      lms: {
        classroom: { domain: policy.lms.classroomDomain, linkedClasses: cs.filter((c) => c.lms?.provider === "classroom").length },
        canvas: { host: policy.lms.canvasHost, keyConfigured: !!policy.lms.canvasClientId, linkedClasses: cs.filter((c) => c.lms?.provider === "canvas").length },
      },
    };
  }
  function schoolAuditOf(orgId: string): SchoolAuditEntry[] {
    return (deps.org?.auditOf(orgId) ?? []).filter((e) => e.action.startsWith("edu.") || e.action.startsWith("member.") || e.action === "org.create")
      .map((e) => ({ id: e.id, action: e.action, actor: e.actor.id, actorName: e.actor.name ?? null, target: e.target, meta: { ...e.meta, summary: e.summary }, at: e.at })).sort((a, b) => b.at.localeCompare(a.at));
  }
  const guardianView = ({ orgId: _o, token: _t, ...g }: GuardianRec): GuardianLink => ({ ...g });
  function addGuardian(orgId: string, studentId: string, studentName: string, email: string, at = nowIso()): GuardianRec {
    const g: GuardianRec = { id: randomUUID(), orgId, token: randomBytes(24).toString("base64url"), studentId, studentName, guardianEmail: email, guardianUserId: null, status: "invited", verifiedAt: null, lastDigestAt: null, createdAt: at };
    guardianLinks.set(g.id, g);
    return g;
  }
  function guardianDigest(g: GuardianRec): GuardianDigest {
    const now = Date.now();
    const monday = new Date(now); monday.setUTCHours(0, 0, 0, 0); monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    const mine = [...classes.values()].filter((c) => !c.archivedAt && c.members.some((m) => m.userId === g.studentId && m.role === "student" && m.status !== "removed"));
    const due: GuardianDigest["due"] = [], released: GuardianDigest["released"] = [];
    for (const c of mine) for (const a of assignments.values()) {
      if (a.classId !== c.id || a.status !== "published") continue;
      const s = [...submissions.values()].find((x) => x.assignmentId === a.id && x.studentId === g.studentId);
      if (s && (s.status === "released" || s.status === "returned") && s.releasedAt) released.push({ assignmentId: a.id, title: a.title, className: c.name, total: s.total, points: a.points, releasedAt: s.releasedAt });
      else if (!s || s.status === "missing") due.push({ assignmentId: a.id, title: a.title, className: c.name, dueAt: a.dueAt, status: a.dueAt && Date.parse(a.dueAt) < now ? "missing" : "to_do" });
      else due.push({ assignmentId: a.id, title: a.title, className: c.name, dueAt: a.dueAt, status: "submitted" });
    }
    const st = streaks.get(g.studentId);
    const minutes = activity.filter((a) => a.userId === g.studentId && a.at > now - 7 * DAY).reduce((t, a) => t + a.minutes, 0);
    return {
      studentId: g.studentId, studentName: g.studentName, schoolName: deps.org?.org(g.orgId)?.name ?? "School", weekOf: monday.toISOString().slice(0, 10),
      due, released: released.sort((x, y) => y.releasedAt.localeCompare(x.releasedAt)), streak: { current: st?.current ?? 0, best: st?.best ?? 0 }, studyMinutes: Math.round(minutes),
    };
  }

  function targetLabel(t: CaptureTarget): string {
    if (t.kind === "chat") return "Your chat";
    if (t.kind === "study_set") return `Study set: ${sets.get(t.id)?.title ?? "study set"}`;
    if (t.kind === "submission") return `Assignment: ${assignments.get(t.id)?.title ?? "assignment"}`;
    return `Bulk upload: ${assignments.get(t.id)?.title ?? "assignment"}`;
  }

  /** Handles an edu route; false when the path is not one. `uid` is null for unauthenticated requests. */
  async function handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, uid: string | null): Promise<boolean> {
    try {
      if (url.pathname.startsWith("/internal/edu/")) return uid ? await internalRoute(req, res, url, uid) : false;
      return await route(req, res, url, uid);
    } catch (e) {
      if (e instanceof EduError) { err(res, e.status, e.code, e.message, e.details); return true; }
      throw e;
    }
  }

  // ── seed ──
  /** Biology set + deck + quiz + plan for a student; Period 3 Algebra (6 students, graded worksheet) for a teacher. */
  function seed(ids: { studentId?: string; teacherId?: string }) {
    const { studentId, teacherId } = ids;
    if (studentId) seedStudent(studentId);
    if (teacherId) seedTeacher(teacherId, studentId);
  }
  function seedStudent(uid: string) {
    const set = createSet(uid, { title: "Biology: Photosynthesis", subject: "Biology", level: "high", description: "Unit 4: how plants make food from light.", color: "#16a34a", emoji: "🌿" });
    set.sources.push(
      { id: randomUUID(), kind: "file", title: "Photosynthesis chapter.pdf", ref: "f_seedphotosynthesispdf", pages: 12, status: "ready", error: null },
      { id: randomUUID(), kind: "url", title: "Khan Academy: Photosynthesis", ref: "https://www.khanacademy.org/science/biology/photosynthesis-in-plants", pages: null, status: "ready", error: null },
    );
    const n: NotesRec = { id: randomUUID(), setId: set.id, ownerId: uid, title: "Photosynthesis notes", depth: "standard", level: "high", bodyMd: NOTES_MD, citations: [{ sourceId: set.sources[0]!.id, page: 3 }, { sourceId: set.sources[0]!.id, page: 7, quote: "RuBisCO catalyses the first step of carbon fixation." }], updatedAt: nowIso() };
    notes.set(n.id, n);
    const deck = createDeck(uid, "Photosynthesis", PHOTO_CARDS, { setId: set.id, description: "Key terms from the chapter." });
    // A few cards already studied: some due now, some later.
    const now = Date.now();
    deck.cards.slice(0, 6).forEach((c, i) => {
      let st = newCardState(new Date(now - 6 * DAY));
      st = fsrsNext(st, 3, new Date(now - 6 * DAY), { seed: c.id }).state;
      st = fsrsNext(st, i % 3 === 0 ? 2 : 3, new Date(now - 5 * DAY), { seed: c.id }).state;
      cardStates.set(`${c.id}:${uid}`, { ...st, due: new Date(i < 4 ? now - 3_600_000 : now + 2 * DAY).toISOString() });
    });
    createQuiz(uid, { title: "Photosynthesis check-in", setId: set.id, questions: PHOTO_QUIZ });
    const plan: PlanRec = {
      id: randomUUID(), ownerId: uid, setId: set.id, title: "Photosynthesis test prep", examAt: new Date(now + 7 * DAY).toISOString(),
      items: [
        { id: "p1", title: "Read the notes", topicKeys: ["overview"], at: new Date(now - DAY).toISOString(), minutes: 20, activity: "notes", done: true, ref: eduLink("notes", n.id) },
        { id: "p2", title: "Flashcards: light reactions", topicKeys: ["light-reactions"], at: new Date(now + DAY).toISOString(), minutes: 15, activity: "cards", ref: eduLink("deck", deck.id) },
        { id: "p3", title: "Practice quiz", topicKeys: ["calvin-cycle"], at: new Date(now + 3 * DAY).toISOString(), minutes: 20, activity: "quiz" },
        { id: "p4", title: "Ask Vixi about limiting factors", topicKeys: ["limiting-factors"], at: new Date(now + 5 * DAY).toISOString(), minutes: 15, activity: "tutor" },
      ],
    };
    plans.set(plan.id, plan);
    streaks.set(uid, { current: 3, best: 5, lastDay: new Date(now - DAY).toISOString().slice(0, 10) });
    addMastery(uid, "light-reactions", 0.8, { setId: set.id });
    addMastery(uid, "calvin-cycle", 0.45, { setId: set.id });
    addMastery(uid, "Rates", 0.5, { setId: set.id });
    return set;
  }
  function seedTeacher(uid: string, realStudentId?: string) {
    const c = createClass(uid, { name: "Period 3 Algebra", subject: "Math", gradeLevel: "9", section: "P3", color: "#2563eb" });
    if (![...classes.values()].some((x) => x.joinCode === "ALG3P7KX")) c.joinCode = "ALG3P7KX";
    const real = realStudentId ? deps.user(realStudentId) : null;
    // Six students: the real student account (when there is one) plus roster-only students.
    const names = real ? ROSTER : [...ROSTER, "Mia Lopez"];
    c.members.push(
      ...(real ? [{ userId: real.id, name: real.name, email: real.email, role: "student" as const, status: "active" as const, joinedAt: nowIso() }] : []),
      ...names.map((name, i) => ({ userId: `stu_${i + 1}_${randomBytes(3).toString("hex")}`, name, email: `${name.split(" ")[0]!.toLowerCase()}@students.test`, role: "student" as const, status: "active" as const, joinedAt: nowIso() })),
    );
    const matId = randomUUID();
    materials.set(matId, { id: matId, classId: c.id, title: "Unit 2 notes: linear equations", kind: "url", ref: "https://example.test/unit2", published: true, createdAt: nowIso() });
    const a = createAssignment(c, {
      title: "Linear Equations Worksheet", kind: "written", instructionsMd: "Show all your work. Box your final answers.",
      dueAt: new Date(Date.now() - 2 * DAY).toISOString(), questions: WORKSHEET_QS,
    });
    a.status = "published";
    a.publishedAt = new Date(Date.now() - 9 * DAY).toISOString();
    setRubric(a.id, WORKSHEET_RUBRIC);
    // 6 submissions: 2 graded by AI, 1 reviewed, 1 released (the real student's), 2 waiting for grading.
    const plan = ["released", "graded", "graded", "reviewed", "submitted", "submitted"] as const;
    c.members.filter((mem) => mem.role === "student").forEach((mem, i) => {
      const blob = putBlob(uid, worksheetPng(i + 1), "image/png", `${mem.name.replace(/\s+/g, "_")}_worksheet.png`);
      const s = addSubmission(a, { studentId: mem.userId, studentName: mem.name, pages: [{ blob: blob.key, w: blob.w!, h: blob.h!, questionIds: a.questions.map((q) => q.id) }], source: "upload" });
      s.submittedAt = new Date(Date.now() - (3 + i) * DAY).toISOString();
      s.late = false;
      const target = plan[i]!;
      if (target !== "submitted") {
        for (const g of s.grades) aiGrade(s, g);
        if (target === "reviewed" || target === "released") for (const g of s.grades) g.status = "approved";
        refreshStatus(s);
        if (target === "released") { s.status = "released"; s.releasedAt = new Date(Date.now() - DAY).toISOString(); }
      }
    });
    return { classId: c.id, assignmentId: a.id };
  }

  /**
   * Lakeview High (org kind 'school'): `adminId` is its school_admin; two teachers with three classes, a roster of
   * students (roster-only plus `studentIds`), graded and released work (grading turnaround), a week of learning activity
   * and one guardian link. Needs `deps.org`.
   */
  function seedSchool(ids: { adminId: string; teacherIds: string[]; studentIds?: string[] }) {
    if (!deps.org) return null;
    const person = (id: string, role: OrgRole) => { const u = deps.user(id)!; return { id, email: u.email, name: u.name, role }; };
    const policy: Partial<SchoolPolicy> = { guardiansEnabled: true, lms: { provider: "classroom", classroomDomain: "lakeview.edu", canvasHost: null, canvasClientId: null, passback: true } };
    const orgId = deps.org.create("Lakeview High", person(ids.adminId, "school_admin"),
      [...ids.teacherIds.map((t) => person(t, "teacher")), ...(ids.studentIds ?? []).map((t) => person(t, "student"))],
      { edu: schoolPolicyFrom({ edu: policy }) }, "lakeview.edu");
    const now = Date.now();
    const realStudents = (ids.studentIds ?? []).map((id) => deps.user(id)!).map((u) => ({ userId: u.id, name: u.name, email: u.email }));
    const roster = SCHOOL_ROSTER.map((name, i) => ({ userId: `stu_lv${i + 1}_${randomBytes(3).toString("hex")}`, name, email: `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@students.lakeview.edu` }));
    const everyone = [...realStudents, ...roster];
    const [t1, t2 = t1!] = ids.teacherIds;
    const defs = [
      { owner: t1!, name: "Biology 10", subject: "Science", gradeLevel: "10", section: "P2", color: "#16a34a", students: everyone.slice(0, 9), title: "Cell structure lab", released: 5 },
      { owner: t1!, name: "Chemistry", subject: "Science", gradeLevel: "11", section: "P5", color: "#0891b2", students: everyone.slice(4, 10), title: "Moles worksheet", released: 2 },
      { owner: t2, name: "World History", subject: "History", gradeLevel: "10", section: "P4", color: "#d97706", students: [...everyone.slice(0, 2), ...everyone.slice(6, 12)], title: "Primary sources DBQ", released: 4 },
    ];
    const made = defs.map((d, k) => {
      const c = createClass(d.owner, { name: d.name, subject: d.subject, gradeLevel: d.gradeLevel, section: d.section, color: d.color, orgId });
      c.createdAt = new Date(now - (60 - k * 5) * DAY).toISOString();
      c.members.push(...d.students.map((st) => ({ ...st, role: "student" as const, status: "active" as const, joinedAt: new Date(now - 50 * DAY).toISOString() })));
      if (k === 1) c.lms = { provider: "classroom", courseId: "gc_lv_chem", linkedAt: new Date(now - 30 * DAY).toISOString() };
      const a = createAssignment(c, { title: d.title, kind: "written", dueAt: new Date(now - (4 - k) * DAY).toISOString(), questions: [{ id: "s1", label: "1", points: 10, topic: d.subject, prompt_md: "Answer the question on the sheet." }] });
      a.status = "published";
      a.publishedAt = new Date(now - 12 * DAY).toISOString();
      d.students.forEach((st, i) => {
        if (i >= d.released + 2) return;
        const sub = addSubmission(a, { studentId: st.userId, studentName: st.name, pages: [], source: "tavix", textMd: "My answer." });
        sub.submittedAt = new Date(now - (5 + (i % 3)) * DAY).toISOString();
        if (i < d.released) {
          for (const g of sub.grades) { g.status = "approved"; g.score = 6 + ((hashOf(st.userId + a.id) >>> i) % 5); }
          sub.total = sub.grades.reduce((t, g) => t + (g.score ?? 0), 0);
          sub.status = "released";
          sub.releasedAt = new Date(Date.parse(sub.submittedAt!) + (18 + ((i * 7 + k * 11) % 40)) * 3_600_000).toISOString();
        }
      });
      deps.org!.audit(orgId, d.owner, "edu.release", `Released grades for ${d.released} students on ${a.title}`, { target: c.id, targetLabel: c.name, meta: { classId: c.id, assignmentId: a.id, submissions: d.released }, at: new Date(now - (3 - k) * DAY).toISOString() });
      return c;
    });
    // A week of learning activity (deterministic): most students most days, a few tools each.
    const kinds = ["cards", "tutor", "quiz", "notes", "plan", "test"];
    everyone.forEach((st, i) => {
      for (let day = 0; day < 7; day++) {
        const h = hashOf(`${st.name}:${day}`);
        if (h % 10 >= (i % 4 === 3 ? 3 : 7)) continue;
        const n = 1 + (h >>> 4) % 3;
        for (let j = 0; j < n; j++) {
          const kind = kinds[((h >>> (j * 3)) % 9) % kinds.length]!;
          logActivity(st.userId, kind, kind === "tutor" ? 6 : kind === "cards" ? 8 : kind === "test" ? 20 : 12, now - day * DAY - ((h >>> 8) % 10) * 3_600_000 - j * 600_000);
        }
      }
      if (i < 3) streaks.set(st.userId, { current: 3 + i, best: 6 + i, lastDay: new Date(now - DAY).toISOString().slice(0, 10) });
    });
    for (const t of ids.teacherIds) logActivity(t, "grade", 15, now - DAY);
    under13.set(roster[roster.length - 1]!.userId, true);
    const gStudent = made[0]!.members.find((m) => m.role === "student")!;
    addGuardian(orgId, gStudent.userId, gStudent.name, "parent.of." + gStudent.name.split(" ")[0]!.toLowerCase() + "@family.test", new Date(now - 3 * DAY).toISOString());
    deps.org.audit(orgId, ids.adminId, "edu.school.guardian.invite", `Invited a guardian of ${gStudent.name}`, { target: gStudent.userId, targetLabel: gStudent.name, meta: {}, at: new Date(now - 3 * DAY).toISOString() });
    return { orgId, classIds: made.map((c) => c.id) };
  }

  // ── chat scenarios (mock agent) ──
  /** `files`: names of the files attached to the message (a "grade these" message grades one submission per file). */
  function chatReply(uid: string, message: string, files?: string[]): EduChatReply | null {
    const m = message.toLowerCase();
    logActivity(uid, "tutor", 2);
    if (/flash ?cards?/.test(m) && /photosynth/.test(m)) {
      const set = [...sets.values()].find((s) => s.ownerId === uid && /photosynth/i.test(s.title));
      const d = createDeck(uid, "Photosynthesis deck", PHOTO_CARDS, { setId: set?.id ?? null, description: "Made by Vixi from your notes." });
      return {
        slow: false, tools: ["study_search", "make_flashcards"],
        text: `I made **${d.cards.length} flashcards** on photosynthesis, from the light reactions to the Calvin cycle.\n\n[Photosynthesis deck](${eduLink("deck", d.id)})\n\nStudy them now and I'll schedule reviews with spaced repetition.`,
      };
    }
    if (/study notes/.test(m) && /photosynth/.test(m)) {
      // The study link inside a sentence (as real models write it): the apps still show the card after it.
      const set = [...sets.values()].find((x) => x.ownerId === uid && /photosynth/i.test(x.title)) ?? createSet(uid, { title: "Photosynthesis", subject: "Biology" });
      const n: NotesRec = { id: randomUUID(), setId: set.id, ownerId: uid, title: "Photosynthesis notes", depth: "summary", level: null, bodyMd: NOTES_MD, citations: [], updatedAt: nowIso() };
      notes.set(n.id, n);
      return { slow: false, tools: ["make_notes"], text: `Your notes are ready: [Photosynthesis notes](${eduLink("notes", n.id)}). Read them before the quiz.` };
    }
    if (/quiz me/.test(m) && /derivative/.test(m)) {
      const q = createQuiz(uid, { title: "Derivatives quiz", questions: DERIV_QUIZ });
      return { slow: false, tools: ["make_quiz"], text: `Here is a ${q.questions.length}-question quiz on derivatives. Answers are checked as you go.\n\n[Derivatives quiz](${eduLink("quiz", q.id)})` };
    }
    if (/\bgraph\b/.test(m) && /sin/.test(m)) {
      const spec = {
        version: 1, title: "y = a·sin(bx)", x: [-6.5, 6.5], y: [-4, 4],
        items: [{ kind: "fn", expr: "a sin(b x)", label: "y = a sin(bx)" }, { kind: "fn", expr: "a", dashed: true, label: "amplitude", color: "#9ca3af" }],
        sliders: [{ name: "a", min: -3, max: 3, step: 0.1, value: 2 }, { name: "b", min: 0.1, max: 4, step: 0.1, value: 1 }],
      };
      return {
        slow: false, tools: ["graph"],
        text: `Here is $y = a\\sin(bx)$. Drag **a** to change the amplitude and **b** to change the period, which is $\\frac{2\\pi}{b}$.\n\n\`\`\`graph\n${JSON.stringify(spec, null, 2)}\n\`\`\`\n\nTry $b = 2$: the wave repeats twice as often.`,
      };
    }
    const attachedWork = !!files?.length && /\bgrade\b/.test(m);
    if (attachedWork || (/\bgrade\b/.test(m) && /(worksheet|submission|paper|quiz|test)s?/.test(m))) {
      if (deps.canGrade && !deps.canGrade(uid)) {
        // Free plan (context features.aiGrading false): the batch is saved for grading by hand and its card carries the
        // upgrade button; no AI runs and no menu path is printed (fix spec edu-agent-cards E2).
        const b = createBatch(uid, { title: "Linear Equations Worksheet", kind: "written", instructionsMd: "Show all your work. Box your final answers.", questions: WORKSHEET_QS });
        setRubric(b.id, WORKSHEET_RUBRIC);
        const names = files?.length ? files.map((f) => f.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim()) : BATCH_NAMES.slice(0, 2);
        names.forEach((name, i) => {
          const blob = putBlob(uid, worksheetPng(i + 1), "image/png", `worksheet_${i + 1}.png`);
          addSubmission(b, { studentId: null, studentName: name, pages: [{ blob: blob.key, w: blob.w!, h: blob.h!, questionIds: b.questions.map((q) => q.id) }], source: "upload" });
        });
        return {
          slow: false, tools: ["grade_submissions"],
          text: `I saved the ${names.length} worksheets in a batch you can grade by hand, and AI grading is one tap away on the same card.\n\n[${b.title}](${eduLink("batch", b.id)})`,
        };
      }
      let a = attachedWork ? undefined : [...assignments.values()].find((x) => asgTeacher(x, uid) && [...submissions.values()].some((s) => s.assignmentId === x.id && s.status === "submitted"));
      if (!a && (attachedWork || !classesOn())) {
        // Personal only (classes off), or work attached to the message: a personal batch of fresh worksheets, linked
        // as a results card.
        a = createBatch(uid, { title: "Linear Equations Worksheet", kind: "written", instructionsMd: "Show all your work. Box your final answers.", questions: WORKSHEET_QS });
        setRubric(a.id, WORKSHEET_RUBRIC);
        // One scanned PDF = a class set, split into three students by name box; otherwise one per file.
        const n = files?.length ? (files.length === 1 && /\.pdf$/i.test(files[0]!) ? 3 : files.length) : 3;
        for (let i = 0; i < n; i++) {
          const blob = putBlob(uid, worksheetPng(i + 1), "image/png", `worksheet_${i + 1}.png`);
          addSubmission(a, { studentId: null, studentName: BATCH_NAMES[i % BATCH_NAMES.length]!, pages: [{ blob: blob.key, w: blob.w!, h: blob.h!, questionIds: a.questions.map((q) => q.id) }], source: "upload" });
        }
      }
      if (!a) {
        // No class yet (or everything graded): set up a demo class with three fresh worksheets.
        const { assignmentId } = seedTeacher(uid);
        a = assignments.get(assignmentId)!;
      }
      const target = a;
      const job = startGrading(target, uid, {});
      const n = job.subIds.length;
      return {
        slow: false, tools: ["grade_submissions"], text: "",
        wait: async () => {
          while (job.status === "running" || job.status === "queued") await sleep(50);
          const graded = [...submissions.values()].filter((s) => s.assignmentId === target.id && s.total !== null);
          const avg = graded.length ? graded.reduce((t, s) => t + s.total!, 0) / graded.length : 0;
          const hardest = target.questions.map((q) => ({ q, mean: graded.reduce((t, s) => t + (s.grades.find((g) => g.questionId === q.id)?.score ?? 0), 0) / Math.max(1, graded.length) }))
            .sort((x, y) => x.mean / x.q.points - y.mean / y.q.points)[0];
          return `I graded **${n} worksheet${n === 1 ? "" : "s"}** against your rubric. The average is **${round2(avg)}/${target.points}**.`
            + (hardest ? ` Question ${hardest.q.label} (${hardest.q.topic ?? "this question"}) was the hardest.` : "")
            + `\n\nEvery grade is a draft until you approve it.\n\n[${target.title}](${eduLink(target.classId ? "assignment" : "batch", target.id)})`;
        },
      };
    }
    if (/practice test/.test(m)) {
      const set = [...sets.values()].find((s) => s.ownerId === uid);
      const q = createQuiz(uid, { title: `${set ? set.title.replace(/^.*?:\s*/, "") : "Photosynthesis"} practice test`, setId: set?.id ?? null, mode: "test", timeLimitSec: 20 * 60, examFormat: "Unit test", questions: PHOTO_QUIZ });
      return { slow: false, tools: ["study_search", "make_quiz"], text: `Your practice test is ready: ${q.questions.length} questions, 20 minutes, answers revealed at the end.\n\n[${q.title}](${eduLink("test", q.id)})` };
    }
    if (/phone camera|use my phone/.test(m)) {
      const cap: CaptureRec = { id: randomUUID(), userId: uid, token: randomBytes(32).toString("base64url"), target: { kind: "chat" }, status: "open", expiresAt: Date.now() + CAPTURE_TTL_SEC * 1000, items: [], consumed: new Set() };
      captures.set(cap.id, cap);
      return { slow: false, tools: [], text: `Open this link on your phone (or scan the QR code from the **+** menu → **Use phone camera**): ${deps.webUrl()}/c/${cap.token}\n\nPhotos you take show up here.` };
    }
    return null;
  }

  function reset() {
    for (const t of timers) clearTimeout(t);
    timers.clear();
    batchOwners.clear();
    passbacks.length = 0;
    for (const mp of [sets, notes, decks, cardStates, quizzes, attempts, plans, mastery, streaks, classes, materials, assignments, rubrics, submissions, regrades, jobs, blobs, captures, lms, under13, guardianLinks, profiles] as Map<unknown, unknown>[]) mp.clear();
    reviewLog.length = 0;
    activity.length = 0;
  }

  return {
    handle, seed, seedSchool, reset, chatReply, passbacks,
    /** The learner role a user picked (the starters route reads it). */
    profileRole: (uid: string) => profiles.get(uid)?.role ?? null,
    /** The raw token a guardian invite email would carry (tests). */
    guardianToken: (email: string) => [...guardianLinks.values()].find((g) => g.guardianEmail === email.toLowerCase() && g.status === "invited")?.token ?? null,
    /** Test helpers. */
    putBlob: (ownerId: string, data: Buffer, mime: string, name?: string) => putBlob(ownerId, data, mime, name).key,
    setLms: (uid: string, v: { classroom?: boolean; canvas?: string | null }) => lms.set(uid, { classroom: v.classroom ?? false, canvas: v.canvas ?? null }),
    captureToken: (sessionId: string) => captures.get(sessionId)?.token ?? null,
    /** Opens a capture session for a user, as `POST /v1/capture` would (E2E hooks: a QR / deep link to scan). */
    openCapture: (uid: string, target: CaptureTarget = { kind: "chat" }) => {
      const cap: CaptureRec = { id: randomUUID(), userId: uid, token: randomBytes(32).toString("base64url"), target, status: "open", expiresAt: Date.now() + CAPTURE_TTL_SEC * 1000, items: [], consumed: new Set() };
      captures.set(cap.id, cap);
      return { id: cap.id, token: cap.token, url: `${deps.webUrl()}/c/${cap.token}` };
    },
    /** Photo count and status of a capture session by token (E2E assertions). */
    captureInfo: (token: string) => { const c = [...captures.values()].find((x) => x.token === token); return c ? { count: c.items.length, status: c.status } : null; },
    stop: () => { for (const t of timers) clearTimeout(t); timers.clear(); },
  };
}
export type EduMock = ReturnType<typeof createEduMock>;
