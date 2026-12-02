// Workspaces UI pieces shared by the Chats tab, the chat screen and the workspace screen (workspaces contract E):
// the "Move to workspace" sheet, the "New workspace" sheet, the chat header chip with its action sheet, and the
// suggestion banner / auto-assign undo notice shown in a chat.
import type { Session, SessionWorkspace, WorkspaceSummary } from "@hermes/client";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { Button, CheckMark, Field, Press, Sheet, SheetOption, tap } from "@/components/ui";
import { toast } from "@/components/Toast";
import { tr, trf, trn } from "@/i18n";
import { DURATION, REDUCED_MOTION } from "@/lib/motion";
import {
  acceptSuggestion, clearAutoAdded, createWorkspace, createWorkspaceFor, dismissSuggestion, loadSuggestion, loadWorkspaces,
  setSessionWorkspace, useWorkspaces, wsEmoji,
} from "@/lib/workspaces";
import { colors, font, height, radius, size, space, themed, type, weight } from "@/theme";

export const WS_EMOJIS = ["📁", "📚", "💼", "💻", "🔬", "🏠", "🎯", "✈️", "💪", "🎨", "🎵", "💰", "🧠", "🌱", "🛠️", "❤️"];

const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : tr("Something went wrong"));
const fail = (title: string, e: unknown) => Alert.alert(title, errText(e));

/** A row of emoji choices (one tap selects; the selected one is ringed). */
export function EmojiPicker({ value, onChange, testID }: { value: string | null; onChange: (e: string) => void; testID?: string }) {
  return (
    <View style={styles.emojis} accessibilityRole="radiogroup" accessibilityLabel="Emoji" testID={testID}>
      {WS_EMOJIS.map((e) => (
        <Pressable key={e} onPress={() => { tap(); onChange(e); }} accessibilityRole="radio" accessibilityState={{ selected: value === e }} accessibilityLabel={e}
          style={[styles.emoji, value === e && styles.emojiOn]} testID={testID ? `${testID}-${e}` : undefined}>
          <Text style={{ fontSize: size.h3 }}>{e}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Name + emoji; creates the workspace (with `sessionId` in it when given) and hands it back. */
export function NewWorkspaceSheet({ open, onClose, sessionId, onCreated }: {
  open: boolean; onClose: () => void; sessionId?: string | null; onCreated?: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState<string>("📁");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (open) { setName(""); setEmoji("📁"); setErr(null); } }, [open]);
  const save = async () => {
    const n = name.trim().slice(0, 80);
    if (!n) return;
    setBusy(true); setErr(null);
    try {
      const w = sessionId ? await createWorkspaceFor(sessionId, n, emoji) : await createWorkspace({ name: n, emoji });
      onClose();
      toast(trf("Created {name}", { name: w.name }));
      onCreated?.(w.id);
    } catch (e) { setErr(errText(e)); }
    setBusy(false);
  };
  return (
    <Sheet open={open} onClose={() => !busy && onClose()} title="New workspace" testID="ws-new-sheet" dirty={!!name.trim()}
      footer={<Button testID="ws-new-create" title="Create" busy={busy} disabled={!name.trim()} onPress={() => void save()} />}>
      <Text style={[type.small, { marginBottom: space(4) }]}>Group the chats for one ongoing task. Vixi keeps track of what's done and what's next.</Text>
      <Field testID="ws-new-name" value={name} onChangeText={setName} placeholder="e.g. Job hunt, Learn quantum physics" autoFocus autoCapitalize="sentences" maxLength={80} onSubmitEditing={() => void save()} />
      <EmojiPicker value={emoji} onChange={setEmoji} testID="ws-new-emoji" />
      {err ? <Text style={styles.err} testID="ws-new-error" accessibilityLiveRegion="polite">{err}</Text> : null}
    </Sheet>
  );
}

/** One workspace as a sheet choice: its emoji, name and chat count. */
function WorkspaceOption({ w, selected, onPress, testID }: { w: WorkspaceSummary; selected?: boolean; onPress: () => void; testID?: string }) {
  return (
    <Press onPress={onPress} testID={testID} selected={selected} accessibilityLabel={w.name} scale={0.99} style={styles.option}>
      <View style={styles.optionIcon}><Text style={{ fontSize: size.input }}>{wsEmoji(w)}</Text></View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.optionLabel} numberOfLines={1}>{w.name}</Text>
        <Text style={type.small}>{trn(w.sessionCount, "one:{n} chat|other:{n} chats")}</Text>
      </View>
      {selected ? <CheckMark size={18} color={colors.text} /> : null}
    </Press>
  );
}

/** "Move to workspace": every workspace, then New workspace… and (when in one) Remove from workspace. */
export function MoveToWorkspaceSheet({ session, onClose }: { session: Pick<Session, "id" | "title" | "workspace"> | null; onClose: () => void }) {
  const list = useWorkspaces((s) => s.list);
  const [creating, setCreating] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  useEffect(() => { if (session) void loadWorkspaces(); }, [session]);
  const current = session?.workspace?.id ?? null;
  const move = (id: string | null) => {
    if (!session) return;
    const sid = session.id;
    setTarget(sid);
    onClose();
    const name = id ? list?.find((w) => w.id === id)?.name ?? "" : session.workspace?.name ?? "";
    setSessionWorkspace(sid, id).then(
      () => toast(id ? trf("Moved to {name}", { name }) : trf("Removed from {name}", { name })),
      (e) => fail("Couldn't move this chat", e),
    );
  };
  return (
    <>
      <Sheet open={!!session} onClose={onClose} title="Move to workspace" testID="ws-move-sheet">
        <View style={{ marginHorizontal: -space(1) }}>
          {(list ?? []).filter((w) => !w.archived).map((w) => (
            <WorkspaceOption key={w.id} w={w} selected={w.id === current} onPress={() => (w.id === current ? onClose() : move(w.id))} testID={`ws-move-${w.id}`} />
          ))}
          {list && !list.length ? <Text style={[type.small, { paddingHorizontal: space(3), paddingBottom: space(2) }]}>No workspaces yet.</Text> : null}
          <SheetOption icon="add-circle-outline" label="New workspace…" onPress={() => { setTarget(session?.id ?? null); onClose(); setCreating(true); }} testID="ws-move-new" />
          {current ? <SheetOption icon="remove-circle-outline" label="Remove from workspace" onPress={() => move(null)} testID="ws-move-remove" /> : null}
        </View>
      </Sheet>
      <NewWorkspaceSheet open={creating} onClose={() => setCreating(false)} sessionId={target} />
    </>
  );
}

/** The chat header chip: emoji + name, or a quiet "Add to workspace" when the chat is in none (and workspaces exist). */
export function WorkspaceChip({ workspace, onPress, hasAny }: { workspace: SessionWorkspace | null | undefined; onPress: () => void; hasAny: boolean }) {
  if (!workspace && !hasAny) return null;
  return (
    <Pressable onPress={() => { tap(); onPress(); }} hitSlop={8} accessibilityRole="button" testID="session-workspace-chip"
      accessibilityLabel={workspace ? trf("Workspace: {name}", { name: workspace.name }) : tr("Add to workspace")}
      style={({ pressed }) => [styles.chip, !workspace && styles.chipGhost, pressed && { opacity: 0.6 }]}>
      <Text style={styles.chipText} numberOfLines={1} maxFontSizeMultiplier={1.3}>
        {workspace ? `${wsEmoji(workspace)} ${workspace.name}` : `+ ${tr("Add to workspace")}`}
      </Text>
    </Pressable>
  );
}

/** The chip's action sheet: open the workspace, move, remove, or a new workspace for this chat. */
export function ChatWorkspaceSheet({ open, onClose, session }: { open: boolean; onClose: () => void; session: Pick<Session, "id" | "title" | "workspace"> | null }) {
  const router = useRouter();
  const [moving, setMoving] = useState<typeof session>(null);
  const [creating, setCreating] = useState(false);
  const ws = session?.workspace ?? null;
  const remove = () => {
    if (!session || !ws) return;
    onClose();
    setSessionWorkspace(session.id, null).then(() => toast(trf("Removed from {name}", { name: ws.name })), (e) => fail("Couldn't move this chat", e));
  };
  return (
    <>
      <Sheet open={open} onClose={onClose} title={ws ? `${wsEmoji(ws)} ${ws.name}` : tr("Add to workspace")} testID="session-workspace-sheet">
        <View style={{ marginHorizontal: -space(1) }}>
          {ws ? <SheetOption icon="folder-open-outline" label="Open workspace" onPress={() => { onClose(); router.push(`/w/${ws.id}`); }} testID="session-ws-open" /> : null}
          <SheetOption icon="swap-horizontal-outline" label={ws ? "Move to another workspace" : "Choose a workspace"} onPress={() => { onClose(); setMoving(session); }} testID="session-ws-move" />
          <SheetOption icon="add-circle-outline" label="New workspace" onPress={() => { onClose(); setCreating(true); }} testID="session-ws-new" />
          {ws ? <SheetOption icon="remove-circle-outline" label="Remove from workspace" onPress={remove} testID="session-ws-remove" /> : null}
        </View>
      </Sheet>
      <MoveToWorkspaceSheet session={moving} onClose={() => setMoving(null)} />
      <NewWorkspaceSheet open={creating} onClose={() => setCreating(false)} sessionId={session?.id ?? null} />
    </>
  );
}

/**
 * In a chat: Vixi's suggestion ("This looks like part of Job hunt. Add it?" / "Make a workspace for Quantum physics?"),
 * or, right after Vixi put the chat into a workspace by itself, "Added to X · Undo" for 8 s.
 */
export function WorkspaceNotices({ sessionId, inWorkspace }: { sessionId: string | null; inWorkspace: boolean }) {
  const sug = useWorkspaces((s) => (sessionId ? s.suggestions[sessionId] ?? null : null));
  const auto = useWorkspaces((s) => (sessionId && s.autoAdded?.sessionId === sessionId ? s.autoAdded : null));
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (sessionId && !inWorkspace) void loadSuggestion(sessionId); }, [sessionId, inWorkspace]);
  useEffect(() => {
    if (!auto) return;
    const t = setTimeout(clearAutoAdded, Math.max(0, 8000 - (Date.now() - auto.at)));
    return () => clearTimeout(t);
  }, [auto]);
  const enter = REDUCED_MOTION ? undefined : FadeIn.duration(DURATION.base);
  const exit = REDUCED_MOTION ? undefined : FadeOut.duration(DURATION.fast);
  if (auto && sessionId) {
    const undo = () => {
      clearAutoAdded();
      setSessionWorkspace(sessionId, null).catch((e) => fail("Couldn't move this chat", e));
    };
    return (
      <Animated.View entering={enter} exiting={exit} style={styles.notice} testID="ws-auto-added" accessibilityLiveRegion="polite">
        <Text style={[type.small, { flex: 1, color: colors.text }]} numberOfLines={2}>{trf("Added to {name}", { name: `${wsEmoji(auto.workspace)} ${auto.workspace.name}` })}</Text>
        <Pressable onPress={() => { tap(); undo(); }} hitSlop={10} accessibilityRole="button" testID="ws-auto-undo"><Text style={styles.link}>Undo</Text></Pressable>
      </Animated.View>
    );
  }
  if (!sug || !sessionId || inWorkspace) return null;
  const isNew = !sug.workspace;
  const name = sug.workspace ? `${wsEmoji(sug.workspace)} ${sug.workspace.name}` : `${sug.newEmoji ?? "📁"} ${sug.newName ?? ""}`;
  const related = sug.relatedSessionIds.length;
  const text = isNew
    ? (related ? trn(related, "one:Make a workspace for {name}? ({n} related chat)|other:Make a workspace for {name}? ({n} related chats)", { name }) : trf("Make a workspace for {name}?", { name }))
    : trf("This looks like part of {name}. Add it?", { name });
  const accept = async () => {
    setBusy(true);
    try { const w = await acceptSuggestion(sessionId); toast(trf("Added to {name}", { name: w.name })); } catch (e) { fail("Couldn't add this chat", e); }
    setBusy(false);
  };
  return (
    <Animated.View entering={enter} exiting={exit} style={styles.notice} testID="ws-suggestion">
      <Text style={[type.small, { flex: 1, color: colors.text }]} numberOfLines={3}>{text}</Text>
      <Pressable disabled={busy} onPress={() => { tap(); void accept(); }} hitSlop={8} accessibilityRole="button" testID="ws-suggestion-accept"><Text style={styles.link}>{isNew ? "Create" : "Add"}</Text></Pressable>
      <Pressable disabled={busy} onPress={() => { tap(); void dismissSuggestion(sessionId); }} hitSlop={8} accessibilityRole="button" testID="ws-suggestion-dismiss"><Text style={[styles.link, { color: colors.textDim }]}>Not now</Text></Pressable>
    </Animated.View>
  );
}

const styles = themed(() => StyleSheet.create({
  emojis: { flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(1), marginBottom: space(1) },
  emoji: { width: height.lg, height: height.lg, borderRadius: radius.field, alignItems: "center", justifyContent: "center", backgroundColor: colors.hover, borderWidth: 2, borderColor: "transparent" },
  emojiOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  err: { color: colors.dangerText, marginTop: space(2), fontSize: size.label, lineHeight: 18, fontFamily: font.text },
  // Same shape as a SheetOption row, with the workspace's emoji in the icon tile.
  option: { flexDirection: "row", alignItems: "center", gap: space(3), paddingVertical: space(2), paddingHorizontal: space(3), borderRadius: radius.sm, minHeight: height.row },
  optionIcon: { width: 32, height: 32, borderRadius: radius.sm, backgroundColor: colors.hover, alignItems: "center", justifyContent: "center" },
  optionLabel: { fontSize: size.read, lineHeight: 20, fontWeight: weight.medium, letterSpacing: -0.1, color: colors.text, fontFamily: font.text },
  chip: { marginTop: 4, maxWidth: 220, paddingHorizontal: space(2), minHeight: 22, justifyContent: "center", borderRadius: radius.full, backgroundColor: colors.hover },
  chipGhost: { backgroundColor: "transparent", borderWidth: StyleSheet.hairlineWidth * 2, borderColor: colors.hairline },
  chipText: { fontSize: size.caption, fontWeight: weight.medium, color: colors.textDim, fontFamily: font.text },
  notice: { flexDirection: "row", alignItems: "center", gap: space(3), marginHorizontal: space(3), marginTop: space(2), paddingHorizontal: space(3), paddingVertical: space(2), minHeight: height.lg, borderRadius: radius.field, backgroundColor: colors.accentSoft },
  link: { color: colors.accentStrong, fontWeight: weight.semibold, fontSize: size.label, fontFamily: font.text },
}));
