// Messages you sent while Vixi was working (@hermes/client chat-edit.ts), just above the composer, oldest first. Each goes
// as your next message when Vixi is done (one per turn); until then it can be edited in place, removed, or sent now (steered
// into the running turn: Vixi answers it after the step it is on). Not sent: you pressed Stop while it waited. Same English
// as the web (app.chat.edit), so the catalog translates it.
import { Ionicons } from "@expo/vector-icons";
import type { HeldSteerState, SteerItem } from "@hermes/client";
import { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { DURATION, motion } from "@/lib/motion";
import { colors, font, radius, size, space, themed } from "@/theme";
import { Button, Dot, IconButton } from "../ui";

const STATE = { sending: "Sending to Vixi now…", delivered: "Vixi will read this at its next step", queued: "Will send when Vixi is done", interrupting: "Moving the current step to the background to send this…", held: "Not sent. You stopped Vixi." } as const;

export function SteerQueue({ items, streaming, editing, onEdit, onSave, onCancelEdit, onRemove, onSendNow }: {
  items: SteerItem<HeldSteerState>[]; streaming: boolean;
  /** The id of the item being edited in place (the queue waits for it). */
  editing: string | null;
  onEdit: (id: string) => void; onSave: (id: string, text: string) => void; onCancelEdit: () => void;
  onRemove: (id: string) => void; onSendNow: (id: string) => void;
}) {
  if (!items.length) return null;
  return (
    <View style={styles.list} accessibilityLabel="Messages for Vixi" testID="steer-queue">
      {items.map((x) => x.id === editing && x.state === "queued" ? <EditRow key={x.id} item={x} onSave={onSave} onCancel={onCancelEdit} /> : (
        <Animated.View key={x.id} entering={motion(FadeIn.duration(DURATION.base))} exiting={motion(FadeOut.duration(DURATION.fast))} style={styles.row} testID={`steer-${x.state}`}>
          <Dot tone={x.state === "queued" && !x.now ? "off" : "accent"} size={6} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.text} numberOfLines={1}>{x.text}</Text>
            <Text style={styles.state} accessibilityLiveRegion="polite">{x.state === "queued" && x.now ? "Sends next" : STATE[x.state]}</Text>
          </View>
          {x.state === "queued" ? (
            <>
              {streaming && !x.now ? <Button title="Send now" kind="secondary" size="sm" onPress={() => onSendNow(x.id)} hint="Vixi stops after the step it is on and answers this first" testID="steer-send-now" /> : null}
              <IconButton icon="create-outline" size={32} onPress={() => onEdit(x.id)} label={`Edit: ${x.text}`} testID="steer-edit" />
              <IconButton icon="close" size={32} onPress={() => onRemove(x.id)} label={`Remove: ${x.text}`} testID="steer-remove" />
            </>
          ) : x.state === "held" ? (
            <>
              <Button title="Send now" kind="secondary" size="sm" onPress={() => onSendNow(x.id)} testID="steer-held-send" />
              <Button title="Discard" kind="ghost" size="sm" onPress={() => onRemove(x.id)} testID="steer-held-discard" />
            </>
          ) : null}
        </Animated.View>
      ))}
    </View>
  );
}

/** A queued message edited in place: it keeps its place in line. */
function EditRow({ item, onSave, onCancel }: { item: SteerItem<HeldSteerState>; onSave: (id: string, text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(item.text);
  return (
    <Animated.View entering={motion(FadeIn.duration(DURATION.base))} style={[styles.row, styles.editRow]} testID="steer-editing">
      <TextInput value={text} onChangeText={setText} multiline autoFocus style={styles.input} selectionColor={colors.accent} cursorColor={colors.accent}
        accessibilityLabel="Edit queued message" testID="steer-edit-input" />
      <View style={styles.editActions}>
        <Button title="Cancel" kind="ghost" size="sm" onPress={onCancel} testID="steer-edit-cancel" />
        <Button title="Save" kind="primary" size="sm" onPress={() => onSave(item.id, text)} disabled={!text.trim()} testID="steer-edit-save" />
      </View>
    </Animated.View>
  );
}

/** Above the composer while you edit one of your messages: what Send will do, and Cancel. */
export function EditingBar({ onCancel }: { onCancel: () => void }) {
  return (
    <Animated.View entering={motion(FadeIn.duration(DURATION.base))} exiting={motion(FadeOut.duration(DURATION.fast))} style={[styles.row, styles.rowAlone]} testID="editing-bar">
      <Ionicons name="create-outline" size={16} color={colors.textDim} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.text} numberOfLines={1}>Edit your message</Text>
        <Text style={styles.state}>Later messages in this chat will be replaced.</Text>
      </View>
      <Button title="Cancel" kind="secondary" size="sm" onPress={onCancel} testID="editing-cancel" />
    </Animated.View>
  );
}

const styles = themed(() => StyleSheet.create({
  list: { gap: space(1), marginBottom: space(2) },
  row: { flexDirection: "row", alignItems: "center", gap: space(2), paddingLeft: space(3), paddingRight: space(2), paddingVertical: space(2), minHeight: 52, borderRadius: radius.field, backgroundColor: colors.hover },
  rowAlone: { marginBottom: space(2) },
  text: { fontSize: size.ui, lineHeight: 20, color: colors.text, fontFamily: font.text },
  state: { fontSize: size.caption, lineHeight: 16, color: colors.textDim, fontFamily: font.text },
  editRow: { flexDirection: "column", alignItems: "stretch", paddingLeft: space(2), borderWidth: StyleSheet.hairlineWidth, borderColor: colors.hairline },
  input: { fontSize: size.ui, lineHeight: 20, color: colors.text, fontFamily: font.text, maxHeight: 100, paddingHorizontal: space(1), paddingVertical: space(1) },
  editActions: { flexDirection: "row", justifyContent: "flex-end", gap: space(1) },
}));
