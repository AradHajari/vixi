// The chat's computers on the phone: a header chip (the computer this chat uses, with an online dot) and a sheet to
// connect or disconnect a paired computer for this chat and pick the one Vixi uses first. Watching a computer's screen
// live is not part of the phone app yet.
import { Ionicons } from "@expo/vector-icons";
import { HermesApiError, type Session, type SessionDevices } from "@hermes/client";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { friendly } from "@/lib/chatErrors";
import { hermes } from "@/lib/hermes";
import { attachedDevice, deviceRows, deviceStatusLine, type DeviceRow } from "@/lib/sessionDevices";
import { refreshComputers, useStore } from "@/lib/store";
import { colors, font, space, type, themed } from "@/theme";
import { CHROME_MAX_SCALE, Press, Sheet } from "../ui";

const osIcon = (os: string): keyof typeof Ionicons.glyphMap => (/mac|darwin/i.test(os) ? "laptop-outline" : "desktop-outline");

/** Loads this chat's devices and applies changes. The computers (names, online) come from the store, kept live by `device.presence`. */
export function useSessionDevices(sessionId: string | null, row: Pick<Session, "devices" | "origin"> | null | undefined) {
  const computers = useStore((s) => s.computers);
  const resync = useStore((s) => s.resync);
  const [server, setServer] = useState<{ sid: string; data: SessionDevices } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { void refreshComputers(); }, [sessionId]);
  const reload = useCallback(() => {
    if (!sessionId) return;
    const sid = sessionId;
    // An instance without the route (404/405) keeps what the session row says.
    hermes.sessionDevices(sid).then((data) => setServer({ sid, data }), () => undefined);
  }, [sessionId]);
  // Again when another device connects or disconnects one (the row's devices change) and after the socket comes back.
  const rowKey = (row?.devices ?? []).map((d) => `${d.id}:${d.state}:${d.isDefault ? 1 : 0}`).join(",");
  useEffect(reload, [reload, rowKey, resync]);

  const data = server && server.sid === sessionId ? server.data : null;
  const rows = useMemo(() => deviceRows(computers ?? [], data, row), [computers, data, row]);

  const apply = useCallback(async (deviceId: string, call: (sid: string) => Promise<SessionDevices>) => {
    if (!sessionId || busy) return;
    const sid = sessionId;
    setBusy(deviceId);
    setError(null);
    try { setServer({ sid, data: await call(sid) }); }
    catch (e) {
      setError(e instanceof HermesApiError && (e.status === 404 || e.status === 405) ? "This computer can't be changed for this chat right now." : friendly(e));
    } finally { setBusy(null); }
  }, [sessionId, busy]);

  return {
    rows, attached: attachedDevice(rows), busy, error, hasComputers: rows.length > 0, loaded: computers !== null,
    refresh: useCallback(() => { void refreshComputers(); reload(); }, [reload]),
    connect: (id: string) => void apply(id, (sid) => hermes.connectSessionDevice(sid, id)),
    disconnect: (id: string) => void apply(id, (sid) => hermes.disconnectSessionDevice(sid, id)),
    setDefault: (id: string) => void apply(id, (sid) => hermes.connectSessionDevice(sid, id, { default: true })),
  };
}
export type SessionDevicesApi = ReturnType<typeof useSessionDevices>;

/** Header chip: the attached computer and whether it is online; opens the sheet. Hidden when no computer is paired. */
export function DeviceChip({ api, onPress }: { api: SessionDevicesApi; onPress: () => void }) {
  if (!api.hasComputers) return null;
  const d = api.attached;
  return (
    <Press onPress={onPress} style={styles.chip} hitSlop={8} testID="session-device"
      accessibilityLabel={d ? `Computer: ${d.name}, ${d.online ? "online" : "offline"}` : "Use a computer in this chat"} accessibilityHint="Shows this chat's computers">
      <Ionicons name={d ? osIcon(d.os) : "laptop-outline"} size={12} color={colors.textDim} />
      <Text style={styles.chipText} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{d ? d.name : "Use a computer"}</Text>
      {d ? <View style={[styles.dot, { backgroundColor: d.online ? colors.success : colors.textFaint }]} testID={d.online ? "session-device-online" : "session-device-offline"} /> : null}
      <Ionicons name="chevron-down" size={10} color={colors.textFaint} />
    </Press>
  );
}

function Row({ r, busy, api }: { r: DeviceRow; busy: boolean; api: SessionDevicesApi }) {
  return (
    <View style={styles.row} testID={`device-row-${r.id}`}>
      <View style={styles.rowIcon}><Ionicons name={osIcon(r.os)} size={18} color={colors.text} /></View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text style={[type.body, { fontWeight: "500", flexShrink: 1 }]} numberOfLines={1}>{r.name}</Text>
          <View style={[styles.dot, { backgroundColor: r.online ? colors.success : colors.textFaint }]} />
        </View>
        <Text style={type.small}>{deviceStatusLine(r)}</Text>
        {r.connected && !r.isDefault ? (
          <Press onPress={() => api.setDefault(r.id)} disabled={!!api.busy} hitSlop={8} testID={`device-default-${r.id}`} accessibilityLabel={`Use ${r.name} first`}>
            <Text style={styles.link}>Use this one first</Text>
          </Press>
        ) : null}
      </View>
      {busy ? <ActivityIndicator color={colors.textDim} /> : (
        <Press onPress={() => (r.connected ? api.disconnect(r.id) : api.connect(r.id))} disabled={!!api.busy} style={[styles.btn, r.connected && styles.btnOn]} testID={`device-toggle-${r.id}`}
          accessibilityLabel={r.connected ? `Disconnect ${r.name} from this chat` : `Connect ${r.name} to this chat`}>
          <Text style={[styles.btnText, r.connected && { color: colors.text }]}>{r.connected ? "Disconnect" : "Connect"}</Text>
        </Press>
      )}
    </View>
  );
}

export function DeviceSheet({ open, onClose, api }: { open: boolean; onClose: () => void; api: SessionDevicesApi }) {
  const router = useRouter();
  const refresh = api.refresh;
  useEffect(() => { if (open) refresh(); }, [open, refresh]);
  return (
    <Sheet open={open} onClose={onClose} title="Computers in this chat" testID="device-sheet">
      <Text style={[type.small, { paddingHorizontal: space(1), marginBottom: space(2) }]}>Vixi can only use the computers you connect here. It asks before anything risky.</Text>
      {api.rows.map((r) => <Row key={r.id} r={r} busy={api.busy === r.id} api={api} />)}
      {!api.rows.length ? <Text style={[type.small, { padding: space(1) }]}>{api.loaded ? "No computers are set up yet." : "Loading your computers."}</Text> : null}
      {api.error ? <Text style={[type.small, { color: colors.danger, paddingHorizontal: space(1), marginTop: space(2) }]} testID="device-error">{api.error}</Text> : null}
      <Press onPress={() => { onClose(); router.push("/computers"); }} hitSlop={8} style={{ marginTop: space(3), paddingHorizontal: space(1) }} testID="device-manage">
        <Text style={styles.link}>Manage computers</Text>
      </Press>
    </Sheet>
  );
}

const styles = themed(() => StyleSheet.create({
  // S5: gives way in the header row (a long computer name truncates, never pushes or overlaps its neighbours).
  chip: { flexDirection: "row", alignItems: "center", gap: 4, maxWidth: 200, flexShrink: 1, minWidth: 0, paddingVertical: 1 },
  chipText: { fontSize: 12, color: colors.textDim, fontFamily: font.text, flexShrink: 1 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  row: { flexDirection: "row", alignItems: "center", gap: space(3), paddingVertical: space(2.5), paddingHorizontal: space(1) },
  rowIcon: { width: 36, height: 36, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: colors.mist },
  btn: { paddingHorizontal: 12, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: colors.accent },
  btnOn: { backgroundColor: colors.mist },
  btnText: { fontSize: 13, fontWeight: "600", color: "#fff", fontFamily: font.text },
  link: { fontSize: 13, fontWeight: "600", color: colors.accent, fontFamily: font.text, marginTop: 4 },
}));
