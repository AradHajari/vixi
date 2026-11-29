// File cards and thumbnails for stored files (`hermes-file:<id>`): in answers, under user bubbles, in tool details.
import { Ionicons } from "@expo/vector-icons";
import { fileKindLabel, fileKindOf, formatBytes } from "@hermes/client";
import { useState } from "react";
import { ActivityIndicator, Alert, Image, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { shareFile } from "@/lib/fileCache";
import { openFile, useFileImage } from "@/lib/fileSource";
import { borderW, colors, font, height, radius, size, space, type, themed, weight } from "@/theme";
import { useFileShareMenu } from "../FileLinks";
import { IconButton, IconTile, Press, type IconName } from "../ui";

const KIND_ICON: Record<string, IconName> = {
  image: "image-outline", pdf: "document-text-outline", document: "document-text-outline", spreadsheet: "grid-outline",
  presentation: "easel-outline", audio: "musical-notes-outline", video: "film-outline", archive: "archive-outline",
  model3d: "cube-outline", text: "document-outline", code: "code-slash-outline", data: "server-outline", font: "text-outline", other: "document-outline",
};
export const fileIcon = (name: string, mime?: string | null): IconName => KIND_ICON[fileKindOf(name, mime)] ?? "document-outline";

/** Opens a stored file (preview / share sheet); says so when it can't. */
export function openStored(id: string, name: string, mime?: string) {
  return openFile(id, name, mime).catch((e) => Alert.alert(name, e instanceof Error ? e.message : "Couldn't open this file."));
}

/** Full-screen image viewer (tap to close). */
export function ImageViewer({ src, onClose }: { src: { uri: string; headers?: Record<string, string> } | null; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={!!src} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={[styles.viewer, { paddingTop: insets.top, paddingBottom: insets.bottom }]} onPress={onClose} accessibilityLabel="Close image">
        {src ? <Image source={src} style={{ width: "100%", height: "100%" }} resizeMode="contain" /> : null}
      </Pressable>
    </Modal>
  );
}

/** Opens a stored file and reports busy while it downloads, so the tap never looks dead. */
function useOpenBusy(id: string, name: string, mime?: string) {
  const [busy, setBusy] = useState(false);
  const open = () => { if (busy) return; setBusy(true); void openStored(id, name, mime).finally(() => setBusy(false)); };
  return { busy, open };
}

/** A stored file as a card: icon (or thumbnail), name, kind · size. Tap opens it. */
export function FileCard({ id, name, size, mime, summary, testID }: { id: string; name: string; size?: number; mime?: string; summary?: string; testID?: string }) {
  const kind = fileKindOf(name, mime);
  const img = useFileImage(kind === "image" ? id : null, true);
  const full = useFileImage(kind === "image" ? id : null, false);
  const [view, setView] = useState(false);
  const op = useOpenBusy(id, name, mime);
  const meta = [fileKindLabel(kind), formatBytes(size)].filter(Boolean).join(" · ");
  const menu = useFileShareMenu(id, name, () => void shareFile(id, { name, mime: mime ?? "" }).catch((e) => Alert.alert(name, e instanceof Error ? e.message : "Couldn't share this file.")));
  return (
    <>
      <Press onPress={() => (kind === "image" ? setView(true) : op.open())} style={styles.card} testID={testID ?? `file-${id}`} accessibilityLabel={`Open ${name}`}>
        {img ? <View style={styles.icon}><Image source={img} style={StyleSheet.absoluteFill} resizeMode="cover" /></View> : <IconTile icon={fileIcon(name, mime)} size={32} />}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.name} numberOfLines={1}>{name}</Text>
          <Text style={type.small} numberOfLines={1}>{summary || meta}</Text>
        </View>
        {menu.busy ? <View style={styles.shareBusy}><ActivityIndicator size="small" color={colors.textDim} /></View>
          : <IconButton icon="share-outline" size={32} onPress={menu.open} label={`Share ${name}`} testID={`file-${id}-share`} />}
        {op.busy ? <ActivityIndicator size="small" color={colors.textDim} testID="file-opening" /> : <Ionicons name={kind === "image" ? "expand-outline" : "arrow-down-outline"} size={16} color={colors.textDim} />}
      </Press>
      {menu.sheet}
      <ImageViewer src={view ? full ?? img : null} onClose={() => setView(false)} />
    </>
  );
}

/** A stored file as a one-line pill (for bullets and other tight spots): kind icon, name, tap opens it. */
export function FileChip({ id, name, mime }: { id: string; name: string; mime?: string }) {
  const kind = fileKindOf(name, mime);
  const full = useFileImage(kind === "image" ? id : null, false);
  const [view, setView] = useState(false);
  const op = useOpenBusy(id, name, mime);
  return (
    <>
      <Press onPress={() => (kind === "image" ? setView(true) : op.open())} style={styles.fileChip} hitSlop={4} testID="file-chip" accessibilityLabel={`Open ${name}`}>
        <Ionicons name={fileIcon(name, mime)} size={16} color={colors.textDim} />
        <Text style={styles.chipText} numberOfLines={1}>{name}</Text>
        {op.busy ? <ActivityIndicator size="small" color={colors.textDim} testID="file-opening" /> : <Ionicons name={kind === "image" ? "expand-outline" : "arrow-down-outline"} size={14} color={colors.textDim} />}
      </Press>
      <ImageViewer src={view ? full : null} onClose={() => setView(false)} />
    </>
  );
}

/** An image stored as a file, shown inline (answers: `![alt](hermes-file:<id>)`). */
export function FileImage({ id, alt }: { id: string; alt?: string }) {
  const src = useFileImage(id, false);
  const [view, setView] = useState(false);
  return (
    <>
      <Press onPress={() => setView(true)} style={styles.inlineImg} accessibilityLabel={alt || "Image"}>
        {src ? <Image source={src} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <ActivityIndicator color={colors.textDim} />}
      </Press>
      <ImageViewer src={view ? src : null} onClose={() => setView(false)} />
    </>
  );
}

/** A small square thumbnail chip for a user's attachment (image) or an icon tile (other files). */
export function AttachmentThumb({ id, name, mime, local, size = 64 }: { id?: string; name: string; mime?: string; local?: string; size?: number }) {
  const isImg = fileKindOf(name, mime) === "image";
  const remote = useFileImage(isImg && !local ? id : null, true);
  const src = local ? { uri: local } : remote;
  if (isImg) {
    return (
      <View style={[styles.thumb, { width: size, height: size }]}>
        {src ? <Image source={src} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Ionicons name="image-outline" size={18} color={colors.textDim} />}
      </View>
    );
  }
  return (
    <View style={styles.chip}>
      <Ionicons name={fileIcon(name, mime)} size={16} color={colors.textDim} />
      <Text style={styles.chipText} numberOfLines={1}>{name}</Text>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  card: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: 56, paddingVertical: space(3), paddingLeft: space(3), paddingRight: space(4), borderRadius: radius.lg, borderWidth: borderW, borderColor: colors.border, backgroundColor: colors.surface, marginVertical: space(1) },
  shareBusy: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  icon: { width: 32, height: 32, borderRadius: radius.sm, backgroundColor: colors.hover, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  name: { ...type.ui, fontWeight: weight.medium },
  inlineImg: { width: "100%", aspectRatio: 4 / 3, borderRadius: radius.lg, overflow: "hidden", backgroundColor: colors.hover, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, alignItems: "center", justifyContent: "center", marginVertical: space(2) },
  viewer: { flex: 1, backgroundColor: "rgba(0,0,0,0.92)", alignItems: "center", justifyContent: "center" },
  thumb: { borderRadius: radius.field, overflow: "hidden", backgroundColor: colors.hover, alignItems: "center", justifyContent: "center", borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, height: height.chip, maxWidth: 220, paddingHorizontal: 10, borderRadius: radius.sm, backgroundColor: colors.hover },
  fileChip: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: height.chip, alignSelf: "flex-start", maxWidth: "100%", paddingHorizontal: 10, marginVertical: space(1), borderRadius: radius.sm, backgroundColor: colors.hover },
  chipText: { fontSize: size.label, color: colors.text, fontWeight: weight.medium, flexShrink: 1, fontFamily: font.text },
}));
