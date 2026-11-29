// What Vixi knows → one memory topic: summary, facts (edit / move / delete), the topics under it, and node actions
// (rename or move, merge into, delete with everything under it). API: docs/handoffs/knowledge-api-2026-10-29.md.
import type { Fact, MemNode } from "@hermes/client";
import { factForYou, factFromYou } from "@hermes/protocol";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AddFactSheet, FactMarks, FactOptionsSheet, LoadState, PathSheet, TextSheet, attempt, confirmAction, useKnowsLoad } from "@/components/Knows";
import { ScreenHeader } from "@/components/ScreenHeader";
import { Card, Empty, IconButton, Press, Row, SectionTitle, Stagger, useScrolled } from "@/components/ui";
import { hermes } from "@/lib/hermes";
import { allPaths, factCount, factOrigin, memoryRoute, moveTargets, pathFromParam } from "@/lib/knows";
import { colors, size, space, type, weight } from "@/theme";

type Op = { kind: "summary" } | { kind: "add" } | { kind: "edit"; fact: Fact } | { kind: "moveFact"; fact: Fact } | { kind: "options"; text: string } | { kind: "move" } | { kind: "merge" } | null;

export default function MemoryNodeScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { scrolled, scrollProps } = useScrolled();
  const path = pathFromParam(useLocalSearchParams<{ path: string[] }>().path);
  const [paths, setPaths] = useState<string[]>([]);
  const load = useKnowsLoad<MemNode>(async () => {
    const [n, all] = await Promise.all([hermes.memoryNode(path), hermes.memory().catch(() => null)]);
    if (all) setPaths(allPaths(all.tree));
    return n.node;
  }, [path]);
  const node = load.data;
  const [op, setOp] = useState<Op>(null);
  const [refreshing, setRefreshing] = useState(false);
  const close = () => setOp(null);
  const goTo = (to: string) => router.replace(memoryRoute(to));
  const name = node?.name ?? path.split("/").pop() ?? path;
  // Edits that return the node: show it straight away.
  const apply = async (fn: () => Promise<{ node: MemNode }>) => attempt(async () => { const r = await fn(); load.setData(r.node); });

  const delFact = (f: Fact) => confirmAction("Delete fact?", factForYou(f.text), "Delete", () => void apply(() => hermes.deleteMemoryFact(path, f.text)));
  const delNode = () => {
    if (!node) return;
    const body = node.children.length
      ? `This deletes it and everything under it (${factCount(node.count)}). Vixi will forget them.`
      : `This deletes ${factCount(node.count)}. Vixi will forget them.`;
    confirmAction(`Delete ${name}?`, body, "Delete", () => void (async () => { if (await attempt(() => hermes.deleteMemoryNode(path))) router.back(); })());
  };
  const facts = useMemo(() => node?.facts ?? [], [node]);
  // Read from the node each render, so the sheet shows what the last change left.
  const optionsFact = op?.kind === "options" ? facts.find((f) => f.text === op.text) ?? null : null;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title={name} scrolled={scrolled} />
      <ScrollView {...scrollProps} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: insets.bottom + space(12) }} testID="knows-node"
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load.reload(true); setRefreshing(false); }} />}>
        <Text style={[type.small, { marginTop: space(2), paddingHorizontal: 4 }]} selectable>{path}</Text>
        <LoadState loaded={!!node} error={load.error} slow={load.slow} onRetry={() => void load.reload()} testID="knows-node" />
        {node ? (
          <Stagger>
            <SectionTitle right={<Link label="Edit" onPress={() => setOp({ kind: "summary" })} testID="knows-edit-summary" />}>Summary</SectionTitle>
            <Card testID="knows-summary">
              <Text style={node.summary ? type.body : type.small}>{node.summary || (node.children.length && !node.facts.length ? "A folder for the topics under it." : "No summary yet.")}</Text>
            </Card>

            {node.children.length ? (
              <>
                <SectionTitle>Inside</SectionTitle>
                <Card testID="knows-children">
                  {node.children.map((c) => (
                    <Row key={c.path} icon={c.children.length ? "folder-outline" : "document-text-outline"} title={c.name} subtitle={factCount(c.count)}
                      onPress={() => router.push(memoryRoute(c.path))} testID={`knows-node-${c.path}`} />
                  ))}
                </Card>
              </>
            ) : null}

            <SectionTitle right={<Link label="Add" onPress={() => setOp({ kind: "add" })} testID="knows-add-here" />}>Facts</SectionTitle>
            <Card testID="knows-facts" style={{ paddingVertical: 0 }}>
              {facts.length ? facts.map((f, i) => (
                <View key={`${i}-${f.text}`} style={{ paddingTop: space(3), paddingBottom: space(1), borderTopWidth: i ? StyleSheet.hairlineWidth : 0, borderTopColor: colors.border }} testID={`knows-fact-${i}`}>
                  <Text style={type.body} selectable>{factForYou(f.text)}</Text>
                  <View style={{ flexDirection: "row", alignItems: "center", minHeight: 44, marginRight: -space(2) }}>
                    <Text style={[type.caption, { flex: 1, color: colors.textDim }]} numberOfLines={1}
                      onPress={f.source && f.source !== "user" && f.source !== "import" ? () => router.push(`/session/${encodeURIComponent(f.source)}`) : undefined}>
                      {[f.date, factOrigin(f)].filter(Boolean).join(" · ")}
                    </Text>
                    <IconButton icon="create-outline" label="Edit fact" size={32} onPress={() => setOp({ kind: "edit", fact: f })} testID={`knows-fact-edit-${i}`} />
                    <IconButton icon="lock-closed-outline" label="Privacy and keeping" size={32} onPress={() => setOp({ kind: "options", text: f.text })} testID={`knows-fact-options-${i}`} />
                    <IconButton icon="arrow-redo-outline" label="Move to…" size={32} onPress={() => setOp({ kind: "moveFact", fact: f })} testID={`knows-fact-move-${i}`} />
                    <IconButton icon="trash-outline" label="Delete fact" size={32} color={colors.dangerText} onPress={() => delFact(f)} testID={`knows-fact-delete-${i}`} />
                  </View>
                  <FactMarks fact={f} testID={`knows-fact-marks-${i}`} />
                </View>
              )) : <Empty icon="document-text-outline" title="No facts here" />}
            </Card>

            <SectionTitle>This topic</SectionTitle>
            <Card>
              <Row icon="swap-horizontal-outline" title="Rename or move" onPress={() => setOp({ kind: "move" })} testID="knows-node-move" />
              <Row icon="git-merge-outline" title="Merge into…" onPress={() => setOp({ kind: "merge" })} testID="knows-node-merge" />
            </Card>
            <View style={{ height: space(3) }} />
            <Card>
              <Row icon="trash-outline" title={node.children.length ? "Delete with everything under it" : "Delete"} danger onPress={delNode} testID="knows-node-delete" />
            </Card>
          </Stagger>
        ) : null}
      </ScrollView>

      {node ? (
        <>
          <TextSheet open={op?.kind === "summary"} onClose={close} title="Edit summary" initial={node.summary} multiline allowEmpty testID="knows-summary-sheet"
            onSave={(s) => apply(() => hermes.setMemorySummary(path, s))} />
          <TextSheet open={op?.kind === "edit"} onClose={close} title="Edit fact" initial={op?.kind === "edit" ? factForYou(op.fact.text) : ""} multiline testID="knows-fact-sheet"
            onSave={(t) => { const f = op?.kind === "edit" ? op.fact : null; return f && t !== f.text && t !== factForYou(f.text) ? apply(() => hermes.editMemoryFact(path, f.text, factFromYou(t))) : Promise.resolve(true); }} />
          <FactOptionsSheet open={op?.kind === "options"} onClose={close} path={path} fact={optionsFact} onNode={(n) => load.setData(n)} />
          <AddFactSheet open={op?.kind === "add"} onClose={close} paths={paths} initialPath={path}
            onAdd={async (to, text) => {
              if (to === path) return apply(() => hermes.addMemoryFact(path, text));
              const ok = await attempt(() => hermes.addMemoryFact(to, text));
              if (ok) router.push(memoryRoute(to));
              return ok;
            }} />
          <PathSheet open={op?.kind === "moveFact"} onClose={close} title="Move this fact to…" hint={op?.kind === "moveFact" ? op.fact.text : undefined}
            options={moveTargets(paths, path, "fact")} allowNew initial="" testID="knows-move-fact"
            onPick={async (to) => { const f = op?.kind === "moveFact" ? op.fact : null; if (f && await attempt(() => hermes.moveMemoryFact(path, f.text, to))) { close(); await load.reload(true); } }} />
          <PathSheet open={op?.kind === "move"} onClose={close} title={`Rename or move ${name}`} hint="Everything under it moves too."
            options={moveTargets(paths, path, "node")} allowNew initial={path} testID="knows-move-node"
            onPick={async (to) => { if (to === path) { close(); return; } if (await attempt(() => hermes.moveMemoryNode(path, to))) { close(); goTo(to); } }} />
          <PathSheet open={op?.kind === "merge"} onClose={close} title={`Merge ${name} into…`} hint={`The facts in ${name} move to the place you pick, then ${name} goes away.`}
            options={moveTargets(paths, path, "merge")} allowNew={false} initial="" testID="knows-merge-node"
            onPick={async (into) => { if (await attempt(() => hermes.mergeMemoryNode(path, into))) { close(); goTo(into); } }} />
        </>
      ) : null}
    </View>
  );
}

/** A quiet text action on the right of a section title. */
function Link({ label, onPress, testID }: { label: string; onPress: () => void; testID?: string }) {
  return (
    <Press onPress={onPress} testID={testID} accessibilityLabel={label} hitSlop={12}>
      <Text style={{ fontSize: size.label, fontWeight: weight.medium, color: colors.accentStrong }}>{label}</Text>
    </Press>
  );
}
