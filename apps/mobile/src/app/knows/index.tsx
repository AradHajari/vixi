// Settings → What Vixi knows: the memory tree and the skills tree, shown as they really are on the instance
// (path = position). Tap a row to drill in. API: docs/handoffs/knowledge-api-2026-10-29.md. Web: knows-page.tsx.
import { factForYou } from "@hermes/protocol";
import type { MemoryOverview, MemorySearchResult, ResetScope, SkillNode } from "@hermes/client";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, RefreshControl, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AddFactSheet, ArchiveSheet, LoadState, SkillRow, attempt, knowsError, pickExportFile, shareText, useKnowsLoad } from "@/components/Knows";
import { ReviewOffer, ReviewSheet, useMemoryReview } from "@/components/MemoryReview";
import { ScreenHeader } from "@/components/ScreenHeader";
import { Button, Card, Empty, Field, IconTile, PageTitle, Pill, Row, SearchField, SectionTitle, Segmented, SheetOption, SkeletonRows, Stagger, Toggle, useScrolled } from "@/components/ui";
import { hermes } from "@/lib/hermes";
import { trf } from "@/i18n";
import { RESET_WORD, allPaths, exportFileName, factCount, filterTree, memoryRoute, resetConfirmed, skillRoute } from "@/lib/knows";
import { colors, space, type } from "@/theme";

type Tab = "memory" | "skills";
const TITLE = "What Vixi knows";

export default function KnowsScreen() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ tab?: string }>();
  const [tab, setTab] = useState<Tab>(params.tab === "skills" ? "skills" : "memory");
  // The switcher scrolls with the page, under the large title.
  const tabs = (
    <View style={{ marginTop: space(2) }}>
      <Segmented<Tab> testID="knows-tabs" value={tab} onChange={setTab} options={[{ value: "memory", label: "Memory" }, { value: "skills", label: "Skills" }]} />
    </View>
  );
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {tab === "memory" ? <MemorySection bottom={insets.bottom} tabs={tabs} /> : <SkillsSection bottom={insets.bottom} tabs={tabs} />}
    </View>
  );
}

function MemorySection({ bottom, tabs }: { bottom: number; tabs: ReactNode }) {
  const router = useRouter();
  const { scrolled, scrollProps } = useScrolled();
  const mem = useKnowsLoad<MemoryOverview>(() => hermes.memory(), []);
  const [refreshing, setRefreshing] = useState(false);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<MemorySearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const review = useMemoryReview();
  const [reviewOpen, setReviewOpen] = useState(false);
  const first = useRef(true);
  // Back from a node screen: refresh quietly (counts may have changed).
  useFocusEffect(useCallback(() => { if (first.current) { first.current = false; return; } void mem.reload(true); }, [mem.reload]));

  useEffect(() => {
    const needle = q.trim();
    if (!needle) { setResults(null); return; }
    let live = true;
    const t = setTimeout(async () => {
      setSearching(true);
      try { const r = await hermes.memorySearch(needle); if (live) setResults(r.results); }
      catch { if (live) setResults([]); }
      finally { if (live) setSearching(false); }
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [q]);

  const paths = useMemo(() => allPaths(mem.data?.tree ?? []), [mem.data]);
  const doExport = async (format: "md" | "json") => {
    setBusy(format);
    try {
      const res = await hermes.exportMemory(format);
      await shareText(await res.text(), exportFileName(res.headers.get("content-disposition"), format), format === "json" ? "application/json" : "text/markdown");
    } catch (e) { Alert.alert("Couldn't export", knowsError(e)); }
    finally { setBusy(null); }
  };
  const doImport = async () => {
    let data: unknown;
    try { data = await pickExportFile(); } catch (e) { Alert.alert("Couldn't import", e instanceof Error ? e.message : String(e)); return; }
    if (data == null) return;
    setBusy("import");
    try { const r = await hermes.importMemory(data); Alert.alert("Imported", `Added ${r.facts} facts and ${r.skills} skills.`); await mem.reload(true); }
    catch (e) { Alert.alert("Couldn't import", knowsError(e)); }
    finally { setBusy(null); }
  };
  const undo = mem.data?.undo ?? null;
  const archived = mem.data?.archived ?? 0;

  return (
    <>
    <ScreenHeader title={TITLE} scrolled={scrolled} />
    <ScrollView {...scrollProps} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: bottom + space(12) }} testID="knows-memory"
      refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await mem.reload(true); setRefreshing(false); }} />}>
      <PageTitle title={TITLE} lead="Everything Vixi remembers about you, laid out the way Vixi reads it. Changes apply from the next message, even in open chats." />
      {tabs}
      <ReviewOffer review={review} onOpen={() => setReviewOpen(true)} />
      {undo ? (
        <Card style={{ marginTop: space(4) }} testID="knows-undo">
          <View style={{ flexDirection: "row", alignItems: "center", gap: space(3) }}>
            <IconTile icon="arrow-undo-outline" color={colors.warnText} />
            <Text style={[type.body, { flex: 1 }]}>Memory was reset {new Date(undo.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.</Text>
          </View>
          <Button title={`Undo reset (until ${new Date(undo.expires).toLocaleDateString([], { month: "short", day: "numeric" })})`} kind="secondary" size="md" busy={busy === "undo"} testID="knows-undo-button" style={{ marginTop: space(3), alignSelf: "flex-end" }}
            onPress={async () => { setBusy("undo"); if (await attempt(() => hermes.undoMemoryReset(undo.id))) { Alert.alert("Memory is back"); await mem.reload(true); } setBusy(null); }} />
        </Card>
      ) : null}
      <SearchField value={q} onChangeText={setQ} placeholder="Search what Vixi remembers" testID="knows-search" style={{ marginTop: space(4) }} />
      {results ? (
        <View style={{ marginTop: space(3) }} testID="knows-search-results">
          {searching && !results.length ? <SkeletonRows n={2} /> : null}
          {!searching && !results.length ? <Empty icon="search-outline" title="Nothing found" body="Try a different word." /> : null}
          {results.length ? (
            <Card>
              {results.map((r, i) => <Row key={`${r.path}-${i}`} icon="document-text-outline" title={factForYou(r.text)} subtitle={r.path}
                right={r.archived ? <Pill label="Archived" /> : undefined} onPress={() => (r.archived ? setArchiveOpen(true) : router.push(memoryRoute(r.path)))} />)}
            </Card>
          ) : null}
        </View>
      ) : null}

      <LoadState loaded={!!mem.data} error={mem.error} slow={mem.slow} onRetry={() => void mem.reload()} testID="knows-memory" />
      {mem.data ? (
        <Stagger>
          <SectionTitle right={<Text style={type.small}>{factCount(mem.data.facts)}</Text>}>Topics</SectionTitle>
          {mem.data.tree.length ? (
            <Card testID="knows-memory-tree">
              {mem.data.tree.map((n) => (
                <Row key={n.path} icon={n.children.length ? "folder-outline" : "document-text-outline"} title={n.name} subtitle={n.summary ? `${factCount(n.count)} · ${n.summary}` : factCount(n.count)}
                  onPress={() => router.push(memoryRoute(n.path))} testID={`knows-node-${n.path}`} />
              ))}
            </Card>
          ) : (
            <Card testID="knows-memory-tree">
              <Empty icon="library-outline" title="Nothing remembered yet" body="Vixi doesn't remember anything yet. Tell it about yourself in chat, or add a fact here." />
            </Card>
          )}
          <View style={{ height: space(3) }} />
          <Card>
            <Row icon="add-circle-outline" title="Add a fact" onPress={() => setAdding(true)} testID="knows-add-fact" />
            {review.status ? <Row icon="sparkles-outline" title="Review memory" subtitle={review.status.last_run ? trf("Last review: {date}", { date: new Date(review.status.last_run).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) }) : "Find duplicates and outdated facts"} onPress={() => setReviewOpen(true)} testID="knows-review-open" /> : null}
            {archived > 0 ? <Row icon="archive-outline" title="Archive" subtitle={`${factCount(archived)} no longer in memory`} onPress={() => setArchiveOpen(true)} testID="knows-archive-open" /> : null}
          </Card>

          <SectionTitle>Export and import</SectionTitle>
          <Card>
            <Row icon="share-outline" title={busy === "md" ? "Exporting…" : "Export as Markdown"} onPress={busy ? undefined : () => void doExport("md")} testID="knows-export-md" />
            <Row icon="share-outline" title={busy === "json" ? "Exporting…" : "Export as JSON"} onPress={busy ? undefined : () => void doExport("json")} testID="knows-export-json" />
            <Row icon="download-outline" title={busy === "import" ? "Importing…" : "Import from a file"} onPress={busy ? undefined : () => void doImport()} testID="knows-import" />
          </Card>

          <ResetZone onReset={async (scope) => { const ok = await attempt(() => hermes.resetMemory(scope)); if (ok) { Alert.alert("Memory reset"); await mem.reload(true); } return ok; }} />
        </Stagger>
      ) : null}

      <ReviewSheet open={reviewOpen} onClose={() => setReviewOpen(false)} review={review} onApplied={() => void mem.reload(true)} />
      <ArchiveSheet open={archiveOpen} onClose={() => setArchiveOpen(false)} onChanged={() => void mem.reload(true)} />
      <AddFactSheet open={adding} onClose={() => setAdding(false)} paths={paths} initialPath=""
        onAdd={async (path, text) => {
          const ok = await attempt(() => hermes.addMemoryFact(path, text));
          if (ok) { await mem.reload(true); router.push(memoryRoute(path)); }
          return ok;
        }} />
    </ScrollView>
    </>
  );
}

function ResetZone({ onReset }: { onReset: (scope: ResetScope) => Promise<boolean> }) {
  const [scope, setScope] = useState<ResetScope>("memory");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <>
      <SectionTitle>Start fresh</SectionTitle>
      <Card testID="knows-reset">
        <Text style={type.heading}>Reset memory</Text>
        <Text style={[type.small, { marginTop: space(1), marginBottom: space(2) }]}>Wipe everything Vixi remembers so your next chat starts fresh. Your chats, files and connections stay. You can undo it once, for 7 days.</Text>
        <View style={{ marginHorizontal: -space(3), marginBottom: space(3) }}>
          <SheetOption label="Memory only (keep learned skills)" selected={scope === "memory"} onPress={() => setScope("memory")} testID="knows-reset-memory" />
          <SheetOption label="Memory and learned skills" selected={scope === "memory+skills"} onPress={() => setScope("memory+skills")} testID="knows-reset-all" />
        </View>
        <Field label={`Type ${RESET_WORD} to confirm`} value={typed} onChangeText={setTyped} placeholder={RESET_WORD} autoCapitalize="characters" autoCorrect={false}
          accessibilityLabel={`Type ${RESET_WORD} to confirm`} testID="knows-reset-input" />
        <Button title="Reset" kind="danger" disabled={!resetConfirmed(typed)} busy={busy} testID="knows-reset-button" style={{ marginTop: space(1) }}
          onPress={async () => { setBusy(true); if (await onReset(scope)) setTyped(""); setBusy(false); }} />
      </Card>
    </>
  );
}

function SkillsSection({ bottom, tabs }: { bottom: number; tabs: ReactNode }) {
  const router = useRouter();
  const { scrolled, scrollProps } = useScrolled();
  const sk = useKnowsLoad<{ tree: SkillNode[]; learned: number }>(() => hermes.skillsTree(), []);
  const [learnedOnly, setLearnedOnly] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const first = useRef(true);
  useFocusEffect(useCallback(() => { if (first.current) { first.current = false; return; } void sk.reload(true); }, [sk.reload]));
  const tree = useMemo(() => (sk.data ? (learnedOnly ? filterTree(sk.data.tree, (n) => n.kind === "leaf" && n.learned) : sk.data.tree) : []), [sk.data, learnedOnly]);
  const learned = sk.data?.learned ?? 0;
  return (
    <>
    <ScreenHeader title={TITLE} scrolled={scrolled} />
    <ScrollView {...scrollProps} contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: bottom + space(12) }} testID="knows-skills"
      refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await sk.reload(true); setRefreshing(false); }} />}>
      <PageTitle title={TITLE} lead="Skills are how Vixi knows how to do things. The ones it learned with you can be edited." />
      {tabs}
      <LoadState loaded={!!sk.data} error={sk.error} slow={sk.slow} onRetry={() => void sk.reload()} testID="knows-skills" />
      {sk.data ? (
        <Stagger>
          <Card style={{ marginTop: space(4) }}>
            <Row icon="sparkles-outline" title="Learned with you" subtitle={learned === 0 ? "No skills learned with you yet" : `${learned} ${learned === 1 ? "skill" : "skills"} learned with you`}
              right={<Toggle value={learnedOnly} onValueChange={setLearnedOnly} label="Learned with you" testID="knows-learned-filter" />} />
          </Card>
          <SectionTitle>Skills</SectionTitle>
          <Card testID="knows-skills-tree">
            {tree.length ? tree.map((n) => <SkillRow key={n.path} node={n} onPress={() => router.push(skillRoute(n.path, learnedOnly))} />)
              : <Empty icon="sparkles-outline" title={learnedOnly ? "Nothing learned yet" : "No skills found"} body={learnedOnly ? "When Vixi works out how to do something for you, it shows up here." : undefined} />}
          </Card>
        </Stagger>
      ) : null}
    </ScrollView>
    </>
  );
}
