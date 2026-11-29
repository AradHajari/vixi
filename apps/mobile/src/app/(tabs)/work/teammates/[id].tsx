// A teammate: stage, today's digest, shadow proposals to accept or reject, pause / resume.
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Platform, RefreshControl, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { CheckMark, Skeleton, Toggle, useScrolled } from "@/components/ui";
import { Avatar, Btn, Card, CardHead, Chip, ErrorText, haptic, Header, Input, Loading, Screen, Section, T } from "@/components/work/ui";
import { colors, font, radius, size, space, themed, type, weight } from "@/theme";
import {
  ago, assignableSpaces, canManageAgent, digestOf, hasLiveDelegation, money, taskBlockedReason, taskConfirmation, type DelegationDto, pendingProposals, previewRows, proposalSummary, refusedSpaceIds, RESUME_STAGE, stageInfo, type Agent, type Space, type AgentTask, type Scorecard,
} from "@/lib/work";
import { useStore } from "@/lib/store";
import { refreshAgents, useWork, work } from "@/lib/workStore";

export default function Teammate() {
  const { id, task: focusTask } = useLocalSearchParams<{ id: string; task?: string }>();
  const fontScale = useWindowDimensions().fontScale;
  const org = useWork((w) => w.org);
  const myId = useStore((st) => st.user?.id ?? null);
  const { scrolled, scrollProps } = useScrolled();
  const cached = useWork((w) => w.agents?.find((a) => a.id === id) ?? null);
  const [agent, setAgent] = useState<Agent | null>(cached);
  const [tasks, setTasks] = useState<AgentTask[] | null>(null);
  const [card, setCard] = useState<Scorecard | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busyStage, setBusyStage] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  /** Proposals decided on this screen stay visible with their outcome until the next visit. */
  const [title, setTitle] = useState("");
  const [sending, setSending] = useState(false);
  const [taskErr, setTaskErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [delegations, setDelegations] = useState<DelegationDto[]>([]);
  const [onBehalf, setOnBehalf] = useState(false);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (noteTimer.current) clearTimeout(noteTimer.current); }, []);
  const [decided, setDecided] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const [a, ts, sc] = await Promise.all([work.agent(id), work.tasks(id, { limit: 100 }), work.scorecard(id).catch(() => null)]);
      setAgent(a); setTasks(ts); setCard(sc); setErr(null);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  // Delegations only decide whether the "On my behalf" switch shows; a failure just hides it.
  useEffect(() => { if (id) void work.delegations(id).then(setDelegations).catch(() => setDelegations([])); }, [id]);

  if (!agent) return <Screen><Header back title="Teammate" largeTitle={false} /><View style={{ padding: space(4) }}>{err ? <ErrorText>{err}</ErrorText> : <Loading n={4} />}</View></Screen>;

  const st = stageInfo(agent.stage);
  const paused = agent.stage === "paused";
  const digest = digestOf(tasks ?? []);
  const proposals = (tasks ?? []).filter((x) => decided.has(x.id) || pendingProposals([x]).length > 0);
  const waiting = pendingProposals(tasks ?? []).length;

  const setStage = async (stage: Agent["stage"]) => {
    setBusyStage(true); setErr(null);
    try { setAgent(await work.setStage(agent.id, stage, stage === "paused" ? "Paused from the phone" : undefined)); haptic.success(); void refreshAgents(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusyStage(false); }
  };
  const blocked = taskBlockedReason(org, agent);
  const canBehalf = hasLiveDelegation(delegations, myId);
  const sendTask = async () => {
    const text = title.trim();
    if (!text || sending || blocked) return;
    setSending(true); setTaskErr(null);
    try {
      const created = await work.createTask(agent.id, text, onBehalf && canBehalf && myId ? { onBehalfOf: myId } : {});
      setTasks((ts) => [created, ...(ts ?? [])]);
      setTitle(""); haptic.success(); setNote(taskConfirmation(agent));
      if (noteTimer.current) clearTimeout(noteTimer.current);
      noteTimer.current = setTimeout(() => setNote(null), 4000);
      setTimeout(() => void load(), 2200); // the run status shows up shortly after
    } catch (e) {
      const status = (e as { status?: number })?.status;
      setTaskErr(status === 403 ? "Your role can't give tasks." : status === 400 ? "That task is too long." : e instanceof Error ? e.message : String(e));
    } finally { setSending(false); }
  };
  const recent = (tasks ?? []).filter((x) => !x.proposal).slice(0, 3);
  const confirmPause = () => {
    if (Platform.OS === "web") { void setStage("paused"); return; }
    Alert.alert(`Pause ${agent.name}?`, "It stops right away and does nothing until someone resumes it.", [
      { text: "Cancel", style: "cancel" }, { text: "Pause", style: "destructive", onPress: () => void setStage("paused") },
    ]);
  };

  return (
    <Screen testID="work-teammate">
      <Header back title={agent.name} scrolled={scrolled} />
      <ScrollView {...scrollProps} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingHorizontal: space(4), paddingTop: space(2), paddingBottom: space(16) }}
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}>
        <View style={s.hero}>
          <Avatar name={agent.name} agent size={44} />
          <View style={{ flex: 1 }}>
            <Text style={type.title2} numberOfLines={1} accessibilityRole="header">{agent.name}</Text>
            <T kind="small" numberOfLines={2}>{agent.summary ?? agent.job.split("\n")[0]}</T>
          </View>
        </View>
        <Card style={{ marginTop: space(4) }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space(2), flexWrap: "wrap" }}>
            <Chip label={st.label} tone={st.tone === "accent" ? "dim" : st.tone} testID="teammate-stage" />
            {card?.acceptRate != null ? <Chip label={`${Math.round(card.acceptRate * 100)}% accepted`} tone="dim" /> : null}
            {agent.budgetCentsMonth ? <Chip label={`${money(agent.spentCentsMonth)} of ${money(agent.budgetCentsMonth)}`} tone="dim" /> : null}
          </View>
          <T kind="small" style={{ marginTop: space(2) }}>{st.blurb}{agent.ownerName ? ` Reports to ${agent.ownerName}.` : ""}</T>
          {agent.stage !== "retired" ? (
            <View style={s.footer}>
              {paused ? <Btn title={`Resume in ${stageInfo(RESUME_STAGE).label.toLowerCase()} mode`} kind="secondary" small busy={busyStage} onPress={() => void setStage(RESUME_STAGE)} testID="teammate-resume" />
                : <Btn title="Pause" kind="secondary" small busy={busyStage} onPress={confirmPause} testID="teammate-pause" />}
            </View>
          ) : null}
          <ErrorText testID="teammate-error">{err}</ErrorText>
        </Card>

        <Section title="Give a task">
          <Card testID="teammate-task-card">
            {blocked ? <T kind="small">{blocked}</T> : (
              <>
                <Input testID="teammate-task-input" value={title} onChangeText={setTitle} multiline maxLength={200} autoCorrect autoFocus={focusTask === "1"}
                  placeholder={`Give ${agent.name} a task`} accessibilityLabel={`Task for ${agent.name}`} returnKeyType="send" submitBehavior="blurAndSubmit"
                  onSubmitEditing={() => void sendTask()} editable={!sending} />
                {canBehalf ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space(3), marginTop: space(3) }}>
                    <View style={{ flex: 1 }}>
                      <T kind="body">On my behalf</T>
                      <T kind="small">Uses the access you shared with {agent.name}.</T>
                    </View>
                    <Toggle value={onBehalf} onValueChange={setOnBehalf} label="On my behalf" />
                  </View>
                ) : null}
                <Btn title="Send" small busy={sending} disabled={!title.trim()} onPress={() => void sendTask()} testID="teammate-task-send"
                  style={{ marginTop: space(3), alignSelf: fontScale >= 1.5 ? "stretch" : "flex-end" }} />
              </>
            )}
            {note ? <View accessibilityLiveRegion="polite" style={{ marginTop: space(2) }}><T kind="small" testID="teammate-task-note">{note}</T></View> : null}
            <ErrorText testID="teammate-task-error">{taskErr}</ErrorText>
            {recent.length ? (
              <View style={s.recent} testID="teammate-recent-tasks">
                {recent.map((x) => (
                  <View key={x.id} style={{ flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 28 }}>
                    <T kind="small" style={{ flex: 1, color: colors.text }} numberOfLines={1}>{x.title}</T>
                    <Chip label={TASK_LABEL[x.status]} tone={x.status === "done" ? "ok" : x.status === "failed" ? "bad" : x.status === "waiting_approval" ? "warn" : "dim"} />
                  </View>
                ))}
              </View>
            ) : null}
          </Card>
        </Section>

        {canManageAgent(org, agent, myId) ? (
          <Section title="Spaces it can read">
            <SpacesCard key={agent.spaceIds.join(",")} agent={agent} myId={myId} onSaved={(a) => { setAgent(a); void refreshAgents(); }} />
          </Section>
        ) : null}

        <Section title="Today">
          <Card testID="teammate-digest">
            <View style={s.stats}>
              <Stat n={digest.done} label="Done" />
              <Stat n={digest.waiting} label="Waiting" tone={digest.waiting ? "warn" : undefined} />
              <Stat n={digest.failed} label="Blocked" tone={digest.failed ? "bad" : undefined} />
              <Stat n={money(digest.spentCents)} label="Spent" />
            </View>
            {digest.lines.length ? (
              <View style={{ marginTop: space(3), gap: 6 }}>
                {digest.lines.map((l) => (
                  <View key={l} style={{ flexDirection: "row", gap: space(2) }}>
                    <Text style={[type.small, { color: colors.textFaint }]}>•</Text><T kind="small" style={{ flex: 1, color: colors.text }}>{l}</T>
                  </View>
                ))}
              </View>
            ) : tasks === null ? <Skeleton width="60%" height={12} style={{ marginTop: space(4) }} /> : <T kind="small" style={{ marginTop: space(3) }}>Nothing yet today.</T>}
          </Card>
        </Section>

        <Section title={waiting ? `Proposals · ${waiting}` : "Proposals"}>
          {proposals.length === 0 ? (
            <Card><T kind="small">{agent.stage === "shadow" ? "No proposals waiting. In shadow mode it suggests what it would do, and you decide." : "Nothing to review."}</T></Card>
          ) : <View style={{ gap: space(3) }}>{proposals.map((p) => <Proposal key={p.id} agentId={agent.id} task={p} onDecided={(x) => { setDecided((d) => new Set(d).add(x.id)); setTasks((ts) => (ts ?? []).map((y) => (y.id === x.id ? x : y))); }} />)}</View>}
        </Section>
      </ScrollView>
    </Screen>
  );
}

/** The Spaces a teammate reads. Assigning one is the grant; a teammate whose Spaces were taken away reads none until this is saved. */
function SpacesCard({ agent, myId, onSaved }: { agent: Agent; myId: string | null; onSaved: (a: Agent) => void }) {
  const [spaces, setSpaces] = useState<Space[] | null>(null);
  const [ownerCan, setOwnerCan] = useState<string[] | null>(null);
  const [selected, setSelected] = useState<string[]>(agent.spaceIds);
  const [refused, setRefused] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    void work.spaces().then(setSpaces).catch((e) => setErr(e instanceof Error ? e.message : String(e)));
    if (agent.ownerId !== myId) void work.spaceIdsFor(agent.ownerId).then(setOwnerCan).catch(() => setOwnerCan(null));
  }, [agent.ownerId, myId]);
  const dirty = selected.length !== agent.spaceIds.length || selected.some((id) => !agent.spaceIds.includes(id));
  const save = async () => {
    setBusy(true); setErr(null);
    try { onSaved(await work.setAgentSpaces(agent.id, selected)); setRefused([]); haptic.success(); }
    catch (e) {
      const ids = refusedSpaceIds(e);
      if (ids.length) setRefused(ids); else setErr(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };
  return (
    <Card testID="teammate-spaces">
      {agent.spacesNone ? <T kind="small" testID="teammate-spaces-none" style={{ color: colors.warnText, marginBottom: space(2) }}>Reads no Spaces: its Spaces were removed. Choose some below so it can answer from your company's knowledge.</T> : null}
      {spaces === null ? <View style={{ gap: space(3), paddingVertical: space(2) }}><Skeleton width="50%" height={12} /><Skeleton width="38%" height={12} /></View> : assignableSpaces(spaces).map((sp) => {
        const off = ownerCan !== null && !ownerCan.includes(sp.id);
        return (
          <View key={sp.id} style={{ flexDirection: "row", alignItems: "center", gap: space(3), minHeight: 44, paddingVertical: space(1), opacity: off ? 0.6 : 1 }}>
            <View style={{ flex: 1 }}>
              <T kind="body">{sp.name}</T>
              {off ? <T kind="small">Its owner can't read this Space</T> : refused.includes(sp.id) ? <T kind="small" style={{ color: colors.dangerText }}>You or its owner can't read this Space, so the teammate can't have it.</T> : null}
            </View>
            <Toggle value={selected.includes(sp.id)} disabled={off} label={sp.name}
              onValueChange={(on) => { setRefused((r) => r.filter((i) => i !== sp.id)); setSelected((ids) => (on ? [...ids, sp.id] : ids.filter((i) => i !== sp.id))); }} />
          </View>
        );
      })}
      <Btn title="Save Spaces" kind="secondary" small busy={busy} disabled={!dirty} onPress={() => void save()} testID="teammate-spaces-save" style={{ marginTop: space(3), alignSelf: "flex-end" }} />
      <ErrorText>{err}</ErrorText>
    </Card>
  );
}

const TASK_LABEL: Record<AgentTask["status"], string> = {
  queued: "Queued", running: "Running", waiting_approval: "Needs approval", done: "Done", failed: "Blocked", cancelled: "Cancelled",
};

function Stat({ n, label, tone }: { n: number | string; label: string; tone?: "warn" | "bad" }) {
  return (
    <View style={s.stat} accessible accessibilityLabel={`${label}: ${n}`}>
      <Text style={[s.statN, tone === "warn" && { color: colors.warnText }, tone === "bad" && { color: colors.dangerText }]} numberOfLines={1} adjustsFontSizeToFit>{n}</Text>
      <Text style={s.statL}>{label}</Text>
    </View>
  );
}

function Proposal({ agentId, task, onDecided }: { agentId: string; task: AgentTask; onDecided: (t: AgentTask) => void }) {
  const [busy, setBusy] = useState<null | "accept" | "reject">(null);
  const [done, setDone] = useState<null | boolean>(task.accepted);
  const [err, setErr] = useState<string | null>(null);
  const sum = proposalSummary(task);
  const args = task.proposal && typeof task.proposal.args === "object" && task.proposal.args ? previewRows(task.proposal.args as Record<string, unknown>, 4) : [];
  const decide = async (accept: boolean) => {
    setBusy(accept ? "accept" : "reject"); setErr(null);
    try {
      const r = await work.decideProposal(agentId, task.id, accept);
      setDone(accept); if (accept) haptic.success(); else haptic.warn();
      onDecided(r ?? { ...task, accepted: accept });
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  };
  return (
    <Card testID={`proposal-${task.id}`}>
      <CardHead icon="bulb-outline" lines={3} title={sum.title} subtitle={[sum.detail, ago(task.createdAt)].filter(Boolean).join(" · ")} />
      {args.length ? (
        <View style={s.args}>
          {args.map((r) => <View key={r.k} style={{ flexDirection: "row", gap: space(3), paddingVertical: 4 }}><Text style={s.ak}>{r.k}</Text><Text style={s.av} numberOfLines={3}>{r.v}</Text></View>)}
        </View>
      ) : null}
      {done !== null ? (
        <View style={s.done} testID={`proposal-done-${task.id}`} accessibilityLiveRegion="polite">
          {done ? <CheckMark size={18} /> : null}
          <T kind="small" style={{ color: done ? colors.text : colors.textDim, fontWeight: weight.medium }}>{done ? "Accepted" : "Rejected"}</T>
        </View>
      ) : (
        <View style={s.footer}>
          <Btn title="Reject" kind="secondary" small busy={busy === "reject"} disabled={!!busy} onPress={() => void decide(false)} testID={`proposal-reject-${task.id}`} />
          <Btn title="Accept" small busy={busy === "accept"} disabled={!!busy} onPress={() => void decide(true)} testID={`proposal-accept-${task.id}`} />
        </View>
      )}
      <ErrorText>{err}</ErrorText>
    </Card>
  );
}

const s = themed(() => StyleSheet.create({
  hero: { flexDirection: "row", alignItems: "center", gap: space(3) },
  stats: { flexDirection: "row" },
  stat: { flex: 1, alignItems: "flex-start" },
  statN: { fontSize: size.h3, lineHeight: 26, fontWeight: weight.semibold, color: colors.text, letterSpacing: -0.4, fontFamily: font.display, fontVariant: ["tabular-nums"] },
  statL: { fontSize: size.caption, lineHeight: 16, color: colors.textDim, marginTop: 1, fontFamily: font.text },
  recent: { marginTop: space(3), paddingTop: space(2), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  args: { backgroundColor: colors.hover, borderRadius: radius.md, paddingHorizontal: space(3), paddingVertical: space(2), marginTop: space(3) },
  ak: { width: 72, fontSize: size.label, lineHeight: 18, color: colors.textDim, textTransform: "capitalize", fontFamily: font.text },
  av: { flex: 1, fontSize: size.label, lineHeight: 18, color: colors.text, fontFamily: font.text },
  footer: { flexDirection: "row", justifyContent: "flex-end", gap: space(2), marginTop: space(3) },
  done: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 36, marginTop: space(3) },
}));
