// A flagged action waiting for the user (approval.request), one of the card family (docs/design/SYSTEM.md): shield tile,
// what kind of action it is, the server's plain headline under it, the command in a mono well, then the footer: one
// quiet extra choice on the left ("Always allow this" when the server offers it, never for sensitive or Auto-mode
// cards, else "Allow for this chat"), Deny, and the ink "Allow once" on the right. ("Allow in Auto from now on" is
// web-only until the app has the Auto-mode settings and re-auth sheet.) While it waits the card is lifted; answered, it
// folds to one quiet line with a drawn check and a status badge. Voice can't answer it.
import type { ApprovalChoice } from "@hermes/client";
import { alwaysAsks, approvalWhatText } from "@hermes/protocol";
import { useContext } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { cardIn } from "./anim";
import type { TurnApproval } from "@/lib/turns";
import { costLines } from "@/lib/approvalCost";
import { timerLabel, useApprovalTimer } from "@/lib/answerTimer";
import { ChatSessionContext } from "@/lib/chatSession";
import { DURATION, motion } from "@/lib/motion";
import { colors, font, radius, size, space, themed, type, weight } from "@/theme";
import { Glyph } from "../Glyph";
import { Button, Card, CheckMark, haptic, IconTile, Pill } from "../ui";
import { HoldToApprove } from "../HoldToApprove";
import { ApprovalRiskBanner } from "../ApprovalCardShell";

const RESULT: Record<string, { text: string; tone: "ok" | "dim"; mark: "check" | "x" }> = {
  approved: { text: "Allowed once", tone: "ok", mark: "check" },
  session: { text: "Allowed for this chat", tone: "ok", mark: "check" },
  always: { text: "Always allowed", tone: "ok", mark: "check" },
  denied: { text: "Denied", tone: "dim", mark: "x" },
  expired: { text: "Expired", tone: "dim", mark: "x" },
  auto: { text: "Allowed by Auto", tone: "ok", mark: "check" },
  timer: { text: "Allowed automatically", tone: "dim", mark: "check" },
};

/** The answered card's result words ("Allowed once"), or null while it waits; also the folded status on its step row (S2). */
export function approvalResultText(a: Pick<TurnApproval, "state" | "scope" | "timerAfter">): string | null {
  const base = RESULT[a.state === "approved" && a.scope === "session" ? "session" : a.state];
  if (!base) return null;
  return a.state === "timer" ? `Allowed automatically after ${a.timerAfter ?? 20} s` : base.text;
}

function kindOf(cmd: string): string {
  if (/\b(rm|rmdir|del|unlink)\b/.test(cmd)) return "Delete files";
  if (/\b(curl|wget|scp|rsync)\b/.test(cmd)) return "Use the network";
  if (/\b(sudo|chmod|chown|systemctl|launchctl)\b/.test(cmd)) return "Change system settings";
  if (/\b(brew|apt|npm|pnpm|pip|yarn)\s+(install|add|remove|uninstall)/.test(cmd)) return "Install software";
  return "Run a command";
}

export function ApprovalCard({ a, onAnswer, sessionId }: { a: TurnApproval; onAnswer?: (c: ApprovalChoice) => void; /** Outside a Thread (Home). */ sessionId?: string | null }) {
  const waiting = a.state === "pending" || a.state === "sending";
  const sending = a.state === "sending";
  const chatSession = useContext(ChatSessionContext);
  // iOS QA r2: the answer timer is never hidden: the card shows its countdown (held while the app is in front) and can turn it off.
  const timer = useApprovalTimer(sessionId ?? chatSession?.sessionId, a.requestId ?? "", a.state === "pending" && !!onAnswer && !!a.requestId);
  const base = RESULT[a.state === "approved" && a.scope === "session" ? "session" : a.state];
  const res = a.state === "timer" && base ? { ...base, text: `Allowed automatically after ${a.timerAfter ?? 20} s` } : base;
  const headline = a.what ? approvalWhatText(a.what) : a.description;
  // A write to AGENTS.md / CLAUDE.md / SOUL.md / .cursorrules (protocol what `changeInstructions`): only the person answers
  // it, once; `<write to …>` is not a shell command (the web card's rule).
  const instructions = a.what?.id === "changeInstructions";
  const command = instructions ? "" : a.command;
  const extra: "always" | "session" | null = instructions ? null : a.choices.includes("always") ? "always" : a.choices.includes("session") ? "session" : null;
  const cost = a.cost ? costLines(a.cost) : null;
  const answer = (c: ApprovalChoice) => { if (c === "deny") haptic.warn(); else haptic.success(); onAnswer?.(c); };
  const kind = instructions ? "Changes Vixi’s instructions — needs your answer" : command ? kindOf(command) : "Vixi needs your OK";
  if (!(waiting && onAnswer)) {
    // Answered (or shown read-only): one quiet line.
    return (
      <Animated.View entering={cardIn()} exiting={motion(FadeOut.duration(DURATION.base))} style={styles.wrap} testID={`approval-${a.state}`}>
        <Card style={styles.settled}>
          <Animated.View entering={motion(FadeIn.duration(DURATION.base))} style={styles.line}>
            {res ? (res.mark === "check" ? <CheckMark size={16} color={colors.successText} /> : <Glyph name="x" size={14} color={colors.textDim} stroke={2} />) : null}
            <Text style={styles.lineText} numberOfLines={1}>{headline ? `${kind} · ${headline}` : kind}</Text>
            {res ? <Pill label={res.text} tone={res.tone} testID="approval-result" /> : null}
          </Animated.View>
        </Card>
      </Animated.View>
    );
  }
  return (
    <Animated.View entering={cardIn()} style={styles.wrap} testID={`approval-${a.state}`}>
      <Card raised>
        <View style={styles.head}>
          <IconTile glyph="shield" size={32} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={type.heading} numberOfLines={2}>{kind}</Text>
            {headline ? <Text style={type.small} numberOfLines={3}>{headline}</Text> : null}
          </View>
        </View>
        {a.autoKey && !alwaysAsks(a.autoKey) ? <Text style={[type.small, { marginTop: space(3) }]}>Not allowed in Auto yet</Text> : null}
        {cost ? <Text style={[type.small, { marginTop: space(3) }]} testID="approval-cost">{cost.text}</Text> : null}
        {cost?.warning ? (
          <ApprovalRiskBanner tone="warn" title="Over budget" body={cost.warning} testID="approval-over" style={{ marginTop: space(3) }} />
        ) : null}
        {command ? <Text style={styles.cmd} selectable testID="approval-command">{command}</Text> : null}
        {timer.view ? (
          <View style={styles.timer} testID="approval-timer">
            <View style={styles.timerRow}>
              <Glyph name="clock" size={14} color={timer.view.floor ? colors.warnText : colors.textDim} />
              <Text style={styles.timerText} accessibilityRole="timer" accessibilityLiveRegion="none">{timerLabel(timer.view)}</Text>
            </View>
            {timer.view.floor ? null : (
              <Pressable onPress={() => void timer.turnOff()} hitSlop={8} style={styles.timerOffBtn} accessibilityRole="button" accessibilityHint="Vixi waits for your answer in this chat" testID="approval-timer-off">
                <Text style={styles.timerOff}>Wait for me</Text>
              </Pressable>
            )}
          </View>
        ) : null}
        <View style={styles.foot}>
          {extra ? (
            <Button title={extra === "always" ? "Always allow this" : "Allow for this chat"} kind="ghost" size="sm" disabled={sending} style={styles.extra}
              onPress={() => answer(extra)} testID={`approval-${extra}`} />
          ) : null}
          <Button title="Deny" kind="secondary" size="md" disabled={sending} onPress={() => answer("deny")} testID="approval-deny" />
          {a.hold ? (
            // UX-DEV-7: a delete beyond the cloud workspace, or on the user's own computer: hold, then Face ID (the payments control).
            <HoldToApprove compact testID="approval-hold" label="Hold to allow" prompt={headline || "Allow this delete"} disabled={sending}
              onApproved={() => { onAnswer?.("once"); }} />
          ) : (
            <Button title="Allow once" kind="primary" size="md" busy={sending} onPress={() => answer("once")} testID="approval-approve" />
          )}
        </View>
      </Card>
    </Animated.View>
  );
}

const styles = themed(() => StyleSheet.create({
  wrap: { marginBottom: space(3) },
  head: { flexDirection: "row", alignItems: "center", gap: space(3) },
  over: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(3), paddingHorizontal: space(3), paddingVertical: space(2), borderRadius: radius.md, backgroundColor: colors.warnSoft },
  overText: { flex: 1, fontSize: size.label, lineHeight: 18, fontWeight: weight.medium, color: colors.warnText, fontFamily: font.text },
  cmd: { marginTop: space(3), padding: space(3), borderRadius: radius.md, backgroundColor: colors.hover, color: colors.text, fontFamily: font.mono, fontSize: size.label, lineHeight: 18 },
  foot: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: space(2), marginTop: space(4) },
  extra: { marginRight: "auto", marginLeft: -space(3) },
  settled: { paddingVertical: 0 },
  timer: { marginTop: space(3), gap: space(1) },
  timerRow: { flexDirection: "row", alignItems: "flex-start", gap: space(2) },
  timerOffBtn: { alignSelf: "flex-start", marginLeft: 14 + space(2), minHeight: 24, justifyContent: "center" },
  timerText: { flex: 1, minWidth: 0, fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  timerOff: { fontSize: size.label, lineHeight: 18, fontWeight: weight.semibold, color: colors.accentStrong, fontFamily: font.text },
  line: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 44 },
  lineText: { flex: 1, minWidth: 0, fontSize: size.ui, lineHeight: 20, fontWeight: weight.medium, color: colors.textDim, fontFamily: font.text },
}));
