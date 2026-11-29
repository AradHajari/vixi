// Spaces search: permission-filtered results across the spaces you can open, optionally narrowed to one space.
import { Ionicons } from "@expo/vector-icons";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from "react-native";
import { FilterRow, PageTitle, SearchField, Stagger, useScrolled } from "@/components/ui";
import { Card, Chip, EmptyState, ErrorText, Header, Loading, openDoc, Screen, T } from "@/components/work/ui";
import { colors, space, type } from "@/theme";
import { ago, type SearchResult, type Space } from "@/lib/work";
import { work } from "@/lib/workStore";

export default function Spaces() {
  const { scrolled, scrollProps } = useScrolled();
  const [spaces, setSpaces] = useState<Space[] | null>(null);
  const [only, setOnly] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { work.spaces().then(setSpaces).catch(() => setSpaces([])); }, []);

  const search = async (text = q, sp = only) => {
    if (!text.trim()) return;
    setBusy(true); setErr(null);
    try { setResults(await work.search(text.trim(), sp ? [sp] : undefined)); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  return (
    <Screen testID="work-spaces">
      <Header back title="Search spaces" scrolled={scrolled} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView {...scrollProps} contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: space(16) }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
          <PageTitle title="Search spaces" lead={spaces ? `${spaces.length} space${spaces.length === 1 ? "" : "s"} you can open` : " "} />
          <SearchField testID="spaces-input" placeholder="Search documents" value={q} onChangeText={setQ} onSubmitEditing={() => void search()} autoFocus style={{ marginTop: space(4) }} />
          {spaces?.length ? (
            <FilterRow style={{ marginTop: space(3), marginHorizontal: -space(4) }}>
              <Chip label="All spaces" tone={only === null ? "accent" : "dim"} onPress={() => { setOnly(null); void search(q, null); }} testID="spaces-filter-all" />
              {spaces.map((sp) => (
                <Chip key={sp.id} label={sp.name} tone={only === sp.id ? "accent" : "dim"} icon={sp.kind === "restricted" ? "lock-closed" : sp.kind === "personal" ? "person" : undefined}
                  onPress={() => { setOnly(sp.id); void search(q, sp.id); }} testID={`spaces-filter-${sp.id}`} />
              ))}
            </FilterRow>
          ) : null}
          <ErrorText>{err}</ErrorText>
          {busy ? <View style={{ marginTop: space(4) }} accessibilityLabel="Searching…"><Loading n={3} /></View> : null}
          {results && !busy ? (
            results.length ? (
              <View style={{ marginTop: space(4), gap: space(3) }}>
                {results.map((r, i) => (
                  <Stagger key={`${r.documentId}-${r.chunkId}`} i={i}>
                    <Card onPress={r.url ? () => openDoc(r.url) : undefined} testID={`spaces-result-${i}`} label={`${r.title}. ${r.space}`}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
                        <Text style={[type.heading, { flex: 1 }]} numberOfLines={1}>{r.title}</Text>
                        {r.url ? <Ionicons name="open-outline" size={16} color={colors.textFaint} /> : null}
                      </View>
                      <Text style={[type.ui, { color: colors.textDim, marginVertical: space(1) }]} numberOfLines={3}>{r.snippet}</Text>
                      <T kind="faint" numberOfLines={1}>{[r.space, r.owner, r.updatedAt ? `updated ${ago(r.updatedAt)}` : null].filter(Boolean).join(" · ")}</T>
                    </Card>
                  </Stagger>
                ))}
              </View>
            ) : <EmptyState icon="search-outline" title="Nothing found" body="Only documents you're allowed to open are searched. Try other words, or ask the company." />
          ) : null}
          {!results && !busy ? <T kind="faint" style={{ marginTop: space(6), color: colors.textDim }}>Results only include documents shared to a space you're in and that you can open in the source app.</T> : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
