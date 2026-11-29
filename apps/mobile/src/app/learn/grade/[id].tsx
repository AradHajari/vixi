// Teacher grading queue (contract §2.2): one submission × question at a time, grouped by question across the class.
// The page with pins, Vixi's draft (rubric items it applied, confidence, feedback), rubric toggles with a live score,
// Approve & next, Regrade with AI, and Release when everything is reviewed.
import { Ionicons } from "@expo/vector-icons";
import { questionLabel, type Assignment, type QuestionGrade, type RubricItem, type Submission } from "@hermes/protocol";
import { haptics } from "@/lib/haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, ErrorState, IconButton, k, LearnHeader, Loading, ProgressBar, Ring, UpgradeCard } from "@/components/learn/kit";
import { PageImage } from "@/components/learn/PageImage";
import { Markdown } from "@/components/Markdown";
import { Button, tap } from "@/components/ui";
import { edu, errorText, exportGradesCsv, exportPdf, isUpgradeRequired, useEdu } from "@/lib/learn/api";
import { approvalStatus, blankGrade, gradingQueue, isApproved, nextToReview, pagesFor, pinsForPage, reviewedCount, scoreWith, signed, toggle, withGrade } from "@/lib/learn/grading";
import { pts } from "@/lib/learn/quiz";
import { colors, radius, space, type, themed } from "@/theme";

interface Data { a: Assignment; subs: Submission[]; rubric: RubricItem[] }

export default function Grade() {
  const { id, submission } = useLocalSearchParams<{ id: string; submission?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const data = useEdu<Data>(async () => {
    const [a, subs, rubric] = await Promise.all([edu.assignment(id), edu.submissions(id), edu.rubric(id)]);
    return { a, subs, rubric };
  }, [id], { refocus: false });
  const d = data.data;
  const queue = useMemo(() => (d ? gradingQueue(d.a.questions, d.subs) : []), [d]);
  const [at, setAt] = useState<number | null>(null);
  const [applied, setApplied] = useState<string[]>([]);
  const [busy, setBusy] = useState<"approve" | "regrade" | "export" | null>(null);
  const [upgrade, setUpgrade] = useState<string | null>(null);

  // Start at the requested submission, else the first cell still waiting for review.
  useEffect(() => {
    if (!queue.length || at !== null) return;
    const want = submission ? queue.findIndex((x) => x.submissionId === submission && !isApproved(x.status)) : -1;
    setAt(want >= 0 ? want : Math.max(0, nextToReview(queue, 0)));
  }, [queue, at, submission]);

  const item = at !== null ? queue[at] : undefined;
  const sub = item ? d!.subs.find((x) => x.id === item.submissionId)! : undefined;
  const q = item ? d!.a.questions.find((x) => x.id === item.questionId)! : undefined;
  // No grade yet (no AI pass, e.g. the Free plan): a blank one, which the first Approve turns into a real grade by hand.
  const grade = useMemo(() => (item && sub && q ? sub.grades?.find((g) => g.questionId === q.id && g.id === item.gradeId) ?? blankGrade(sub, q) : undefined), [item, sub, q]);
  useEffect(() => { setApplied(grade?.appliedItems ?? []); }, [grade]);

  if (!d) return <View style={k.screen}><LearnHeader title="Grading" />{data.loading ? <Loading /> : <ErrorState message={data.error ?? "Couldn't load submissions."} onRetry={() => void data.reload()} />}</View>;

  const patchGrade = (g: QuestionGrade, total?: number | null) => data.setData({
    ...d, subs: d.subs.map((x) => (x.id !== g.submissionId ? x : { ...x, total: total === undefined ? x.total : total, grades: withGrade(x.grades, g) })),
  });
  const reviewed = reviewedCount(queue);
  const allDone = queue.length > 0 && reviewed === queue.length;

  const approve = async () => {
    if (!grade) return;
    setBusy("approve");
    try {
      const status = approvalStatus(grade.appliedItems, applied);
      const patch = { appliedItems: applied, adjustments: grade.adjustments, status };
      const r = grade.id ? await edu.updateQuestionGrade(grade.id, patch) : await edu.gradeByHand(grade.submissionId, grade.questionId, patch);
      haptics.send();
      const { total, ...g } = r;
      patchGrade(g, total);
      const nextQueue = queue.map((x) => (x.submissionId === grade.submissionId && x.questionId === grade.questionId ? { ...x, status } : x));
      const n = nextToReview(nextQueue, (at ?? 0) + 1);
      if (n >= 0) setAt(n);
    } catch (e) { Alert.alert("Couldn't save", errorText(e)); } finally { setBusy(null); }
  };
  const regrade = async () => {
    if (!grade) return;
    setBusy("regrade");
    try { const g = await edu.regradeWithAi(grade.id); patchGrade(g); setApplied(g.appliedItems); }
    catch (e) { if (isUpgradeRequired(e)) setUpgrade(errorText(e)); else Alert.alert("Couldn't regrade", errorText(e)); } finally { setBusy(null); }
  };
  // Personal edition: nothing goes to students; the teacher exports grades (CSV) or one student's feedback (PDF).
  const exportCsv = async () => {
    setBusy("export");
    try { await exportGradesCsv(d.a.id, d.a.title); } catch (e) { Alert.alert("Couldn't export", errorText(e)); } finally { setBusy(null); }
  };
  const exportMenu = () => Alert.alert("Export", undefined, [
    { text: "Cancel", style: "cancel" },
    ...(sub ? [{ text: `Feedback PDF · ${sub.studentName}`, onPress: () => void exportPdf("feedback", sub.id, { title: `${d.a.title}: ${sub.studentName}` }).catch((e) => Alert.alert("Couldn't export", errorText(e))) }] : []),
    { text: "All grades (CSV)", onPress: () => void exportCsv() },
  ]);

  const items = q ? d.rubric.filter((r) => r.questionId === q.id) : [];
  const blank = !!grade && !grade.id;
  const ungraded = blank && !applied.length && !grade.adjustments.length; // nothing picked yet: no score to show
  const score = q && grade ? scoreWith(q.points, d.rubric, q.id, applied, grade.adjustments) : 0;
  const pages = sub && q ? pagesFor(sub, q.id) : [];
  const liveGrade = grade ? { ...grade, appliedItems: applied } : null;

  return (
    <View style={k.screen}>
      <LearnHeader title={d.a.title} subtitle={`${reviewed} of ${queue.length} answers reviewed`} testID="grade-title" close
        right={<IconButton icon="share-outline" label="Export" onPress={exportMenu} busy={busy === "export"} testID="grade-export" />} />
      <ProgressBar value={queue.length ? reviewed / queue.length : 0} color={colors.success} height={3} />
      {!queue.length ? (
        <ErrorState message="Nothing to review yet. Ask Vixi to grade the worksheets first." />
      ) : !item || !sub || !grade || !q ? <Loading /> : (
        <>
          <View style={s.nav}>
            <Pressable onPress={() => { tap(); setAt(((at ?? 0) - 1 + queue.length) % queue.length); }} hitSlop={8} accessibilityLabel="Previous" testID="grade-prev" style={s.navBtn}>
              <Ionicons name="chevron-back" size={20} color={colors.text} />
            </Pressable>
            <View style={{ flex: 1, alignItems: "center" }}>
              <Text style={[type.body, { fontWeight: "600" }]} testID="grade-cell">{`Q${questionLabel(q.label)} · ${sub.studentName}`}</Text>
              <Text style={type.small}>{`${(at ?? 0) + 1} of ${queue.length}`}</Text>
            </View>
            <Pressable onPress={() => { tap(); setAt(((at ?? 0) + 1) % queue.length); }} hitSlop={8} accessibilityLabel="Next" testID="grade-next" style={s.navBtn}>
              <Ionicons name="chevron-forward" size={20} color={colors.text} />
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={[k.body, { paddingTop: space(2) }]} testID="grade-scroll">
            {upgrade ? <UpgradeCard message={upgrade} onClose={() => setUpgrade(null)} /> : null}
            <View style={s.prompt}>
              <Markdown text={q.prompt_md} size="sm" tight />
              {q.expected_md ? <View style={{ marginTop: space(2) }}><Markdown text={`**Expected:** ${q.expected_md}`} size="sm" tight /></View> : null}
            </View>
            {pages.map((pi) => {
              const pg = sub.pages[pi]!;
              return <View key={pi} style={{ marginTop: space(3) }}><PageImage uri={pg.url} w={pg.w} h={pg.h} pins={liveGrade ? pinsForPage(pi + 1, d.a.questions, [liveGrade], d.rubric) : []} testID={`grade-page-${pi}`} /></View>;
            })}
            <View style={s.scoreRow}>
              <Ring pct={q.points && !ungraded ? score / q.points : 0} size={64} stroke={6} color={ungraded ? colors.borderStrong : score >= q.points ? colors.success : score > 0 ? colors.warning : colors.danger}>
                <Text style={{ color: colors.text, fontWeight: "600" }}>{ungraded ? "–" : pts(score)}</Text>
              </Ring>
              <View style={{ flex: 1 }}>
                <Text style={[type.heading]} testID="grade-score">{`${ungraded ? "–" : pts(score)} of ${pts(q.points)} points`}</Text>
                <View style={{ flexDirection: "row", gap: space(2), marginTop: 4 }}>
                  {isApproved(item.status) ? <Badge label={item.status === "edited" ? "Edited" : "Approved"} tone="ok" testID="grade-state" />
                    : blank ? <Badge label="Not graded yet" tone="plain" testID="grade-state" />
                    : <Badge label={`Vixi's draft${grade.aiConfidence ? ` · ${Math.round(grade.aiConfidence * 100)}% sure` : ""}`} tone="info" testID="grade-state" />}
                </View>
              </View>
            </View>
            <Text style={s.label}>RUBRIC</Text>
            <View style={s.rubric}>
              {items.map((r, i) => {
                const on = applied.includes(r.id);
                return (
                  <Pressable key={r.id} onPress={() => { tap(); setApplied((x) => toggle(x, r.id)); }} accessibilityRole="checkbox" accessibilityState={{ checked: on }} testID={`rubric-${i}`}
                    style={[s.rItem, i < items.length - 1 && s.rDivider]}>
                    <View style={[s.check, on && { backgroundColor: r.kind === "deduction" ? colors.danger : colors.success, borderColor: "transparent" }]}>
                      {on ? <Ionicons name="checkmark" size={14} color="#fff" /> : null}
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[type.body, { fontWeight: "500" }]}>{r.label}</Text>
                      {r.description ? <Text style={type.small}>{r.description}</Text> : null}
                    </View>
                    <Text style={[s.pts, { color: r.points < 0 ? colors.dangerText : colors.successText }]}>{signed(r.points)}</Text>
                  </Pressable>
                );
              })}
              {grade.adjustments.map((a, i) => (
                <View key={`adj${i}`} style={[s.rItem, s.rTop]}>
                  <Ionicons name="pin-outline" size={18} color={colors.textDim} />
                  <Text style={[type.small, { flex: 1, color: colors.text }]}>{a.reason}</Text>
                  <Text style={[s.pts, { color: a.points < 0 ? colors.dangerText : colors.successText }]}>{signed(a.points)}</Text>
                </View>
              ))}
            </View>
            {grade.feedbackMd ? (
              <>
                <Text style={s.label}>FEEDBACK FOR THE STUDENT</Text>
                <View style={s.fb}><Markdown text={grade.feedbackMd} size="sm" tight /></View>
              </>
            ) : null}
            {allDone ? (
              <View style={s.done} testID="grade-all-done">
                <Ionicons name="checkmark-done" size={22} color={colors.successText} />
                <Text style={[type.body, { flex: 1 }]}>Everything is reviewed. Export the grades or each student's feedback.</Text>
              </View>
            ) : null}
          </ScrollView>
          <View style={[s.footer, { paddingBottom: insets.bottom + space(3) }]}>
            <Button title="Regrade" kind="secondary" icon="sparkles-outline" onPress={() => void regrade()} busy={busy === "regrade"} disabled={!!busy || blank} style={{ flex: 0.8 }} testID="grade-regrade" />
            {allDone ? (
              <Button title="Export CSV" icon="download-outline" onPress={() => void exportCsv()} busy={busy === "export"} disabled={!!busy} style={{ flex: 1.2 }} testID="grade-export-csv" />
            ) : (
              <Button title={isApproved(item.status) && approvalStatus(grade.appliedItems, applied) === "approved" ? "Next" : "Approve & next"} icon="checkmark"
                onPress={() => (isApproved(item.status) && approvalStatus(grade.appliedItems, applied) === "approved" ? setAt(Math.max(0, nextToReview(queue, (at ?? 0) + 1))) : void approve())}
                busy={busy === "approve"} disabled={!!busy} style={{ flex: 1.2 }} testID="grade-approve" />
            )}
          </View>
        </>
      )}
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  nav: { flexDirection: "row", alignItems: "center", paddingHorizontal: space(4), paddingVertical: space(3) },
  navBtn: { width: 36, height: 36, borderRadius: 999, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface },
  prompt: { padding: space(3), borderRadius: radius.md, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  scoreRow: { flexDirection: "row", alignItems: "center", gap: space(4), marginTop: space(4) },
  label: { ...type.tiny, marginTop: space(5), marginBottom: space(2) },
  rubric: { borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, paddingHorizontal: space(3) },
  rItem: { flexDirection: "row", alignItems: "center", gap: space(3), paddingVertical: space(3), minHeight: 52 },
  rDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  rTop: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  check: { width: 24, height: 24, borderRadius: 8, borderWidth: 1.5, borderColor: colors.borderStrong, alignItems: "center", justifyContent: "center" },
  pts: { fontWeight: "600", fontSize: 15, minWidth: 30, textAlign: "right" },
  fb: { padding: space(3), borderRadius: radius.md, backgroundColor: colors.hover },
  done: { flexDirection: "row", alignItems: "center", gap: space(3), marginTop: space(5), padding: space(4), borderRadius: radius.lg, backgroundColor: colors.successSoft },
  footer: { flexDirection: "row", gap: space(2), paddingHorizontal: space(5), paddingTop: space(3), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, backgroundColor: colors.bg },
}));
