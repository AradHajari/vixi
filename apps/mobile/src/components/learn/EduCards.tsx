// tavix-* links in chat as live study cards (docs/education/CONTRACT.md §4), the same pattern as hermes-file cards:
// quiz plays inline (one question at a time, instant check, score, then full screen / PDF), deck shows a flip
// preview with "Study now", everything else is a summary card with an open button. Data is cached per object.
import type { AnswerReply, EduLinkKind } from "@hermes/client/edu";
import { planDef } from "@hermes/protocol";
import type { Assignment, BatchSummary, DeckDetail, Notes, Quiz, QuizResponse, StudyPlan, StudySetDetail, Submission } from "@hermes/protocol";
import { useFocusEffect, useRouter } from "expo-router";
import { Component, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { ChatSessionContext } from "@/lib/chatSession";
import { setPrefill } from "@/lib/composerPrefill";
import { edu, errorText, exportGradesCsv, exportPdf, isUpgradeRequired } from "@/lib/learn/api";
import { batchView } from "@/lib/learn/grading";
import { eduRoute } from "@/lib/learn/links";
import { deckDueCount } from "@/lib/learn/review";
import { canSubmit, initialResponse, toWire } from "@/lib/learn/quiz";
import { borderW, colors, font, radius, size, space, type, themed, weight } from "@/theme";
import { Markdown } from "../Markdown";
import { Button, IconButton, Skeleton, tap } from "../ui";
import { Badge, dueLabel, ProgressBar, shortDate, ToolTile, UpgradeCard, type Tool } from "./kit";
import { QuestionView } from "./Question";

const cache = new Map<string, Promise<unknown>>();
function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  let p = cache.get(key) as Promise<T> | undefined;
  if (!p) {
    p = load();
    cache.set(key, p);
    p.catch(() => cache.delete(key));
  }
  return p;
}
/** Drops cached study objects (after a review, the deck's due count changes). */
export const invalidateEduCard = (kind: string, id: string) => cache.delete(`${kind}:${id}`);

/** `rev` > 0 refetches (the cached entry is dropped first). */
function useObject<T>(kind: string, id: string, load: () => Promise<T>, rev = 0) {
  const [s, setS] = useState<{ data: T | null; error: string | null; upgrade?: boolean }>({ data: null, error: null });
  useEffect(() => {
    let live = true;
    if (rev) invalidateEduCard(kind, id);
    cached(`${kind}:${id}`, load).then((data) => { if (live) setS({ data, error: null }); }, (e) => { if (live) setS({ data: null, error: errorText(e), upgrade: isUpgradeRequired(e) }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, id, rev]);
  return s;
}

const TOOL: Record<EduLinkKind, Tool> = { quiz: "quiz", test: "test", deck: "cards", notes: "notes", plan: "plan", set: "tutor", assignment: "grading", batch: "grading" };

export function EduLinkCard({ kind, id, label }: { kind: EduLinkKind; id: string; label: string }) {
  return <EduBoundary kind={kind} id={id} label={label}><EduCardBody kind={kind} id={id} label={label} /></EduBoundary>;
}

function EduCardBody({ kind, id, label }: { kind: EduLinkKind; id: string; label: string }) {
  switch (kind) {
    case "quiz": return <QuizCard id={id} label={label} />;
    case "deck": return <DeckCard id={id} label={label} />;
    case "assignment": return <GradingCard id={id} label={label} />;
    case "batch": return <BatchCard id={id} label={label} />;
    default: return <SummaryCard kind={kind} id={id} label={label} />;
  }
}

/** A card that throws while rendering costs only itself, never the app: a short message and Try again. */
export class EduBoundary extends Component<{ kind: EduLinkKind; id: string; label: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: unknown) { console.warn("[edu-card] render failed", this.props.kind, this.props.id, e); }
  render() {
    if (!this.state.failed) return this.props.children;
    const { kind, id, label } = this.props;
    return (
      <Shell tool={TOOL[kind]} title={label || "Study item"} sub="Couldn't show this study card." testID="edu-card-crashed"
        right={<Pressable onPress={() => { invalidateEduCard(kind, id); this.setState({ failed: false }); }} accessibilityRole="button" accessibilityLabel="Try again" hitSlop={8} testID="edu-card-retry">
          <Text style={[type.small, { color: colors.accentStrong, fontWeight: "500" }]}>Try again</Text>
        </Pressable>} />
    );
  }
}

function Shell({ tool, title, sub, children, testID, right }: { tool: Tool; title: string; sub?: string | null; children?: React.ReactNode; testID: string; right?: React.ReactNode }) {
  return (
    <View style={c.card} testID={testID}>
      <View style={c.head}>
        <ToolTile tool={tool} size={32} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={c.title} numberOfLines={2}>{title}</Text>
          {sub ? <Text style={[type.small, { marginTop: 1 }]} numberOfLines={1}>{sub}</Text> : null}
        </View>
        {right}
      </View>
      {children}
    </View>
  );
}

function Failed({ tool, label, error, testID }: { tool: Tool; label: string; error: string; testID: string }) {
  return <Shell tool={tool} title={label || "Study item"} sub={error} testID={testID} />;
}
function Pending({ tool, label, testID }: { tool: Tool; label: string; testID: string }) {
  return <Shell tool={tool} title={label || "Loading…"} testID={testID}><View style={{ gap: space(2), marginTop: space(4) }} accessibilityLabel="Loading"><Skeleton width="86%" height={12} /><Skeleton width="62%" height={12} /></View></Shell>;
}

// ── quiz: plays inline ─────────────────────────────────────────────────────────
function QuizCard({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  const { data: quiz, error } = useObject<Quiz>("quiz", id, () => edu.quiz(id));
  const [i, setI] = useState(0);
  const [attempt, setAttempt] = useState<string | null>(null);
  const [response, setResponse] = useState<QuizResponse | null>(null);
  const [fb, setFb] = useState<AnswerReply | null>(null);
  const [score, setScore] = useState({ got: 0, max: 0 });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [exporting, setExporting] = useState(false);
  useEffect(() => { if (quiz?.questions[0]) setResponse(initialResponse(quiz.questions[0])); }, [quiz]);
  if (error) return <Failed tool="quiz" label={label} error={error} testID="edu-card-quiz" />;
  if (!quiz) return <Pending tool="quiz" label={label} testID="edu-card-quiz" />;
  const q = quiz.questions[i];
  const total = quiz.questions.length;

  const check = async () => {
    if (!q || !response || busy) return;
    setBusy(true);
    try {
      const aid = attempt ?? (await edu.startAttempt(quiz.id)).id;
      setAttempt(aid);
      const r = await edu.answer(aid, { questionId: q.id, response: toWire(q, response) });
      setFb(r);
      setScore((s) => ({ got: s.got + r.score, max: s.max + r.max }));
    } catch (e) {
      Alert.alert("Couldn't check that", errorText(e));
    } finally { setBusy(false); }
  };
  const next = async () => {
    tap();
    if (i + 1 < total) {
      const nq = quiz.questions[i + 1]!;
      setI(i + 1); setFb(null); setResponse(initialResponse(nq));
    } else {
      setDone(true);
      if (attempt) edu.finishAttempt(attempt).catch(() => undefined);
    }
  };
  const pdf = async () => {
    setExporting(true);
    try { await exportPdf("quiz", quiz.id, { title: quiz.title }); } catch (e) { Alert.alert("Couldn't export", errorText(e)); } finally { setExporting(false); }
  };

  return (
    <Shell tool="quiz" title={quiz.title} sub={`${total} question${total === 1 ? "" : "s"} · answers checked as you go`} testID="edu-card-quiz"
      right={!done ? <Text style={[type.small, { fontVariant: ["tabular-nums"] }]} testID="edu-card-quiz-progress">{`${i + 1}/${total}`}</Text> : null}>
      {!done ? <ProgressBar value={(i + (fb ? 1 : 0)) / total} height={3} style={{ marginVertical: space(3) }} /> : null}
      {done ? (
        <View style={{ marginTop: space(3), gap: space(3) }} testID="edu-card-quiz-done">
          <View style={c.scoreRow}>
            <Text style={c.big}>{score.max ? Math.round((score.got / score.max) * 100) : 0}%</Text>
            <Text style={type.small}>{`${Math.round(score.got * 100) / 100} of ${score.max} points`}</Text>
          </View>
          <View style={c.foot}>
            <Button title="Export PDF" kind="ghost" size="md" busy={exporting} onPress={() => void pdf()} testID="edu-card-quiz-pdf" />
            <Button title="Open full screen" kind="secondary" size="md" onPress={() => router.push(`/learn/quiz/${quiz.id}`)} testID="edu-card-quiz-open" />
          </View>
        </View>
      ) : q ? (
        <View>
          <QuestionView q={q} index={i} total={total} response={response} onChange={setResponse} feedback={fb} compact
            onSubmit={() => { if (!fb && canSubmit(q, response)) void check(); }} />
          <View style={[c.foot, { justifyContent: "space-between" }]}>
            <IconButton icon="expand-outline" label="Open full screen" onPress={() => router.push(`/learn/quiz/${quiz.id}`)} testID="edu-card-quiz-expand" />
            {fb ? <Button title={i + 1 < total ? "Next question" : "See score"} size="md" onPress={() => void next()} testID="edu-card-quiz-next" />
              : <Button title="Check" size="md" onPress={() => void check()} busy={busy} disabled={!canSubmit(q, response)} testID="edu-card-quiz-check" />}
          </View>
        </View>
      ) : null}
    </Shell>
  );
}

// ── deck: flip preview + Study now ─────────────────────────────────────────────
function DeckCard({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  const { data: deck, error } = useObject<DeckDetail>("deck", id, () => edu.deck(id));
  const [flipped, setFlipped] = useState<Record<string, boolean>>({});
  if (error) return <Failed tool="cards" label={label} error={error} testID="edu-card-deck" />;
  if (!deck) return <Pending tool="cards" label={label} testID="edu-card-deck" />;
  const now = Date.now();
  const due = deckDueCount(deck, new Date(now));
  return (
    <Shell tool="cards" title={deck.title} sub={`${deck.cards.length} cards${deck.description ? ` · ${deck.description}` : ""}`} testID="edu-card-deck">
      <View style={c.flipRow}>
        {deck.cards.slice(0, 3).map((x) => {
          const on = !!flipped[x.id];
          return (
            <Pressable key={x.id} style={[c.mini, on && { backgroundColor: colors.pressed }]} onPress={() => { tap(); setFlipped((f) => ({ ...f, [x.id]: !on })); }}
              accessibilityLabel={on ? "Show front" : "Flip card"} testID={`edu-card-deck-mini-${x.ord}`}>
              <Text style={c.miniLabel}>{on ? "Answer" : "Term"}</Text>
              <Markdown text={on ? x.back_md : x.front_md} size="sm" tight />
            </Pressable>
          );
        })}
      </View>
      <View style={[c.foot, { marginTop: 0 }]}>
        <Button title={due ? `Study now · ${due} due` : "Study now"} size="md" onPress={() => router.push(`/learn/review?deckId=${deck.id}`)} testID="edu-card-deck-study" />
      </View>
    </Shell>
  );
}

// ── batch grading results (personal edition: the teacher's own stack of worksheets) ──
interface GradingData { a: Assignment; subs: Submission[]; teacher: boolean }
function GradingCard({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  const { data, error, upgrade } = useObject<GradingData>("assignment", id, async () => {
    const a = await edu.assignment(id);
    // No class = a personal grading batch, so the caller owns it. A class assignment: ask for the role.
    const teacher = !a.classId || (await edu.class(a.classId).then((c) => c.role !== "student", () => false));
    const subs = teacher ? await edu.submissions(id) : [];
    return { a, subs, teacher };
  });
  const [exporting, setExporting] = useState(false);
  if (upgrade) return <UpgradeCard message={error ?? undefined} />;
  if (error) return <Failed tool="grading" label={label} error={error} testID="edu-card-grading" />;
  if (!data) return <Pending tool="grading" label={label} testID="edu-card-grading" />;
  const { a, subs, teacher } = data;
  if (!teacher) return <Shell tool="grading" title={a.title} sub={`${dueLabel(a.dueAt)} · ${a.points} pts`} testID="edu-card-assignment" />;
  const work = subs.filter((s) => s.status !== "missing");
  const graded = work.filter((s) => s.total !== null);
  const cells = work.flatMap((s) => s.grades ?? []).filter((g) => g.status !== "pending");
  const reviewed = cells.filter((g) => g.status === "approved" || g.status === "edited").length;
  const avg = graded.length ? graded.reduce((t, s) => t + (s.total ?? 0), 0) / graded.length : null;
  const csv = async () => {
    setExporting(true);
    try { await exportGradesCsv(a.id, a.title); } catch (e) { Alert.alert("Couldn't export", errorText(e)); } finally { setExporting(false); }
  };
  return (
    <Shell tool="grading" title={a.title} testID="edu-card-grading"
      sub={[`${work.length} worksheet${work.length === 1 ? "" : "s"}`, avg !== null ? `Average ${Math.round(avg * 10) / 10}/${a.points}` : null].filter(Boolean).join(" · ")}>
      <View style={{ marginTop: space(3), gap: space(2) }}>
        <ProgressBar value={cells.length ? reviewed / cells.length : 0} />
        <Text style={type.small} testID="edu-card-grading-status">
          {cells.length ? (reviewed === cells.length ? "Every answer is reviewed." : `${cells.length - reviewed} of ${cells.length} answers waiting for your review`) : "Vixi is still grading…"}
        </Text>
      </View>
      <View style={c.foot}>
        <Button title="CSV" kind="secondary" size="md" busy={exporting} onPress={() => void csv()} testID="edu-card-grading-csv" />
        <Button title="Review" size="md" onPress={() => { invalidateEduCard("assignment", a.id); router.push(`/learn/grade/${a.id}`); }} disabled={!cells.length} testID="edu-card-grading-review" />
      </View>
    </Shell>
  );
}

// ── personal grading batch (`tavix-batch:<id>`, contract §2.9): an assignment without a class, owned by the teacher ──
function BatchCard({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  // Approving in the Review modal changes the scores: refetch when the chat regains focus.
  const [rev, setRev] = useState(0);
  const seen = useRef(false);
  useFocusEffect(useCallback(() => { if (seen.current) setRev((n) => n + 1); else seen.current = true; }, []));
  const { data, error, upgrade } = useObject<BatchSummary>("batch", id, () => edu.batchSummary(id), rev);
  // Free plan: the batch is saved for grading by hand; the card offers the upgrade (fix spec edu-agent-cards E3).
  const [exporting, setExporting] = useState(false);
  if (upgrade) return <UpgradeCard message={error ?? undefined} />;
  if (error) return <Failed tool="grading" label={label} error={error} testID="edu-card-grading" />;
  if (!data) return <Pending tool="grading" label={label} testID="edu-card-grading" />;
  const a = data.assignment;
  const v = batchView(data);
  const csv = async () => {
    setExporting(true);
    try { await exportGradesCsv(a.id, a.title); } catch (e) { Alert.alert("Couldn't export", errorText(e)); } finally { setExporting(false); }
  };
  const pts1 = (n: number | null) => (n === null ? "–" : `${Math.round(n * 10) / 10}`);
  return (
    <Shell tool="grading" title={a.title || label} sub={v.sub} testID="edu-card-grading">
      {data.aiGrading === false && data.stats.graded < data.stats.total ? <UpgradeCard compact message={`Vixi can grade these against your rubric on ${planDef(data.upgradePlan ?? "plus").name}. You still review every grade.`} /> : null}
      <View style={{ marginTop: space(3), gap: space(2) }}>
        <ProgressBar value={v.total ? v.reviewed / v.total : 0} />
        <Text style={type.small} testID="edu-card-grading-status">{v.status}</Text>
      </View>
      {data.rows.length ? (
        <View style={c.rows}>
          {data.rows.map((r, i) => (
            <View key={r.submissionId} style={[c.row, i > 0 && c.rowTop]} testID="edu-card-batch-row">
              <Text style={[type.ui, { flex: 1 }]} numberOfLines={1}>{r.studentName}</Text>
              {r.flagged ? <Badge label="Check" tone="warn" /> : null}
              <Text style={c.rowScore} testID="edu-card-batch-score">{`${pts1(r.total)}/${pts1(r.max)}`}</Text>
            </View>
          ))}
        </View>
      ) : null}
      <View style={c.foot}>
        <Button title="CSV" kind="secondary" size="md" busy={exporting} onPress={() => void csv()} testID="edu-card-grading-csv" />
        <Button title="Review" size="md" onPress={() => router.push(`/learn/grade/${a.id}`)} disabled={!data.rows.length} testID="edu-card-grading-review" />
      </View>
    </Shell>
  );
}

// ── summaries ─────────────────────────────────────────────────────────────────
/** A set card's "Turn into" chips: pre-fill this chat's composer (the same prompts as the set page's menu). */
const SET_TURN_INTO = [
  { key: "notes", label: "Notes", prompt: (t: string) => `Make study notes from my “${t}” materials, with citations.` },
  { key: "cards", label: "Flashcards", prompt: (t: string) => `Make flashcards from my “${t}” materials.` },
  { key: "quiz", label: "Quiz", prompt: (t: string) => `Quiz me on “${t}”: 10 questions, mixed types.` },
  { key: "plan", label: "Study plan", prompt: (t: string) => `Make me a study plan for “${t}”. My exam is on ` },
] as const;

function TurnInto({ id, title }: { id: string; title: string }) {
  const chat = useContext(ChatSessionContext);
  if (!chat) return null; // not in a chat (a set page): nothing to pre-fill
  return (
    <View style={c.turnInto} testID="edu-card-set-turn-into">
      {SET_TURN_INTO.map((x) => (
        <Button key={x.key} title={x.label} kind="secondary" size="sm" onPress={() => { tap(); chat.aboutSet?.(id); setPrefill(chat.sessionId, { text: x.prompt(title), files: [], suggestion: true }); }} testID={`edu-card-set-turn-${x.key}`} />
      ))}
    </View>
  );
}

function SummaryCard({ kind, id, label }: { kind: Exclude<EduLinkKind, "quiz" | "deck" | "assignment" | "batch">; id: string; label: string }) {
  const router = useRouter();
  const load = (): Promise<unknown> => {
    switch (kind) {
      case "test": return edu.quiz(id);
      case "notes": return edu.notes(id);
      case "plan": return edu.plan(id);
      case "set": return edu.set(id);
    }
  };
  const { data, error } = useObject<unknown>(kind, id, load);
  const tool = TOOL[kind];
  const testID = `edu-card-${kind}`;
  if (error) return <Failed tool={tool} label={label} error={error} testID={testID} />;
  if (!data) return <Pending tool={tool} label={label} testID={testID} />;
  const open = () => { const r = eduRoute(kind, id); if (r) router.push(r as never); };
  let title = label, sub: string | null = null, body: React.ReactNode = null, cta = "Open", after: React.ReactNode = null;
  if (kind === "test") {
    const t = data as Quiz;
    title = t.title;
    sub = [`${t.questions.length} questions`, t.timeLimitSec ? `${Math.round(t.timeLimitSec / 60)} min` : null, t.examFormat].filter(Boolean).join(" · ");
    body = <Text style={type.small}>Timed. Answers are revealed at the end, with a breakdown by topic.</Text>;
    cta = "Start test";
  } else if (kind === "notes") {
    const n = data as Notes;
    title = n.title;
    sub = `${n.depth[0]!.toUpperCase()}${n.depth.slice(1)} notes${n.citations.length ? ` · ${n.citations.length} citations` : ""}`;
    const excerpt = n.bodyMd.replace(/^#.*$/gm, "").replace(/\$\$[\s\S]*?\$\$/g, "").trim().split("\n").filter(Boolean).slice(0, 3).join("\n");
    body = <View style={{ maxHeight: 92, overflow: "hidden" }}><Markdown text={excerpt} size="sm" tight /></View>;
    cta = "Read notes";
  } else if (kind === "plan") {
    const p = data as StudyPlan;
    const doneN = p.items.filter((x) => x.done).length;
    const nextItem = p.items.find((x) => !x.done);
    title = p.title;
    sub = p.examAt ? `Exam ${shortDate(p.examAt)}` : `${p.items.length} sessions`;
    body = (
      <View style={{ gap: space(2) }}>
        <ProgressBar value={p.items.length ? doneN / p.items.length : 0} />
        {nextItem ? <Text style={type.small}>{`Next: ${nextItem.title}${nextItem.at ? ` · ${shortDate(nextItem.at)}` : ""}`}</Text> : <Text style={type.small}>All sessions done.</Text>}
      </View>
    );
    cta = "View plan";
  } else if (kind === "set") {
    const st = data as StudySetDetail;
    title = `${st.emoji ? `${st.emoji} ` : ""}${st.title}`;
    sub = [st.subject, `${st.notes.length} notes`, `${st.decks.length} decks`, `${st.quizzes.length} quizzes`].filter(Boolean).join(" · ");
    cta = "Open set";
    after = <TurnInto id={id} title={st.title || label} />;
  }
  return (
    <Shell tool={tool} title={title} sub={sub} testID={testID}>
      {body ? <View style={{ marginTop: space(3) }}>{body}</View> : null}
      {after}
      <View style={c.foot}><Button title={cta} size="md" onPress={open} testID={`${testID}-open`} /></View>
    </Shell>
  );
}

// The card family: surface, 16 px corners, hairline, 16 px padding; header = tool tile + title; one ink primary on the right of the footer.
const c = themed(() => StyleSheet.create({
  card: { marginBottom: space(3), padding: space(4), borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: borderW, borderColor: colors.border },
  head: { flexDirection: "row", alignItems: "center", gap: space(3) },
  title: { ...type.heading },
  foot: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: space(2), marginTop: space(4) },
  turnInto: { flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(3) },
  scoreRow: { flexDirection: "row", alignItems: "baseline", gap: space(3) },
  big: { ...type.title, fontVariant: ["tabular-nums"] },
  flipRow: { flexDirection: "row", gap: space(2), marginVertical: space(3) },
  mini: { flex: 1, minHeight: 92, padding: space(2), borderRadius: radius.md, backgroundColor: colors.hover },
  miniLabel: { ...type.caption, color: colors.textDim, fontWeight: weight.medium, marginBottom: 4 },
  rows: { marginTop: space(3), borderRadius: radius.md, backgroundColor: colors.hover, paddingHorizontal: space(3) },
  row: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 40 },
  rowTop: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  rowScore: { color: colors.text, fontSize: size.ui, fontWeight: weight.semibold, fontFamily: font.text, fontVariant: ["tabular-nums"], minWidth: 48, textAlign: "right" },
}));
