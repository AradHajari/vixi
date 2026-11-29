// An assignment. Students: instructions and questions, submit with the camera, then (after release) feedback with
// page pins per question and a regrade request. Teachers: submissions, "Grade with Vixi", review queue, release.
import type { Assignment, EduClass, GradingJob, RubricItem, Submission } from "@hermes/protocol";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, dueLabel, ErrorState, Group, k, LearnHeader, ListRow, Loading, ProgressBar, Section, ToolTile, type Tone } from "@/components/learn/kit";
import { PageImage } from "@/components/learn/PageImage";
import { Markdown } from "@/components/Markdown";
import { Button } from "@/components/ui";
import { edu, errorText, exportPdf, useEdu } from "@/lib/learn/api";
import { gradingQueue, pinsForPage, reviewedCount } from "@/lib/learn/grading";
import { pts } from "@/lib/learn/quiz";
import { colors, radius, space, type, themed } from "@/theme";

interface Data { a: Assignment; c: EduClass; subs: Submission[]; rubric: RubricItem[] }

const SUB_STATUS: Record<Submission["status"], { label: string; tone: Tone }> = {
  missing: { label: "Missing", tone: "bad" }, submitted: { label: "Submitted", tone: "plain" }, grading: { label: "Grading…", tone: "info" },
  graded: { label: "AI graded", tone: "warn" }, reviewed: { label: "Reviewed", tone: "info" }, released: { label: "Released", tone: "ok" }, returned: { label: "Returned", tone: "ok" },
};

export default function AssignmentScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const data = useEdu<Data>(async () => {
    const a = await edu.assignment(id);
    // A personal grading batch (no class) has no assignment page: it opens in the review queue (learn/grade).
    if (!a.classId) throw new Error("This is a personal grading batch. Open it from its card in the chat.");
    const c = await edu.class(a.classId);
    const teacher = c.role !== "student";
    // Students can read the rubric once their work is released (deduction labels and pins).
    const [subs, rubric] = await Promise.all([edu.submissions(id).catch(() => [] as Submission[]), edu.rubric(id).catch(() => [] as RubricItem[])]);
    // Students: the full released view (pages with signed URLs, grades) comes from GET /edu/submissions/:id.
    const mine = !teacher && subs[0] ? [await edu.submission(subs[0].id)] : subs;
    return { a, c, subs: mine, rubric };
  }, [id]);
  const d = data.data;
  return (
    <View style={k.screen}>
      <LearnHeader title={d?.a.title ?? "Assignment"} subtitle={d ? `${d.c.name} · ${dueLabel(d.a.dueAt)}` : null} testID="assignment-title" />
      {!d ? (data.loading ? <Loading /> : <ErrorState message={data.error ?? "Couldn't open this assignment."} onRetry={() => void data.reload()} />)
        : d.c.role === "student" ? <StudentView d={d} reload={() => void data.reload()} /> : <TeacherView d={d} reload={() => void data.reload()} />}
    </View>
  );
}

// ── student ───────────────────────────────────────────────────────────────────
function StudentView({ d, reload }: { d: Data; reload: () => void }) {
  const router = useRouter();
  const sub = d.subs[0] ?? null;
  const released = sub && (sub.status === "released" || sub.status === "returned");
  const [regradeQ, setRegradeQ] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const pdf = async () => {
    if (!sub) return;
    setExporting(true);
    try { await exportPdf("feedback", sub.id, { title: d.a.title }); } catch (e) { Alert.alert("Couldn't export", errorText(e)); } finally { setExporting(false); }
  };
  return (
    <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={[k.body, { paddingTop: space(4) }]} testID="assignment-student">
      {released && sub ? (
        <View style={s.scoreCard} testID="feedback-total">
          <Text style={type.small}>Your score</Text>
          <Text style={s.score}>{`${pts(sub.total ?? 0)}`}<Text style={s.scoreMax}>{` / ${pts(d.a.points)}`}</Text></Text>
          <ProgressBar value={d.a.points ? (sub.total ?? 0) / d.a.points : 0} color={colors.success} height={6} style={{ marginTop: space(3) }} />
          <Button title="Export feedback PDF" kind="secondary" icon="download-outline" busy={exporting} onPress={() => void pdf()} style={{ marginTop: space(4), height: 42 }} testID="feedback-export" />
        </View>
      ) : (
        <View style={s.statusCard}>
          <ToolTile tool="capture" icon={sub ? "checkmark-done-outline" : "camera-outline"} size={44} />
          <View style={{ flex: 1 }}>
            <Text style={[type.body, { fontWeight: "600" }]}>{sub ? "Submitted" : d.a.kind === "quiz" ? "Online quiz" : "Not submitted yet"}</Text>
            <Text style={type.small}>{sub ? "Your teacher will release feedback after reviewing it." : `${dueLabel(d.a.dueAt)} · ${pts(d.a.points)} points`}</Text>
          </View>
        </View>
      )}
      {!released && d.a.status === "published" ? (
        d.a.kind === "quiz" && d.a.quizId
          ? <Button title="Start quiz" icon="play" onPress={() => router.push(`/learn/quiz/${d.a.quizId}`)} style={{ marginTop: space(4) }} testID="assignment-start-quiz" />
          : <Button title={sub ? "Submit again" : "Submit with camera"} icon="camera" kind={sub ? "secondary" : "primary"} onPress={() => router.push(`/learn/submit/${d.a.id}`)} style={{ marginTop: space(4) }} testID="assignment-submit" />
      ) : null}
      {!released ? (
        <Button title="Ask Vixi for a hint" kind="ghost" icon="chatbubble-ellipses-outline" onPress={() => router.push(`/session/new?assignmentId=${d.a.id}`)} style={{ marginTop: space(2) }} />
      ) : null}
      {d.a.instructionsMd ? <Section title="Instructions"><Markdown text={d.a.instructionsMd} /></Section> : null}
      <Section title={released ? "Feedback by question" : "Questions"}>
        {d.a.questions.map((q) => {
          const g = released ? sub?.grades?.find((x) => x.questionId === q.id) : undefined;
          const pageIdx = sub?.pages.findIndex((p) => p.questionIds.includes(q.id)) ?? -1;
          const page = released && sub ? sub.pages[pageIdx >= 0 ? pageIdx : 0] : undefined;
          const pins = page && g ? pinsForPage((pageIdx >= 0 ? pageIdx : 0) + 1, d.a.questions, [g], d.rubric) : [];
          return (
            <View key={q.id} style={s.q} testID={`assignment-q-${q.label}`}>
              <View style={s.qHead}>
                <Text style={s.qLabel}>{`Question ${q.label}`}</Text>
                {g ? <Badge label={`${pts(g.score ?? 0)} / ${pts(q.points)}`} tone={(g.score ?? 0) >= q.points ? "ok" : (g.score ?? 0) > 0 ? "warn" : "bad"} testID={`feedback-score-${q.label}`} />
                  : <Text style={type.small}>{`${pts(q.points)} pts`}</Text>}
              </View>
              <Markdown text={q.prompt_md} size="sm" />
              {g ? (
                <>
                  {page ? <PageImage uri={page.url} w={page.w} h={page.h} pins={pins} testID={`feedback-page-${q.label}`} /> : null}
                  {g.adjustments.length ? g.adjustments.map((a, i) => (
                    <Text key={i} style={[type.small, { marginTop: space(2) }]}>{`${a.points > 0 ? "+" : "−"}${Math.abs(a.points)} · ${a.reason}`}</Text>
                  )) : null}
                  {g.feedbackMd ? <View style={s.fb}><Markdown text={g.feedbackMd} size="sm" tight /></View> : null}
                  <Pressable onPress={() => setRegradeQ(q.id)} hitSlop={6} testID={`regrade-${q.label}`} style={{ marginTop: space(3) }}>
                    <Text style={s.link}>Request a regrade</Text>
                  </Pressable>
                </>
              ) : null}
            </View>
          );
        })}
      </Section>
      {sub && regradeQ ? <RegradeSheet submissionId={sub.id} questionId={regradeQ} label={d.a.questions.find((q) => q.id === regradeQ)?.label ?? ""} onClose={(sent) => { setRegradeQ(null); if (sent) reload(); }} /> : null}
    </ScrollView>
  );
}

function RegradeSheet({ submissionId, questionId, label, onClose }: { submissionId: string; questionId: string; label: string; onClose: (sent: boolean) => void }) {
  const insets = useSafeAreaInsets();
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    try {
      await edu.requestRegrade(submissionId, { questionId, message: msg.trim() });
      Alert.alert("Regrade requested", "Your teacher will take another look.");
      onClose(true);
    } catch (e) { Alert.alert("Couldn't send", errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal transparent animationType="slide" visible onRequestClose={() => onClose(false)}>
      <Pressable style={s.scrim} onPress={() => onClose(false)} />
      <View style={[s.sheet, { paddingBottom: insets.bottom + space(4) }]} testID="regrade-sheet">
        <Text style={type.heading}>{`Regrade question ${label}`}</Text>
        <Text style={[type.small, { marginTop: space(1) }]}>Say what you think was missed. Your teacher sees your note and your page.</Text>
        <TextInput value={msg} onChangeText={setMsg} multiline placeholder="e.g. I wrote −1 for the intercept on line 2." placeholderTextColor={colors.textFaint}
          style={s.note} testID="regrade-message" autoFocus />
        <Button title="Send request" onPress={() => void send()} busy={busy} disabled={msg.trim().length < 3} testID="regrade-send" />
      </View>
    </Modal>
  );
}

// ── teacher ───────────────────────────────────────────────────────────────────
function TeacherView({ d, reload }: { d: Data; reload: () => void }) {
  const router = useRouter();
  const [job, setJob] = useState<GradingJob | null>(null);
  const [releasing, setReleasing] = useState(false);
  const real = d.subs.filter((x) => x.status !== "missing");
  const waiting = real.filter((x) => x.status === "submitted").length;
  const queue = gradingQueue(d.a.questions, d.subs);
  const reviewed = d.subs.filter((x) => x.status === "reviewed").length;
  const released = d.subs.filter((x) => x.status === "released" || x.status === "returned").length;

  useEffect(() => {
    if (!job || job.status === "done" || job.status === "failed" || job.status === "cancelled") return;
    const t = setTimeout(() => { edu.gradingJob(job.id).then((j) => { setJob(j); if (j.status === "done") reload(); }, () => undefined); }, 700);
    return () => clearTimeout(t);
  }, [job, reload]);

  const grade = async () => {
    try { setJob(await edu.grade(d.a.id)); } catch (e) { Alert.alert("Couldn't start grading", errorText(e)); }
  };
  const release = () => Alert.alert(`Release ${reviewed} grade${reviewed === 1 ? "" : "s"}?`, "Students see their scores, pins and feedback. Unreviewed work stays hidden.", [
    { text: "Cancel", style: "cancel" },
    { text: "Release", onPress: () => void (async () => {
      setReleasing(true);
      try { const r = await edu.release(d.a.id); Alert.alert("Released", `${r.released.length} student${r.released.length === 1 ? "" : "s"} can now see their feedback.`); reload(); }
      catch (e) { Alert.alert("Couldn't release", errorText(e)); } finally { setReleasing(false); }
    })() },
  ]);
  const running = job && (job.status === "queued" || job.status === "running");
  return (
    <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={[k.body, { paddingTop: space(4) }]} testID="assignment-teacher">
      <View style={s.stats}>
        <Stat n={real.length} of={d.subs.length} label="submitted" />
        <Stat n={reviewedCount(queue)} of={queue.length} label="answers reviewed" />
        <Stat n={released} of={real.length} label="released" />
      </View>
      {running ? (
        <View style={s.job} testID="grading-progress">
          <Text style={[type.body, { fontWeight: "600" }]}>{`Vixi is grading… ${job.done} of ${job.total}`}</Text>
          <ProgressBar value={job.total ? job.done / job.total : 0} color={colors.accent} style={{ marginTop: space(2) }} />
        </View>
      ) : waiting ? (
        <Button title={`Grade ${waiting} with Vixi`} icon="sparkles" onPress={() => void grade()} style={{ marginTop: space(4) }} testID="assignment-grade" />
      ) : null}
      {queue.length ? (
        <Button title={queue.every((x) => x.status === "approved" || x.status === "edited") ? "Review grades again" : "Review grades"} icon="checkmark-done" kind={waiting && !running ? "secondary" : "primary"}
          onPress={() => router.push(`/learn/grade/${d.a.id}`)} style={{ marginTop: space(3) }} testID="assignment-review" />
      ) : null}
      {reviewed ? <Button title={`Release ${reviewed} to students`} icon="send" kind="secondary" busy={releasing} onPress={release} style={{ marginTop: space(3) }} testID="assignment-release" /> : null}
      <Text style={[type.small, { marginTop: space(3) }]}>Every AI grade is a draft until you approve it. Students see nothing before you release.</Text>
      <Section title="Submissions">
        <Group>
          {d.subs.map((x, i) => (
            <ListRow key={x.id} last={i === d.subs.length - 1} title={x.studentName}
              subtitle={x.status === "missing" ? "Nothing yet" : `${x.pages.length} page${x.pages.length === 1 ? "" : "s"}${x.late ? " · late" : ""}${x.total !== null ? ` · ${pts(x.total)}/${pts(d.a.points)}` : ""}`}
              lead={<View style={s.avatar}><Text style={s.avatarText}>{x.studentName.split(" ").map((p) => p[0]).join("").slice(0, 2)}</Text></View>}
              right={<Badge label={SUB_STATUS[x.status].label} tone={SUB_STATUS[x.status].tone} />}
              onPress={x.grades?.length && x.status !== "submitted" && x.status !== "missing" ? () => router.push(`/learn/grade/${d.a.id}?submission=${x.id}`) : undefined}
              testID={`submission-${i}`} />
          ))}
        </Group>
      </Section>
    </ScrollView>
  );
}

function Stat({ n, of, label }: { n: number; of: number; label: string }) {
  return (
    <View style={s.stat}>
      <Text style={s.statN}>{n}<Text style={s.statOf}>{` / ${of}`}</Text></Text>
      <Text style={type.small} numberOfLines={1}>{label}</Text>
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  scoreCard: { padding: space(5), borderRadius: radius.xl, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  score: { color: colors.text, fontSize: 28, fontWeight: "600", letterSpacing: -1, marginTop: 2 },
  scoreMax: { color: colors.textDim, fontSize: 20, fontWeight: "600" },
  statusCard: { flexDirection: "row", alignItems: "center", gap: space(3), padding: space(4), borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  q: { padding: space(4), borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, marginBottom: space(3) },
  qHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: space(2) },
  qLabel: { ...type.tiny, color: colors.textDim },
  fb: { marginTop: space(3), padding: space(3), borderRadius: radius.md, backgroundColor: colors.hover },
  link: { color: colors.accent, fontWeight: "600" },
  scrim: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.overlay },
  sheet: { position: "absolute", left: 0, right: 0, bottom: 0, padding: space(5), gap: space(3), borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, backgroundColor: colors.surface },
  note: { minHeight: 110, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, color: colors.text, padding: space(3), fontSize: 16, textAlignVertical: "top" },
  stats: { flexDirection: "row", gap: space(2) },
  stat: { flex: 1, padding: space(3), borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  statN: { color: colors.text, fontSize: 20, fontWeight: "600" },
  statOf: { color: colors.textFaint, fontSize: 14, fontWeight: "600" },
  job: { marginTop: space(4), padding: space(4), borderRadius: radius.lg, backgroundColor: colors.accentSoft },
  avatar: { width: 36, height: 36, borderRadius: 999, backgroundColor: colors.hover, alignItems: "center", justifyContent: "center" },
  avatarText: { color: colors.textDim, fontWeight: "600", fontSize: 13 },
}));
