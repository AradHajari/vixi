// One workspace (workspaces contract D2 / E): header with its menu, Continue (a new chat already in this workspace), the
// brief Vixi keeps (inline edit), Next up (the workspace's open todos) and its chats with what each one achieved.
import type { WorkspaceBrief, WorkspaceDetail, WorkspaceKind, WorkspaceStatus } from "@hermes/client";
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenHeader } from "@/components/ScreenHeader";
import { toast } from "@/components/Toast";
import { Button, Card, Empty, Field, IconButton, Pill, Press, SectionTitle, Sheet, SheetOption, Skeleton, SkeletonRows, Stagger, TITLE_MAX_SCALE, tap, useScrolled } from "@/components/ui";
import { EmojiPicker } from "@/components/workspaces/WorkspaceSheets";
import { tr, trf, trn } from "@/i18n";
import { plainPreview, relTime } from "@/lib/format";
import { useStore } from "@/lib/store";
import {
  addWorkspaceTodo, deleteWorkspace, loadWorkspace, newChatInWorkspace, saveBrief, toggleWorkspaceTodo, updateWorkspace, useWorkspaces, wsEmoji,
} from "@/lib/workspaces";
import { Glyph } from "@/components/Glyph";
import { colors, font, height, radius, size, space, themed, type, weight } from "@/theme";

const KIND_LABEL: Record<WorkspaceKind, string> = { general: "General", learning: "Learning", jobs: "Job search", coding: "Coding", research: "Research", personal: "Personal" };
const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : tr("Something went wrong"));
const lines = (t: string, max: number) => t.split("\n").map((x) => x.trim().slice(0, 200)).filter(Boolean).slice(-max);

export default function WorkspaceScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { scrolled, scrollProps } = useScrolled();
  const detail = useWorkspaces((s) => (id ? s.details[id] : undefined));
  const summary = useWorkspaces((s) => s.list?.find((w) => w.id === id));
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!id) return;
    loadWorkspace(id).then(() => setLoadErr(null), (e) => { if ((e as { status?: number }).status === 404) setGone(true); else setLoadErr(errText(e)); });
  }, [id]);
  // Deleted here or on another device while open: leave.
  useEffect(() => {
    if (!gone) return;
    if (router.canGoBack()) router.back(); else router.replace("/sessions");
  }, [gone, router]);
  const wasLoaded = useRef(false);
  useEffect(() => { if (detail) wasLoaded.current = true; else if (wasLoaded.current) setGone(true); }, [detail]);

  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [picking, setPicking] = useState(false);
  const [starting, setStarting] = useState(false);
  const w = detail ?? null;
  const title = w ? `${wsEmoji(w)} ${w.name}` : summary ? `${wsEmoji(summary)} ${summary.name}` : tr("Workspace");

  const patch = (p: Parameters<typeof updateWorkspace>[1], done?: string) => {
    if (!id) return;
    updateWorkspace(id, p).then(() => { if (done) toast(done); }, (e) => Alert.alert("Couldn't save", errText(e)));
  };
  const confirmDelete = () => {
    setMenu(false);
    if (!w) return;
    const go = () => deleteWorkspace(w.id).then(() => { toast(trf("Deleted {name}", { name: w.name })); setGone(true); }, (e) => Alert.alert("Couldn't delete", errText(e)));
    if (Platform.OS === "web") { void go(); return; }
    Alert.alert("Delete this workspace?", trf("\"{name}\" will be deleted. Its chats stay in your list and its todos stay in Calendar.", { name: w.name }),
      [{ text: "Cancel", style: "cancel" }, { text: "Delete", style: "destructive", onPress: () => void go() }]);
  };
  const cont = async () => {
    if (!id || starting) return;
    setStarting(true);
    try { const sid = await newChatInWorkspace(id); router.push(`/session/${sid}`); } catch (e) { Alert.alert("Couldn't start a chat", errText(e)); }
    setStarting(false);
  };
  const setStatus = (status: WorkspaceStatus) => { setMenu(false); patch({ status }, status === "active" ? tr("Resumed") : status === "done" ? tr("Marked done") : tr("Paused")); };

  return (
    <View style={{ flex: 1, backgroundColor: colors.paper }}>
      <ScreenHeader surface={colors.paper} title={title} fallback="/settings" scrolled={scrolled} right={w ? <IconButton icon="ellipsis-horizontal" label="Workspace options" onPress={() => setMenu(true)} testID="ws-menu" /> : undefined} />
      {!w ? (
        loadErr ? <Empty icon="alert-circle-outline" title="Couldn't load this workspace" body={loadErr} action={<Button title="Try again" kind="secondary" onPress={() => id && loadWorkspace(id).then(() => setLoadErr(null), (e) => setLoadErr(errText(e)))} />} />
          : (
            <View style={{ paddingHorizontal: space(4), paddingTop: space(2), gap: space(4) }} accessibilityLabel="Loading">
              <View style={styles.headRow}><Skeleton width={44} height={44} radius={radius.field} /><View style={{ flex: 1, gap: space(2) }}><Skeleton width="60%" height={20} /><Skeleton width="30%" height={12} /></View></View>
              <Skeleton height={height.lg} radius={radius.field} />
              <SkeletonRows n={4} />
            </View>
          )
      ) : (
        <ScrollView {...scrollProps} contentContainerStyle={{ paddingHorizontal: space(4), paddingTop: space(2), paddingBottom: insets.bottom + space(10) }} keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await loadWorkspace(w.id).catch(() => undefined); setRefreshing(false); }} />}>
          <Head w={w} />
          <Button title="Continue" icon="chatbubble-ellipses-outline" busy={starting} onPress={() => void cont()} testID="ws-continue" hint="Starts a new chat in this workspace" style={{ marginTop: space(4) }} />
          {!w.log.length && !w.sessionCount ? <GoalPrompt w={w} /> : null}
          <BriefCard w={w} />
          <NextUp w={w} />
          <Chats w={w} />
        </ScrollView>
      )}
      <Sheet open={menu} onClose={() => setMenu(false)} title={w?.name} testID="ws-menu-sheet">
        {w ? (
          <View style={{ marginHorizontal: -space(1) }}>
            <SheetOption icon="pencil-outline" label="Rename" onPress={() => { setMenu(false); setRenaming(true); }} testID="ws-rename" />
            <SheetOption icon="happy-outline" label="Change emoji" onPress={() => { setMenu(false); setPicking(true); }} testID="ws-emoji" />
            <SheetOption icon={w.pinned ? "pin" : "pin-outline"} label={w.pinned ? "Unpin" : "Pin"} onPress={() => { setMenu(false); patch({ pinned: !w.pinned }); }} testID="ws-pin" />
            {w.status === "active" ? (
              <>
                <SheetOption icon="pause-circle-outline" label="Pause" onPress={() => setStatus("paused")} testID="ws-pause" />
                <SheetOption icon="checkmark-done-outline" label="Mark done" onPress={() => setStatus("done")} testID="ws-done" />
              </>
            ) : <SheetOption icon="play-circle-outline" label={w.status === "done" ? "Reopen" : "Resume"} onPress={() => setStatus("active")} testID="ws-resume" />}
            <SheetOption icon="archive-outline" label={w.archived ? "Unarchive" : "Archive"} onPress={() => { setMenu(false); patch({ archived: !w.archived }, w.archived ? tr("Unarchived") : tr("Archived")); }} testID="ws-archive" />
            <SheetOption icon="trash-outline" label="Delete" tone="danger" onPress={confirmDelete} testID="ws-delete" />
          </View>
        ) : null}
      </Sheet>
      <RenameSheet open={renaming} onClose={() => setRenaming(false)} name={w?.name ?? ""} onSave={(name) => patch({ name })} />
      <Sheet open={picking} onClose={() => setPicking(false)} title="Change emoji" testID="ws-emoji-sheet">
        <View>
          <EmojiPicker value={w?.emoji ?? null} onChange={(e) => { setPicking(false); patch({ emoji: e }); }} testID="ws-emoji-pick" />
        </View>
      </Sheet>
    </View>
  );
}

function Head({ w }: { w: WorkspaceDetail }) {
  return (
    <View>
      <View style={styles.headRow}>
        <View style={styles.emoji}><Text style={{ fontSize: size.h3 }} accessible={false}>{wsEmoji(w)}</Text></View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={type.title2} accessibilityRole="header" testID="ws-name" maxFontSizeMultiplier={TITLE_MAX_SCALE}>{w.name}</Text>
          <View style={{ flexDirection: "row", gap: 6, marginTop: space(1), flexWrap: "wrap" }}>
            <Pill label={KIND_LABEL[w.kind] ?? w.kind} />
            {w.status !== "active" ? <Pill label={w.status === "done" ? "Done" : "Paused"} tone={w.status === "done" ? "ok" : "warn"} testID="ws-status" /> : null}
            {w.archived ? <Pill label="Archived" /> : null}
            {w.pinned ? <Pill label="Pinned" icon="pin" /> : null}
          </View>
        </View>
      </View>
      {w.goal ? <Text style={[type.body, { color: colors.textDim, marginTop: space(3) }]}>{w.goal}</Text> : null}
    </View>
  );
}

/** A brand-new workspace: what is it for? (saved as the goal; Vixi reads it in every chat). */
function GoalPrompt({ w }: { w: WorkspaceDetail }) {
  const [goal, setGoal] = useState(w.goal);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try { await updateWorkspace(w.id, { goal: goal.trim().slice(0, 500) }); toast(tr("Saved")); } catch (e) { Alert.alert("Couldn't save", errText(e)); }
    setBusy(false);
  };
  return (
    <Card style={{ marginTop: space(4) }} testID="ws-goal">
      <Text style={type.heading}>What's this workspace for?</Text>
      <Text style={[type.small, { marginTop: space(1), marginBottom: space(3) }]}>Vixi reads this in every chat here, so you never have to explain it again. Then tap Continue.</Text>
      <Field value={goal} onChangeText={setGoal} placeholder="e.g. Land a product design job in Toronto by March" multiline maxLength={500} autoCapitalize="sentences" testID="ws-goal-input" style={{ minHeight: 72 }} />
      <Button title="Save goal" kind="secondary" size="md" busy={busy} disabled={!goal.trim() || goal.trim() === w.goal} onPress={() => void save()} testID="ws-goal-save" style={{ alignSelf: "flex-end" }} />
    </Card>
  );
}

function BriefCard({ w }: { w: WorkspaceDetail }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ summary: "", done: "", facts: "" });
  const [busy, setBusy] = useState(false);
  const b = w.brief;
  const start = () => { setDraft({ summary: b.summary, done: b.done.join("\n"), facts: b.facts.join("\n") }); setEditing(true); };
  const save = async () => {
    const brief: WorkspaceBrief = { summary: draft.summary.trim().slice(0, 800), done: lines(draft.done, 30), facts: lines(draft.facts, 20) };
    setBusy(true);
    try { await saveBrief(w.id, brief, w.briefVersion); setEditing(false); toast(tr("Saved")); } catch (e) {
      if ((e as { code?: string }).code === "version_conflict") Alert.alert("Vixi just updated this brief", "Your edit was not saved. Here is the newer version; edit it again.");
      else Alert.alert("Couldn't save", errText(e));
      setEditing(false);
    }
    setBusy(false);
  };
  const empty = !b.summary && !b.done.length && !b.facts.length;
  const multi = { minHeight: 72, maxHeight: 160 };
  return (
    <>
      <SectionTitle right={<Press onPress={start} hitSlop={12} accessibilityLabel="Edit brief" testID="ws-brief-edit"><Text style={styles.link}>Edit</Text></Press>}>Brief</SectionTitle>
      <Card testID="ws-brief">
        {empty ? (
          <Text style={type.small}>Vixi fills this in as you chat: where things stand, what's done and the facts worth remembering.</Text>
        ) : (
          <View style={{ gap: space(4) }}>
            {b.summary ? <Text style={type.body}>{b.summary}</Text> : null}
            {b.done.length ? (
              <View>
                <Text style={styles.label}>Done so far</Text>
                {b.done.slice(-8).reverse().map((x, i) => (
                  <View key={i} style={styles.bulletRow}><View style={styles.bulletMark}><Glyph name="check" size={14} color={colors.textDim} stroke={2} /></View><Text style={styles.bullet}>{x}</Text></View>
                ))}
              </View>
            ) : null}
            {b.facts.length ? (
              <View>
                <Text style={styles.label}>Key facts</Text>
                {b.facts.map((x, i) => (
                  <View key={i} style={styles.bulletRow}><View style={styles.bulletMark}><View style={styles.bulletDot} /></View><Text style={styles.bullet}>{x}</Text></View>
                ))}
              </View>
            ) : null}
          </View>
        )}
      </Card>
      <Sheet open={editing} onClose={() => !busy && setEditing(false)} title="Edit brief" testID="ws-brief-sheet"
        footer={<Button title="Save" busy={busy} onPress={() => void save()} testID="ws-brief-save" />}>
        <Field label="Summary" value={draft.summary} onChangeText={(t) => setDraft((d) => ({ ...d, summary: t }))} multiline maxLength={800} placeholder="Where things stand" autoCapitalize="sentences" autoCorrect testID="ws-brief-summary" style={multi} />
        <Field label="Done so far (one per line)" value={draft.done} onChangeText={(t) => setDraft((d) => ({ ...d, done: t }))} multiline autoCapitalize="sentences" autoCorrect testID="ws-brief-done" style={multi} />
        <Field label="Key facts (one per line)" value={draft.facts} onChangeText={(t) => setDraft((d) => ({ ...d, facts: t }))} multiline autoCapitalize="sentences" autoCorrect testID="ws-brief-facts" style={multi} />
      </Sheet>
    </>
  );
}

function NextUp({ w }: { w: WorkspaceDetail }) {
  const [text, setText] = useState("");
  const [showDone, setShowDone] = useState(false);
  const open = w.todos.filter((t) => !t.done);
  const done = w.todos.filter((t) => t.done);
  const add = () => {
    const t = text.trim().slice(0, 500);
    if (!t) return;
    setText("");
    addWorkspaceTodo(w.id, t).catch((e) => Alert.alert("Couldn't add", errText(e)));
  };
  const toggle = (t: (typeof w.todos)[number]) => toggleWorkspaceTodo(w.id, t).catch((e) => Alert.alert("Couldn't save", errText(e)));
  return (
    <>
      <SectionTitle>Next up</SectionTitle>
      <Card style={{ paddingVertical: 0 }} testID="ws-next">
        {open.map((t, i) => <TodoRow key={t.id} t={t} sep={i > 0} onToggle={() => toggle(t)} />)}
        {w.todoListId ? (
          <View style={[styles.addRow, open.length > 0 && styles.sep]}>
            <View style={styles.check}><Ionicons name="add" size={20} color={colors.textDim} /></View>
            <TextInput value={text} onChangeText={setText} onSubmitEditing={add} placeholder="Add a next step" placeholderTextColor={colors.placeholder} selectionColor={colors.accent} returnKeyType="done"
              style={styles.addInput} maxLength={500} testID="ws-todo-add" accessibilityLabel="Add a next step" blurOnSubmit={false} />
          </View>
        ) : null}
        {done.length ? (
          <Pressable onPress={() => { tap(); setShowDone((v) => !v); }} accessibilityRole="button" style={[styles.addRow, styles.sep]} testID="ws-todo-done-toggle">
            <Text style={[type.small, { flex: 1, fontWeight: weight.medium }]}>{showDone ? tr("Hide done") : trn(done.length, "one:{n} done|other:{n} done")}</Text>
            <Ionicons name={showDone ? "chevron-up" : "chevron-down"} size={16} color={colors.textDim} accessible={false} />
          </Pressable>
        ) : null}
        {showDone ? done.map((t) => <TodoRow key={t.id} t={t} sep onToggle={() => toggle(t)} />) : null}
      </Card>
    </>
  );
}

function TodoRow({ t, onToggle, sep }: { t: WorkspaceDetail["todos"][number]; onToggle: () => void; sep?: boolean }) {
  return (
    <Press onPress={onToggle} role="checkbox" selected={t.done} accessibilityLabel={t.title} style={[styles.todo, sep && styles.sep]} scale={0.99} testID={`ws-todo-${t.id}`}>
      <View style={styles.check}><Ionicons name={t.done ? "checkmark-circle" : "ellipse-outline"} size={22} color={t.done ? colors.success : colors.placeholder} /></View>
      <Text style={[type.body, { flex: 1 }, t.done && { color: colors.textDim, textDecorationLine: "line-through" }]}>{t.title}</Text>
      {t.assignee === "vixi" ? <Pill label="Vixi" tone="accent" /> : null}
    </Press>
  );
}

function Chats({ w }: { w: WorkspaceDetail }) {
  const router = useRouter();
  const sessions = useStore((s) => s.sessions);
  // The log (what each chat achieved) plus chats here the log has not caught up with yet; newest first.
  const rows = useMemo(() => {
    const byId = new Map(sessions.map((s) => [s.id, s]));
    const out = w.log.map((e) => ({ id: e.sessionId, title: byId.get(e.sessionId)?.title || e.title, summary: e.summary, next: e.next, at: e.updatedAt }));
    const seen = new Set(out.map((r) => r.id));
    for (const s of sessions) {
      if (s.workspace?.id !== w.id || seen.has(s.id)) continue;
      const la = typeof s.last_active === "number" ? (s.last_active < 1e12 ? s.last_active * 1000 : s.last_active) : Date.now();
      out.push({ id: s.id, title: s.title ?? null, summary: s.preview ? plainPreview(String(s.preview)) : "", next: [], at: la });
    }
    return out.sort((a, b) => b.at - a.at);
  }, [w.log, w.id, sessions]);
  return (
    <>
      <SectionTitle>{trn(Math.max(w.sessionCount, rows.length), "one:{n} chat|other:{n} chats")}</SectionTitle>
      {rows.length ? (
        <Card style={{ paddingVertical: 0 }} testID="ws-chats">
          {rows.map((r, i) => (
            <Stagger key={r.id} i={i}>
              <Press onPress={() => router.push(`/session/${r.id}`)} style={[styles.chat, i > 0 && styles.sep]} scale={0.99} testID={`ws-chat-${i}`} accessibilityLabel={r.title || tr("Untitled chat")}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
                  <Text style={styles.chatTitle} numberOfLines={1}>{r.title || "Untitled chat"}</Text>
                  <Text style={styles.time}>{relTime(r.at / 1000)}</Text>
                </View>
                {r.summary ? <Text style={[type.small, { marginTop: 2 }]} numberOfLines={3}>{r.summary}</Text> : null}
                {r.next.length ? <Text style={[type.caption, { marginTop: space(1), color: colors.textDim }]} numberOfLines={1}>{trf("Next: {items}", { items: r.next.join("; ") })}</Text> : null}
              </Press>
            </Stagger>
          ))}
        </Card>
      ) : <Card testID="ws-chats-empty"><Text style={type.small}>No chats yet. Tap Continue to start the first one.</Text></Card>}
    </>
  );
}

function RenameSheet({ open, onClose, name, onSave }: { open: boolean; onClose: () => void; name: string; onSave: (n: string) => void }) {
  const [draft, setDraft] = useState(name);
  useEffect(() => { if (open) setDraft(name); }, [open, name]);
  const n = draft.trim().slice(0, 80);
  return (
    <Sheet open={open} onClose={onClose} title="Rename workspace" testID="ws-rename-sheet"
      footer={<Button title="Save" disabled={!n || n === name} onPress={() => { onSave(n); onClose(); }} testID="ws-rename-save" />}>
      <Field value={draft} onChangeText={setDraft} placeholder="Workspace name" autoFocus maxLength={80} autoCapitalize="sentences" testID="ws-rename-input" onSubmitEditing={() => { if (n) { onSave(n); onClose(); } }} />
    </Sheet>
  );
}

const styles = themed(() => StyleSheet.create({
  headRow: { flexDirection: "row", alignItems: "center", gap: space(3) },
  emoji: { width: 44, height: 44, borderRadius: radius.field, backgroundColor: colors.hover, alignItems: "center", justifyContent: "center" },
  link: { color: colors.accentStrong, fontWeight: weight.medium, fontSize: size.label, fontFamily: font.text },
  label: { fontSize: size.label, lineHeight: 18, fontWeight: weight.semibold, color: colors.textDim, fontFamily: font.text, marginBottom: space(1) },
  bulletRow: { flexDirection: "row", alignItems: "flex-start", gap: space(2), paddingVertical: 2 },
  bulletMark: { width: 16, height: 22, alignItems: "center", justifyContent: "center" },
  bulletDot: { width: 4, height: 4, borderRadius: 2, backgroundColor: colors.placeholder },
  bullet: { flex: 1, fontSize: size.read, lineHeight: 22, color: colors.text, fontFamily: font.text },
  sep: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  check: { width: 24, alignItems: "center" },
  todo: { flexDirection: "row", alignItems: "center", gap: space(3), paddingVertical: space(2), minHeight: height.lg },
  addRow: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: height.lg },
  addInput: { flex: 1, fontSize: size.input, color: colors.text, fontFamily: font.text, paddingVertical: space(2), ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null) },
  chat: { paddingVertical: space(3), minHeight: height.row, justifyContent: "center" },
  chatTitle: { flex: 1, fontSize: size.read, lineHeight: 20, fontWeight: weight.medium, letterSpacing: -0.1, color: colors.text, fontFamily: font.text },
  time: { fontSize: size.caption, color: colors.textFaint, fontFamily: font.text },
}));
