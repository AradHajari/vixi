// Compact Run card for the Expo app (web: packages/ui swarm/run-card.tsx). Where delegate_task ran: title, helpers,
// elapsed, spend/budget, Stop all; one row per helper (status dot, goal, device, what it is doing now, cost, Stop);
// questions from helpers (ask_user) with options and a free-text answer; helpers' approval asks that the chat does not
// show as a live card (the root turn that raised them has ended), answered from the run snapshot.
import { Ionicons } from "@expo/vector-icons";
import { memo, useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated from "react-native-reanimated";
import {
  currentStep, effectiveRunStatus, formatDuration, helperTitle, isMemberActive, memberReport, isSwarmRunActive, memberRows, openQuestions, questions, runElapsed, runSpend,
  stepLabel, swarmMs, usd, type SwarmMessage, type UiSwarmMember, type UiSwarmRun,
} from "@hermes/client";
import { TEAM_CHOICE_OPTIONS, TEAM_CHOICE_SECONDS, parseTeamChoiceMeta, teamChoiceModeOf, type SwarmApproval, type TeamChoiceMeta, type TeamChoiceMode } from "@hermes/protocol";
import { useLiveApprovals } from "@/lib/swarm";
import { hermes } from "@/lib/hermes";
import { isModelTier } from "@hermes/protocol";
import { tr, trf } from "@/i18n";
import { tierName } from "./ModelSheet";
import { colors, font, height, radius, size, space, themed, type, weight } from "@/theme";
import { Button, Card, CheckMark, Dot, Field, IconButton, IconTile, Pill } from "../ui";
import { cardIn } from "./anim";

const STATUS: Record<string, string> = { queued: "Waiting to start", running: "Working", waiting: "Waiting", done: "Done", failed: "Didn’t finish", stopped: "Stopped", interrupted: "Interrupted" };
const osIcon = (node: string | null): keyof typeof Ionicons.glyphMap =>
  !node ? "cloud-outline" : /mac/i.test(node) ? "logo-apple" : /windows|\bpc\b/i.test(node) ? "logo-windows" : /linux/i.test(node) ? "terminal-outline" : "laptop-outline";

function useNow(on: boolean) {
  const [n, setN] = useState(Date.now());
  useEffect(() => { if (!on) return; const t = setInterval(() => setN(Date.now()), 1000); return () => clearInterval(t); }, [on]);
  return n;
}

/** Where a helper runs, as a quiet badge. */
const Where = ({ node }: { node: string | null }) => <Pill label={node ?? "Vixi’s cloud"} icon={osIcon(node)} />;

/** A card that was answered: one quiet line with a drawn check. */
function Answered({ text, testID }: { text: string; testID: string }) {
  return (
    <Card style={styles.wrap} testID={testID}>
      <View style={styles.doneRow}>
        <CheckMark size={16} color={colors.successText} />
        <Text style={styles.doneText} numberOfLines={2}>{text}</Text>
      </View>
    </Card>
  );
}

export const RunCard = memo(function RunCard({ run }: { run: UiSwarmRun }) {
  const status = effectiveRunStatus(run);
  const active = isSwarmRunActive(status);
  const now = useNow(active);
  const [stopping, setStopping] = useState(false);
  const rows = memberRows(run);
  const spent = runSpend(run);
  const pct = run.budgetUsd ? Math.min(100, (spent / run.budgetUsd) * 100) : 0;
  const asking = new Set(openQuestions(run).map((q) => q.from_id));
  return (
    <Animated.View entering={cardIn()} style={styles.wrap}>
      <Card testID="run-card">
        <View style={styles.head} accessible accessibilityLabel="Helpers working on this">
          <IconTile icon="git-network-outline" size={32} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={type.heading} numberOfLines={2}>{run.title || "Working with helpers"}</Text>
            <Text style={[type.small, { marginTop: 2 }]}>{`${STATUS[status] ?? status} · ${rows.length} ${rows.length === 1 ? "helper" : "helpers"}${run.choice ? ` · ${run.choice.mode === "smart" ? trf("Smart team · {used} of {cap} helpers", { used: run.choice.used, cap: run.choice.cap ?? run.choice.used }) : tr("Full team")}` : ""} · ${formatDuration(runElapsed(run, now)) || "0s"}`}</Text>
          </View>
        </View>
        {run.budgetUsd || spent > 0 ? (
          <View style={styles.spend}>
            <Text style={styles.spendText}>{run.budgetUsd ? `${usd(spent)} of ${usd(run.budgetUsd)}` : `${usd(spent)} spent`}</Text>
            {run.budgetUsd ? <View style={styles.bar}><View style={[styles.fill, { width: `${pct}%` }, pct >= 80 && { backgroundColor: colors.warning }]} /></View> : null}
          </View>
        ) : null}
        <View style={styles.members}>
          {rows.map((r) => <Member key={r.member.id} run={run} m={r.member} indent={r.indent} asking={asking.has(r.member.id)} />)}
        </View>
        {run.notices.slice(-1).map((n) => (
          <View key={n.at} style={[styles.notice, n.level === "warn" && { backgroundColor: colors.warnSoft }]}>
            <Ionicons name="alert-circle-outline" size={16} color={n.level === "warn" ? colors.warnText : colors.textDim} /><Text style={styles.noticeText}>{n.text}</Text>
          </View>
        ))}
        {active ? (
          <View style={styles.foot}>
            <Button title={stopping ? "Stopping…" : "Stop all"} kind="secondary" size="md" icon="stop" disabled={stopping} hint="Stop all helpers" testID="run-stop-all"
              onPress={() => { setStopping(true); void hermes.swarm.stopRun(run.id).catch(() => setStopping(false)); }} />
          </View>
        ) : null}
      </Card>
    </Animated.View>
  );
});

function Member({ run, m, indent, asking }: { run: UiSwarmRun; m: UiSwarmMember; indent: number; asking: boolean }) {
  const active = isMemberActive(m.status);
  const s = currentStep(m);
  const l = s ? stepLabel(s) : null;
  const line = asking ? "Waiting for your answer" : active ? (l ? (l.target ? `${l.label} · ${l.target}` : l.label) : STATUS[m.status]) : memberReport(m) || STATUS[m.status];  // S12 F2: the report's summary sentence, never its raw JSON
  const tone = asking ? "warn" : m.status === "done" ? "on" : m.status === "failed" ? "bad" : active ? "accent" : "off";
  const [stopping, setStopping] = useState(false);
  return (
    <View style={[styles.member, indent ? { marginLeft: space(5) } : null]} testID="run-member">
      <View style={styles.dot} accessible accessibilityLabel={asking ? "Waiting" : STATUS[m.status]}><Dot tone={tone} /></View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.goal} numberOfLines={1}>{helperTitle(m.goal) || m.id}</Text>
        <Text style={type.small} numberOfLines={1}>{line}</Text>
        <View style={styles.meta}>
          <Where node={m.node} />
          {isModelTier(m.tier) ? (
            <View testID="swarm-tier" accessible accessibilityLabel={trf("This helper uses the {tier} model", { tier: tr(tierName(m.tier)) })}>
              <Pill label={tierName(m.tier)} />
            </View>
          ) : null}
          {m.costUsd > 0 ? <Text style={styles.cost}>{usd(m.costUsd)}</Text> : null}
        </View>
      </View>
      {active ? (
        <IconButton icon="stop" size={32} iconSize={14} disabled={stopping} label={`Stop ${m.goal}`} testID="member-stop"
          onPress={() => { setStopping(true); void hermes.swarm.stopMember(run.id, m.id).catch(() => setStopping(false)); }} />
      ) : null}
    </View>
  );
}

/** ask_user questions of a run, as cards after it. */
export const RunQuestions = memo(function RunQuestions({ run }: { run: UiSwarmRun }) {
  const qs = questions(run);
  const live = useLiveApprovals();
  const aps = (run.approvals ?? []).filter((a) => a && !live.has(a.request_id));
  if (!qs.length && !aps.length) return null;
  return (
    <>
      {qs.map(({ q, answer }) => parseTeamChoiceMeta(q.meta) ? <TeamChoice key={q.id} run={run} q={q} answer={answer} /> : <Question key={q.id} run={run} q={q} answer={answer} />)}
      {aps.map((a) => <HelperApproval key={a.request_id} run={run} a={a} />)}
    </>
  );
});

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** A helper's approval ask from the run snapshot (web: run-card.tsx HelperApprovalCard). */
function HelperApproval({ run, a }: { run: UiSwarmRun; a: SwarmApproval }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const from = run.members[a.member_id];
  const goal = helperTitle(clean(String(a.goal || from?.goal || "")));
  const node = (a.node ?? from?.node ?? null) as string | null;
  const what = clean(String(a.description || "").replace(/^Helper “[^”]*”(?: on [^:]+)?:\s*/, "")) || clean(String(a.command || ""));
  const answer = (choice: "once" | "session" | "deny") => {
    if (busy) return;
    setBusy(choice); setFailed(false);
    // Success: the next snapshot no longer lists the ask and the card goes away; failure: buttons come back.
    void hermes.swarm.approve(run.id, a.request_id, choice).then(() => undefined, () => { setBusy(null); setFailed(true); });
  };
  const btn = (choice: "once" | "session" | "deny", label: string, primary = false) => (
    <Button key={choice} title={busy === choice ? tr("Sending…") : tr(label)} kind={primary ? "primary" : "secondary"} size="md" disabled={!!busy}
      onPress={() => answer(choice)} testID={`helper-approval-${choice}`} />
  );
  return (
    <Animated.View entering={cardIn()} style={styles.wrap}>
      <Card raised testID="helper-approval-card">
        <View style={styles.head} accessible accessibilityLabel={tr("A helper needs your OK")}>
          <IconTile glyph="shield" size={32} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={type.heading} numberOfLines={2}>{tr("A helper needs your OK")}</Text>
            {goal ? <Text style={[type.small, { marginTop: 2 }]} numberOfLines={2}>{goal}</Text> : null}
          </View>
        </View>
        <View style={[styles.meta, { marginTop: space(3) }]}><Where node={node} /></View>
        {what ? <Text style={styles.body}>{what}</Text> : null}
        {a.command && what !== clean(String(a.command)) ? <View style={styles.well}><Text style={styles.mono} selectable>{String(a.command)}</Text></View> : null}
        <View style={styles.foot}>
          {btn("deny", "Deny")}
          {btn("session", "Allow for this chat")}
          {btn("once", "Allow once", true)}
        </View>
        {failed ? <Text style={[type.small, { color: colors.dangerText, marginTop: space(2) }]}>{tr("Couldn’t send your answer. Try again.")}</Text> : null}
      </Card>
    </Animated.View>
  );
}

const teamLabel = (m: TeamChoiceMode) => tr(m === "smart" ? "Smart team" : "Full team");

/** Smart team or Full team (QA-023; web: swarm/team-choice-card.tsx). A run question with `meta.choice`; the instance takes
 *  Smart team after 20 s, so the countdown here counts from when the question was asked. */
function TeamChoice({ run, q, answer }: { run: UiSwarmRun; q: SwarmMessage; answer: SwarmMessage | null }) {
  const meta = parseTeamChoiceMeta(q.meta) as TeamChoiceMeta;
  const [sent, setSent] = useState<TeamChoiceMode | null>(null);
  const open = !answer && !q.read_at && !sent && isSwarmRunActive(effectiveRunStatus(run));
  const now = useNow(open);
  const asked = swarmMs(q.created_at) ?? now;
  const left = Math.max(0, Math.ceil((asked + TEAM_CHOICE_SECONDS * 1000 - now) / 1000));
  const pick = (m: TeamChoiceMode) => { setSent(m); void hermes.swarm.answer(run.id, q.id, m).catch(() => setSent(null)); };
  const chosen = answer ? teamChoiceModeOf(answer.body) : sent ?? run.choice?.mode ?? null;
  if (!open) {
    return <Answered testID="team-choice-card" text={chosen ? (answer?.meta?.via === "timer" ? trf("Answered automatically after {seconds} s: {text}", { seconds: TEAM_CHOICE_SECONDS, text: teamLabel(chosen) }) : trf("You chose {choice}.", { choice: teamLabel(chosen) })) : tr("Answered")} />;
  }
  return (
    <Animated.View entering={cardIn()} style={styles.wrap}>
      <Card raised testID="team-choice-card">
        <View style={styles.head}>
          <IconTile icon="people-outline" size={32} />
          <Text style={[type.heading, { flex: 1 }]} numberOfLines={2}>{tr("This will use a lot of your allowance")}</Text>
        </View>
        <Text style={styles.body}>{trf("A full team runs several helpers at the same time and uses about {fullX}× the AI of a normal answer. A smart team uses only the helpers this task needs, up to {cap}, and costs less.", { fullX: meta.fullX, cap: meta.cap })}</Text>
        {meta.nearLimit !== null ? <Text style={styles.body}>{trf("You have used {percent}% of today’s allowance, so Smart team is the safer choice.", { percent: meta.nearLimit })}</Text> : null}
        <Text style={[type.small, { marginTop: space(3), fontVariant: ["tabular-nums"] }]}>{trf("Picking “{choice}” in {seconds} s", { choice: teamLabel("smart"), seconds: left })}</Text>
        <View style={styles.foot}>
          {[...TEAM_CHOICE_OPTIONS].sort((x, y) => (x === "smart" ? 1 : 0) - (y === "smart" ? 1 : 0)).map((m) => (
            <Button key={m} title={tr(m === "smart" ? "Smart team (cheaper)" : "Full team")} kind={m === "smart" ? "primary" : "secondary"} size="md" onPress={() => pick(m)} testID={`team-choice-${m}`}
              hint={m === "smart" ? trf("Only the helpers this task needs, up to {cap}. Recommended.", { cap: meta.cap }) : trf("The whole team, as planned. About {fullX}× a normal answer.", { fullX: meta.fullX })} />
          ))}
        </View>
      </Card>
    </Animated.View>
  );
}

function Question({ run, q, answer }: { run: UiSwarmRun; q: SwarmMessage; answer: SwarmMessage | null }) {
  const [text, setText] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const open = !answer && !q.read_at && !sent && isSwarmRunActive(effectiveRunStatus(run));
  const from = run.members[q.from_id];
  const send = (v: string) => { if (!v.trim()) return; setSent(v.trim()); void hermes.swarm.answer(run.id, q.id, v.trim()).catch(() => setSent(null)); };
  if (!open) return <Answered testID="question-card" text={answer?.body ?? sent ? `You answered: ${answer?.body ?? sent}` : "Answered"} />;
  return (
    <Animated.View entering={cardIn()} style={styles.wrap}>
      <Card raised testID="question-card">
        <View style={styles.head}>
          <IconTile glyph="bubble" size={32} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={type.heading} numberOfLines={2}>A helper is asking</Text>
            {from?.goal ? <Text style={[type.small, { marginTop: 2 }]} numberOfLines={2}>{helperTitle(from.goal)}</Text> : null}
          </View>
        </View>
        <Text style={styles.body}>{q.body}</Text>
        {q.options?.length ? (
          <View style={styles.opts}>
            {(q.options ?? []).map((o) => <Button key={o} title={o} kind="secondary" size="md" onPress={() => send(o)} testID="question-option" />)}
          </View>
        ) : null}
        <View style={styles.form}>
          <View style={styles.formField}>
            <Field value={text} onChangeText={setText} placeholder={q.options?.length ? "Or type your own answer" : "Type an answer…"}
              onSubmitEditing={() => send(text)} returnKeyType="send" accessibilityLabel="Answer" autoCapitalize="sentences" autoCorrect />
          </View>
          <Button title="Send" size="md" disabled={!text.trim()} onPress={() => send(text)} />
        </View>
      </Card>
    </Animated.View>
  );
}

const styles = themed(() => StyleSheet.create({
  wrap: { marginBottom: space(3), alignSelf: "stretch" },
  head: { flexDirection: "row", alignItems: "center", gap: space(3) },
  foot: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: space(2), marginTop: space(4) },
  spend: { flexDirection: "row", alignItems: "center", gap: space(3), marginTop: space(3) },
  spendText: { ...type.small, fontVariant: ["tabular-nums"] },
  bar: { flex: 1, height: 4, borderRadius: radius.full, backgroundColor: colors.hover, overflow: "hidden" },
  fill: { height: 4, borderRadius: radius.full, backgroundColor: colors.accent },
  members: { marginTop: space(2) },
  member: { flexDirection: "row", alignItems: "flex-start", gap: space(3), minHeight: height.lg, paddingVertical: space(2) },
  dot: { width: 8, height: 20, justifyContent: "center" },
  goal: { ...type.ui, fontWeight: weight.medium },
  meta: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space(2), marginTop: 6 },
  cost: { ...type.caption, color: colors.textDim, fontVariant: ["tabular-nums"] },
  notice: { flexDirection: "row", alignItems: "center", gap: space(2), padding: space(3), borderRadius: radius.md, backgroundColor: colors.hover, marginTop: space(2) },
  noticeText: { flex: 1, ...type.small, color: colors.text },
  body: { ...type.ui, marginTop: space(3) },
  well: { marginTop: space(3), padding: space(3), borderRadius: radius.md, backgroundColor: colors.hover },
  mono: { fontFamily: font.mono, fontSize: size.label, lineHeight: 18, color: colors.text },
  opts: { flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(3) },
  form: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(3) },
  formField: { flex: 1, minWidth: 0, marginBottom: -space(3) },
  doneRow: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: height.lg, marginVertical: -space(2) },
  doneText: { flex: 1, ...type.ui, fontWeight: weight.medium, color: colors.textDim },
}));
