// A class: students see its assignments; teachers also get the join code and work to grade.
import type { Assignment, EduClass } from "@hermes/protocol";
import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { Badge, dueLabel, EmptyNote, ErrorState, Group, k, LearnHeader, ListRow, Loading, PillButton, Section, ToolTile } from "@/components/learn/kit";
import { Press, tap } from "@/components/ui";
import { edu, useEdu } from "@/lib/learn/api";
import { colors, radius, space, type, themed } from "@/theme";

export default function ClassScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const data = useEdu<{ c: EduClass; as: Assignment[] }>(async () => {
    const [c, as] = await Promise.all([edu.class(id), edu.assignments(id)]);
    return { c, as };
  }, [id]);
  const d = data.data;
  const teacher = d && d.c.role !== "student";
  return (
    <View style={k.screen}>
      <LearnHeader title={d?.c.name ?? "Class"} subtitle={d ? [d.c.subject, d.c.section, d.c.gradeLevel ? `Grade ${d.c.gradeLevel}` : null].filter(Boolean).join(" · ") : null} testID="class-title"
        right={d && !teacher ? <PillButton icon="chatbubble-ellipses-outline" label="Ask Vixi" tone="tutor" onPress={() => router.push(`/session/new?classId=${id}`)} testID="class-ask" /> : null} />
      {!d ? (data.loading ? <Loading /> : <ErrorState message={data.error ?? "Couldn't open this class."} onRetry={() => void data.reload()} />) : (
        <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={[k.body, { paddingTop: space(2) }]}>
          {teacher ? (
            <View style={s.stats}>
              <Stat n={d.c.counts?.students ?? 0} label="students" />
              <Stat n={d.c.counts?.assignments ?? 0} label="assignments" />
              <Stat n={d.c.counts?.toGrade ?? 0} label="to review" tone={d.c.counts?.toGrade ? colors.warnText : undefined} />
            </View>
          ) : null}
          {teacher && d.c.joinCode ? (
            <Press onPress={() => { tap(); void Clipboard.setStringAsync(d.c.joinCode!); }} accessibilityLabel="Copy join code" testID="class-code">
              <View style={s.code}>
                <View style={{ flex: 1 }}>
                  <Text style={type.small}>Join code · tap to copy</Text>
                  <Text style={s.codeText}>{`${d.c.joinCode.slice(0, 4)} ${d.c.joinCode.slice(4)}`}</Text>
                </View>
                <Badge label={d.c.joinEnabled ? "Open" : "Closed"} tone={d.c.joinEnabled ? "ok" : "plain"} />
              </View>
            </Press>
          ) : null}
          {!teacher && d.c.policy.tutorMode !== "student_choice" ? (
            <Text style={[type.small, { marginTop: space(4) }]}>{`Vixi uses ${d.c.policy.tutorMode} mode in this class${d.c.policy.allowFinalAnswers ? "" : " and gives hints, not final answers"}.`}</Text>
          ) : null}
          <Section title="Assignments">
            {d.as.length ? (
              <Group>
                {d.as.map((a, i) => (
                  <ListRow key={a.id} last={i === d.as.length - 1} lead={<ToolTile tool={teacher ? "grading" : a.kind === "quiz" ? "quiz" : "capture"} icon={teacher ? undefined : a.kind === "quiz" ? undefined : "document-attach-outline"} />}
                    title={a.title} subtitle={`${dueLabel(a.dueAt)} · ${a.points} pts · ${a.kind === "quiz" ? "Online quiz" : a.kind === "essay" ? "Essay" : "Written work"}`}
                    right={a.status === "draft" ? <Badge label="Draft" /> : undefined}
                    onPress={() => router.push(`/learn/assignment/${a.id}`)} testID={`class-assignment-${i}`} />
                ))}
              </Group>
            ) : <EmptyNote icon="documents-outline" title="No assignments yet" body={teacher ? "Ask Vixi to build one from a prompt or a PDF." : "Your teacher hasn't posted any work yet."} />}
          </Section>
        </ScrollView>
      )}
    </View>
  );
}

function Stat({ n, label, tone }: { n: number; label: string; tone?: string }) {
  return (
    <View style={s.stat}>
      <Text style={[s.statN, tone ? { color: tone } : null]}>{n}</Text>
      <Text style={type.small}>{label}</Text>
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  stats: { flexDirection: "row", gap: space(2), marginTop: space(4) },
  stat: { flex: 1, padding: space(3), borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  statN: { color: colors.text, fontSize: 24, fontWeight: "600" },
  code: { flexDirection: "row", alignItems: "center", marginTop: space(3), padding: space(4), borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  codeText: { color: colors.text, fontSize: 24, fontWeight: "600", letterSpacing: 3, marginTop: 2, fontVariant: ["tabular-nums"] },
}));
