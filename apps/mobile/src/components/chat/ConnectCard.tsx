// Connect card (docs/qa/2026-10-29/fixes/connect-card-in-chat.md), Expo: a tool result asked for a connection, so the
// chat shows a Connect / Reconnect card that runs the same flow as the Connections tab (lib/useConnect) and, once the
// connection is live, sends one continuation turn (`[connection google] connected Google …`, shown as a chip) so Vixi
// picks the task up by itself. Same rules as the web card (shouldContinue in @hermes/protocol).
// An ask with `access` (accounts start read-only, connections-scopes-telegram.md) is an Allow card for that one
// capability; Telegram's guided bot setup opens right inside the card (useConnect's panel), like every other kind.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { connectContinuedKey, connectIsLive, connectLineText, connectRenewed, connectSawOffKey, shouldContinue } from "@hermes/protocol";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated from "react-native-reanimated";
import { Button, Card, CheckMark, IconTile } from "@/components/ui";
import { accessPhrase, at } from "@/lib/accessStrings";
import { mergeConnections } from "@/lib/connections";
import { useStore } from "@/lib/store";
import { ICONS, useConnect } from "@/lib/useConnect";
import { colors, font, height, radius, size, space, themed, type, weight } from "@/theme";
import { Glyph } from "../Glyph";
import { cardIn, fade } from "./anim";
import { Spinner } from "./ToolGroup";
import { useLive } from "./live/context";
import { lt } from "./live/strings";

const mark = (key: string) => { void AsyncStorage.setItem(key, "1").catch(() => undefined); };

export function ConnectCard({ callId }: { callId: string }) {
  const { thread, streaming, send } = useLive();
  const info = thread.connect.get(callId);
  const server = useStore((s) => s.connections);
  const router = useRouter();
  const ask = info?.ask;
  const openTab = useCallback(() => { if (ask) router.push(`/(tabs)/connections?focus=${ask.id}`); }, [router, ask]);
  const flow = useConnect({ onShopInstall: openTab });
  const c = useMemo(() => (ask && server ? mergeConnections(server).find((x) => x.id === ask.id) ?? null : null), [server, ask]);
  const key = info?.key ?? callId;
  const name = c?.name ?? ask?.name ?? "";
  // With `access`, the ask is for one capability on an account that is connected all along: "off" until that one is on.
  const access = ask?.access;
  const capOff = !!access && !!c && !c.access?.find((a) => a.id === access)?.on;
  const allowing = !!access && c?.state === "connected";
  const changedAt = useStore((s) => (ask ? s.connectionChangedAt[ask.id] ?? null : null));
  const off = !!c && (c.state !== "connected" || !!c.needsReconnect || capOff);

  // "Saw it off" and "sent once" marks survive a remount (AsyncStorage); nothing is sent before they are read.
  const [marks, setMarks] = useState<{ loaded: boolean; sawOff: boolean; sent: boolean }>({ loaded: false, sawOff: false, sent: false });
  const sentRef = useRef(false);
  useEffect(() => {
    let alive = true;
    void AsyncStorage.multiGet([connectSawOffKey(key), connectContinuedKey(key)]).then(
      ([a, b]) => { if (!alive) return; sentRef.current = b?.[1] === "1"; setMarks({ loaded: true, sawOff: a?.[1] === "1", sent: sentRef.current }); },
      () => { if (alive) setMarks((m) => ({ ...m, loaded: true })); },
    );
    return () => { alive = false; };
  }, [key]);
  const markOff = useCallback(() => { setMarks((m) => ({ ...m, sawOff: true })); mark(connectSawOffKey(key)); }, [key]);
  // A Reconnect / Allow more access ask only counts as fixed once the connection changed after the call (connectIsLive):
  // control's list can say connected while the provider still refuses.
  const renewed = connectRenewed({ sawOff: marks.sawOff, changedAt, calledAt: info?.calledAt ?? null });
  useEffect(() => { if (marks.loaded && (off || renewed) && !marks.sawOff) markOff(); }, [marks.loaded, off, renewed, marks.sawOff, markOff]);
  const live = !!ask && !!c && connectIsLive({
    need: ask.need, connected: c.state === "connected" && !capOff, missingScopes: c.needsReconnect ? 1 : 0, sawOff: marks.sawOff,
    changedAt, calledAt: info?.calledAt ?? null,
  });

  const decision = info && c && marks.loaded ? shouldContinue({
    connected: live, missingScopes: c.needsReconnect ? 1 : 0, latest: info.latest, turnIsLast: info.turnIsLast,
    laterUserTurn: info.laterUserTurn, busy: streaming || !send, calledAt: info.calledAt, now: Date.now(), alreadySent: marks.sent, sawOff: renewed,
  }) : "none";
  const resume = useCallback(() => {
    if (!ask || !send || sentRef.current) return;
    sentRef.current = true;
    setMarks((m) => ({ ...m, sent: true }));
    mark(connectContinuedKey(key));
    send(connectLineText({ id: ask.id, name, account: c?.account }));
  }, [ask, send, name, c?.account, key]);
  useEffect(() => { if (decision === "send") resume(); }, [decision, resume]);

  if (!ask) return null;
  const unconfigured = !!c && !c.configured && c.state !== "connected";
  const elsewhere = c?.kind === "shop_install" || c?.kind === "device_only";
  const connecting = flow.busy === ask.id;
  const permission = (c?.state === "connected" && !!c.needsReconnect) || (ask.need === "permission" && !live);
  const reconnect = c?.state === "needs_attention" || (ask.need === "reconnect" && !live);
  const phrase = access ? accessPhrase(access) : "";
  const title = live ? (access ? at("allowedTitle", { name }) : lt("connConnected", { name }))
    : unconfigured ? name
    : connecting ? (allowing ? at("allowingTitle", { name }) : lt("connConnecting", { name }))
    : allowing ? at("titleAccess", { access: phrase })
    : permission ? lt("connTitlePermission", { name })
    : reconnect ? lt("connTitleReconnect", { name })
    : lt("connTitleConnect", { name });
  const sub = live ? (access ? at("allowedBody", { access: phrase }) : c?.account ? lt("connConnectedAs", { account: c.account }) : null)
    : unconfigured ? lt("connUnavailable")
    : connecting ? lt("connFinishInWindow")
    : allowing ? (ask.reason ?? at("accessBody", { name }))
    : permission ? lt("connPermissionBody", { name })
    : reconnect ? lt("connExpired")
    : ask.reason ?? c?.unlocks.join(" · ") ?? null;
  const label = elsewhere ? lt("connOpenInConnections") : allowing ? at("allow") : permission ? lt("connAllowMore") : reconnect ? lt("connReconnect") : lt("connConnect");
  // No "saw it off" mark on press: a Reconnect ask on a list that says connected would read as fixed before the sign-in.
  const start = () => { if (!c) return; if (elsewhere) openTab(); else void flow.connect(c, allowing ? { access } : {}); };

  const action = connecting ? null
    : live ? (decision === "offer" ? <Button title={lt("connContinue")} size="md" onPress={resume} testID="connect-continue" /> : null)
    : unconfigured ? null
    : <Button title={label} size="md" disabled={!c} onPress={start} testID="connect-button" />;
  return (
    <Animated.View entering={cardIn()} style={styles.wrap} testID="connect-card">
      <Card>
        {live ? (
          // Connected: the card settles into one quiet line.
          <View style={styles.doneRow}>
            <CheckMark size={16} color={colors.successText} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.doneTitle} numberOfLines={1} testID="connect-title" accessibilityRole="header">{title}</Text>
              {sub ? <Text style={type.small} numberOfLines={1}>{sub}</Text> : null}
            </View>
            {action}
          </View>
        ) : (
          <>
            <View style={styles.row}>
              <IconTile icon={ICONS[c?.icon ?? ""] ?? "link"} size={32} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={type.heading} numberOfLines={2} testID="connect-title" accessibilityRole="header">{title}</Text>
                {sub ? <Text style={[type.small, { marginTop: 2 }]} numberOfLines={3}>{sub}</Text> : null}
              </View>
              {connecting ? <Spinner /> : null}
            </View>
            {action ? <View style={styles.foot}>{action}</View> : null}
          </>
        )}
        {live && marks.sent && streaming ? (
          <View style={styles.continuing} accessibilityLiveRegion="polite"><Spinner /><Text style={type.small}>{lt("connContinuing")}</Text></View>
        ) : null}
        {c ? flow.panel(c) : null}
      </Card>
      {flow.sheet}
    </Animated.View>
  );
}

/** The continuation line in the thread: a small chip ("Connected Google"), never the raw line. */
export function ConnectChip({ name }: { name: string }) {
  const text = lt("connChip", { name });
  return (
    <Animated.View entering={fade()} style={styles.chipWrap} testID="connect-chip">
      <View style={styles.chip} accessible accessibilityLabel={text}>
        <Glyph name="check" size={14} color={colors.textDim} stroke={2.2} />
        <Text style={styles.chipText} numberOfLines={1}>{text}</Text>
      </View>
    </Animated.View>
  );
}

const styles = themed(() => StyleSheet.create({
  wrap: { marginBottom: space(3), alignSelf: "stretch" },
  row: { flexDirection: "row", alignItems: "center", gap: space(3) },
  foot: { flexDirection: "row", justifyContent: "flex-end", gap: space(2), marginTop: space(4) },
  doneRow: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: height.lg, marginVertical: -space(2) },
  doneTitle: { ...type.ui, fontWeight: weight.medium, color: colors.textDim },
  continuing: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(3) },
  chipWrap: { alignItems: "flex-end", marginTop: space(4), marginBottom: space(2) },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "86%", minHeight: height.chip, paddingHorizontal: 10, borderRadius: radius.sm, backgroundColor: colors.hover },
  chipText: { flexShrink: 1, fontSize: size.label, lineHeight: 18, color: colors.textDim, fontWeight: weight.medium, fontFamily: font.text },
}));
