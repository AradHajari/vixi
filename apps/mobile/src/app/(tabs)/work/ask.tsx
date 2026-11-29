// Ask the company: a cited answer (inline [n] markers and source chips that open the document), and for content the
// asker can't open, the need-to-know hint ("a doc owned by Priya") with a one-tap access request. Never shows its title.
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { CheckMark, PageTitle, Skeleton, Stagger, useScrolled } from "@/components/ui";
import { Btn, Card, CardHead, Chip, ErrorText, haptic, Header, Input, openDoc, Screen, Section, T } from "@/components/work/ui";
import { DURATION, easeOut, motion } from "@/lib/motion";
import { colors, font, radius, size, space, themed, type, weight } from "@/theme";
import { ago, answerParts, confidenceLabel, sourceChips, type AnswerResult, type Citation, type RestrictedHint } from "@/lib/work";
import { useWork, work } from "@/lib/workStore";

const SUGGESTIONS = ["What's our travel policy?", "How do I request a new laptop?", "Who owns the pricing page?"];

export default function Ask() {
  const { scrolled, scrollProps } = useScrolled();
  const params = useLocalSearchParams<{ q?: string }>();
  const orgName = useWork((w) => w.org?.org.name ?? "your company");
  const [q, setQ] = useState(params.q ?? "");
  const [asked, setAsked] = useState<string | null>(null);
  const [res, setRes] = useState<AnswerResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const ask = async (text = q) => {
    const question = text.trim();
    if (!question || busy) return;
    setBusy(true); setErr(null); setAsked(question); setRes(null);
    try { setRes(await work.answer(question)); haptic.success(); } catch (e) { setErr(e instanceof Error ? e.message : "Couldn't get an answer."); } finally { setBusy(false); }
  };
  useEffect(() => { if (params.q) void ask(params.q); }, [params.q]);

  return (
    <Screen testID="work-ask">
      <Header back title="Ask the company" scrolled={scrolled} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView {...scrollProps} contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: space(16) }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
          <PageTitle title="Ask the company" lead={orgName} />
          <View style={{ marginTop: space(4) }}>
            <Input autoFocus={!params.q} testID="ask-input" placeholder="Ask anything…" value={q} onChangeText={setQ} returnKeyType="search"
              onSubmitEditing={() => void ask()} accessibilityLabel="Question" multiline={false}
              trailing={<Btn title="Ask" onPress={() => void ask()} busy={busy} disabled={!q.trim()} testID="ask-submit" />} />
          </View>
          {!asked ? (
            <View style={{ marginTop: space(6) }}>
              <T kind="small" style={{ marginBottom: space(2) }}>Try</T>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
                {SUGGESTIONS.map((x, i) => <Stagger key={x} i={i}><Chip label={x} tone="dim" testID={`ask-suggestion-${i}`} onPress={() => { setQ(x); void ask(x); }} /></Stagger>)}
              </View>
              <T kind="faint" style={{ marginTop: space(6), color: colors.textDim }}>Vixi answers only from documents you're allowed to open, and cites every claim.</T>
            </View>
          ) : null}
          {asked ? <Text style={[type.title3, { marginTop: space(8) }]} testID="ask-question">{asked}</Text> : null}
          {busy ? (
            <Card style={{ marginTop: space(3), gap: space(2) }} testID="ask-loading">
              <T kind="small">Reading your company's spaces…</T>
              <Skeleton width="92%" height={12} /><Skeleton width="78%" height={12} /><Skeleton width="56%" height={12} />
            </Card>
          ) : null}
          <ErrorText testID="ask-error">{err}</ErrorText>
          {res ? <Answer res={res} question={asked ?? ""} /> : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

function Answer({ res, question }: { res: AnswerResult; question: string }) {
  const sources = sourceChips(res.citations);
  const byN = new Map(res.citations.map((c) => [c.n, c]));
  const paragraphs = res.answer_md.replace(/\*\*(.+?)\*\*/g, "$1").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const conf = confidenceLabel(res.confidence);
  return (
    <Animated.View testID="ask-answer" entering={motion(FadeIn.duration(DURATION.slow).easing(easeOut))}>
      <Card style={{ marginTop: space(3) }}>
        <View style={{ flexDirection: "row", gap: space(2), marginBottom: space(3), flexWrap: "wrap" }}>
          <Chip label={conf} tone={res.confidence >= 0.75 ? "ok" : res.confidence >= 0.45 ? "dim" : "warn"} testID="ask-confidence" />
          {res.verifiedAnswerId ? <Chip label="Verified answer" tone="ok" testID="ask-verified" /> : null}
          {res.citations.length ? <Chip label={`${sources.length} source${sources.length === 1 ? "" : "s"}`} tone="dim" /> : null}
        </View>
        {paragraphs.map((p, i) => (
          <Text key={i} style={[type.reading, i < paragraphs.length - 1 && { marginBottom: space(2) }]} selectable>
            {answerParts(p, [...byN.keys()]).map((part, j) => part.t === "text" ? part.s : (
              <Text key={j} style={styles.cite} onPress={() => { haptic.tap(); openDoc(byN.get(part.n)?.url ?? null); }}
                accessibilityRole="link" accessibilityLabel={`Source ${part.n}: ${byN.get(part.n)?.title ?? ""}`}>{` ${part.n} `}</Text>
            ))}
          </Text>
        ))}
        {res.gapId && !res.citations.length ? <T kind="small" style={{ marginTop: space(2) }}>Nobody has written this down yet. The space owner will see it in this week's gaps.</T> : null}
      </Card>
      {sources.length ? (
        <Section title="Sources">
          <View style={{ gap: space(2) }}>
            {sources.map((c, i) => <Stagger key={c.documentId} i={i}><SourceChip c={c} /></Stagger>)}
          </View>
        </Section>
      ) : null}
      {res.restrictedHints.length ? (
        <Section title="You may not have access">
          <View style={{ gap: space(3) }}>
            {res.restrictedHints.map((h) => <RestrictedHintCard key={h.documentId} h={h} question={question} />)}
          </View>
        </Section>
      ) : null}
    </Animated.View>
  );
}

function SourceChip({ c }: { c: Citation }) {
  return (
    <Card onPress={() => openDoc(c.url)} testID={`source-${c.n}`} label={`Source ${c.n}: ${c.title}. Opens the document`} style={{ paddingVertical: space(3) }}>
      <CardHead lines={1} title={c.title} subtitle={[c.space, c.owner, c.updatedAt ? `updated ${ago(c.updatedAt)}` : null].filter(Boolean).join(" · ")}
        leading={<View style={styles.num}><Text style={styles.numText}>{c.n}</Text></View>}
        right={(
          <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
            {c.classification === "confidential" || c.classification === "restricted" ? <Ionicons name="lock-closed" size={14} color={colors.warnText} accessibilityLabel={c.classification} /> : null}
            {c.url ? <Ionicons name="open-outline" size={16} color={colors.textFaint} /> : null}
          </View>
        )} />
    </Card>
  );
}

function RestrictedHintCard({ h, question }: { h: RestrictedHint; question: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(`To answer: "${question}"`);
  const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
  const [err, setErr] = useState<string | null>(null);
  const owner = h.ownerName ?? "its owner";
  const send = async () => {
    setState("busy"); setErr(null);
    try { await work.requestAccess(h.documentId, reason.trim() || question); setState("sent"); haptic.success(); }
    catch (e) { setErr(e instanceof Error ? e.message : "Couldn't send the request."); setState("idle"); }
  };
  return (
    <Card testID={`restricted-${h.documentId}`}>
      <CardHead icon="lock-closed-outline" lines={4} title={`A relevant document owned by ${owner}`}
        subtitle={`You can't open it, so Vixi didn't use it. Ask ${h.ownerName ? h.ownerName.split(" ")[0] : "the owner"} for access and you'll get a note when they decide.`} />
      {state === "sent" ? (
        <View style={styles.sent} testID="access-requested" accessibilityLiveRegion="polite">
          <CheckMark size={16} />
          <T kind="small" style={{ color: colors.text }}>Request sent to {owner}</T>
        </View>
      ) : open ? (
        <View style={{ marginTop: space(3), gap: space(3) }}>
          <Input testID="access-reason" value={reason} onChangeText={setReason} placeholder="Why do you need it?" multiline accessibilityLabel="Reason" />
          <View style={styles.footer}>
            <Btn title="Cancel" kind="ghost" small onPress={() => setOpen(false)} />
            <Btn title="Send request" small busy={state === "busy"} onPress={() => void send()} testID="access-send" />
          </View>
        </View>
      ) : (
        <View style={[styles.footer, { marginTop: space(3) }]}>
          <Btn title="Request access" kind="secondary" small onPress={() => setOpen(true)} testID={`access-request-${h.documentId}`} />
        </View>
      )}
      <ErrorText>{err}</ErrorText>
    </Card>
  );
}

const styles = themed(() => StyleSheet.create({
  cite: { color: colors.accentStrong, fontWeight: weight.semibold, fontSize: size.caption, backgroundColor: colors.accentSoft, borderRadius: radius.xs },
  num: { width: 32, height: 32, borderRadius: radius.sm, backgroundColor: colors.hover, alignItems: "center", justifyContent: "center" },
  numText: { color: colors.text, fontWeight: weight.semibold, fontSize: size.label, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  sent: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(3), minHeight: 36 },
  footer: { flexDirection: "row", justifyContent: "flex-end", gap: space(2) },
}));
