// The connect flow shared by the Connections tab and the Connect card in chat (docs/qa/2026-10-29/fixes/
// connect-card-in-chat.md): start any connection (OAuth auth session, device code, paste token, secure sheet, QR link,
// computer pairing, browser extension, Telegram bot) and the inline panels that finish it. Moved out of
// (tabs)/connections.tsx. `connect(card, { access })` asks a connected account for one more capability (accounts start
// read-only, connections-scopes-telegram.md); AccessPanel lists them on the Connections tab.
import type { ConnectionStart, TelegramLink, WhatsAppLink } from "@hermes/client";
import { qrMatrix } from "@hermes/client/qr";
import { isSocialProvider } from "@hermes/protocol";
import * as Clipboard from "expo-clipboard";
import * as Linking from "expo-linking";
import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, Platform, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import Svg, { Path, Rect } from "react-native-svg";
import { UpgradeNote } from "@/components/UpgradeNote";
import { pairFailure } from "@/lib/computers";
import { SecretSheet, type SecretField } from "@/components/SecretSheet";
import { Button, Field, type IconName, Pill } from "@/components/ui";
import { accessLabel } from "@/lib/accessStrings";
import { type Card as ConnCard } from "@/lib/connections";
import { settleOAuth } from "@/lib/connectFlow";
import { haptics } from "@/lib/haptics";
import { hermes } from "@/lib/hermes";
import { motion } from "@/lib/motion";
import { getState, refreshConnections, refreshEngine, refreshInbox } from "@/lib/store";
import { colors, radius, space, type, themed } from "@/theme";

export const ICONS: Record<string, IconName> = {
  google: "logo-google", microsoft: "logo-microsoft", slack: "logo-slack", spotify: "musical-notes", github: "logo-github",
  telegram: "paper-plane", whatsapp: "logo-whatsapp", signal: "chatbubble-ellipses", plane: "airplane", claude: "sparkles",
  openai: "code-slash", key: "key", card: "card", laptop: "laptop", chrome: "logo-chrome", safari: "compass",
  youtube: "logo-youtube", notion: "document-text", discord: "logo-discord", dropbox: "logo-dropbox", linear: "construct",
  todoist: "checkbox", zoom: "videocam", atlassian: "briefcase", gitlab: "git-merge", figma: "color-palette", strava: "bicycle",
  reddit: "logo-reddit", box: "cloud", asana: "checkmark-done", x: "logo-twitter", airtable: "grid", calendly: "calendar",
  hubspot: "people", oura: "pulse", home: "home", trello: "clipboard", book: "book",
  salesforce: "cloud-circle", quickbooks: "calculator", xero: "receipt", pipedrive: "funnel", mailchimp: "megaphone",
  intercom: "chatbubbles", monday: "apps", clickup: "list", docusign: "create", typeform: "document", mail: "mail",
  stripe: "card", shopify: "storefront", zendesk: "help-buoy", twilio: "chatbox", miro: "easel", canva: "color-palette",
  canvas: "school", school: "school",
};

type Flow =
  | { kind: "device_code"; userCode: string; verificationUri: string; flowId: string; expiresAt: number }
  | { kind: "paste_token"; flowId: string; authorizeUrl?: string }
  | { kind: "info"; message: string }
  | { kind: "instance_link"; message: string }
  | { kind: "extension"; browser: "chrome" | "safari"; installUrl: string; steps: string[] }
  | { kind: "telegram_bot"; start: Extract<ConnectionStart, { kind: "telegram_bot" }> };


/**
 * Connect a connection the same way everywhere: `connect(card)` starts it, `panel(card)` is that card's inline flow
 * (device code, paste token, QR link, browser code; null when none), `sheet` is the secure sheet for API keys.
 * `onShopInstall`: Shopify is a store hub, not a single sign-in (the tab opens Store Ops).
 */
export function useConnect(opts: { onShopInstall?: () => void } = {}): {
  connect: (c: ConnCard, o?: { access?: string }) => Promise<void>; busy: string | null; panel: (c: ConnCard) => ReactNode; sheet: ReactNode;
} {
  const [flows, setFlows] = useState<Record<string, Flow | undefined>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ card: ConnCard; requestId: string; fields: SecretField[] } | null>(null);
  const shop = useRef(opts.onShopInstall);
  shop.current = opts.onShopInstall;

  const setFlow = useCallback((id: string, f?: Flow) => setFlows((m) => ({ ...m, [id]: f })), []);
  const done = useCallback(async (id: string) => { setFlow(id); await refreshConnections(); await refreshEngine(); }, [setFlow]);

  const connect = useCallback(async (c: ConnCard, o: { access?: string } = {}) => {
    setBusy(c.id);
    try {
      if (c.kind === "shop_install") { shop.current?.(); return; }
      if (c.kind === "device_only") { setFlow(c.id, { kind: "info", message: "Payment methods stay on this phone. Add one when Vixi first needs to pay." }); return; }
      const r: ConnectionStart = await hermes.startConnection(c.id, o.access && c.state === "connected" ? { access: o.access } : {});
      switch (r.kind) {
        case "oauth": {
          const redirect = Linking.createURL("connections");
          const res = await WebBrowser.openAuthSessionAsync(r.url, redirect);
          if (r.upgrade) {
            // The server decides what an upgrade is (one more capability, or re-allowing read access): the account stays
            // connected the whole time, so the list proves nothing. Ask the flow itself; a cancel changes nothing.
            const p = r.flowId ? await hermes.pollConnection(c.id, r.flowId).catch(() => null) : null;
            if (p?.state === "connecting" && r.flowId) await hermes.cancelConnection(c.id, r.flowId).catch(() => {});
            await done(c.id);
            if (p?.state === "connected") haptics.success();
            else if (p?.error && p.error !== "cancelled") Alert.alert(`Nothing changed in ${c.name}`, "Try again when you're ready.");
            break;
          }
          // The sheet's result is only a hint (iOS reports "cancel" after a finished sign-in): ask the server, and abandon the flow if it never landed.
          const out = await settleOAuth({
            read: async (id) => { await refreshConnections(); return getState().connections?.find((x) => x.id === id) ?? null; },
            cancel: (id, flowId) => hermes.cancelConnection(id, flowId),
            sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          }, { id: c.id, flowId: r.flowId, browser: res.type });
          await done(c.id);
          if (out.kind === "connected") haptics.success();
          break;
        }
        case "telegram_bot":
          setFlow(c.id, { kind: "telegram_bot", start: r });
          // Managed: Telegram's Create bot window opens right away; one tap there and the bot is paired to the user.
          if (r.mode === "managed") void Linking.openURL(r.link).catch(() => {});
          break;
        case "device_code":
          setFlow(c.id, { kind: "device_code", userCode: r.userCode, verificationUri: r.verificationUri, flowId: r.flowId, expiresAt: Date.now() + r.expiresIn * 1000 });
          break;
        case "paste_token":
          setFlow(c.id, { kind: "paste_token", flowId: r.flowId, authorizeUrl: r.authorizeUrl });
          break;
        case "secret":
          setSecret({ card: c, requestId: r.requestId, fields: r.fields ?? c.fields ?? [{ name: "value", label: "Value", secret: true }] });
          break;
        case "qr_link":
          setFlow(c.id, r.via === "edge" && (c.id === "whatsapp" || c.id === "telegram_account") ? { kind: "instance_link", message: r.message } : { kind: "info", message: r.message });
          break;
        case "node_pair":
          // The phone pairs a computer one way everywhere: the scan/type screen with the computer's name and a biometric
          // confirm. The server's message is only for older clients.
          setFlow(c.id);
          router.push("/computers/pair");
          break;
        case "extension":
          setFlow(c.id, { kind: "extension", browser: r.browser, installUrl: r.installUrl, steps: r.steps });
          break;
        case "shop_install":
          shop.current?.();
          break;
        default:
          // A kind this version doesn't know (a newer server): say so, never fail silently.
          Alert.alert(`Couldn't connect ${c.name}`, (r as { message?: string }).message ?? "This connection can't be set up from this version of the app. Update Vixi AI and try again.");
      }
    } catch (e) {
      Alert.alert(`Couldn't connect ${c.name}`, e instanceof Error ? e.message : String(e));
    } finally { setBusy(null); }
  }, [done, setFlow]);

  const panel = (c: ConnCard) => {
    const flow = flows[c.id];
    return flow ? <FlowPanel card={c} flow={flow} onCancel={() => setFlow(c.id)} onDone={() => void done(c.id)} onRetry={() => { setFlow(c.id); void connect(c); }} /> : null;
  };
  const sheet = (
    <SecretSheet
      visible={!!secret}
      title={secret ? `Connect ${secret.card.name}` : ""}
      reason={secret?.card.unlocks.join(", ")}
      fields={secret?.fields ?? []}
      onClose={() => setSecret(null)}
      onDismiss={() => {
        // Backing out ends the request on the server too, so it does not linger as pending.
        const s = secret;
        setSecret(null);
        if (s) void hermes.declineCredential(s.requestId).catch(() => undefined).finally(() => void refreshConnections());
      }}
      submitLabel="Save and connect"
      cardSocial={secret?.card.id === "site_logins"}
      onSocial={async (id, site) => {
        if (!secret || !isSocialProvider(id) || !site) return;
        await hermes.socialCredential(secret.requestId, id, site);
        setSecret(null);
        void refreshConnections();
        router.push({ pathname: "/", params: { ask: `Open ${site} in the browser and hand the page to me so I can sign in myself.` } });
      }}
      onSubmit={async (values) => {
        if (!secret) return;
        await hermes.fulfilCredential(secret.requestId, values);
        await done(secret.card.id);
        void refreshInbox();
      }}
    />
  );
  return { connect, busy, panel, sheet };
}

function FlowPanel({ card, flow, onCancel, onDone, onRetry }: { card: ConnCard; flow: Flow; onCancel: () => void; onDone: () => void; onRetry: () => void }) {
  if (flow.kind === "telegram_bot") return <TelegramPanel card={card} flow={flow} onCancel={onCancel} onDone={onDone} onRetry={onRetry} />;
  if (flow.kind === "info") {
    return (
      <Animated.View entering={motion(FadeIn)} style={styles.panel}>
        <Text style={type.small}>{flow.message}</Text>
        <Button title="OK" kind="ghost" onPress={onCancel} style={{ marginTop: space(2) }} />
      </Animated.View>
    );
  }
  if (flow.kind === "device_code") return <DeviceCodePanel card={card} flow={flow} onCancel={onCancel} onDone={onDone} />;
  if (flow.kind === "instance_link") return <InstanceLinkPanel card={card} onCancel={onCancel} onDone={onDone} />;
  if (flow.kind === "extension") return <ExtensionPanel card={card} flow={flow} onCancel={onCancel} onDone={onDone} />;
  return <PasteTokenPanel card={card} flow={flow} onCancel={onCancel} onDone={onDone} />;
}

/** What Vixi may do in a connected account: read access from the start, the rest allowed one tap at a time. */
export function AccessPanel({ card, busy, onAllow, onClose }: { card: ConnCard; busy: boolean; onAllow: (access?: string) => void; onClose: () => void }) {
  const items = card.access ?? [];
  const readOff = items.some((a) => !a.write && !a.on);
  return (
    <Animated.View entering={motion(FadeIn)} style={styles.panel} testID={`access-sheet-${card.id}`}>
      <Text style={[type.small, { marginBottom: space(2) }]}>Reading is on from the start. Vixi asks you the first time it needs to do more.</Text>
      {items.map((a) => (
        <View key={a.id} style={styles.accessRow} testID={`access-${a.id}`}>
          <Text style={[type.body, { flex: 1 }]}>{accessLabel(a.id, "en")}</Text>
          {a.on ? <Pill label="On" tone="ok" icon="checkmark" /> : (
            <Button title="Allow" kind="secondary" style={{ height: 34 }} busy={busy} onPress={() => onAllow(a.write ? a.id : undefined)} testID={`access-allow-${a.id}`} />
          )}
        </View>
      ))}
      <Text style={[type.small, { marginTop: space(3), color: colors.textDim }]}>
        {readOff ? "You turned some access off when you connected. Allow it again any time." : "Anything that's off, Vixi asks for in chat when it needs it."}
      </Text>
      <Button title="Done" kind="ghost" style={{ marginTop: space(2) }} onPress={onClose} testID={`access-done-${card.id}`} />
    </Animated.View>
  );
}

/**
 * Telegram (UX-CONN-7): no token, no pairing code. managed: Telegram's Create bot window (opened already); this waits
 * for the bot. own (no manager bot on this server): @BotFather, then one Start tap in the new bot pairs it.
 * Polling stops when the panel goes away (screen blur unmounts it with the tab).
 */
function TelegramPanel({ card, flow, onCancel, onDone, onRetry }: { card: ConnCard; flow: Extract<Flow, { kind: "telegram_bot" }>; onCancel: () => void; onDone: () => void; onRetry: () => void }) {
  const s = flow.start;
  const [phase, setPhase] = useState<"wait" | "done" | "expired">("wait");
  const [account, setAccount] = useState<string | undefined>();
  const [startLink, setStartLink] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const token = useRef("");
  const [has, setHas] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const polling = s.mode === "managed" || !!startLink;
  useEffect(() => {
    if (!polling || phase !== "wait") return;
    let alive = true;
    const slowT = setTimeout(() => setSlow(true), 20_000);
    const t = setInterval(async () => {
      try {
        const r = await hermes.pollConnection(card.id, s.flowId);
        if (!alive) return;
        if (r.state === "connected") { alive = false; setAccount(r.account); setPhase("done"); void refreshConnections(); }
        else if (r.state === "not_connected") { alive = false; setPhase("expired"); }
      } catch { /* keep polling */ }
    }, 2000);
    return () => { alive = false; clearInterval(t); clearTimeout(slowT); };
  }, [polling, phase, s.flowId, card.id]);
  const cancel = () => { void hermes.cancelConnection(card.id, s.flowId).catch(() => {}); onCancel(); };

  if (phase === "done") {
    const bot = account?.replace(/^@/, "");
    return (
      <Animated.View entering={motion(FadeIn)} style={styles.panel} testID="telegram-connected">
        <Pill label={account ? `Connected · ${account}` : "Connected"} tone="ok" icon="checkmark" />
        <Text style={[type.small, { marginTop: space(2) }]}>Vixi said hello in Telegram.</Text>
        <View style={{ flexDirection: "row", gap: space(2), marginTop: space(3) }}>
          <Button title="Done" kind="ghost" style={{ flex: 1 }} onPress={onDone} />
          {bot ? <Button title="Open chat" style={{ flex: 1 }} onPress={() => { void Linking.openURL(`https://t.me/${bot}`); onDone(); }} testID="telegram-open-chat" /> : null}
        </View>
      </Animated.View>
    );
  }
  if (phase === "expired") {
    return (
      <Animated.View entering={motion(FadeIn)} style={styles.panel} testID="telegram-expired">
        <Text style={type.small}>That link expired. No changes were made.</Text>
        <View style={{ flexDirection: "row", gap: space(2), marginTop: space(3) }}>
          <Button title="Cancel" kind="ghost" style={{ flex: 1 }} onPress={onCancel} />
          <Button title="Try again" style={{ flex: 1 }} onPress={onRetry} testID="telegram-retry" />
        </View>
      </Animated.View>
    );
  }
  const waiting = (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: space(3) }}>
      <Pill label="Waiting for Telegram…" tone="busy" testID="telegram-waiting" />
      <Button title="Cancel" kind="ghost" style={{ height: 36 }} onPress={cancel} />
    </View>
  );
  if (s.mode === "managed") {
    return (
      <Animated.View entering={motion(FadeIn)} style={styles.panel} testID="telegram-managed">
        <Text style={type.small}>Open Telegram and tap Create. Your Vixi bot is ready in seconds.</Text>
        <Button title="Open Telegram" icon="paper-plane" style={{ marginTop: space(3) }} onPress={() => void Linking.openURL(s.link).catch(() => {})} testID="telegram-open" />
        {slow ? <Button title="Changed the bot's name? Tap to finish" kind="ghost" style={{ marginTop: space(2) }} onPress={() => void Linking.openURL(s.claimLink).catch(() => {})} testID="telegram-renamed" /> : null}
        {waiting}
      </Animated.View>
    );
  }
  if (startLink) {
    return (
      <Animated.View entering={motion(FadeIn)} style={styles.panel} testID="telegram-start">
        <Text style={type.small}>Last step: open your bot and tap Start. That links it to you.</Text>
        <Button title="Open your bot" icon="paper-plane" style={{ marginTop: space(3) }} onPress={() => void Linking.openURL(startLink).catch(() => {})} testID="telegram-open" />
        {waiting}
      </Animated.View>
    );
  }
  return (
    <Animated.View entering={motion(FadeIn)} style={styles.panel} testID="telegram-own">
      <Text style={type.small}>Make a bot with Telegram's @BotFather. It takes a minute.{"\n"}1. Open @BotFather in Telegram.{"\n"}2. Send /newbot and pick any name.{"\n"}3. Copy the token it sends you and paste it here.</Text>
      <Button title="Open BotFather" kind="secondary" icon="open-outline" style={{ marginVertical: space(3) }} onPress={() => void Linking.openURL(s.botFatherUrl).catch(() => {})} testID="telegram-botfather" />
      <Field testID="telegram-token" label="Bot token" placeholder="123456:ABC…" secureTextEntry autoComplete="off" importantForAutofill="no"
        onChangeText={(t) => { token.current = t.trim(); setHas(t.trim().length > 0); }} />
      {err ? <Text style={{ color: colors.danger, marginBottom: space(2) }}>{err}</Text> : null}
      <View style={{ flexDirection: "row", gap: space(2) }}>
        <Button title="Cancel" kind="ghost" style={{ flex: 1 }} onPress={cancel} />
        <Button title="Continue" style={{ flex: 1 }} busy={busy} disabled={!has} testID="telegram-token-submit"
          onPress={async () => {
            setBusy(true); setErr(null);
            try { const r = await hermes.telegramOwnToken(s.flowId, token.current); token.current = ""; setStartLink(r.startLink); void Linking.openURL(r.startLink).catch(() => {}); }
            catch (e) { setErr(e instanceof Error ? e.message : "That token didn't work"); }
            finally { setBusy(false); }
          }} />
      </View>
    </Animated.View>
  );
}

function DeviceCodePanel({ card, flow, onCancel, onDone }: { card: ConnCard; flow: Extract<Flow, { kind: "device_code" }>; onCancel: () => void; onDone: () => void }) {
  const [state, setState] = useState<"waiting" | "connected" | "expired" | "error">("waiting");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let alive = true;
    const t = setInterval(async () => {
      if (Date.now() > flow.expiresAt) { setState("expired"); clearInterval(t); return; }
      try {
        const r = await hermes.pollConnection(card.id, flow.flowId);
        if (!alive) return;
        if (r.state === "connected") {
          setState("connected"); clearInterval(t);
          WebBrowser.dismissBrowser();
          setTimeout(onDone, 900);
        }
      } catch { /* keep polling */ }
    }, 2500);
    return () => { alive = false; clearInterval(t); };
  }, [flow.flowId]);

  return (
    <Animated.View entering={motion(FadeIn)} style={styles.panel} testID={`device-code-${card.id}`}>
      <Text style={type.small}>Enter this code on the {card.name} page:</Text>
      <Text style={styles.code} selectable testID="device-code-value">{flow.userCode}</Text>
      {state === "connected" ? (
        <Pill label="Connected" tone="ok" icon="checkmark" testID="device-code-connected" />
      ) : state === "expired" ? (
        <Pill label="Code expired. Start again." tone="bad" />
      ) : (
        <>
          <Button title={copied ? "Copied. Opening…" : "Copy & Open"} icon="copy" testID="device-code-open"
            onPress={async () => {
              await Clipboard.setStringAsync(flow.userCode);
              setCopied(true);
              void WebBrowser.openBrowserAsync(flow.verificationUri, { presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET }).catch(() => {});
            }} />
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: space(3) }}>
            <Pill label="Waiting for you to approve" tone="busy" testID="device-code-waiting" />
            <Button title="Cancel" kind="ghost" style={{ height: 36 }} onPress={onCancel} />
          </View>
        </>
      )}
    </Animated.View>
  );
}

/** The QR string drawn with react-native-svg (always dark on white for the scanning camera). */
function QrCode({ value, size = 232, testID = "whatsapp-qr", label = "WhatsApp link QR code" }: { value: string; size?: number; testID?: string; label?: string }) {
  const q = useMemo(() => qrMatrix(value), [value]);
  return (
    <View style={styles.qrBox} testID={testID} accessibilityLabel={label}>
      <Svg width={size} height={size} viewBox={`0 0 ${q.viewBox} ${q.viewBox}`}>
        <Rect width={q.viewBox} height={q.viewBox} fill="#fff" />
        <Path d={q.path} fill="#000" />
      </Svg>
    </View>
  );
}

type InstanceLink = WhatsAppLink | TelegramLink;
type LinkView = InstanceLink | { status: "waking" };

/** Wiring + copy for links that live on the user's own instance (QR through the edge). */
function linkProvider(id: string) {
  if (id === "telegram_account") {
    return {
      name: "Telegram", testid: "telegram",
      start: () => hermes.telegramLinkStart(), status: () => hermes.telegramLinkStatus(), cancel: () => hermes.telegramUnlink(),
      steps: "1. Open Telegram on your phone.\n2. Settings › Devices.\n3. Tap Link Desktop Device and scan this code.",
      sameDevice: "Telegram on this phone can't scan its own screen: open Connections in Vixi AI on a computer, or show this code to another phone signed in to your Telegram. It refreshes on its own.",
      connected: "Ask Vixi about your Telegram chats or to message someone. It shows you the exact message and who it goes to, and sends only after you say yes. Messages you receive never make Vixi act.",
    };
  }
  return {
    name: "WhatsApp", testid: "whatsapp",
    start: () => hermes.whatsappLinkStart(), status: () => hermes.whatsappLinkStatus(), cancel: () => hermes.whatsappUnlink(),
    steps: "1. Open WhatsApp on the phone you want to link.\n2. Settings (iPhone) or ⋮ Menu (Android) › Linked devices.\n3. Tap Link a device and scan this code.",
    sameDevice: "WhatsApp on this phone can't scan its own screen: open Connections in Vixi AI on a computer, or show this code to that phone. It refreshes every ~20 s.",
    connected: "Talk to Vixi in your own \"Message yourself\" chat or in this app. Ask it to catch you up on a chat or to message someone: it shows you the exact message and who it goes to, and sends only after you say yes. It never replies to your contacts on its own.",
  };
}

/** QR link on the user's own Vixi (WhatsApp linked device, Telegram account): QR → scan → (Telegram 2FA) → connected. */
function InstanceLinkPanel({ card, onCancel, onDone }: { card: ConnCard; onCancel: () => void; onDone: () => void }) {
  const p = useMemo(() => linkProvider(card.id), [card.id]);
  const [view, setView] = useState<LinkView>({ status: "waking" });
  const [attempt, setAttempt] = useState(0);
  const [hiccup, setHiccup] = useState(false);
  const password = useRef("");
  const [hasPw, setHasPw] = useState(false);
  const [sending, setSending] = useState(false);
  const live = useRef<LinkView["status"]>("waking");
  live.current = view.status;
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const apply = (v: InstanceLink) => {
      if (stopped) return;
      setView(v); setHiccup(false);
      if (v.status === "connected") { void refreshConnections(); return; }
      if (v.status !== "error") timer = setTimeout(tick, 2000);
    };
    const tick = async () => {
      try { apply(await p.status()); } catch { if (!stopped) { setHiccup(true); timer = setTimeout(tick, 3000); } }
    };
    setView({ status: "waking" });
    // The first call wakes a sleeping instance (the edge holds it up to 45 s).
    p.start().then(apply, (e) => { if (!stopped) setView({ status: "error", error: e instanceof Error ? e.message : String(e) }); });
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [attempt, p]);
  const cancel = () => {
    if (["waking", "starting", "qr", "password"].includes(live.current)) void p.cancel().catch(() => {});
    onCancel();
  };
  const s = view.status;
  const v = view as InstanceLink & { hint?: string };
  return (
    <Animated.View entering={motion(FadeIn)} style={styles.panel} testID={`${p.testid}-${card.id}`}>
      {s === "qr" && v.qr ? (
        <>
          <QrCode value={v.qr} testID={`${p.testid}-qr`} label={`${p.name} link QR code`} />
          <Text style={[type.small, { marginTop: space(3) }]}>{p.steps}</Text>
          <Text style={[type.small, { marginTop: space(2), color: colors.textDim }]}>{p.sameDevice}</Text>
          <Button title="Cancel" kind="ghost" style={{ marginTop: space(2) }} onPress={cancel} testID={`${p.testid}-cancel`} />
        </>
      ) : s === "password" ? (
        <>
          <Text style={[type.small, { marginBottom: space(2) }]}>
            Your Telegram account has a cloud password (two-step verification). Enter it to finish linking. It goes only to your Vixi, is used once and is never stored.
          </Text>
          <Field testID="telegram-password-input" label={`Telegram password${v.hint ? ` (hint: ${v.hint})` : ""}`} secureTextEntry autoComplete="password"
            onChangeText={(t) => { password.current = t; setHasPw(t.length > 0); }} />
          {v.error ? <Text style={{ color: colors.danger, marginBottom: space(2) }}>{v.error}</Text> : null}
          <View style={{ flexDirection: "row", gap: space(2) }}>
            <Button title="Cancel" kind="ghost" style={{ flex: 1 }} onPress={cancel} />
            <Button title="Continue" style={{ flex: 1 }} busy={sending} disabled={!hasPw} testID="telegram-password-submit"
              onPress={async () => {
                setSending(true);
                try { setView(await hermes.telegramLinkPassword(password.current)); password.current = ""; setHasPw(false); }
                catch { setHiccup(true); } finally { setSending(false); }
              }} />
          </View>
        </>
      ) : s === "connected" ? (
        <>
          <Pill label={v.account ? `Connected as ${v.account}` : "Connected"} tone="ok" icon="checkmark" testID={`${p.testid}-connected`} />
          <Text style={[type.small, { marginTop: space(3) }]}>{p.connected}</Text>
          <Button title="Done" style={{ marginTop: space(3) }} onPress={onDone} testID={`${p.testid}-done`} />
        </>
      ) : s === "error" ? (
        <>
          <Text style={{ color: colors.danger, marginBottom: space(2) }} testID={`${p.testid}-error`}>{v.error ?? `${p.name} linking failed.`}</Text>
          <View style={{ flexDirection: "row", gap: space(2) }}>
            <Button title="Cancel" kind="ghost" style={{ flex: 1 }} onPress={cancel} />
            <Button title="Try again" style={{ flex: 1 }} onPress={() => setAttempt((n) => n + 1)} testID={`${p.testid}-retry`} />
          </View>
        </>
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Pill label={s === "waking" ? "Waking Vixi…" : s === "linking" ? "Linked. Setting up Vixi…" : "Preparing a QR code…"} tone="busy" testID={`${p.testid}-waiting`} />
          {s !== "linking" ? <Button title="Cancel" kind="ghost" style={{ height: 36 }} onPress={cancel} /> : null}
        </View>
      )}
      {hiccup && s !== "error" ? <Text style={[type.small, { marginTop: space(2), color: colors.textDim }]}>Reconnecting to Vixi…</Text> : null}
    </Animated.View>
  );
}

function PasteTokenPanel({ card, flow, onCancel, onDone }: { card: ConnCard; flow: Extract<Flow, { kind: "paste_token" }>; onCancel: () => void; onDone: () => void }) {
  const token = useRef("");
  const [has, setHas] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const label = card.fields?.[0]?.label ?? "Token";
  return (
    <Animated.View entering={motion(FadeIn)} style={styles.panel} testID={`paste-token-${card.id}`}>
      {flow.authorizeUrl ? (
        <Button title="Open sign-in page" kind="secondary" icon="open-outline" style={{ marginBottom: space(3) }}
          onPress={() => void WebBrowser.openBrowserAsync(flow.authorizeUrl!)} testID="paste-token-authorize" />
      ) : null}
      <Field testID="paste-token-input" label={label} placeholder="Paste here" secureTextEntry autoComplete="off" importantForAutofill="no"
        onChangeText={(t) => { token.current = t.trim(); setHas(t.trim().length > 0); }} />
      {err ? <Text style={{ color: colors.danger, marginBottom: space(2) }}>{err}</Text> : null}
      <View style={{ flexDirection: "row", gap: space(2) }}>
        <Button title="Cancel" kind="ghost" style={{ flex: 1 }} onPress={onCancel} />
        <Button title="Connect" style={{ flex: 1 }} busy={busy} disabled={!has} testID="paste-token-submit"
          onPress={async () => {
            setBusy(true); setErr(null);
            try { await hermes.completeConnection(card.id, { flowId: flow.flowId, token: token.current }); token.current = ""; onDone(); }
            catch (e) { setErr(e instanceof Error ? e.message : "Couldn't connect"); }
            finally { setBusy(false); }
          }} />
      </View>
    </Animated.View>
  );
}

/** Your own browser (docs/BROWSER.md): set it up on the computer, then approve the code it shows from here. */
function ExtensionPanel({ card, flow, onCancel, onDone }: { card: ConnCard; flow: Extract<Flow, { kind: "extension" }>; onCancel: () => void; onDone: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [upgrade, setUpgrade] = useState(false);
  const [ok, setOk] = useState<string | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const site = flow.installUrl.replace(/^https?:\/\//, "").replace(/#.*$/, "");
  return (
    <Animated.View entering={motion(FadeIn)} style={styles.panel} testID={`extension-${card.id}`}>
      {flow.browser === "chrome" ? (
        <Text style={type.small} testID="extension-instructions">
          On your computer, install Vixi AI for Chrome from {site}, click Connect, then enter the code here. (Or click Allow in the tab it opens.)
        </Text>
      ) : (
        <View testID="extension-instructions">
          <Text style={[type.small, { marginBottom: space(2) }]}>Mac only. On your Mac:</Text>
          {flow.steps.map((s, i) => <Text key={i} style={[type.small, { marginBottom: space(1) }]}>{`${i + 1}. ${s}`}</Text>)}
        </View>
      )}
      {flow.browser === "chrome" ? (
        <Button title="Copy download link" kind="ghost" icon="copy" style={{ alignSelf: "flex-start", height: 36, marginVertical: space(2) }}
          onPress={() => void Clipboard.setStringAsync(flow.installUrl)} testID="extension-copy-link" />
      ) : (
        // A phone cannot install a Mac app: copy the link to open on the Mac.
        <Button title={linkCopied ? "Link copied. Open it on your Mac" : "Get Vixi AI for Mac"} icon={linkCopied ? "checkmark" : "copy"} style={{ alignSelf: "flex-start", marginVertical: space(2) }}
          onPress={() => void Clipboard.setStringAsync(flow.installUrl).then(() => setLinkCopied(true))} testID="extension-copy-link" />
      )}
      {ok ? (
        <Pill label={`${ok} connected`} tone="ok" icon="checkmark" testID="extension-connected" />
      ) : (
        <>
          <Field testID="extension-code" label={flow.browser === "chrome" ? "Code shown by the extension" : "Code shown in the Vixi AI app on your Mac"} placeholder="ABCD-2345"
            autoCapitalize="characters" autoCorrect={false} autoComplete="off" value={code} onChangeText={setCode} />
          {err && upgrade ? <UpgradeNote message={err} testID="extension-upgrade" /> : err ? <Text style={{ color: colors.danger, marginBottom: space(2) }}>{err}</Text> : null}
          <View style={{ flexDirection: "row", gap: space(2) }}>
            <Button title="Cancel" kind="ghost" style={{ flex: 1 }} onPress={onCancel} />
            <Button title="Approve" style={{ flex: 1 }} busy={busy} disabled={!code.trim()} testID="extension-approve"
              onPress={async () => {
                setBusy(true); setErr(null); setUpgrade(false);
                try { const r = await hermes.approveNode(code.trim().toUpperCase()); setOk(r.name); setCode(""); setTimeout(onDone, 900); }
                catch (e) { const f = pairFailure(e, Platform.OS); setUpgrade(f.upgrade); setErr(e instanceof Error ? f.text : "That code didn't work"); }
                finally { setBusy(false); }
              }} />
          </View>
        </>
      )}
    </Animated.View>
  );
}


const styles = themed(() => StyleSheet.create({
  accessRow: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 44, paddingVertical: space(1), borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  panel: { marginTop: space(4), paddingTop: space(4), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  qrBox: { alignSelf: "center", padding: space(2), backgroundColor: "#fff", borderRadius: radius.sm },
  code: { fontSize: 32, fontWeight: "800", letterSpacing: 4, color: colors.text, textAlign: "center", marginVertical: space(4), fontVariant: ["tabular-nums"] },
}));
