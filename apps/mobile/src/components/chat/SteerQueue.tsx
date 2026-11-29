// Messages you sent while Vixi was working (@hermes/client chat-edit.ts), just above the composer until the turn has them.
// Sending: going to Vixi now. Delivered: Vixi reads it after its current step. Queued: goes as your next message when Vixi
// is done, and can still be edited, removed or sent now. Same English as the web (app.chat.edit), so the catalog translates it.
import { Ionicons } from "@expo/vector-icons";
import type { SteerItem } from "@hermes/client";
import { StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { DURATION, motion } from "@/lib/motion";
import { colors, font, radius, size, space, themed } from "@/theme";
import { Button, Dot, IconButton } from "../ui";

const STATE = { sending: "Sending to Vixi now…", delivered: "Vixi will read this at its next step", queued: "Will send when Vixi is done", interrupting: "Moving the current step to the background to send this…" } as const;

export function SteerQueue({ items, streaming, onEdit, onRemove, onSendNow }: {
  items: SteerItem[]; streaming: boolean; onEdit: (id: string) => void; onRemove: (id: string) => void; onSendNow: (id: string) => void;
}) {
  if (!items.length) return null;
  return (
    <View style={styles.list} accessibilityLabel="Messages for Vixi" testID="steer-queue">
      {items.map((x) => (
        <Animated.View key={x.id} entering={motion(FadeIn.duration(DURATION.base))} exiting={motion(FadeOut.duration(DURATION.fast))} style={styles.row} testID={`steer-${x.state}`}>
          <Dot tone={x.state === "queued" ? "off" : "accent"} size={6} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.text} numberOfLines={1}>{x.text}</Text>
            <Text style={styles.state} accessibilityLiveRegion="polite">{STATE[x.state]}</Text>
          </View>
          {x.state === "queued" ? (
            <>
              {streaming ? <Button title="Send now" kind="secondary" size="sm" onPress={() => onSendNow(x.id)} testID="steer-send-now" /> : null}
              <IconButton icon="create-outline" size={32} onPress={() => onEdit(x.id)} label="Edit" testID="steer-edit" />
              <IconButton icon="close" size={32} onPress={() => onRemove(x.id)} label="Remove" testID="steer-remove" />
            </>
          ) : null}
        </Animated.View>
      ))}
    </View>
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
}));
