// What Vixi knows → Skills: a branch (its children) or a leaf (description, tools, instructions). Leaves learned with
// you can be edited, renamed/moved, locked (Vixi can't change it) and deleted; built-in leaves Vixi edited can be reverted.
// `?learned=1` keeps the filter.
import type { SkillLeaf, SkillNode, SkillTool } from "@hermes/client";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LoadState, PathSheet, SkillRow, attempt, confirmAction, useKnowsLoad } from "@/components/Knows";
import { Markdown } from "@/components/Markdown";
import { ScreenHeader } from "@/components/ScreenHeader";
import { Button, Card, Empty, Field, Pill, Row, SectionTitle, Stagger, useScrolled } from "@/components/ui";
import { hermes } from "@/lib/hermes";
import { easeLayout } from "@/lib/layoutAnim";
import { allPaths, filterTree, findNode, pathFromParam, skillRoute } from "@/lib/knows";
import { colors, font, space, type } from "@/theme";

type Loaded = { tree: SkillNode[]; node: SkillNode | null; leaf: SkillLeaf | null };

export default function SkillScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { scrolled, scrollProps } = useScrolled();
  const params = useLocalSearchParams<{ path: string[]; learned?: string }>();
  const path = pathFromParam(params.path);
  const learnedOnly = params.learned === "1";
  const load = useKnowsLoad<Loaded>(async () => {
    const { tree } = await hermes.skillsTree();
    const node = findNode(tree, path);
    const leaf = !node || node.kind === "leaf" ? (await hermes.skillLeaf(path)).leaf : null;
    return { tree, node, leaf };
  }, [path]);
  const [refreshing, setRefreshing] = useState(false);
  const d = load.data;
  const title = d?.leaf?.name ?? d?.node?.name ?? path.split("/").pop() ?? "Skill";
  const kids = useMemo(() => {
    const ch = d?.node?.kind === "branch" ? d.node.children : [];
    return learnedOnly ? filterTree(ch, (n) => n.kind === "leaf" && n.learned) : ch;
  }, [d, learnedOnly]);
  const branches = useMemo(() => (d ? allPaths(d.tree).filter((p) => findNode(d.tree, p)?.kind === "branch") : []), [d]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title={title} scrolled={scrolled} />
      <ScrollView {...scrollProps} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: insets.bottom + space(12) }} testID="knows-skill"
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load.reload(true); setRefreshing(false); }} />}>
        <Text style={[type.small, { marginTop: space(2), paddingHorizontal: 4 }]} selectable>{path}</Text>
        <LoadState loaded={!!d} error={load.error} slow={load.slow} onRetry={() => void load.reload()} testID="knows-skill" />
        {d && d.node?.kind === "branch" ? (
          <Stagger>
            {d.node.description ? <Text style={[type.body, { marginTop: space(3), paddingHorizontal: 4, color: colors.textDim }]}>{d.node.description}</Text> : null}
            <SectionTitle>{learnedOnly ? "Learned with you" : "Inside"}</SectionTitle>
            <Card testID="knows-skill-children">
              {kids.length ? kids.map((n) => <SkillRow key={n.path} node={n} onPress={() => router.push(skillRoute(n.path, learnedOnly))} />)
                : <Empty icon="sparkles-outline" title={learnedOnly ? "Nothing learned here yet" : "No skills found"} />}
            </Card>
          </Stagger>
        ) : null}
        {d?.leaf ? (
          <LeafView key={d.leaf.path} leaf={d.leaf} branches={branches} onLeaf={(leaf) => load.setData({ ...d, leaf })}
            onMoved={(to) => router.replace(skillRoute(to, learnedOnly))} onGone={() => router.back()} />
        ) : null}
      </ScrollView>
    </View>
  );
}

function LeafView({ leaf, branches, onLeaf, onMoved, onGone }: {
  leaf: SkillLeaf; branches: string[]; onLeaf: (l: SkillLeaf) => void; onMoved: (to: string) => void; onGone: () => void;
}) {
  const [body, setBody] = useState(leaf.body);
  const [busy, setBusy] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const dirty = body !== leaf.body;
  const slug = leaf.path.split("/").pop() ?? leaf.name;
  const save = async () => {
    setBusy("save");
    await attempt(async () => { const r = await hermes.updateSkillLeaf(leaf.path, { body }); onLeaf(r.leaf); setBody(r.leaf.body); });
    setBusy(null);
  };
  const revert = () => confirmAction(`Revert ${leaf.name}?`, "Vixi's changes to this built-in skill are dropped and the original comes back.", "Revert", () => void (async () => {
    setBusy("revert");
    await attempt(async () => { const r = await hermes.revertSkillLeaf(leaf.path); onLeaf(r.leaf); setBody(r.leaf.body); });
    setBusy(null);
  })());
  const toggleLock = async () => {
    setBusy("lock");
    await attempt(async () => { const r = await hermes.lockSkillLeaf(leaf.path, !leaf.locked); onLeaf(r.leaf); });
    setBusy(null);
  };
  const del = () => confirmAction(`Delete ${leaf.name}?`, "Vixi will no longer know this skill.", "Delete", () => void (async () => {
    setBusy("delete");
    if (await attempt(() => hermes.deleteSkillLeaf(leaf.path))) onGone();
    setBusy(null);
  })());

  const spin = <ActivityIndicator size="small" color={colors.textDim} />;
  return (
    <Stagger>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(3), paddingHorizontal: 4 }}>
        {leaf.learned ? <Pill label="Learned with you" tone="accent" testID="knows-leaf-learned" /> : <Pill label="Built in" />}
        {leaf.edited ? <Pill label="Edited by Vixi" tone="warn" /> : null}
        {leaf.locked ? <Pill label="Locked" icon="lock-closed-outline" testID="knows-leaf-locked" /> : null}
      </View>
      {leaf.locked ? <Text style={[type.small, { marginTop: space(2), paddingHorizontal: 4 }]}>Locked: Vixi follows this skill as written and can't change it. You can still edit it here.</Text> : null}
      {leaf.description ? <Text style={[type.body, { marginTop: space(3), paddingHorizontal: 4 }]} selectable>{leaf.description}</Text> : null}
      {leaf.tools.length ? (
        <>
          <SectionTitle>Tools</SectionTitle>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), paddingHorizontal: 4 }}>{leaf.tools.map((t) => <Pill key={t} label={t} />)}</View>
        </>
      ) : null}

      <SectionTitle>{leaf.learned ? "Instructions (Markdown)" : "Instructions"}</SectionTitle>
      {leaf.learned ? (
        <>
          <Field value={body} onChangeText={setBody} multiline accessibilityLabel="Instructions" testID="knows-leaf-body"
            placeholder="No instructions." style={{ lineHeight: 22, minHeight: 200, paddingBottom: 10 }} />
          <Button title="Save" disabled={!dirty} busy={busy === "save"} onPress={() => void save()} testID="knows-leaf-save" />
        </>
      ) : (
        <Card testID="knows-leaf-body">
          {leaf.body.trim() ? <Markdown text={leaf.body} size="sm" /> : <Text style={type.small}>No instructions.</Text>}
          <Text style={[type.caption, { marginTop: space(3) }]}>Built-in skills are read-only.</Text>
        </Card>
      )}

      {leaf.tool ? <ToolCard tool={leaf.tool} /> : null}

      {leaf.learned || leaf.edited || leaf.locked ? (
        <>
          <SectionTitle>This skill</SectionTitle>
          <Card>
            {leaf.learned || leaf.locked ? (
              <Row icon={leaf.locked ? "lock-open-outline" : "lock-closed-outline"} title={leaf.locked ? "Unlock" : "Lock"} subtitle={leaf.locked ? null : "Stop Vixi from changing this skill"}
                right={busy === "lock" ? spin : undefined} onPress={busy === "lock" ? undefined : () => void toggleLock()} testID={leaf.locked ? "knows-leaf-unlock" : "knows-leaf-lock"} />
            ) : null}
            {leaf.edited ? <Row icon="arrow-undo-outline" title="Revert to original" right={busy === "revert" ? spin : undefined} onPress={busy === "revert" ? undefined : revert} testID="knows-leaf-revert" /> : null}
            {leaf.learned ? <Row icon="swap-horizontal-outline" title="Rename or move" onPress={() => setMoving(true)} testID="knows-leaf-move" /> : null}
          </Card>
        </>
      ) : null}
      {leaf.learned ? (
        <>
          <View style={{ height: space(3) }} />
          <Card>
            <Row icon="trash-outline" title="Delete" danger right={busy === "delete" ? spin : undefined} onPress={busy === "delete" ? undefined : del} testID="knows-leaf-delete" />
          </Card>
        </>
      ) : null}

      <PathSheet open={moving} onClose={() => setMoving(false)} title={`Rename or move ${leaf.name}`} hint="Pick a branch or type the full new path."
        options={branches.map((b) => `${b}/${slug}`).filter((p) => p !== leaf.path)} allowNew initial={leaf.path} testID="knows-leaf-move-sheet"
        onPick={async (to) => { if (to === leaf.path) { setMoving(false); return; } if (await attempt(() => hermes.moveSkillLeaf(leaf.path, to))) { setMoving(false); onMoved(to); } }} />
    </Stagger>
  );
}

/** A learned skill's saved code (an agent-made tool, docs/SKILLS-REGISTRY.md section 6): review state, what it can
 *  reach, why, and the code on demand. Delete below revokes it; Lock stops Vixi from changing it. */
const TOOL_STATE: Record<SkillTool["review"]["verdict"], { label: string; tone: "ok" | "warn" | "bad"; detail: string }> = {
  approved: { label: "Reviewed", tone: "ok", detail: "Vixi wrote this code to reuse on tasks like this. A security review approved it." },
  pending: { label: "Waiting for review", tone: "warn", detail: "Vixi saved this code, but the security review couldn't run yet. It won't run until the review approves it." },
  changed: { label: "Changed outside Vixi", tone: "bad", detail: "The code changed outside Vixi, so it won't run until Vixi saves and reviews it again." },
  rejected: { label: "Rejected", tone: "bad", detail: "The security review rejected this code, so it won't run." },
};

function ToolCard({ tool }: { tool: SkillTool }) {
  const [open, setOpen] = useState(false);
  const st = TOOL_STATE[tool.review.verdict] ?? TOOL_STATE.changed;
  const when = tool.review.verdict === "approved" && tool.review.at
    ? new Date(tool.review.at * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
  return (
    <>
      <SectionTitle>Saved code</SectionTitle>
      <Card testID="knows-leaf-tool">
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) }}>
          <Pill label={st.label} tone={st.tone} icon={tool.review.verdict === "approved" ? "checkmark-circle" : undefined} testID="knows-leaf-tool-state" />
          {tool.version ? <Text style={type.caption}>Version {tool.version}</Text> : null}
        </View>
        <Text style={[type.small, { marginTop: space(2) }]}>{when ? `${st.detail.replace(/\.$/, "")} on ${when}.` : st.detail}</Text>
        <Text style={[type.caption, { marginTop: space(3) }]}>What it can reach</Text>
        {tool.permissions.map((p) => (
          <View key={p} style={{ flexDirection: "row", alignItems: "center", gap: space(1.5), marginTop: space(1) }}>
            <Ionicons name={/: none$/.test(p) ? "lock-closed-outline" : "globe-outline"} size={14} color={colors.textDim} />
            <Text style={type.small} selectable>{p}</Text>
          </View>
        ))}
        <View style={{ flexDirection: "row", alignItems: "center", gap: space(1.5), marginTop: space(1) }}>
          <Ionicons name="shield-checkmark-outline" size={14} color={colors.textDim} />
          <Text style={[type.small, { flex: 1 }]}>It can't run other programs or read your passwords.</Text>
        </View>
        {tool.review.reasons.length ? (
          <>
            <Text style={[type.caption, { marginTop: space(3) }]}>Review notes</Text>
            {tool.review.reasons.slice(0, 4).map((r) => <Text key={r} style={[type.small, { marginTop: space(1) }]} selectable>{`\u2022 ${r}`}</Text>)}
          </>
        ) : null}
        <View style={{ marginTop: space(3) }}>
          <Row icon="code-slash-outline" title={open ? "Hide code" : "Show code"}
            onPress={() => { easeLayout(); setOpen((v) => !v); }} testID="knows-leaf-tool-code-toggle" />
        </View>
        {open ? (
          <ScrollView horizontal style={{ marginTop: space(2), borderRadius: 8, backgroundColor: colors.hover }} contentContainerStyle={{ padding: space(3) }} testID="knows-leaf-tool-code">
            <Text style={{ fontFamily: font.mono, fontSize: 12, lineHeight: 18, color: colors.text }} selectable>{tool.code || "The code file is missing."}</Text>
          </ScrollView>
        ) : null}
      </Card>
      <Text style={[type.small, { marginTop: space(2), paddingHorizontal: 4 }]}>Delete this skill to remove the code for good. Lock it to stop Vixi from changing it.</Text>
    </>
  );
}
