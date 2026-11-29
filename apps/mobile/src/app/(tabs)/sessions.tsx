import { Ionicons } from "@expo/vector-icons";
import { snippetParts, type Session, type SessionSearchHit } from "@hermes/client";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, type LayoutChangeEvent, Platform, Pressable, RefreshControl, SectionList, StyleSheet, Text, View } from "react-native";
import Swipeable, { type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import Animated, { interpolate, useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import { TabHeader } from "@/components/ScreenHeader";
import { Button, Empty, Field, PageTitle, Press, SearchField, Segmented, Sheet, SheetOption, SkeletonRows, speak, Stagger, useScrolled } from "@/components/ui";
import { MoveToWorkspaceSheet, NewWorkspaceSheet } from "@/components/workspaces/WorkspaceSheets";
import { trn } from "@/i18n";
import { loadWorkspaces, useWorkspaces, workspaceSections, wsEmoji } from "@/lib/workspaces";
import type { WorkspaceSummary } from "@hermes/client";
import { Glyph } from "@/components/Glyph";
import { OriginBadge } from "@/components/chat/OriginBadge";
import { dateGroups, plainPreview, relTime, agoSpoken } from "@/lib/format";
import { cleanTitle, sessionEditError } from "@/lib/sessionEdit";
import { deleteChat, refreshSessions, renameChat, useStore } from "@/lib/store";
import { colors, font, radius, size, space, type, themed, weight } from "@/theme";
import { haptics } from "@/lib/haptics";
import { useOutboxCount, outbox } from "@/lib/trust/outboxStore";
import { useOnline } from "@/lib/trust/netState";
import { hermes } from "@/lib/hermes";
import { mergeSearch, searchable, type SearchRow } from "@/lib/sessionSearch";

/** Splits a title that wraps to two lines at the word boundary nearest its middle, so the lines are balanced (RN has no text-wrap: balance). */
export function balancedBreak(title: string): string {
  const words = title.trim().split(/\s+/);
  if (words.length < 2) return title;
  const half = title.length / 2;
  let best = 1, bestD = Infinity, at = 0;
  for (let i = 0; i < words.length - 1; i++) {
    at += words[i]!.length + (i ? 1 : 0);
    const d = Math.abs(at - half);
    if (d < bestD) { bestD = d; best = i + 1; }
  }
  return `${words.slice(0, best).join(" ")}\n${words.slice(best).join(" ")}`;
}
const balancedCache = new Map<string, boolean>(); // titles known to wrap to two lines: split on first paint on later visits
function BalancedTitle({ title }: { title: string }) {
  const two = balancedCache.get(title) === true;
  const [split, setSplit] = useState(two);
  useEffect(() => setSplit(balancedCache.get(title) === true), [title]);
  const text = split ? balancedBreak(title) : title;
  // The real title stays the accessible name, so VoiceOver never reads the inserted line break.
  return <Text style={styles.itemTitle} numberOfLines={2} accessibilityLabel={title} onTextLayout={(e) => { if (!split && e.nativeEvent.lines.length === 2) { balancedCache.set(title, true); setSplit(true); } }}>{text}</Text>;
}

/** The matched message text under a search result, the matched words in bold. */
function Snippet({ text }: { text: string }) {
  return (
    <Text style={styles.preview} numberOfLines={2} testID="session-snippet">
      {snippetParts(text).map((p, i) => (p.hit ? <Text key={i} style={styles.hit}>{p.text}</Text> : p.text))}
    </Text>
  );
}

/** The Rename/Delete group grows with the swipe, so the whole group (both actions) is visible mid-reveal, never a clipped slice. */
function SwipeGroup({ progress, children }: { progress: SharedValue<number>; children: ReactNode }) {
  // Android keeps the original fixed-width panel until the growing group is proven on an Android build.
  const style = useAnimatedStyle(() => ({ width: interpolate(progress.value, [0, 1], [0, 176], "clamp"), opacity: interpolate(progress.value, [0, 0.04], [0, 1], "clamp") }));
  if (Platform.OS !== "ios") return <View style={[styles.actions, { width: 176 }]}>{children}</View>;
  return <Animated.View style={[styles.actions, style]}>{children}</Animated.View>;
}

/** Labels fade in once there is room, so a half-open group shows clean icons instead of clipped words. */
function SwipeLabel({ progress, children, color = "#FFFFFF" }: { progress: SharedValue<number>; children: string; color?: string }) {
  const style = useAnimatedStyle(() => ({ opacity: interpolate(progress.value, [0.5, 0.85], [0, 1], "clamp") }));
  return <Animated.Text style={[styles.actionText, { color }, style]} numberOfLines={1} ellipsizeMode="clip" maxFontSizeMultiplier={1.3}>{children}</Animated.Text>;
}

export default function Sessions() {
  const router = useRouter();
  const { scrolled, scrollProps } = useScrolled();
  const all = useStore((s) => s.sessions);
  const booted = useStore((s) => s.booted);
  const [query, setQuery] = useState("");
  const waiting = useOutboxCount();
  const online = useOnline();
  // Full-text search of the messages, 300 ms after typing stops; only the latest query's answer lands. No answer
  // (offline, too short, or the call failed) = the local title/preview filter alone.
  const [hits, setHits] = useState<{ q: string; list: SessionSearchHit[] } | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    const q = query.trim();
    const n = ++seq.current;
    if (!searchable(q) || !online) { setHits(null); return; }
    const t = setTimeout(() => {
      hermes.searchSessions(q).then((list) => { if (n === seq.current) setHits({ q, list }); }, () => { if (n === seq.current) setHits(null); });
    }, 300);
    return () => clearTimeout(t);
  }, [query, online]);
  const searching = !!query.trim();
  const sessions = useMemo<SearchRow[]>(() => mergeSearch(all, query, hits && hits.q === query.trim() ? hits.list : null), [all, query, hits]);
  // Rows fade in once when the list first appears, not again each time they scroll back into view.
  const intro = useRef(true);
  useEffect(() => { const t = setTimeout(() => { intro.current = false; }, 700); return () => clearTimeout(t); }, []);
  const [refreshing, setRefreshing] = useState(false);
  // Long-press (or the VoiceOver actions) opens the chat menu: Rename / Delete.
  const [menu, setMenu] = useState<Session | null>(null);
  const [renaming, setRenaming] = useState<Session | null>(null);
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const startRename = (s: Session) => { setMenu(null); setDraft(s.title ?? ""); setErr(null); setRenaming(s); };
  const saveRename = async () => {
    const t = cleanTitle(draft);
    if (!renaming || !t) return;
    setBusy(true); setErr(null);
    try { await renameChat(renaming.id, t); setRenaming(null); } catch (e) { setErr(sessionEditError(e, "rename")); }
    setBusy(false);
  };
  const confirmDelete = (s: Session) => {
    setMenu(null);
    const go = () => deleteChat(s.id).catch((e) => Alert.alert("Couldn't delete", sessionEditError(e, "delete")));
    if (Platform.OS === "web") { void go(); return; }
    Alert.alert("Delete this chat?", `"${s.title || "Untitled chat"}" and its messages will be removed. This can't be undone.`, [{ text: "Cancel", style: "cancel" }, { text: "Delete", style: "destructive", onPress: () => void go() }]);
  };
  // Recent = date groups; Workspaces = a section per workspace (pinned first), "No workspace" last.
  const [view, setView] = useState<"recent" | "workspaces">("recent");
  const workspaces = useWorkspaces((s) => s.list);
  useFocusEffect(useCallback(() => { void loadWorkspaces(); }, []));
  const [moving, setMoving] = useState<Session | null>(null);
  const [creatingWs, setCreatingWs] = useState(false);
  const grouped = view === "workspaces" && !searching;
  // Results keep their search order (title matches first, then message matches) in one untitled section.
  const sections = useMemo<Array<{ title: string; key?: string; workspace?: WorkspaceSummary | null; data: SearchRow[] }>>(() => (searching ? [{ title: "", data: sessions }]
    : grouped ? workspaceSections(sessions, workspaces ?? []).map((g) => ({ ...g, title: g.workspace?.name ?? "No workspace", data: g.data as SearchRow[] }))
    : dateGroups(sessions, (s) => s.last_active ?? s.started_at)), [searching, grouped, sessions, workspaces]);
  // testIDs keep the flat index (session-0 is the most recent chat).
  const indexOf = useMemo(() => new Map(sessions.map((s, i) => [s.id, i])), [sessions]);

  // Swipe left for Rename / Delete (the long-press menu and the "..." button stay). One row open at a time.
  const open = useRef<SwipeableMethods | null>(null);
  // Leaving the tab with a row open must not freeze it open (the screen came back blank): close it on blur.
  useFocusEffect(useCallback(() => () => { open.current?.close(); open.current = null; }, []));
  const [heights, setHeights] = useState<Record<string, number>>({});
  const actions = (s: Session, close: () => void, progress: SharedValue<number>) => (
    <View style={[styles.actionsWrap, heights[s.id] ? { height: heights[s.id] } : null]}>
    <SwipeGroup progress={progress}>
      <Pressable onPress={() => { close(); startRename(s); }} style={({ pressed }) => [styles.action, { backgroundColor: colors.surface3 }, pressed && { opacity: 0.85 }]} accessibilityRole="button" accessibilityLabel={`Rename ${s.title || "Untitled chat"}`} testID="session-swipe-rename">
        <Ionicons name="pencil" size={18} color={colors.text} /><SwipeLabel progress={progress} color={colors.text}>Rename</SwipeLabel>
      </Pressable>
      <Pressable onPress={() => { close(); confirmDelete(s); }} style={({ pressed }) => [styles.action, { backgroundColor: colors.dangerStrong }, pressed && { opacity: 0.85 }]} accessibilityRole="button" accessibilityLabel={`Delete ${s.title || "Untitled chat"}`} testID="session-swipe-delete">
        <Ionicons name="trash" size={18} color="#FFFFFF" /><SwipeLabel progress={progress}>Delete</SwipeLabel>
      </Pressable>
    </SwipeGroup>
    </View>
  );

  const item = ({ item: s }: { item: SearchRow }) => {
    const index = indexOf.get(s.id) ?? 0;
    let ref: SwipeableMethods | null = null;
    return (
      <RowIn intro={intro.current} i={index} onLayout={(e) => { const h = Math.round(e.nativeEvent.layout.height); setHeights((m) => (m[s.id] === h ? m : { ...m, [s.id]: h })); }}>
        <Swipeable
          ref={(r) => { ref = r; }} friction={1.6} rightThreshold={36} overshootRight={false} containerStyle={styles.swipe}
          animationOptions={{ damping: 20, stiffness: 220, mass: 1 }}
          onSwipeableWillOpen={() => { haptics.tap(); if (open.current && open.current !== ref) open.current.close(); open.current = ref; }}
          renderRightActions={(progress) => actions(s, () => ref?.close(), progress)}
          childrenContainerStyle={{ backgroundColor: colors.bg }}
        >
        <Press onPress={() => router.push(`/session/${s.id}`)} onLongPress={() => setMenu(s)} style={styles.item} testID={`session-${index}`} accessibilityLabel={speak(s.title || "Untitled chat", s.source === "voice" ? "Voice chat" : null, agoSpoken(s.last_active ?? s.started_at) || null, s.snippet ? snippetParts(s.snippet).map((p) => p.text).join("") : s.preview ? plainPreview(String(s.preview)) : null)}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
              {s.source === "voice" ? <Ionicons name="mic-outline" size={14} color={colors.textDim} accessible={false} /> : null}
              {!grouped && s.workspace ? <Text style={{ fontSize: size.label }} accessibilityLabel={s.workspace.name}>{wsEmoji(s.workspace)}</Text> : null}
              <BalancedTitle title={s.title || "Untitled chat"} />
              {outbox.all().some((e) => e.sessionId === s.id) ? <Ionicons name="time-outline" size={14} color={colors.warnText} accessibilityLabel="Waiting to send" /> : null}
              <Text style={styles.time}>{relTime(s.last_active ?? s.started_at)}</Text>
              <Press onPress={() => setMenu(s)} accessibilityLabel={`More options for ${s.title || "Untitled chat"}`} hitSlop={10} testID={`session-more-${index}`}>
                <Ionicons name="ellipsis-horizontal" size={16} color={colors.placeholder} />
              </Press>
            </View>
            {s.snippet ? <Snippet text={s.snippet} />
              : s.preview ? <Text style={styles.preview} numberOfLines={1}>{plainPreview(String(s.preview))}</Text> : null}
            <View style={{ marginTop: 4 }}><OriginBadge session={s} testID={`session-origin-${index}`} /></View>
          </View>
        </Press>
        </Swipeable>
      </RowIn>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <TabHeader title="Chats" scrolled={scrolled} />
      <SectionList
        {...scrollProps}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        sections={sections}
        keyExtractor={(s) => s.id}
        renderSectionFooter={({ section }) => (grouped && section.workspace && !section.data.length ? <Text style={[type.small, { paddingVertical: space(2) }]}>{section.workspace.sessionCount ? "Older chats. Open the workspace to see them." : "No chats yet."}</Text> : null)}
        renderItem={item}
        renderSectionHeader={({ section }) => (grouped ? <WorkspaceHeader w={section.workspace ?? null} shown={section.data.length} onOpen={(id) => router.push(`/w/${id}`)} />
          : section.title ? <Text style={styles.section} accessibilityRole="header">{section.title}</Text> : null)}
        ListHeaderComponent={(
          <View>
            <PageTitle title="Chats" />
            {waiting ? (
              <Text style={[type.small, { paddingBottom: space(2), color: colors.warnText }]} testID="sessions-waiting" accessibilityLiveRegion="polite">
                {online ? `Sending ${waiting} waiting ${waiting === 1 ? "message" : "messages"}…` : `${waiting} ${waiting === 1 ? "message" : "messages"} will send when you're back online`}
              </Text>
            ) : null}
            <SearchField value={query} onChangeText={setQuery} placeholder="Search chats" testID="sessions-search" style={{ marginTop: space(1) }} />
            {searching ? null : (
              <View style={{ marginTop: space(3) }}>
                <Segmented testID="sessions-view" label="Show" value={view} onChange={setView}
                  options={[{ value: "recent", label: "Recent" }, { value: "workspaces", label: "Workspaces" }]} />
              </View>
            )}
            {grouped ? <Button title="New workspace" kind="secondary" size="md" icon="add" onPress={() => setCreatingWs(true)} testID="sessions-new-workspace" style={{ alignSelf: "flex-start", marginTop: space(4) }} /> : null}
          </View>
        )}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: space(10) }}
        ItemSeparatorComponent={() => <View style={styles.sep} />}
        ListEmptyComponent={query.trim() ? <Empty icon="search-outline" title="No matching chats" body="Try a different word." />
          : !booted ? <View style={{ marginTop: space(4) }}><SkeletonRows n={6} /></View>
          : <Empty icon="chatbubbles-outline" title="No chats yet" body="Start one from Home or tap the pencil." action={<Button title="New chat" size="md" onPress={() => router.push("/session/new")} />} />}
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await refreshSessions(); open.current?.close(); setRefreshing(false); }} />}
      />
      <Sheet open={!!menu} onClose={() => setMenu(null)} title={menu?.title || "Untitled chat"} testID="session-menu">
        <SheetOption icon="pencil-outline" label="Rename" onPress={() => menu && startRename(menu)} testID="session-rename" />
        <SheetOption icon="folder-outline" label="Move to workspace" onPress={() => { const s = menu; setMenu(null); setMoving(s); }} testID="session-move-workspace" />
        <SheetOption icon="trash-outline" label="Delete" tone="danger" onPress={() => menu && confirmDelete(menu)} testID="session-delete" />
      </Sheet>
      <MoveToWorkspaceSheet session={moving} onClose={() => setMoving(null)} />
      <NewWorkspaceSheet open={creatingWs} onClose={() => setCreatingWs(false)} onCreated={(id) => router.push(`/w/${id}`)} />
      <Sheet open={!!renaming} onClose={() => !busy && setRenaming(null)} title="Rename chat" testID="session-rename-sheet"
        footer={<Button testID="session-rename-save" title="Save" busy={busy} disabled={!cleanTitle(draft)} onPress={() => void saveRename()} />}>
        <Field testID="session-rename-input" value={draft} onChangeText={setDraft} placeholder="Chat name" autoFocus maxLength={120} onSubmitEditing={() => void saveRename()} />
        {err ? <Text style={[type.small, { color: colors.dangerText, marginBottom: space(1) }]} testID="session-rename-error" accessibilityLiveRegion="polite">{err}</Text> : null}
      </Sheet>
    </View>
  );
}

/** A workspace's section header in the Workspaces view: emoji, name, chat + next-up counts; opens the workspace. */
function WorkspaceHeader({ w, shown, onOpen }: { w: WorkspaceSummary | null; shown: number; onOpen: (id: string) => void }) {
  if (!w) return shown ? <Text style={styles.section} accessibilityRole="header">No workspace</Text> : null;
  const counts = [trn(w.sessionCount, "one:{n} chat|other:{n} chats"), w.openTodos ? trn(w.openTodos, "one:{n} next up|other:{n} next up") : null, w.status !== "active" ? (w.status === "done" ? "Done" : "Paused") : null].filter(Boolean).join(" · ");
  return (
    <Press onPress={() => onOpen(w.id)} style={styles.wsHeader} testID={`ws-section-${w.id}`} accessibilityLabel={speak(w.name, counts)} accessibilityHint="Opens the workspace">
      <View style={styles.wsTile}><Text style={{ fontSize: size.input }}>{wsEmoji(w)}</Text></View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.wsName} numberOfLines={1}>{w.pinned ? "📌 " : ""}{w.name}</Text>
        <Text style={styles.time}>{counts}</Text>
      </View>
      <Glyph name="chevron" size={14} color={colors.placeholder} stroke={2} />
    </Press>
  );
}

/** A row that arrives with the list's stagger on first paint only (rows scrolled back into view do not replay it). */
function RowIn({ intro, i, onLayout, children }: { intro: boolean; i: number; onLayout: (e: LayoutChangeEvent) => void; children: ReactNode }) {
  const [staggered] = useState(intro);
  return <View onLayout={onLayout}>{staggered ? <Stagger i={i}>{children}</Stagger> : children}</View>;
}

const styles = themed(() => StyleSheet.create({
  wsHeader: { flexDirection: "row", alignItems: "center", gap: space(3), marginTop: space(6), marginBottom: space(1), paddingVertical: space(1), minHeight: 44 },
  wsTile: { width: 32, height: 32, borderRadius: radius.sm, backgroundColor: colors.hover, alignItems: "center", justifyContent: "center" },
  wsName: { fontSize: size.read, lineHeight: 20, fontWeight: weight.semibold, color: colors.text, fontFamily: font.text, letterSpacing: -0.1 },
  section: { fontSize: size.label, fontWeight: weight.semibold, letterSpacing: -0.05, color: colors.textDim, fontFamily: font.text, marginTop: space(6), marginBottom: space(1) },
  item: { paddingVertical: space(3), minHeight: 60, justifyContent: "center", backgroundColor: colors.bg },
  itemTitle: { flex: 1, fontSize: size.read, lineHeight: 20, fontWeight: weight.medium, color: colors.text, fontFamily: font.text, letterSpacing: -0.1 },
  preview: { fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text, marginTop: 2 },
  hit: { fontWeight: weight.semibold, color: colors.text },
  time: { fontSize: size.caption, lineHeight: 16, color: colors.textFaint, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  swipe: { backgroundColor: colors.bg, borderRadius: radius.field },
  // The reveal is one rounded group the full height of the row, like iOS Mail: icon over label, centred.
  actionsWrap: { width: 176 + space(2), alignItems: "flex-end" },
  actions: { flexDirection: "row", flex: 1, borderRadius: radius.field, overflow: "hidden" },
  action: { flex: 1, alignSelf: "stretch", alignItems: "center", justifyContent: "center", gap: 4 },
  actionText: { fontSize: size.caption, fontWeight: weight.semibold, fontFamily: font.text, textAlign: "center" },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
}));
