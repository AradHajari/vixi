// Study set hub: Notes · Cards · Quizzes · Tests · Plan, with "Ask Vixi" opening a chat about this set.
import type { StudySetDetail } from "@hermes/protocol";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { Badge, EmptyNote, ErrorState, Group, k, LearnHeader, ListRow, Loading, PillButton, Section, shortDate, ToolTile } from "@/components/learn/kit";
import { PlanTimeline } from "@/components/learn/Plan";
import { Button, Segmented } from "@/components/ui";
import { edu, useEdu } from "@/lib/learn/api";
import { colors, space, type } from "@/theme";

type Tab = "notes" | "cards" | "quizzes" | "tests" | "plan";
const TABS: Array<{ value: Tab; label: string }> = [
  { value: "notes", label: "Notes" }, { value: "cards", label: "Cards" }, { value: "quizzes", label: "Quizzes" }, { value: "tests", label: "Tests" }, { value: "plan", label: "Plan" },
];

export default function SetScreen() {
  const { id, tab: initialTab } = useLocalSearchParams<{ id: string; tab?: Tab }>();
  const router = useRouter();
  const [tab, setTab] = useState<Tab>(TABS.some((t) => t.value === initialTab) ? initialTab! : "cards");
  const set = useEdu<StudySetDetail>(() => edu.set(id), [id]);
  const st = set.data;
  const ask = () => router.push(`/session/new?setId=${id}`);

  return (
    <View style={k.screen}>
      <LearnHeader title={st ? `${st.emoji ? `${st.emoji} ` : ""}${st.title}` : "Study set"} subtitle={st ? [st.subject, `${st.sources.length} source${st.sources.length === 1 ? "" : "s"}`].filter(Boolean).join(" · ") : null}
        testID="set-title" right={<PillButton icon="chatbubble-ellipses-outline" label="Ask Vixi" tone="tutor" onPress={ask} testID="set-ask-tuti" />} />
      {!st ? (set.loading ? <Loading /> : <ErrorState message={set.error ?? "Couldn't open this set."} onRetry={() => void set.reload()} />) : (
        <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={[k.body, { paddingTop: space(4) }]}>
          <Segmented value={tab} options={TABS} onChange={setTab} testID="set-tab" />
          {tab === "notes" ? <NotesTab st={st} /> : null}
          {tab === "cards" ? <CardsTab st={st} /> : null}
          {tab === "quizzes" ? <QuizTab st={st} mode="practice" /> : null}
          {tab === "tests" ? <QuizTab st={st} mode="test" /> : null}
          {tab === "plan" ? <PlanTab st={st} /> : null}
        </ScrollView>
      )}
    </View>
  );
}

function NotesTab({ st }: { st: StudySetDetail }) {
  const router = useRouter();
  return (
    <>
      <Section title="Notes">
        {st.notes.length ? (
          <Group>
            {st.notes.map((n, i) => (
              <ListRow key={n.id} last={i === st.notes.length - 1} lead={<ToolTile tool="notes" />} title={n.title}
                subtitle={`${n.depth[0]!.toUpperCase()}${n.depth.slice(1)} · ${n.citations.length} citation${n.citations.length === 1 ? "" : "s"}`}
                onPress={() => router.push(`/learn/notes/${n.id}`)} testID={`set-notes-${i}`} />
            ))}
          </Group>
        ) : <EmptyNote icon="document-text-outline" title="No notes yet" body="Ask Vixi to write notes from your sources." />}
      </Section>
      <Section title="Sources">
        <Group>
          {st.sources.map((src, i) => (
            <ListRow key={src.id} last={i === st.sources.length - 1} lead={<ToolTile tool="capture" icon={src.kind === "url" || src.kind === "youtube" ? "link-outline" : "document-outline"} size={34} />}
              title={src.title} subtitle={[src.kind === "file" ? "File" : src.kind === "url" ? "Web page" : src.kind, src.pages ? `${src.pages} pages` : null].filter(Boolean).join(" · ")}
              right={src.status === "ready" ? undefined : <Badge label={src.status === "pending" ? "Reading…" : "Error"} tone={src.status === "pending" ? "plain" : "bad"} />} />
          ))}
        </Group>
      </Section>
    </>
  );
}

function CardsTab({ st }: { st: StudySetDetail }) {
  const router = useRouter();
  const due = st.counts?.dueCards ?? 0;
  return (
    <Section title="Flashcards" right={due ? <Badge label={`${due} due`} tone="info" /> : undefined}>
      {st.decks.length ? (
        <>
          <Group>
            {st.decks.map((d, i) => (
              <ListRow key={d.id} last={i === st.decks.length - 1} lead={<ToolTile tool="cards" />} title={d.title}
                subtitle={`${d.cardCount} cards${d.description ? ` · ${d.description}` : ""}`} onPress={() => router.push(`/learn/review?deckId=${d.id}`)} testID={`set-deck-${i}`} />
            ))}
          </Group>
          {st.decks.length === 1 ? (
            <Button title={due ? `Review ${due} due card${due === 1 ? "" : "s"}` : "Practice the deck"} icon="play" onPress={() => router.push(`/learn/review?deckId=${st.decks[0]!.id}`)}
              style={{ marginTop: space(4) }} testID="set-review" />
          ) : null}
        </>
      ) : <EmptyNote icon="albums-outline" title="No flashcards yet" body="Ask Vixi: “make flashcards from my notes”." />}
    </Section>
  );
}

function QuizTab({ st, mode }: { st: StudySetDetail; mode: "practice" | "test" }) {
  const router = useRouter();
  const list = st.quizzes.filter((q) => q.mode === mode);
  return (
    <Section title={mode === "test" ? "Practice tests" : "Quizzes"}>
      {list.length ? (
        <Group>
          {list.map((q, i) => (
            <ListRow key={q.id} last={i === list.length - 1} lead={<ToolTile tool={mode === "test" ? "test" : "quiz"} />} title={q.title}
              subtitle={[`${q.questionCount} questions`, q.timeLimitSec ? `${Math.round(q.timeLimitSec / 60)} min` : null, q.examFormat].filter(Boolean).join(" · ")}
              onPress={() => router.push(`/learn/quiz/${q.id}`)} testID={`set-${mode}-${i}`} />
          ))}
        </Group>
      ) : (
        <EmptyNote icon={mode === "test" ? "timer-outline" : "checkmark-done-outline"} title={mode === "test" ? "No practice tests yet" : "No quizzes yet"}
          body={mode === "test" ? "Ask Vixi for a timed practice test in your exam's format." : "Ask Vixi to quiz you on this set."}
          action={<Button title="Ask Vixi" kind="secondary" style={{ height: 40 }} onPress={() => router.push(`/session/new?setId=${st.id}&mode=${mode === "test" ? "cram" : "explain"}`)} />} />
      )}
    </Section>
  );
}

function PlanTab({ st }: { st: StudySetDetail }) {
  const router = useRouter();
  const plan = st.plans[0];
  if (!plan) return <Section title="Study plan"><EmptyNote icon="calendar-outline" title="No plan yet" body="Tell Vixi your exam date and it will plan sessions for you." /></Section>;
  return (
    <Section title={plan.title} right={<Text style={[type.small, { color: colors.accent, fontWeight: "600" }]} onPress={() => router.push(`/learn/plan/${plan.id}`)} testID="set-plan-open">Open</Text>}>
      {plan.examAt ? <Text style={[type.small, { marginBottom: space(3) }]}>{`Exam ${shortDate(plan.examAt)}`}</Text> : null}
      <PlanTimeline plan={plan} compact />
    </Section>
  );
}

