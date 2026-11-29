// Files in chat (docs/FILES.md §5): composer attach sheet + upload chips, user-bubble chips, assistant file cards,
// inline images with a full-screen viewer. Files are downloaded with the bearer into the cache dir (lib/fileCache).
import { Ionicons } from "@expo/vector-icons";
import { fileKindLabel, fileKindOf, formatBytes, type FileInfo, type FileKind } from "@hermes/client";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { useEffect, useState } from "react";
import { ActivityIndicator, Alert, Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { cachedFile, fileMeta, openFile, resolveMedia, shareFile } from "@/lib/fileCache";
import { THUMB_KINDS, pickedName, uploadPct, type Attachment, type FileRef } from "@/lib/files";
import type { PickedFile } from "@/lib/useAttachments";
import { colors, font, radius, size, space, type, themed, weight } from "@/theme";
import { useFileShareMenu } from "./FileLinks";
import { tap, type IconName } from "./ui";

const KIND_ICON: Record<FileKind, IconName> = {
  image: "image-outline", pdf: "document-text-outline", document: "document-text-outline", spreadsheet: "grid-outline",
  presentation: "easel-outline", audio: "musical-notes-outline", video: "film-outline", archive: "archive-outline",
  model3d: "cube-outline", text: "document-outline", code: "code-slash-outline", data: "code-outline", font: "text-outline", other: "document-outline",
};
export function KindIcon({ kind, size = 20, color = colors.textDim }: { kind: FileKind | undefined; size?: number; color?: string }) {
  return <Ionicons name={KIND_ICON[kind ?? "other"] ?? "document-outline"} size={size} color={color} />;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");

// ---------------------------------------------------------------- hooks

export function useFileMeta(id: string | null): { info: FileInfo | null; error: string | null } {
  const [s, setS] = useState<{ id: string | null; info: FileInfo | null; error: string | null }>({ id: null, info: null, error: null });
  useEffect(() => {
    if (!id) return;
    let live = true;
    fileMeta(id).then((info) => { if (live) setS({ id, info, error: null }); }, (e) => { if (live) setS({ id, info: null, error: errText(e) }); });
    return () => { live = false; };
  }, [id]);
  return s.id === id ? { info: s.info, error: s.error } : { info: null, error: null };
}

/** Local URI of a stored file / thumbnail once downloaded. `id: null` = don't load. */
export function useCachedUri(id: string | null, opts: { thumb?: boolean; name?: string } = {}): { uri: string | null; error: boolean } {
  const key = id ? `${id}${opts.thumb ? ":thumb" : ""}` : null;
  const [s, setS] = useState<{ key: string | null; uri: string | null; error: boolean }>({ key: null, uri: null, error: false });
  useEffect(() => {
    if (!id) return;
    let live = true;
    cachedFile(id, opts).then((uri) => { if (live) setS({ key, uri, error: false }); }, () => { if (live) setS({ key, uri: null, error: true }); });
    return () => { live = false; };
  }, [key, opts.name]);
  return s.key === key ? { uri: s.uri, error: s.error } : { uri: null, error: false };
}

function useOpener(id: string) {
  const [busy, setBusy] = useState<"open" | "share" | null>(null);
  const run = (what: "open" | "share", info?: FileInfo | null) => {
    if (busy) return;
    tap();
    setBusy(what);
    (what === "open" ? openFile(id, info) : shareFile(id, info))
      .catch((e) => Alert.alert("Couldn't open the file", errText(e)))
      .finally(() => setBusy(null));
  };
  return { busy, open: (info?: FileInfo | null) => run("open", info), share: (info?: FileInfo | null) => run("share", info) };
}

// ---------------------------------------------------------------- thumbnails

function Thumb({ id, kind, hasThumb, localUri, size = 40 }: { id: string | null; kind: FileKind; hasThumb: boolean; localUri?: string; size?: number }) {
  const remote = useCachedUri(!localUri && hasThumb ? id : null, { thumb: true });
  const src = localUri ?? remote.uri;
  return (
    <View style={[st.thumb, { width: size, height: size }, size >= 44 && { borderRadius: radius.field }]}>
      {src ? <Image source={{ uri: src }} style={{ width: size, height: size }} resizeMode="cover" testID="file-thumb" /> : <KindIcon kind={kind} />}
    </View>
  );
}

// ---------------------------------------------------------------- user bubble chips

/** An attachment chip in a sent user message. Tap: open (preview / share sheet). */
export function FileChip({ file }: { file: FileRef }) {
  const meta = useFileMeta(file.mime && file.size != null ? null : file.id);
  const kind = meta.info?.kind ?? file.kind;
  const size = meta.info?.size ?? file.size;
  const detail = size != null ? formatBytes(size) : file.summary ?? fileKindLabel(kind);
  const { busy, open } = useOpener(file.id);
  const hasThumb = meta.info ? meta.info.hasThumb : kind === "image";
  return (
    <Pressable onPress={() => open(meta.info)} testID="file-chip" accessibilityRole="button" accessibilityLabel={`${file.name}, ${detail}. Open`} style={({ pressed }) => [st.chip, pressed && { opacity: 0.8 }]}>
      <Thumb id={file.id} kind={kind} hasThumb={hasThumb} localUri={file.localUri} size={36} />
      <View style={{ minWidth: 0, flexShrink: 1, marginLeft: space(2) }}>
        <Text style={st.attName} numberOfLines={1} testID="file-chip-name">{file.name}</Text>
        <Text style={st.attMeta} numberOfLines={1}>{busy ? "Opening…" : detail}</Text>
      </View>
    </Pressable>
  );
}

// ---------------------------------------------------------------- assistant: file cards, inline images

/** `pages` counts slides for decks and sheets for workbooks (same unit rule as the server's file summary). */
function countLabel(n: number, kind: FileKind): string {
  const unit = kind === "presentation" ? "slide" : kind === "spreadsheet" ? "sheet" : "page";
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** `[name](hermes-file:<id>)` in a reply: kind icon / thumbnail, name, kind · size. Tap opens; share button. */
export function FileCard({ id, name }: { id: string; name: string }) {
  const { info, error } = useFileMeta(id);
  const displayName = info?.name ?? name;
  const kind = info?.kind ?? fileKindOf(name);
  const { busy, open, share } = useOpener(id);
  const menu = useFileShareMenu(id, displayName, () => share(info));
  const detail = error ? "Not available" : [fileKindLabel(kind), info ? formatBytes(info.size) : null, info?.pages ? countLabel(info.pages, kind) : null].filter(Boolean).join(" · ");
  return (
    <Pressable onPress={() => !error && open(info)} disabled={!!error} testID="file-card" accessibilityRole="button" accessibilityLabel={`${displayName}, ${detail}. Open`}
      style={({ pressed }) => [st.card, pressed && { backgroundColor: colors.surface2 }]}>
      <Thumb id={id} kind={kind} hasThumb={!!info?.hasThumb && THUMB_KINDS.has(kind)} size={44} />
      <View style={{ flex: 1, minWidth: 0, marginLeft: space(3) }}>
        <Text style={st.cardName} numberOfLines={1} testID="file-card-name">{displayName}</Text>
        <Text style={type.small} numberOfLines={1} testID="file-card-detail">{busy === "open" ? "Opening…" : detail}</Text>
      </View>
      {error ? null : (
        <Pressable onPress={menu.open} hitSlop={10} style={({ pressed }) => [st.cardBtn, pressed && { backgroundColor: colors.hover }]} testID="file-card-share" accessibilityLabel={`Share or save ${displayName}`}>
          {busy === "share" || menu.busy ? <ActivityIndicator size="small" color={colors.textDim} /> : <Ionicons name="share-outline" size={20} color={colors.textDim} />}
        </Pressable>
      )}
      {menu.sheet}
    </Pressable>
  );
}

/** `![alt](hermes-file:<id>)`: downloaded with the bearer, shown inline; tap → full-screen viewer. */
export function InlineImage({ id, alt }: { id: string; alt: string }) {
  const { info, error: metaError } = useFileMeta(id);
  const { uri, error } = useCachedUri(info ? id : null, { name: info?.name });
  const [open, setOpen] = useState(false);
  if (metaError || error || (info && info.kind !== "image")) return <FileCard id={id} name={info?.name ?? (alt || "image")} />;
  const ratio = info?.width && info?.height ? info.width / info.height : undefined;
  return (
    <>
      {uri ? (
        <Pressable onPress={() => { tap(); setOpen(true); }} testID="inline-image" accessibilityRole="imagebutton" accessibilityLabel={`${alt || info?.name || "Image"}. View full screen`}>
          <SizedImage uri={uri} ratio={ratio} />
        </Pressable>
      ) : (
        <View style={st.imgLoading} accessibilityLabel={`Loading ${alt || "image"}`}><ActivityIndicator color={colors.textDim} /></View>
      )}
      {open && uri ? <ImageViewer uri={uri} id={id} info={info} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** `![alt](data:image/png;base64,…)`. */
export function DataImage({ uri, alt }: { uri: string; alt: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable onPress={() => setOpen(true)} accessibilityRole="imagebutton" accessibilityLabel={alt || "Image"} testID="data-image"><SizedImage uri={uri} /></Pressable>
      {open ? <ImageViewer uri={uri} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function SizedImage({ uri, ratio: known }: { uri: string; ratio?: number }) {
  const [ratio, setRatio] = useState<number | undefined>(known);
  return (
    <Image
      source={{ uri }}
      onLoad={(e) => { const s = e.nativeEvent.source; if (!known && s?.width && s?.height) setRatio(s.width / s.height); }}
      style={[st.img, { aspectRatio: ratio ?? 4 / 3 }]}
      resizeMode="contain"
    />
  );
}

/** Full-screen viewer with share (Save Image / Save to Files / another app). */
export function ImageViewer({ uri, id, info, onClose }: { uri: string; id?: string; info?: FileInfo | null; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const opener = useOpener(id ?? "");
  const menu = useFileShareMenu(id ?? null, info?.name ?? "Image", () => opener.share(info));
  return (
    <Modal visible animationType="fade" onRequestClose={onClose} statusBarTranslucent supportedOrientations={["portrait", "landscape"]}>
      <View style={st.viewer} testID="image-viewer">
        <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" maximumZoomScale={4} minimumZoomScale={1} centerContent contentContainerStyle={{ flexGrow: 1, alignItems: "center", justifyContent: "center" }}
          showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}>
          <Image source={{ uri }} style={{ width, height: height - insets.top - insets.bottom - 120 }} resizeMode="contain" testID="image-viewer-image" />
        </ScrollView>
        <View style={[st.viewerBar, { top: insets.top + space(2) }]}>
          <Pressable onPress={onClose} hitSlop={12} style={st.viewerBtn} testID="image-viewer-close" accessibilityLabel="Close">
            <Ionicons name="close" size={22} color="#fff" />
          </Pressable>
          <Text style={[type.heading, { flex: 1, marginHorizontal: space(3), color: "#fff" }]} numberOfLines={1}>{info?.name ?? ""}</Text>
          {id ? (
            <Pressable onPress={menu.open} hitSlop={12} style={st.viewerBtn} testID="image-viewer-share" accessibilityLabel="Share or save">
              {opener.busy || menu.busy ? <ActivityIndicator color="#fff" /> : <Ionicons name="share-outline" size={20} color="#fff" />}
            </Pressable>
          ) : null}
        </View>
        {info ? (
          <Text style={[type.small, st.viewerMeta, { bottom: insets.bottom + space(4) }]}>
            {[fileKindLabel(info.kind), formatBytes(info.size), info.width ? `${info.width}×${info.height}` : null].filter(Boolean).join(" · ")}
          </Text>
        ) : null}
        {menu.sheet}
      </View>
    </Modal>
  );
}

/** An upstream `MEDIA:/abs/path` line: registered through files/resolve, then shown as an image or a card. */
export function MediaFileCard({ path }: { path: string }) {
  const [s, setS] = useState<{ info: FileInfo | null; error: string | null }>({ info: null, error: null });
  useEffect(() => {
    let live = true;
    resolveMedia(path).then((info) => { if (live) setS({ info, error: null }); }, (e) => { if (live) setS({ info: null, error: errText(e) }); });
    return () => { live = false; };
  }, [path]);
  const name = path.split("/").pop() || path;
  if (s.info) return s.info.kind === "image" ? <InlineImage id={s.info.id} alt={s.info.name} /> : <FileCard id={s.info.id} name={s.info.name} />;
  return (
    <View style={st.card} testID="media-pending">
      <View style={[st.thumb, { width: 44, height: 44, borderRadius: radius.field }]}><KindIcon kind={fileKindOf(name)} /></View>
      <Text style={[st.cardName, { flex: 1, marginLeft: space(3) }]} numberOfLines={1}>{name}</Text>
      {s.error ? <Text style={[type.small, { color: colors.dangerText }]} numberOfLines={1}>{s.error}</Text> : <ActivityIndicator size="small" color={colors.textDim} />}
    </View>
  );
}

/** Opens a `MEDIA:` path (registered through files/resolve first); a link in running text uses this. */
export function openMediaPath(path: string) {
  tap();
  resolveMedia(path).then((info) => openFile(info.id, info)).catch((e) => Alert.alert("Couldn't open the file", errText(e)));
}

const st = themed(() => StyleSheet.create({
  // The file-type tile: the icon tile look (soft fill), or the picture when there is a thumbnail.
  thumb: { borderRadius: radius.sm, overflow: "hidden", backgroundColor: colors.hover, alignItems: "center", justifyContent: "center" },
  attName: { color: colors.text, fontSize: size.label, lineHeight: 18, fontWeight: weight.medium, fontFamily: font.text },
  attMeta: { color: colors.textDim, fontSize: size.caption, lineHeight: 16, fontFamily: font.text },
  chip: { flexDirection: "row", alignItems: "center", maxWidth: 240, padding: 6, paddingRight: space(3), borderRadius: radius.field, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  card: { flexDirection: "row", alignItems: "center", padding: space(3), marginVertical: space(1), borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth * 2, borderColor: colors.border, maxWidth: 440, minHeight: 68 },
  cardName: { color: colors.text, fontSize: size.read, lineHeight: 20, fontWeight: weight.medium, letterSpacing: -0.1, fontFamily: font.text },
  cardBtn: { width: 36, height: 36, borderRadius: radius.md, alignItems: "center", justifyContent: "center", marginLeft: space(2) },
  img: { width: "100%", maxWidth: 440, maxHeight: 360, borderRadius: radius.lg, backgroundColor: colors.hover, marginVertical: space(1) },
  imgLoading: { width: 240, height: 160, borderRadius: radius.lg, backgroundColor: colors.hover, alignItems: "center", justifyContent: "center", marginVertical: space(1) },
  // The full-screen viewer stays black in both themes (it shows a picture, not the app).
  viewer: { flex: 1, backgroundColor: "#000" },
  viewerBar: { position: "absolute", left: space(3), right: space(3), flexDirection: "row", alignItems: "center" },
  viewerBtn: { width: 44, height: 44, borderRadius: radius.full, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.14)" },
  viewerMeta: { position: "absolute", left: 0, right: 0, textAlign: "center", color: "rgba(255,255,255,0.7)" },
}));
