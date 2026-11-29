// Coding agents: connect Claude Code or Codex to this store over the shop-bound MCP. The token is shown once (masked until revealed),
// each connection can be revoked (inline confirm), and tasks Hermes handed to an agent are listed with Cancel.
import { Ionicons } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { AGENT_LABELS, type AgentCommands, type AgentConnection, type AgentKind, type CodingTask, type ShopifyStore } from "@hermes/protocol";
import {
  agentKindSummary, agentView, apiCode, commandRows, errorText, maskCommand, maskToken, taskView, tasksFor, upsertById,
} from "@/lib/shopify";
import { refreshAgents, refreshTasks, setShopify, shopify, useShopify } from "@/lib/shopifyStore";
import { font } from "@/theme";
import { radius, space, useThemed, type WorkTheme } from "../work/theme";
import { Btn, Card, Chip, EmptyState, ErrorText, Input, T } from "../work/ui";
import { DotStatus, Hint, IconBadge, useNow } from "./bits";

interface Reveal { agent: AgentConnection; token: string; commands: AgentCommands; kind: AgentKind }

export function CodingAgents({ store }: { store: ShopifyStore }) {
  const { t, s } = useThemed(styles);
  const agents = useShopify((st) => st.agents);
  const tasks = useShopify((st) => st.tasks);
  const now = useNow(true, 15_000);
  const [loaded, setLoaded] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [creating, setCreating] = useState<AgentKind | null>(null);
  const [reveal, setReveal] = useState<Reveal | null>(null);

  useEffect(() => {
    let alive = true;
    setLoadErr(null);
    Promise.all([refreshAgents(store.id), refreshTasks(store.id)])
      .catch((e) => { if (alive) setLoadErr(errorText(e, "Couldn't load your coding agents.")); })
      .finally(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, [store.id]);

  const kinds = agentKindSummary(agents, store.id);
  const mine = agents.filter((a) => a.storeId === store.id).sort((a, b) => Number(!!a.revokedAt) - Number(!!b.revokedAt) || Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const taskList = tasksFor(tasks, store.id);

  return (
    <View testID="shopify-agents">
      <Hint>Connect your own Claude Code or Codex so Vixi can hand long coding work (theme code, apps, scripts) to it. Changes they make to the store use the same limits, approvals and history.</Hint>
      <View style={{ height: space(3) }} />
      {reveal ? (
        <TokenReveal r={reveal} onDone={() => setReveal(null)} />
      ) : creating ? (
        <CreatePanel store={store} kind={creating} onCancel={() => setCreating(null)}
          onCreated={(r) => { setCreating(null); setReveal({ ...r, kind: creating }); setShopify((st) => ({ agents: upsertById(st.agents, r.agent) })); }} />
      ) : (
        kinds.map((k) => (
          <Card key={k.kind} style={{ marginBottom: space(3) }} testID={`shopify-agent-kind-${k.kind}`}>
            <View style={s.kindRow}>
              <IconBadge icon="terminal-outline" tone={k.connected ? "ok" : "dim"} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={s.kindName}>{k.label}</Text>
                <DotStatus tone={k.connected ? "ok" : "dim"} text={k.connected ? "Connected" : k.count ? "Not running right now" : "Not connected"} testID={`shopify-agent-status-${k.kind}`} />
              </View>
            </View>
            <Btn title={k.count ? `Add another ${k.label}` : `Connect ${k.label}`} kind={k.count ? "secondary" : "primary"} icon="add" style={{ marginTop: space(3), minHeight: 48 }}
              onPress={() => setCreating(k.kind)} testID={`shopify-agent-connect-${k.kind}`} />
          </Card>
        ))
      )}
      <ErrorText testID="shopify-agents-error">{loadErr}</ErrorText>

      <Text style={s.h2} accessibilityRole="header">Connections</Text>
      {!loaded ? <T kind="small">Loading…</T> : mine.length === 0 ? (
        <EmptyState icon="terminal-outline" title="No coding agents yet" body="Connect Claude Code or Codex above. You can revoke a connection any time." />
      ) : mine.map((a) => <AgentRow key={a.id} a={a} now={now} />)}

      <Text style={s.h2} accessibilityRole="header">Tasks handed to agents</Text>
      {!loaded ? null : taskList.length === 0 ? (
        <T kind="small" testID="shopify-tasks-empty">Nothing delegated yet. When a long coding job comes up, Vixi will hand it to a connected agent and it will show here.</T>
      ) : taskList.map((tk) => <TaskRow key={tk.id} tk={tk} now={now} />)}
    </View>
  );
}

function CreatePanel({ store, kind, onCancel, onCreated }: { store: ShopifyStore; kind: AgentKind; onCancel: () => void; onCreated: (r: { agent: AgentConnection; token: string; commands: AgentCommands }) => void }) {
  const [label, setLabel] = useState(AGENT_LABELS[kind]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true); setErr(null);
    try { onCreated(await shopify.createAgent(store.id, { kind, label: label.trim() || AGENT_LABELS[kind] })); }
    catch (e) {
      const { code, status } = apiCode(e);
      setErr(code === "agent_limit" || status === 409 ? "You have reached the limit of 10 active connections. Revoke one you no longer use." : errorText(e, "Couldn't create the connection."));
    } finally { setBusy(false); }
  };
  return (
    <Card testID="shopify-agent-create" style={{ marginBottom: space(3) }}>
      <T kind="heading">{`Connect ${AGENT_LABELS[kind]}`}</T>
      <T kind="small" style={{ marginVertical: space(2) }}>Name this connection so you can recognise it later, for example the computer it runs on.</T>
      <Input value={label} onChangeText={setLabel} maxLength={60} accessibilityLabel="Connection name" testID="shopify-agent-label" />
      <ErrorText testID="shopify-agent-create-error">{err}</ErrorText>
      <View style={{ flexDirection: "row", gap: space(2), marginTop: space(3) }}>
        <Btn title="Cancel" kind="secondary" style={{ flex: 1 }} disabled={busy} onPress={onCancel} testID="shopify-agent-create-cancel" />
        <Btn title="Create connection" style={{ flex: 1.5 }} busy={busy} disabled={!label.trim()} onPress={() => void submit()} testID="shopify-agent-create-go" />
      </View>
    </Card>
  );
}

/** Shown once: the commands, masked until Reveal; copy buttons copy the real text. Acknowledging dismisses (and forgets) the token. */
function TokenReveal({ r, onDone }: { r: Reveal; onDone: () => void }) {
  const { t, s } = useThemed(styles);
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [copyErr, setCopyErr] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const copy = async (id: string, text: string) => {
    try { await Clipboard.setStringAsync(text); setCopied(id); setCopyErr(null); setTimeout(() => setCopied((c) => (c === id ? null : c)), 2500); }
    catch { setCopyErr("Couldn't copy. Reveal the text and copy it by hand."); }
  };
  const rows = commandRows(r.commands, r.kind);
  return (
    <Card testID="shopify-token-reveal" style={{ marginBottom: space(3) }}>
      <View style={s.revealHead} accessibilityRole="alert">
        <IconBadge icon="key-outline" tone="warn" />
        <Text style={s.revealTitle}>Copy this now. It is shown once.</Text>
      </View>
      <T kind="small" style={{ marginVertical: space(2) }}>{`This token lets ${AGENT_LABELS[r.kind]} act on ${r.agent.shop}. Anyone with it can use your store through Vixi, so keep it private. You can revoke it any time.`}</T>
      <Text style={s.tokenMasked} selectable={shown} testID="shopify-token-value" accessibilityLabel={shown ? r.token : "Token hidden"}>{shown ? r.token : maskToken(r.token)}</Text>
      <Btn title={shown ? "Hide" : "Reveal"} kind="ghost" small icon={shown ? "eye-off-outline" : "eye-outline"} onPress={() => setShown((v) => !v)}
        style={{ alignSelf: "flex-start" }} testID="shopify-token-reveal-toggle" />
      {rows.map((row) => (
        <View key={row.id} style={s.cmd} testID={`shopify-cmd-${row.id}`}>
          <Text style={s.cmdLabel}>{row.label}</Text>
          <Text style={s.cmdText} selectable={shown} numberOfLines={shown ? undefined : 3}>{shown ? row.text : maskCommand(row.text, r.token)}</Text>
          <Btn title={copied === row.id ? "Copied" : "Copy"} kind="secondary" small icon={copied === row.id ? "checkmark" : "copy-outline"} onPress={() => void copy(row.id, row.text)}
            style={{ alignSelf: "flex-start", marginTop: space(2) }} testID={`shopify-copy-${row.id}`} />
        </View>
      ))}
      <View accessibilityLiveRegion="polite">{copied ? <Hint tone="ok">Copied to your clipboard.</Hint> : null}</View>
      <ErrorText>{copyErr}</ErrorText>
      {sure ? (
        <View style={{ marginTop: space(3), gap: space(2) }} testID="shopify-token-sure">
          <T kind="small">This token will be gone for good. If you have not saved it, revoke the connection and create a new one.</T>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space(2) }}>
            <Btn title="Go back" kind="secondary" small onPress={() => setSure(false)} />
            <Btn title="Yes, I saved it" small onPress={onDone} testID="shopify-token-confirm" />
          </View>
        </View>
      ) : (
        <Btn title="I have copied it" style={{ marginTop: space(3) }} onPress={() => setSure(true)} testID="shopify-token-done" />
      )}
    </Card>
  );
}

function AgentRow({ a, now }: { a: AgentConnection; now: number }) {
  const { s } = useThemed(styles);
  const v = agentView(a, now);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const revoke = async () => {
    setBusy(true); setErr(null);
    try {
      await shopify.revokeAgent(a.id);
      setShopify((st) => ({ agents: upsertById(st.agents, { ...a, revokedAt: new Date().toISOString(), connected: false }) }));
      void refreshTasks(a.storeId).catch(() => {});
      setAsk(false);
    } catch (e) { setErr(errorText(e, "Couldn't revoke that connection.")); } finally { setBusy(false); }
  };
  return (
    <Card testID={`shopify-agent-${a.id}`} style={{ marginBottom: space(3), opacity: v.revoked ? 0.7 : 1 }}>
      <View accessible accessibilityLabel={v.a11y}>
        <View style={s.kindRow}>
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={s.kindName}>{v.title}</Text>
            <DotStatus tone={v.dot} text={v.text} testID={`shopify-agent-row-status-${a.id}`} />
            <T kind="faint">{`${AGENT_LABELS[a.kind]} · ${a.tokenPrefix}… · ${v.seen}`}</T>
          </View>
        </View>
      </View>
      {v.revoked ? null : ask ? (
        <View style={{ marginTop: space(3), gap: space(2) }} testID={`shopify-revoke-confirm-${a.id}`}>
          <T kind="small">{`Revoke ${v.title}? It stops working right away, and anything it was working on is cancelled.`}</T>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space(2) }}>
            <Btn title="Keep" kind="secondary" small disabled={busy} onPress={() => setAsk(false)} />
            <Btn title="Revoke" kind="danger" small busy={busy} onPress={() => void revoke()} testID={`shopify-revoke-go-${a.id}`} />
          </View>
        </View>
      ) : (
        <Btn title="Revoke" kind="ghost" small icon="close-circle-outline" onPress={() => setAsk(true)} style={{ alignSelf: "flex-start", marginTop: space(2) }} testID={`shopify-revoke-${a.id}`} />
      )}
      <ErrorText>{err}</ErrorText>
    </Card>
  );
}

function TaskRow({ tk, now }: { tk: CodingTask; now: number }) {
  const { s } = useThemed(styles);
  const v = taskView(tk, now);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const cancel = async () => {
    setBusy(true); setErr(null);
    try { const done = await shopify.cancelCodingTask(tk.id); setShopify((st) => ({ tasks: upsertById(st.tasks, done) })); }
    catch (e) { setErr(errorText(e, "Couldn't cancel that task.")); } finally { setBusy(false); }
  };
  return (
    <Card testID={`shopify-task-${tk.id}`} style={{ marginBottom: space(3) }}>
      <Text style={s.kindName}>{tk.title}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginVertical: space(2) }}>
        <Chip label={v.statusLabel} tone={v.tone} />
        <Chip label={v.agent} tone="dim" />
      </View>
      <T kind="small" numberOfLines={3}>{v.line}</T>
      <T kind="faint">{v.when}</T>
      {v.canCancel ? <Btn title="Cancel task" kind="secondary" small onPress={() => void cancel()} busy={busy} style={{ alignSelf: "flex-start", marginTop: space(2) }} testID={`shopify-task-cancel-${tk.id}`} /> : null}
      <ErrorText>{err}</ErrorText>
    </Card>
  );
}

const styles = (t: WorkTheme) => StyleSheet.create({
  kindRow: { flexDirection: "row", alignItems: "center", gap: space(3) },
  kindName: { color: t.text, fontSize: 16, lineHeight: 22, fontWeight: "600" },
  h2: { color: t.dim, fontSize: 13, fontWeight: "600", marginTop: space(8), marginBottom: space(2), paddingHorizontal: 4 },
  revealHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  revealTitle: { flex: 1, color: t.text, fontSize: 16, lineHeight: 22, fontWeight: "600" },
  tokenMasked: { fontFamily: font.mono, color: t.text, fontSize: 14, backgroundColor: t.sunk, borderRadius: radius.sm, padding: space(3) },
  cmd: { marginTop: space(3), backgroundColor: t.sunk, borderRadius: radius.md, padding: space(3) },
  cmdLabel: { color: t.dim, fontSize: 12, fontWeight: "500", marginBottom: 4 },
  cmdText: { fontFamily: font.mono, color: t.text, fontSize: 13, lineHeight: 18 },
});
