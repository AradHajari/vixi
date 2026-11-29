// Notes: the body with math, its citations, and export to PDF.
import type { Notes } from "@hermes/protocol";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, ScrollView, Text, View } from "react-native";
import { ErrorState, IconButton, k, LearnHeader, Loading, Section } from "@/components/learn/kit";
import { Markdown } from "@/components/Markdown";
import { edu, errorText, exportPdf, useEdu } from "@/lib/learn/api";
import { space, type } from "@/theme";

export default function NotesScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const notes = useEdu<Notes>(() => edu.notes(id), [id]);
  const [busy, setBusy] = useState(false);
  const n = notes.data;
  const pdf = async () => {
    setBusy(true);
    try { await exportPdf("notes", id, { title: n?.title }); } catch (e) { Alert.alert("Couldn't export", errorText(e)); } finally { setBusy(false); }
  };
  return (
    <View style={k.screen}>
      <LearnHeader title={n?.title ?? "Notes"} subtitle={n ? `${n.depth[0]!.toUpperCase()}${n.depth.slice(1)} notes` : null} testID="notes-title"
        right={<IconButton icon="share-outline" label="Export PDF" onPress={() => void pdf()} busy={busy} testID="notes-export" />} />
      {!n ? (notes.loading ? <Loading /> : <ErrorState message={notes.error ?? "Couldn't open these notes."} onRetry={() => void notes.reload()} />) : (
        <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={[k.body, { paddingTop: space(4) }]} testID="notes-body">
          <Markdown text={n.bodyMd} />
          {n.citations.length ? (
            <Section title="Sources">
              {n.citations.map((c, i) => (
                <Text key={i} style={[type.small, { marginBottom: space(2) }]}>{`[${i + 1}] ${c.page ? `p. ${c.page}` : "Source"}${c.quote ? `: “${c.quote}”` : ""}`}</Text>
              ))}
            </Section>
          ) : null}
        </ScrollView>
      )}
    </View>
  );
}
