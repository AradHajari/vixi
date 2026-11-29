// Quiz and practice-test player (contract §2.1 attempts): one question per view, instant checking in practice mode,
// a countdown for timed tests (answers revealed at the end), then results by topic, review and retake.
import { Ionicons } from "@expo/vector-icons";
import { expectedText, isRecorded, isSubmitted, type AnswerReply } from "@hermes/client/edu";
import type { AttemptFinish, Quiz, QuizResponse } from "@hermes/protocol";
import { haptics } from "@/lib/haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, ErrorState, Group, IconButton, k, LearnHeader, Loading, ProgressBar, Ring, Section, ToolTile } from "@/components/learn/kit";
import { FeedbackView, QuestionView } from "@/components/learn/Question";
import { Markdown } from "@/components/Markdown";
import { TITLE_MAX_SCALE, Button } from "@/components/ui";
import { edu, errorText, exportPdf, useEdu } from "@/lib/learn/api";
import { canSubmit, formatClock, headline, initialResponse, pts, secondsLeft, TOPIC_LABEL, topicRows, toWire } from "@/lib/learn/quiz";
import { borderW, colors, font, radius, size, space, themed, type, weight } from "@/theme";

type Phase = "intro" | "play" | "results";

export default function QuizScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const quiz = useEdu<Quiz>(() => edu.quiz(id), [id], { refocus: false });
  const q0 = quiz.data;
  const [phase, setPhase] = useState<Phase>("intro");
  const [attempt, setAttempt] = useState<{ id: string; startedAt: string; timeLimitSec: number | null } | null>(null);
  const [i, setI] = useState(0);
  const [responses, setResponses] = useState<Record<string, QuizResponse | null>>({});
  const [feedback, setFeedback] = useState<Record<string, AnswerReply>>({});
  const [result, setResult] = useState<AttemptFinish | null>(null);
  const [keyed, setKeyed] = useState<Quiz | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [now, setNow] = useState(Date.now());
  const finishing = useRef(false);

  const isTest = q0?.mode === "test";
  const left = attempt && phase === "play" ? secondsLeft(attempt.startedAt, attempt.timeLimitSec, now) : null;
  useEffect(() => {
    if (phase !== "play" || !attempt?.timeLimitSec) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [phase, attempt]);
  useEffect(() => { if (left === 0) void finish(true); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [left]);

  if (!q0) return <View style={k.screen}><LearnHeader title="Quiz" />{quiz.loading ? <Loading /> : <ErrorState message={quiz.error ?? "Couldn't open this quiz."} onRetry={() => void quiz.reload()} />}</View>;
  const total = q0.questions.length;
  const q = q0.questions[i]!;
  const resp = q.id in responses ? responses[q.id]! : initialResponse(q);
  const fb = feedback[q.id] ?? null;

  const start = async () => {
    setBusy(true);
    try {
      const a = await edu.startAttempt(q0.id);
      setAttempt(a); setI(0); setResponses({}); setFeedback({}); setResult(null); finishing.current = false;
      setNow(Date.now()); setPhase("play");
    } catch (e) { Alert.alert("Couldn't start", errorText(e)); } finally { setBusy(false); }
  };
  const submit = async () => {
    if (!attempt || !resp || busy) return;
    setBusy(true);
    try {
      const r = await edu.answer(attempt.id, { questionId: q.id, response: toWire(q, resp) });
      setFeedback((f) => ({ ...f, [q.id]: r }));
      if (isTest || r.correct) haptics.success(); else haptics.error();
      if (isTest) { if (i + 1 < total) setI(i + 1); else await finish(); }
    } catch (e) { Alert.alert("Couldn't check that", errorText(e)); } finally { setBusy(false); }
  };
  const finish = async (timeUp = false) => {
    if (!attempt || finishing.current) return;
    finishing.current = true;
    setBusy(true);
    try {
      const r = await edu.finishAttempt(attempt.id);
      if (isSubmitted(r)) {
        // An assignment quiz: the attempt became the submission; the teacher releases the score.
        Alert.alert("Submitted", "Your answers went to your teacher. You'll see your score when it's released.", [{ text: "OK", onPress: () => router.back() }]);
        return;
      }
      setResult(r);
      setPhase("results");
      edu.quiz(q0.id, { key: true }).then((kq) => setKeyed(kq.hasKey ? kq : null), () => setKeyed(null));
      if (timeUp) Alert.alert("Time's up", "Your answers so far were submitted.");
    } catch (e) { finishing.current = false; Alert.alert("Couldn't finish", errorText(e)); } finally { setBusy(false); }
  };
  const pdf = async () => {
    setExporting(true);
    try { await exportPdf(isTest ? "test" : "quiz", q0.id, { title: q0.title }); } catch (e) { Alert.alert("Couldn't export", errorText(e)); } finally { setExporting(false); }
  };

  const answered = Object.keys(feedback).length;
  return (
    <KeyboardAvoidingView style={k.screen} behavior={Platform.OS === "web" ? undefined : "padding"}>
      <LearnHeader title={q0.title} close={phase === "play"} testID="quiz-title"
        subtitle={phase === "play" ? (isTest ? `Practice test${q0.examFormat ? ` · ${q0.examFormat}` : ""}` : "Practice quiz") : null}
        onBack={phase === "play" ? () => Alert.alert("Leave this attempt?", "Your answers so far are saved, but the quiz won't be scored.", [{ text: "Stay", style: "cancel" }, { text: "Leave", style: "destructive", onPress: () => router.back() }]) : undefined}
        center={phase === "play" ? <ProgressBar value={(i + (fb ? 1 : 0)) / total} height={3} style={{ alignSelf: "stretch" }} /> : undefined}
        right={phase === "play" ? (
          <>
          <Text style={s.count} testID="quiz-progress">{`${i + 1}/${total}`}</Text>
          {left !== null ? <View style={[s.timer, left < 60 && { backgroundColor: colors.dangerSoft }]} testID="quiz-timer"><Ionicons name="timer-outline" size={14} color={left < 60 ? colors.dangerText : colors.textDim} /><Text style={[s.timerText, left < 60 && { color: colors.dangerText }]}>{formatClock(left)}</Text></View>
            : <Pressable onPress={() => void finish()} hitSlop={8} testID="quiz-finish" accessibilityLabel="Finish now"><Text style={s.finishText}>Finish</Text></Pressable>}
          </>
        ) : <IconButton icon="share-outline" label="Export PDF" onPress={() => void pdf()} busy={exporting} testID="quiz-export" />} />

      {phase === "intro" ? (
        <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={[k.body, { paddingTop: space(8), alignItems: "center" }]} testID="quiz-intro">
          <ToolTile tool={isTest ? "test" : "quiz"} size={44} />
          <Text style={[type.title2, { marginTop: space(4), textAlign: "center" }]} maxFontSizeMultiplier={TITLE_MAX_SCALE}>{q0.title}</Text>
          <Text style={[type.small, { marginTop: space(2), textAlign: "center" }]}>
            {[`${total} question${total === 1 ? "" : "s"}`, q0.timeLimitSec ? `${Math.round(q0.timeLimitSec / 60)} minutes` : null, `${q0.questions.reduce((t, x) => t + (x.points ?? 1), 0)} points`].filter(Boolean).join(" · ")}
          </Text>
          <Text style={[type.body, { color: colors.textDim, marginTop: space(5), textAlign: "center" }]}>
            {isTest ? "Timed like the real thing. Answers are revealed at the end, with a breakdown by topic." : "Each answer is checked as you go, with an explanation."}
          </Text>
          <Button title={isTest ? "Start test" : "Start quiz"} busy={busy} onPress={() => void start()} style={{ marginTop: space(8), alignSelf: "stretch" }} testID="quiz-start" />
        </ScrollView>
      ) : null}

      {phase === "play" ? (
        <>
          <ScrollView contentContainerStyle={[k.body, { paddingTop: space(3) }]} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" testID="quiz-scroll">
            <QuestionView key={q.id} q={q} index={i} total={total} response={resp} onChange={(r) => setResponses((m) => ({ ...m, [q.id]: r }))} feedback={isTest ? null : fb} locked={isTest && !!fb}
              onSubmit={() => { if (!fb && canSubmit(q, resp)) void submit(); }} />
          </ScrollView>
          <View style={[s.footer, { paddingBottom: insets.bottom + space(3) }]}>
            {i > 0 && isTest ? <Button title="Back" kind="secondary" onPress={() => setI(i - 1)} style={{ flex: 0.6 }} testID="quiz-prev" /> : null}
            {!isTest && fb ? (
              <Button title={i + 1 < total ? "Next question" : "See results"} onPress={() => (i + 1 < total ? setI(i + 1) : void finish())} busy={busy && i + 1 >= total} style={{ flex: 1 }} testID="quiz-next" />
            ) : (
              <Button title={isTest ? (i + 1 < total ? "Save and next" : "Submit test") : "Check"} onPress={() => void submit()} busy={busy} disabled={!canSubmit(q, resp) || (isTest && !!fb && i + 1 >= total)} style={{ flex: 1 }} testID="quiz-check" />
            )}
          </View>
          {isTest && answered ? <Text style={[type.small, { textAlign: "center", marginTop: -space(2), marginBottom: insets.bottom + space(2) }]}>{`${answered} of ${total} answered`}</Text> : null}
        </>
      ) : null}

      {phase === "results" && result ? (
        <Results quiz={q0} keyed={keyed} result={result} feedback={feedback} responses={responses} onRetake={() => void start()} onDone={() => (router.canGoBack() ? router.back() : router.replace("/"))} busy={busy} />
      ) : null}
    </KeyboardAvoidingView>
  );
}

function Results({ quiz, keyed, result, feedback, responses, onRetake, onDone, busy }: {
  quiz: Quiz; keyed: Quiz | null; result: AttemptFinish; feedback: Record<string, AnswerReply>; responses: Record<string, QuizResponse | null>;
  onRetake: () => void; onDone: () => void; busy: boolean;
}) {
  const pct = result.max ? result.score / result.max : 0;
  const correct = quiz.questions.filter((q) => (feedback[q.id] && !isRecorded(feedback[q.id]) ? feedback[q.id]!.correct : !result.missed.includes(q.id))).length;
  const rows = topicRows(result.byTopic);
  const [review, setReview] = useState(false);
  const missed = quiz.questions.filter((q) => result.missed.includes(q.id));
  return (
    <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={[k.body, { paddingTop: space(6) }]} testID="quiz-results">
      <View style={{ alignItems: "center" }}>
        <Ring pct={pct} color={pct >= 0.6 ? colors.success : colors.warning}>
          <Text style={s.pct} testID="quiz-score">{`${Math.round(pct * 100)}%`}</Text>
        </Ring>
        <Text style={[type.small, { marginTop: space(3) }]}>{`${correct} of ${quiz.questions.length} correct · ${pts(result.score)}/${pts(result.max)} points`}</Text>
        <Text style={[type.title2, { marginTop: space(2), textAlign: "center" }]} maxFontSizeMultiplier={TITLE_MAX_SCALE}>{headline(pct)}</Text>
      </View>
      <View style={{ flexDirection: "row", gap: space(2), marginTop: space(6) }}>
        <Button title={review ? "Hide answers" : "Review answers"} kind="secondary" onPress={() => setReview((v) => !v)} style={{ flex: 1 }} testID="quiz-review" />
        <Button title="Retake" onPress={onRetake} busy={busy} style={{ flex: 1 }} testID="quiz-retake" />
      </View>
      {rows.length ? (
        <Section title="By topic">
          <Group>
            {rows.map((r, idx) => (
              <View key={r.topic} style={[s.topic, idx < rows.length - 1 && s.divider]} testID={`quiz-topic-${idx}`}>
                <ToolTile tool={r.status === "mastered" ? "quiz" : r.status === "needs_work" ? "grading" : "tutor"} size={32} icon={r.status === "mastered" ? "trophy-outline" : r.status === "needs_work" ? "locate-outline" : "trending-up-outline"} />
                <View style={{ flex: 1 }}>
                  <Text style={[type.body, { lineHeight: 20, fontWeight: "500" }]}>{r.topic}</Text>
                  <Text style={type.small}>{`${pts(r.score)} of ${pts(r.max)} point${r.max === 1 ? "" : "s"}`}</Text>
                </View>
                <Badge label={TOPIC_LABEL[r.status]} tone={r.status === "mastered" ? "ok" : r.status === "needs_work" ? "warn" : "plain"} />
              </View>
            ))}
          </Group>
        </Section>
      ) : null}
      {review ? (
        <Section title={missed.length ? "What you missed" : "Every answer"}>
          {(missed.length ? missed : quiz.questions).map((q) => {
            const kq = keyed?.questions.find((x) => x.id === q.id);
            const fb = feedback[q.id] && !isRecorded(feedback[q.id]) ? feedback[q.id] : undefined;
            const exp = kq ? expectedText(kq) : fb?.expected;
            const mine = responses[q.id];
            return (
              <View key={q.id} style={s.reviewItem}>
                <Markdown text={q.prompt_md} size="sm" />
                <Text style={type.small}>{`Your answer: ${mine === undefined || mine === null ? "(skipped)" : Array.isArray(mine) ? mine.map((m) => q.choices?.find((c) => c.id === m)?.md ?? m).join(", ") : typeof mine === "boolean" ? (mine ? "True" : "False") : q.choices?.find((c) => c.id === mine)?.md ?? String(mine)}`}</Text>
                {fb ? <FeedbackView fb={{ ...fb, expected: exp, explanation_md: fb.explanation_md ?? kq?.explanation_md }} q={q} /> : exp ? <Markdown text={`**Answer:** ${exp}`} size="sm" tight /> : null}
              </View>
            );
          })}
        </Section>
      ) : null}
      <Button title="Done" kind="ghost" onPress={onDone} style={{ marginTop: space(6) }} testID="quiz-done" />
    </ScrollView>
  );
}

const s = themed(() => StyleSheet.create({
  count: { fontSize: size.label, color: colors.textDim, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  footer: { flexDirection: "row", gap: space(2), paddingHorizontal: space(4), paddingTop: space(3), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, backgroundColor: colors.bg },
  timer: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: space(2), height: 28, borderRadius: radius.full, backgroundColor: colors.hover },
  timerText: { color: colors.text, fontSize: size.label, fontWeight: weight.medium, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  finishText: { color: colors.accentStrong, fontWeight: weight.medium, fontSize: size.ui, fontFamily: font.text, paddingHorizontal: space(1) },
  pct: { ...type.title, fontVariant: ["tabular-nums"] },
  topic: { flexDirection: "row", alignItems: "center", gap: space(3), paddingVertical: 10, minHeight: 52 },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  reviewItem: { padding: space(4), borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: borderW, borderColor: colors.border, marginBottom: space(3), gap: space(1) },
}));
