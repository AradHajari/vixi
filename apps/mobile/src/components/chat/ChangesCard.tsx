// "3 files changed +12 −3" under a turn that changed files (docs/CODING.md "File change history"; web twin:
// packages/ui/src/components/app/chat/changes.tsx). Tap to list the files; a file opens its unified diff (lazy). Undo
// (Redo once undone): a conflict asks to undo the later changes too, files changed since ask to overwrite, a busy chat
// says to wait. Records come with the history and are refetched after each turn (useChat).
import { Ionicons } from "@expo/vector-icons";
import {
  changeOutcome, changeTotals, changesByTurn, diffLines,
  type ChangeAsk, type ChangeDiff, type ChangeFile, type ChangeRecord,
} from "@hermes/client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { DURATION, easeOut, REDUCED_MOTION } from "@/lib/motion";
import { hermes } from "@/lib/hermes";
import type { Turn } from "@/lib/turns";
import { tr, trn } from "@/i18n";
import { borderW, colors, font, height, radius, size, space, themed, type, weight } from "@/theme";
import { Button, IconTile, Pill, tap } from "../ui";
import { fade } from "./anim";

interface ChangesApi { byTurn: Map<string, ChangeRecord>; sessionId: string | null; busy: boolean; refresh: () => Promise<void> }
const Ctx = createContext<ChangesApi | null>(null);

export function ChangesProvider({ turns, changes, sessionId, busy, refresh, children }: {
  turns: Turn[]; changes: ChangeRecord[]; sessionId: string | null; busy: boolean; refresh: () => Promise<void>; children: ReactNode;
}) {
  const byTurn = useMemo(() => changesByTurn(turns, changes, (t) => ({ text: t.text, at: t.sentAt ?? null })), [turns, changes]);
  const value = useMemo(() => ({ byTurn, sessionId, busy, refresh }), [byTurn, sessionId, busy, refresh]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The change card of assistant turn `turnId`, or nothing. */
export function ChangesCard({ turnId }: { turnId: string }) {
  const api = useContext(Ctx);
  const rec = api?.byTurn.get(turnId);
  if (!api || !rec || !rec.files.length) return null;
  return <Changes api={api} rec={rec} />;
}

const NOTE = { busy: "Wait for Vixi to finish", gone: "This change is too old to undo.", failed: "Couldn't do that. Try again." } as const;

/** A chevron that turns when its row opens. */
function Chevron({ open }: { open: boolean }) {
  const p = useSharedValue(open ? 1 : 0);
  useEffect(() => { p.value = REDUCED_MOTION ? (open ? 1 : 0) : withTiming(open ? 1 : 0, { duration: DURATION.slow, easing: easeOut }); }, [open, p]);
  const a = useAnimatedStyle(() => ({ transform: [{ rotate: `${p.value * 180}deg` }] }));
  return <Animated.View style={a}><Ionicons name="chevron-down" size={14} color={colors.textDim} accessible={false} /></Animated.View>;
}

function Changes({ api, rec }: { api: ChangesApi; rec: ChangeRecord }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const undone = rec.state === "undone";
  const tot = changeTotals(rec);

  const run = useCallback(async (opts: { cascade?: boolean; force?: boolean } = {}) => {
    const sid = api.sessionId;
    if (!sid) return;
    setNote(null);
    if (api.busy || !rec.undoable) { setNote(tr(NOTE.busy)); return; }
    setPending(true);
    const r = undone ? await hermes.redoChange(sid, rec.id, { force: opts.force }) : await hermes.undoChange(sid, rec.id, opts);
    const next = changeOutcome(r, { cascade: opts.cascade, redo: undone });
    if (next.kind === "done" || (next.kind === "note" && next.note === "gone")) await api.refresh();
    setPending(false);
    if (next.kind === "note") setNote(tr(NOTE[next.note]));
    else if (next.kind === "ask") confirm(next.ask, () => void (next.ask.kind === "cascade" ? run({ cascade: true }) : run({ cascade: next.ask.cascade, force: true })));
  }, [api, rec.id, rec.undoable, undone]);

  return (
    <View style={styles.card} testID="changes-card">
      <View style={styles.head}>
        <Pressable onPress={() => { tap(); setOpen((o) => !o); }} hitSlop={4} style={({ pressed }) => [styles.summary, pressed && { opacity: 0.6 }]}
          accessibilityRole="button" accessibilityState={{ expanded: open }} testID="changes-summary">
          <IconTile icon="document-text-outline" size={24} color={colors.textDim} />
          <Text style={[styles.sumText, undone && styles.struck]} numberOfLines={1}>{trn(tot.files, "one:{n} file changed|other:{n} files changed")}</Text>
          <Text style={styles.plus}>+{tot.added}</Text>
          <Text style={styles.minus}>−{tot.removed}</Text>
          {undone ? <View><Pill label={tr("Undone")} /></View> : null}
          <Chevron open={open} />
        </Pressable>
        <Button title={undone ? tr("Redo") : tr("Undo")} kind="secondary" size="sm" icon={undone ? "arrow-redo-outline" : "arrow-undo-outline"} busy={pending}
          onPress={() => void run()} testID={undone ? "changes-redo" : "changes-undo"} />
      </View>
      {note ? <Text style={styles.note} accessibilityLiveRegion="polite" testID="changes-note">{note}</Text> : null}
      {open ? (
        <Animated.View entering={fade(DURATION.slow)} style={styles.list}>
          {rec.files.map((f) => <FileRow key={f.path} api={api} rec={rec} f={f} />)}
          {rec.truncated ? <Text style={styles.note}>{tr("Only the first 200 files are listed.")}</Text> : null}
        </Animated.View>
      ) : null}
    </View>
  );
}

/** The confirm before a retry: undo the later changes too, or overwrite edits made since. */
function confirm(ask: ChangeAsk, go: () => void) {
  if (ask.kind === "cascade") {
    Alert.alert(trn(ask.count, "one:Undo this and {n} later change?|other:Undo this and {n} later changes?"), tr("Later changes edited the same files, so they are undone too."), [
      { text: tr("Cancel"), style: "cancel" },
      { text: tr("Undo all"), style: "destructive", onPress: go },
    ]);
    return;
  }
  Alert.alert(tr(ask.redo ? "These files changed since. Redo anyway?" : "These files changed since. Undo anyway?"), tr("Newer edits to these files will be overwritten."), [
    { text: tr("Cancel"), style: "cancel" },
    { text: tr(ask.redo ? "Redo anyway" : "Undo anyway"), style: "destructive", onPress: go },
  ]);
}

const STATUS = { added: { g: "+", label: "Added" }, modified: { g: "~", label: "Modified" }, deleted: { g: "−", label: "Deleted" } } as const;

function FileRow({ api, rec, f }: { api: ChangesApi; rec: ChangeRecord; f: ChangeFile }) {
  const [open, setOpen] = useState(false);
  const [diff, setDiff] = useState<ChangeDiff | "error" | null>(null);
  const slash = f.path.lastIndexOf("/");
  const st = STATUS[f.status];
  const toggle = () => {
    tap();
    setOpen((o) => !o);
    if (diff && diff !== "error") return;
    const sid = api.sessionId;
    if (!sid) return;
    setDiff(null);
    hermes.changeDiff(sid, rec.id, f.path).then(setDiff, () => setDiff("error"));
  };
  return (
    <View testID="changes-file">
      <Pressable onPress={toggle} style={({ pressed }) => [styles.file, pressed && { backgroundColor: colors.hover }]} accessibilityRole="button"
        accessibilityState={{ expanded: open }} accessibilityLabel={`${tr(st.label)}: ${f.path}`}>
        <Text style={[styles.status, f.status === "added" ? styles.stAdd : f.status === "deleted" ? styles.stDel : styles.stMod]}>{st.g}</Text>
        <Text style={styles.path} numberOfLines={1} ellipsizeMode="head">
          {slash > 0 ? <Text style={{ color: colors.textDim }}>{f.path.slice(0, slash + 1)}</Text> : null}
          <Text style={f.status === "deleted" ? styles.struck : undefined}>{f.path.slice(slash + 1)}</Text>
        </Text>
        {f.binary ? <Text style={styles.dim}>{tr("binary")}</Text> : <><Text style={styles.plus}>+{f.added}</Text><Text style={styles.minus}>−{f.removed}</Text></>}
      </Pressable>
      {open ? <DiffView d={diff} /> : null}
    </View>
  );
}

const MAX_LINES = 400;
const MAX_COLS = 500;

function DiffView({ d }: { d: ChangeDiff | "error" | null }) {
  // Bounded so a huge diff cannot stall or crash the phone: at most MAX_LINES rows, each at most MAX_COLS chars
  // (a very wide Text view can exceed Android's texture limit and draw blank).
  const all = useMemo(() => (d && d !== "error" ? diffLines(d.diff) : []), [d]);
  const lines = useMemo(() => all.slice(0, MAX_LINES).map((l) => (l.text.length > MAX_COLS ? { ...l, text: l.text.slice(0, MAX_COLS) + "…" } : l)), [all]);
  if (d === null) return <View style={styles.diffNote}><ActivityIndicator size="small" color={colors.textDim} /><Text style={styles.dim}>{tr("Loading changes…")}</Text></View>;
  if (d === "error") return <Text style={[styles.note, { color: colors.dangerText }]}>{tr("Couldn't load the changes.")}</Text>;
  if (d.binary || !lines.length) return <Text style={styles.note}>{tr(d.binary ? "Binary file: no preview." : "No text changes.")}</Text>;
  return (
    <View style={styles.diff} testID="changes-diff">
      <ScrollView style={{ maxHeight: 320 }} nestedScrollEnabled>
        <ScrollView horizontal nestedScrollEnabled>
          <View style={{ paddingVertical: 4 }}>
            {lines.map((l, i) => (
              <Text key={i} style={[styles.line, l.kind === "add" ? styles.lAdd : l.kind === "del" ? styles.lDel : l.kind === "hunk" || l.kind === "meta" ? styles.lDim : null]} selectable>{l.text || " "}</Text>
            ))}
          </View>
        </ScrollView>
      </ScrollView>
      {d.truncated || all.length > lines.length ? <Text style={[styles.note, styles.diffFoot]}>{tr("This diff is too long to show in full.")}</Text> : null}
    </View>
  );
}

const text = { fontFamily: font.text } as const;
const styles = themed(() => StyleSheet.create({
  card: { marginTop: space(3), borderRadius: radius.lg, borderWidth: borderW, borderColor: colors.border, backgroundColor: colors.surface, overflow: "hidden" },
  head: { flexDirection: "row", alignItems: "center", gap: space(2), paddingLeft: space(3), paddingRight: space(3), minHeight: height.lg },
  summary: { flex: 1, flexDirection: "row", alignItems: "center", gap: space(2), minHeight: height.lg },
  sumText: { ...text, flexShrink: 1, fontSize: size.ui, lineHeight: 20, fontWeight: weight.medium, color: colors.text },
  struck: { textDecorationLine: "line-through", color: colors.textDim },
  plus: { ...text, fontSize: size.label, color: colors.successText, fontVariant: ["tabular-nums"] },
  minus: { ...text, fontSize: size.label, color: colors.dangerText, fontVariant: ["tabular-nums"] },
  note: { ...type.small, paddingHorizontal: space(4), paddingBottom: space(3) },
  list: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingVertical: space(1) },
  file: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(3), minHeight: height.lg },
  status: { width: 24, height: 24, borderRadius: radius.xs, textAlign: "center", lineHeight: 24, fontSize: size.caption, fontFamily: font.mono, overflow: "hidden" },
  stAdd: { backgroundColor: colors.successSoft, color: colors.successText },
  stDel: { backgroundColor: colors.dangerSoft, color: colors.dangerText },
  stMod: { backgroundColor: colors.hover, color: colors.textDim },
  path: { flex: 1, fontSize: size.label, fontFamily: font.mono, color: colors.text },
  dim: { ...text, fontSize: size.caption, color: colors.textDim },
  diffNote: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(4), paddingVertical: space(2) },
  diff: { marginHorizontal: space(3), marginBottom: space(2), borderRadius: radius.md, backgroundColor: colors.codeBg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, overflow: "hidden" },
  diffFoot: { paddingTop: space(2), paddingBottom: space(2), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  line: { fontFamily: font.mono, fontSize: size.caption, lineHeight: 18, paddingHorizontal: space(3), color: colors.text },
  lAdd: { backgroundColor: colors.successSoft, color: colors.successText },
  lDel: { backgroundColor: colors.dangerSoft, color: colors.dangerText },
  lDim: { color: colors.textDim },
}));
