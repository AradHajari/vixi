// Shared bits of the "What Vixi knows" screens (src/app/knows/*): slow-load hook with the "Waking Vixi..." state,
// error + retry, a path picker sheet, a text editor sheet, confirm, export/share and import.
import { factForYou } from "@hermes/protocol";
import { HermesApiError, type ArchivedFact, type Fact, type FactSensitivity, type MemNode, type SkillNode } from "@hermes/client";
import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Platform, Share, Text, View } from "react-native";
import { Button, Card, Empty, Field, FilterChip, IconTile, Pill, Row, Sheet, SheetOption, SkeletonRows, haptic } from "@/components/ui";
import { friendly } from "@/lib/chatErrors";
import { hermes } from "@/lib/hermes";
import { PRIVATE_HINT, archiveKey, archiveReason, cleanPath, factMarks, matchPaths } from "@/lib/knows";
import { sanitizeServerCopy } from "@/lib/policy";
import { Glyph } from "@/components/Glyph";
import { colors, space, type } from "@/theme";

export function knowsError(e: unknown): string {
  if (e instanceof HermesApiError) {
    if (e.status === 0 || e.code === "network") return "Can't reach Vixi AI. Check your connection.";
    if (e.code === "instance_unavailable") return friendly(e);
    return sanitizeServerCopy(e.message, Platform.OS, e.code);
  }
  return e instanceof Error ? sanitizeServerCopy(e.message, Platform.OS) : "Something went wrong.";
}

/** Loads `fn` (and on reload). `slow` turns on after 1.5 s: the instance is probably waking. */
export function useKnowsLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const gen = useRef(0);
  const load = useCallback(async (quiet = false) => {
    const g = ++gen.current;
    if (!quiet) { setError(null); setSlow(false); }
    const timer = setTimeout(() => { if (g === gen.current) setSlow(true); }, 1500);
    try { const d = await fn(); if (g === gen.current) { setData(d); setError(null); } }
    catch (e) { if (g === gen.current) setError(knowsError(e)); }
    finally { clearTimeout(timer); if (g === gen.current) setSlow(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { setData(null); void load(); }, [load]);
  return { data, setData, error, slow, reload: load };
}

/** Skeleton rows, or "Waking Vixi..." when it is slow, or the error with Try again. Renders nothing once loaded. */
export function LoadState({ loaded, error, slow, onRetry, testID }: { loaded: boolean; error: string | null; slow: boolean; onRetry: () => void; testID?: string }) {
  if (error && !loaded) return (
    <View testID={`${testID}-error`}>
      <Empty icon="cloud-offline-outline" title={error} action={<Button title="Try again" kind="secondary" size="md" onPress={onRetry} testID={`${testID}-retry`} />} />
    </View>
  );
  if (loaded) return null;
  return (
    <View style={{ marginTop: space(6), gap: space(3) }} testID={slow ? undefined : `${testID}-loading`}>
      {slow ? (
        <Card testID="knows-waking">
          <View style={{ flexDirection: "row", gap: space(3), alignItems: "center" }}>
            <IconTile icon="moon-outline" />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={type.heading}>Waking Vixi…</Text>
              <Text style={type.small}>Vixi was resting to save energy. This can take up to 45 seconds.</Text>
            </View>
          </View>
        </Card>
      ) : null}
      <SkeletonRows n={5} />
    </View>
  );
}

/** Destructive confirm (Alert on phones; runs straight away on web). */
export function confirmAction(title: string, message: string, action: string, go: () => void) {
  if (Platform.OS === "web") { go(); return; }
  Alert.alert(title, message, [{ text: "Cancel", style: "cancel" }, { text: action, style: "destructive", onPress: go }]);
}

/** Runs an edit, shows a failure as an Alert. Returns true when it worked. */
export async function attempt(fn: () => Promise<unknown>): Promise<boolean> {
  try { await fn(); haptic.success(); return true; }
  catch (e) { Alert.alert("Couldn't do that", knowsError(e)); return false; }
}

/** "Move to…": pick a place from the tree, or (allowNew) type a new path. */
export function PathSheet({ open, onClose, title, hint, options, allowNew, initial, onPick, testID = "path-sheet" }: {
  open: boolean; onClose: () => void; title: string; hint?: string; options: string[]; allowNew: boolean; initial: string;
  onPick: (path: string) => Promise<void> | void; testID?: string;
}) {
  const [q, setQ] = useState(initial);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setQ(initial); }, [open, initial]);
  const typed = cleanPath(q);
  const shown = matchPaths(options, q, 40);
  const pick = async (p: string) => { setBusy(true); try { await onPick(p); } finally { setBusy(false); } };
  return (
    <Sheet open={open} onClose={onClose} title={title} testID={testID}
      footer={allowNew ? <Button title={`Move to ${typed || "…"}`} disabled={!typed || busy} busy={busy} onPress={() => void pick(typed)} testID={`${testID}-confirm`} /> : undefined}>
      {hint ? <Text style={[type.small, { marginBottom: space(3) }]}>{hint}</Text> : null}
      <Field label={allowNew ? "Pick a place or type a new path" : "Pick a place"} value={q} onChangeText={setQ} placeholder="e.g. Dana, or Work/Projects" autoCapitalize="sentences" testID={`${testID}-input`}
        returnKeyType="done" onSubmitEditing={() => { if (allowNew && typed) void pick(typed); }} />
      {shown.length === 0 ? <Text style={[type.small, { paddingVertical: space(2) }]}>{allowNew ? "Nothing here yet. Type a path like people/dana to make a new place." : "No other place to pick."}</Text> : null}
      <View style={{ marginHorizontal: -space(3) }}>
        {shown.map((p) => <SheetOption key={p} icon="folder-outline" label={p} onPress={() => void pick(p)} disabled={busy} />)}
      </View>
    </Sheet>
  );
}

/** A sheet with one text box and Save (edit a fact or summary, add a fact). */
export function TextSheet({ open, onClose, title, initial, placeholder, multiline, saveTitle = "Save", onSave, testID = "text-sheet", allowEmpty }: {
  open: boolean; onClose: () => void; title: string; initial: string; placeholder?: string; multiline?: boolean; saveTitle?: string;
  onSave: (text: string) => Promise<boolean | void>; testID?: string; allowEmpty?: boolean;
}) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setText(initial); }, [open, initial]);
  const ok = allowEmpty || !!text.trim();
  return (
    <Sheet open={open} onClose={onClose} title={title} testID={testID} dirty={text.trim() !== initial.trim() && !busy}
      footer={<Button title={saveTitle} disabled={!ok || busy} busy={busy} testID={`${testID}-save`}
        onPress={async () => { setBusy(true); try { if ((await onSave(text.trim())) !== false) onClose(); } finally { setBusy(false); } }} />}>
      <Field value={text} onChangeText={setText} placeholder={placeholder} multiline={multiline} autoFocus autoCapitalize="sentences" autoCorrect
        accessibilityLabel={title} testID={`${testID}-input`} style={multiline ? { minHeight: 120, maxHeight: 160 } : undefined} />
    </Sheet>
  );
}

/** Saves `text` to the cache and opens the share sheet (RN Share on web / when sharing is unavailable). */
export async function shareText(text: string, name: string, mime: string) {
  if (Platform.OS !== "web") {
    const f = new File(Paths.cache, name.replace(/[^\w .-]+/g, "_") || "vixi-memory.txt");
    if (f.exists) f.delete();
    f.create();
    f.write(text);
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(f.uri, { mimeType: mime, UTI: mime === "application/json" ? "public.json" : "net.daringfireball.markdown", dialogTitle: "Export memory" });
      return;
    }
  }
  await Share.share({ title: name, message: text });
}

/** Lets the user pick a Vixi memory export (JSON). null = cancelled; throws "bad" when it isn't JSON. */
export async function pickExportFile(): Promise<unknown | null> {
  const r = await DocumentPicker.getDocumentAsync({ type: ["application/json", "public.json", "*/*"], copyToCacheDirectory: true, multiple: false });
  if (r.canceled || !r.assets[0]) return null;
  const a = r.assets[0];
  const raw = Platform.OS === "web" && a.file ? await a.file.text() : await new File(a.uri).text();
  try { return JSON.parse(raw); } catch { throw new Error("That file isn't a Vixi memory export (JSON)."); }
}

/** Add a fact anywhere: where (pick or type a path) + what. One sheet, so no modal is chained after another. */
export function AddFactSheet({ open, onClose, paths, initialPath, onAdd }: {
  open: boolean; onClose: () => void; paths: string[]; initialPath: string; onAdd: (path: string, text: string) => Promise<boolean>;
}) {
  const [where, setWhere] = useState(initialPath);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setWhere(initialPath); setText(""); } }, [open, initialPath]);
  const path = cleanPath(where);
  const shown = matchPaths(paths, where, 8).filter((p) => p !== path);
  return (
    <Sheet open={open} onClose={onClose} title="Add a fact" testID="knows-add"
      footer={<Button title="Add fact" disabled={!path || !text.trim() || busy} busy={busy} testID="knows-add-save"
        onPress={async () => { setBusy(true); try { if (await onAdd(path, text.trim())) onClose(); } finally { setBusy(false); } }} />}>
      <Field label="About (a person, place or topic)" value={where} onChangeText={setWhere} placeholder="e.g. Dana, or Work/Projects" autoCapitalize="sentences" testID="knows-add-where" />
      {shown.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginBottom: space(3) }}>
          {shown.map((p) => <FilterChip key={p} label={p} onPress={() => setWhere(p)} />)}
        </View>
      ) : null}
      <Field label="What should Vixi remember?" value={text} onChangeText={setText} placeholder="Something Vixi should remember" multiline autoCapitalize="sentences" autoCorrect
        testID="knows-add-text" style={{ minHeight: 96, maxHeight: 240 }} />
    </Sheet>
  );
}

/** The small marks under a fact: Private, Temporary (with its day). Renders nothing for an ordinary fact. */
export function FactMarks({ fact, testID }: { fact: Fact; testID?: string }) {
  const m = factMarks(fact);
  if (!m.private && !m.temporary) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(1.5), opacity: m.past && !m.private ? 0.6 : 1 }} testID={testID}>
      {m.private ? <Pill label="Private" icon="lock-closed-outline" /> : null}
      {m.temporary ? <Pill label={m.temporary} icon="time-outline" /> : null}
    </View>
  );
}

const PRIVACY: Array<{ value: FactSensitivity; label: string; description?: string }> = [
  { value: "normal", label: "Normal" },
  { value: "personal", label: "Personal" },
  { value: "sensitive", label: "Private", description: PRIVATE_HINT },
];

/** Privacy (Normal / Personal / Private) and Keep for good / Make temporary for one fact. `onNode` gets the node each change returns. */
export function FactOptionsSheet({ open, onClose, path, fact, onNode }: {
  open: boolean; onClose: () => void; path: string; fact: Fact | null; onNode: (node: MemNode) => void;
}) {
  const [busy, setBusy] = useState(false);
  const privacy: FactSensitivity = fact?.sensitivity ?? "normal";
  const temporary = fact?.tier === "short";
  const set = async (meta: { sensitivity?: FactSensitivity; keep?: boolean }) => {
    if (!fact || busy) return;
    setBusy(true);
    try { await attempt(async () => { onNode((await hermes.setMemoryFactMeta(path, fact.text, meta)).node); }); }
    finally { setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Privacy and keeping" testID="knows-fact-options">
      {fact ? <Text style={[type.small, { marginBottom: space(3) }]} numberOfLines={3}>{factForYou(fact.text)}</Text> : null}
      <Text style={[type.small, { marginBottom: space(1) }]}>Privacy</Text>
      {PRIVACY.map((o) => (
        <SheetOption key={o.value} label={o.label} description={o.description} selected={privacy === o.value} testID={`knows-privacy-${o.value}`}
          onPress={() => { if (privacy !== o.value) void set({ sensitivity: o.value }); }} />
      ))}
      <View style={{ height: space(4) }} />
      {privacy === "sensitive" ? (
        <Text style={type.small}>Private facts are always kept until you delete them.</Text>
      ) : (
        <>
          <Text style={[type.small, { marginBottom: space(2) }]}>{temporary ? "Vixi keeps this for a while, then moves it to the archive." : "Vixi keeps this until you delete it."}</Text>
          <Button title={temporary ? "Keep for good" : "Make temporary"} kind="secondary" icon={temporary ? "bookmark-outline" : "time-outline"} busy={busy} disabled={busy}
            onPress={() => void set({ keep: temporary })} testID={temporary ? "knows-fact-keep" : "knows-fact-temporary"} />
        </>
      )}
      <View style={{ height: space(4) }} />
    </Sheet>
  );
}

/** The archive: facts that left the memory by themselves. Restore one, or delete it for good. */
export function ArchiveSheet({ open, onClose, onChanged }: { open: boolean; onClose: () => void; onChanged: () => void }) {
  const [rows, setRows] = useState<ArchivedFact[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setRows(null); setError(null);
    hermes.memoryArchive().then((r) => { if (live) setRows(r.archived ?? []); }).catch((e) => { if (live) setError(knowsError(e)); });
    return () => { live = false; };
  }, [open]);
  const act = async (a: ArchivedFact, fn: (key: string) => Promise<{ archived: ArchivedFact[] }>) => {
    setBusy(archiveKey(a));
    try { if (await attempt(async () => { setRows((await fn(archiveKey(a))).archived ?? []); })) onChanged(); }
    finally { setBusy(null); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Archive" testID="knows-archive">
      <Text style={[type.small, { marginBottom: space(3) }]}>Facts that left Vixi's memory by themselves. Nothing here is deleted unless you delete it.</Text>
      {error ? <Text style={type.body}>{error}</Text> : null}
      {!rows && !error ? <SkeletonRows n={3} /> : null}
      {rows && !rows.length ? <Empty icon="archive-outline" title="Nothing in the archive" /> : null}
      {rows?.map((a, i) => (
        <View key={`${archiveKey(a)}-${i}`} style={{ paddingVertical: space(3), borderTopWidth: i ? 1 : 0, borderTopColor: colors.line }} testID={`knows-archive-${i}`}>
          <Text style={type.body} selectable>{factForYou(a.text)}</Text>
          <Text style={[type.small, { marginTop: 2 }]}>{[a.path, a.date].filter(Boolean).join(" · ")}</Text>
          {archiveReason(a) ? <Text style={[type.small, { marginTop: 2 }]}>{archiveReason(a)}</Text> : null}
          <View style={{ flexDirection: "row", gap: space(2), marginTop: space(2) }}>
            <Button title="Restore" kind="secondary" small icon="arrow-undo-outline" busy={busy === archiveKey(a)} disabled={!!busy} testID={`knows-archive-restore-${i}`}
              onPress={() => void act(a, (k) => hermes.restoreArchivedFact(k))} />
            <Button title="Delete for good" kind="danger" small icon="trash-outline" disabled={!!busy} testID={`knows-archive-delete-${i}`}
              onPress={() => confirmAction("Delete for good?", `Vixi will forget this fact. This can't be undone.\n\n${factForYou(a.text)}`, "Delete for good", () => void act(a, (k) => hermes.deleteArchivedFact(k)))} />
          </View>
        </View>
      ))}
      <View style={{ height: space(4) }} />
    </Sheet>
  );
}

/** One skill row: branch or leaf, with the "Learned with you" / "Edited by Vixi" badge. Call it as a function inside a `Card` so the rows group. */
export function SkillRow({ node, onPress }: { node: SkillNode; onPress: () => void }) {
  const badge = node.kind === "leaf" && node.locked ? <Pill label="Locked" icon="lock-closed-outline" />
    : node.learned ? <Pill label={node.kind === "leaf" ? "Learned with you" : "Learned"} tone="accent" /> : node.edited ? <Pill label="Edited by Vixi" /> : null;
  return (
    <Row icon={node.kind === "branch" ? "folder-outline" : "sparkles-outline"} title={node.path.split("/").pop() ?? node.name} subtitle={node.description || (node.kind === "branch" ? `${node.children.length} inside` : null)}
      onPress={onPress} testID={`knows-skill-${node.path}`}
      right={badge ? <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>{badge}<Glyph name="chevron" size={14} color={colors.placeholder} stroke={2} /></View> : undefined} />
  );
}
