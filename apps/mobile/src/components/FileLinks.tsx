// Public links on the phone (docs/FILES.md §6): the file card's share button offers "Send file…" (the bytes, native
// share sheet) and "Copy public link" (a URL anyone can open without Vixi), plus "Stop sharing link" while one is live.
import { fileLinkState, type FileLink } from "@hermes/protocol";
import * as Clipboard from "expo-clipboard";
import { useEffect, useState, type ReactNode } from "react";
import { ActionSheetIOS, ActivityIndicator, Alert, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { activeLinks, copyPublicLink, stopPublicLinks } from "@/lib/fileLinks";
import { LINK_STRINGS as S, linkDate } from "@/lib/files";
import { hermes } from "@/lib/hermes";
import { colors, font, radius, size, space, type, themed, weight } from "@/theme";
import { toast } from "./Toast";
import { Button, CheckMark, Sheet, SheetOption, announce, tap } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : S.failed);

/** The share button's menu for one stored file. `open()` shows it; render `sheet` (Android's bottom sheet) once. */
export function useFileShareMenu(fileId: string | null, name: string, onSend: () => void): { open: () => void; busy: boolean; sheet: ReactNode } {
  const [busy, setBusy] = useState(false);
  const [android, setAndroid] = useState<FileLink[] | null | false>(false); // false = closed

  const copy = async (known: FileLink[] | null) => {
    if (!fileId) return;
    setBusy(true);
    try {
      const link = await copyPublicLink(fileId, known);
      toast(S.copied(linkDate(link.expiresAt)), "link");
    } catch (e) { Alert.alert(name, errText(e)); } finally { setBusy(false); }
  };
  const stop = (known: FileLink[]) => {
    if (!fileId) return;
    Alert.alert(S.stopConfirm, undefined, [
      { text: S.cancel, style: "cancel" },
      { text: S.stop, style: "destructive", onPress: () => {
        setBusy(true);
        stopPublicLinks(fileId, known).then(() => toast(S.stopped, "close-circle"), (e) => Alert.alert(name, errText(e))).finally(() => setBusy(false));
      } },
    ]);
  };

  const open = async () => {
    tap();
    if (!fileId) { onSend(); return; }
    setBusy(true);
    const links = await activeLinks(fileId).catch(() => [] as FileLink[]);
    setBusy(false);
    if (links === null) { onSend(); return; } // this Vixi has no links yet: the share button just sends the file
    if (Platform.OS === "ios") {
      const options = [S.sendFile, S.copyLink, ...(links.length ? [S.stopLink] : []), S.cancel];
      ActionSheetIOS.showActionSheetWithOptions(
        { title: name, options, cancelButtonIndex: options.length - 1, destructiveButtonIndex: links.length ? 2 : undefined },
        (i) => { if (i === 0) onSend(); else if (i === 1) void copy(links); else if (i === 2 && links.length) stop(links); },
      );
    } else setAndroid(links);
  };

  const sheet = (
    <Sheet open={android !== false} onClose={() => setAndroid(false)} title={name} testID="file-share-menu">
      <SheetOption icon="share-outline" label={S.sendFile} onPress={() => { setAndroid(false); onSend(); }} testID="file-share-send" />
      <SheetOption icon="link-outline" label={S.copyLink} description={S.copiedBody} onPress={() => { const l = android || null; setAndroid(false); void copy(l); }} testID="file-share-copy-link" />
      {android && android.length ? (
        <SheetOption icon="close-circle-outline" tone="warn" label={S.stopLink} onPress={() => { const l = android; setAndroid(false); stop(l); }} testID="file-share-stop-link" />
      ) : null}
    </Sheet>
  );
  return { open: () => void open(), busy, sheet };
}

/** Under a share_file step that made a public link: the URL with Copy and Stop sharing (same as the web tool card). */
export function PublicLinkRow({ link }: { link: { id: string; url: string; expiresAt: string; fileId?: string } }) {
  const [copied, setCopied] = useState(false);
  const [state, setState] = useState<"live" | "stopping" | "stopped">("live");
  // The tool result is a snapshot from when the link was made: ask control whether it still works (stopped elsewhere,
  // expired, or its file deleted), so a dead link is never offered for Copy.
  const [active, setActive] = useState<FileLink[] | null>(null);
  useEffect(() => {
    if (!link.fileId) return;
    let live = true;
    activeLinks(link.fileId).then((l) => { if (live) setActive(l); }, () => {});
    return () => { live = false; };
  }, [link.fileId]);
  const ended = state === "stopped" ? "stopped" : fileLinkState(link, active);
  if (ended === "stopped") return <Text style={[type.small, s.row]} testID="public-link-stopped">{S.stopped}</Text>;
  if (ended === "expired") return <Text style={[type.small, s.row]} testID="public-link-expired">{S.expired}</Text>;
  const stop = () => Alert.alert(S.stopConfirm, undefined, [
    { text: S.cancel, style: "cancel" },
    { text: S.stop, style: "destructive", onPress: () => {
      setState("stopping");
      hermes.revokeFileLink(link.id).then(() => { setState("stopped"); announce(S.stopped); }, (e) => { setState("live"); Alert.alert(S.stop, errText(e)); });
    } },
  ]);
  return (
    <View style={s.row} testID="public-link-row">
      <View style={s.urlRow}>
        <TextInput value={link.url} editable={false} selectTextOnFocus style={s.url} numberOfLines={1} accessibilityLabel={S.copyLink} />
        <Button title={copied ? S.copiedShort : S.copy} kind="secondary" size="sm" leading={copied ? <CheckMark size={14} color={colors.text} /> : undefined} icon="copy-outline" testID="public-link-copy"
          onPress={() => { void Clipboard.setStringAsync(link.url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400); }); }} />
      </View>
      <View style={s.metaRow}>
        <Text style={type.small}>{S.expires(linkDate(link.expiresAt))}</Text>
        <Pressable onPress={stop} disabled={state === "stopping"} hitSlop={8} accessibilityRole="button" testID="public-link-stop">
          {state === "stopping" ? <ActivityIndicator size="small" color={colors.dangerText} /> : <Text style={s.stop}>{S.stop}</Text>}
        </Pressable>
      </View>
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  row: { marginTop: space(1), padding: space(3), borderRadius: radius.md, backgroundColor: colors.hover, gap: space(2) },
  urlRow: { flexDirection: "row", alignItems: "center", gap: space(2) },
  url: { flex: 1, minWidth: 0, fontFamily: font.mono, fontSize: size.label, color: colors.text, paddingVertical: 6, paddingHorizontal: 0 },
  metaRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 20 },
  stop: { fontSize: size.label, fontWeight: weight.medium, color: colors.dangerText, fontFamily: font.text },
}));
