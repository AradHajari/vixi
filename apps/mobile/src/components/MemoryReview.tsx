// Memory review (F3), the phone twin of packages/ui memory-review.tsx: about every 3 months the memory screen offers a
// review. Vixi proposes merges, fixes and removals (sidecar vixi-memory/sweep.py); each one is shown and only the ticked
// ones are applied. Nothing changes before Apply, and whatever leaves the live memory goes to the Archive (restorable).
// English is the key (src/i18n): plain strings match the website's app.knows.sweep; {placeholder} ones are in extra/.
import { Ionicons } from "@expo/vector-icons";
import type { MemoryReviewStatus, ReviewProposal } from "@hermes/client";
import { factForYou } from "@hermes/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Text, View } from "react-native";
import { knowsError } from "@/components/Knows";
import { Button, Card, Empty, IconTile, Pill, Press, Sheet, haptic } from "@/components/ui";
import { hermes } from "@/lib/hermes";
import { trf } from "@/i18n";
import { colors, space, type } from "@/theme";

const POLL_MS = 1500;
const day = (iso: string) => { if (!iso) return ""; try { return new Date(iso).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }); } catch { return iso; } };

/** Review status, polled while one is being prepared. Null when the instance has no review route (feature hidden). */
export function useMemoryReview() {
  const [status, setStatus] = useState<MemoryReviewStatus | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  const schedule = (s: MemoryReviewStatus) => {
    if (timer.current) clearTimeout(timer.current);
    if (s.running) timer.current = setTimeout(() => void load(), POLL_MS);
  };
  const load = useCallback(async () => {
    try { const s = await hermes.memoryReview(); if (alive.current) { setStatus(s); schedule(s); } }
    catch { if (alive.current) setStatus(null); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; if (timer.current) clearTimeout(timer.current); }; }, [load]);
  const act = useCallback(async (fn: () => Promise<MemoryReviewStatus>) => {
    const s = await fn();
    if (alive.current) { setStatus(s); schedule(s); }
    return s;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return {
    status, reload: load,
    start: () => act(() => hermes.startMemoryReview()),
    apply: (approve: string[], dismiss: string[]) => act(() => hermes.applyMemoryReview(approve, dismiss)),
    snooze: (days = 30) => act(() => hermes.snoozeMemoryReview(days)),
    swap: (id: string) => act(() => hermes.swapMemoryReview(id)),
  };
}
export type MemoryReviewCtl = ReturnType<typeof useMemoryReview>;

/** The card on the memory screen when a review is due, being prepared, or waiting with suggestions. */
export function ReviewOffer({ review, onOpen }: { review: MemoryReviewCtl; onOpen: () => void }) {
  const [busy, setBusy] = useState(false);
  const s = review.status;
  if (!s || (!s.due && !s.pending && !s.running)) return null;
  const waiting = s.pending > 0;
  const run = async (fn: () => Promise<unknown>, open: boolean) => {
    setBusy(true);
    try { await fn(); if (open) onOpen(); } catch (e) { Alert.alert("The review couldn’t start. Try again.", knowsError(e)); } finally { setBusy(false); }
  };
  return (
    <Card style={{ marginTop: space(4) }} testID="knows-review-offer">
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space(3) }}>
        <IconTile icon="sparkles-outline" color={colors.accentStrong} />
        <View style={{ flex: 1 }}>
          <Text style={type.heading}>{waiting ? "Your memory review is ready" : s.running ? "Reviewing your memory" : "Time for a memory checkup"}</Text>
          <Text style={[type.small, { marginTop: 2 }]}>
            {waiting ? trf("Suggestions waiting for you: {count}", { count: s.pending }) : s.running ? "This takes a few seconds. You can close this and come back." : "It’s been about three months. Vixi can look for duplicates, outdated facts and facts that disagree. You approve every change."}
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space(2), marginTop: space(3) }}>
        {!waiting && !s.running ? <Button title="Later" kind="ghost" size="md" disabled={busy} onPress={() => void run(() => review.snooze(30), false)} testID="knows-review-later" /> : null}
        <Button title={waiting || s.running ? "Open" : "Review memory"} size="md" busy={busy} testID="knows-review-start"
          onPress={() => (waiting || s.running ? onOpen() : void run(() => review.start(), true))} />
      </View>
    </Card>
  );
}

/** The review sheet: preparing, nothing to change, or the suggestions to tick and apply. */
export function ReviewSheet({ open, onClose, review, onApplied }: { open: boolean; onClose: () => void; review: MemoryReviewCtl; onApplied: () => void }) {
  const s = review.status;
  const pending = (s?.review?.proposals ?? []).filter((p) => p.status === "pending");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const seen = useRef("");
  const reviewId = s?.review?.id ?? "";
  useEffect(() => {
    if (!open || !reviewId || seen.current === reviewId) return;
    seen.current = reviewId;
    // Only exact duplicates found by the rules start ticked (nothing is lost). A removal, a correction, "keep the
    // newer one" and any suggestion from the model wait for the user's own tick: one tap on Apply never archives
    // something they did not choose.
    setPicked(new Set(pending.filter((p) => p.kind === "merge" && p.source === "rules").map((p) => p.id)));
  }, [open, reviewId, pending]);
  // Opened from the row with nothing prepared yet: start one.
  useEffect(() => {
    if (!open || !s || s.running || pending.length || (s.review && s.last_run)) return;
    setFailed(false);
    review.start().catch(() => setFailed(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const approve = pending.filter((p) => picked.has(p.id)).map((p) => p.id);
  const toggle = (id: string) => { haptic.send(); setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; }); };
  const apply = async () => {
    setBusy("apply");
    try {
      const r = await review.apply(approve, pending.filter((p) => !picked.has(p.id)).map((p) => p.id));
      const bad = (r.review?.proposals ?? []).filter((p) => approve.includes(p.id) && p.status === "failed").length;
      if (bad) Alert.alert(trf("Applied {count}. Skipped {failed}: they changed since the review.", { count: approve.length - bad, failed: bad }));
      else haptic.success();
      onApplied(); onClose();
    } catch (e) { Alert.alert("Couldn't do that. Try again.", knowsError(e)); }
    finally { setBusy(null); }
  };
  const notNow = async () => {
    if (!pending.length) { onClose(); return; }
    setBusy("later");
    try { await review.snooze(30); onClose(); } catch (e) { Alert.alert("Couldn't do that. Try again.", knowsError(e)); } finally { setBusy(null); }
  };
  const swap = async (id: string) => {
    setBusy(id);
    try { await review.swap(id); } catch (e) { Alert.alert("Couldn't do that. Try again.", knowsError(e)); } finally { setBusy(null); }
  };

  const running = !!s?.running || (!s?.review && !failed);
  const footer = pending.length && !running ? (
    <View style={{ gap: space(2) }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
        <Ionicons name="archive-outline" size={14} color={colors.textDim} accessible={false} />
        <Text style={[type.caption, { flex: 1 }]}>Anything removed goes to the Archive, where you can restore it.</Text>
      </View>
      <View style={{ flexDirection: "row", gap: space(2) }}>
        <Button title="Not now" kind="secondary" disabled={!!busy} onPress={() => void notNow()} style={{ flex: 1 }} testID="knows-review-not-now" />
        <Button title={trf("Apply ({count})", { count: approve.length })} busy={busy === "apply"} disabled={!!busy || !approve.length} onPress={() => void apply()} style={{ flex: 1 }} testID="knows-review-apply" />
      </View>
    </View>
  ) : undefined;

  return (
    <Sheet open={open} onClose={() => !busy && onClose()} title="Memory review" testID="knows-review" footer={footer}>
      <Text style={[type.small, { marginBottom: space(3) }]}>Vixi suggests changes. Nothing changes until you apply them.</Text>
      {failed ? (
        <View style={{ alignItems: "center", gap: space(3), paddingVertical: space(6) }}>
          <Text style={[type.body, { textAlign: "center" }]}>The review couldn’t start. Try again.</Text>
          <Button title="Try again" kind="secondary" size="md" onPress={() => { setFailed(false); review.start().catch(() => setFailed(true)); }} />
        </View>
      ) : running ? (
        <View style={{ alignItems: "center", gap: space(2), paddingVertical: space(8) }} testID="knows-review-running">
          <ActivityIndicator color={colors.textDim} />
          <Text style={[type.ui, { marginTop: space(2), fontWeight: "600" }]}>{trf("Vixi is reading {count} facts…", { count: s?.facts ?? 0 })}</Text>
          <Text style={[type.small, { textAlign: "center" }]}>This takes a few seconds. You can close this and come back.</Text>
        </View>
      ) : !pending.length ? (
        <View testID="knows-review-tidy">
          <Empty icon="checkmark-circle-outline" title="Your memory looks tidy"
            body={s?.next_due ? trf("Nothing to change. Vixi will offer the next review around {date}.", { date: day(s.next_due) }) : "Nothing to change right now."} />
        </View>
      ) : (
        <Card testID="knows-review-list">
          {pending.map((p, i) => (
            <ProposalRow key={p.id} p={p} first={i === 0} checked={picked.has(p.id)} onToggle={() => toggle(p.id)} onSwap={() => void swap(p.id)} busy={busy === p.id} />
          ))}
        </Card>
      )}
      <View style={{ height: space(4) }} />
    </Sheet>
  );
}

const KIND: Record<ReviewProposal["kind"], string> = { merge: "Combine", resolve: "Keep newer", update: "Fix", remove: "Remove" };

function ProposalRow({ p, first, checked, onToggle, onSwap, busy }: { p: ReviewProposal; first: boolean; checked: boolean; onToggle: () => void; onSwap: () => void; busy: boolean }) {
  const reason = p.reason === "duplicate" ? "Said twice." : p.reason === "conflict" ? "These two disagree. The newer one is kept." : p.reason;
  const kept = p.kind === "resolve" ? p.facts[0] : null;
  const gone = p.kind === "resolve" ? p.facts.slice(1) : p.facts;
  const line = (icon: "checkmark" | "close" | null, text: string, date: string, struck: boolean, key: string) => (
    <View key={key} style={{ flexDirection: "row", gap: space(2), marginTop: 2 }}>
      {icon ? <Ionicons name={icon} size={14} color={icon === "checkmark" ? colors.successText : colors.textDim} style={{ marginTop: 4 }} accessible={false} /> : null}
      <Text style={[type.body, { flex: 1 }, struck && { color: colors.textDim, textDecorationLine: "line-through" }]}>{factForYou(text)}{date ? <Text style={type.caption}>{`  ${day(date)}`}</Text> : null}</Text>
    </View>
  );
  return (
    <View style={{ paddingVertical: space(3), borderTopWidth: first ? 0 : 1, borderTopColor: colors.line }} testID={`knows-review-item-${p.id}`}>
      <Press onPress={onToggle} role="checkbox" checked={checked} accessibilityLabel={`${KIND[p.kind]}. ${reason}`} haptic={false} dim={false}
        style={{ flexDirection: "row", gap: space(3), alignItems: "flex-start" }} testID={`knows-review-check-${p.id}`}>
        <Ionicons name={checked ? "checkmark-circle" : "ellipse-outline"} size={22} color={checked ? colors.accent : colors.textDim} style={{ marginTop: 1 }} accessible={false} />
        <View style={{ flex: 1, opacity: checked ? 1 : 0.55 }}>
          <View style={{ flexDirection: "row" }}><Pill label={KIND[p.kind]} tone={p.kind === "remove" ? "warn" : "accent"} /></View>
          <View style={{ marginTop: space(1) }}>
            {kept ? line("checkmark", kept.text, kept.date, false, "keep") : null}
            {gone.map((f, i) => line(p.kind === "update" ? null : "close", f.text, f.date, p.kind !== "update", `g${i}`))}
            {(p.kind === "merge" || p.kind === "update") && p.text ? (
              <View style={{ flexDirection: "row", gap: space(2), marginTop: 2 }}>
                <Text style={[type.body, { color: colors.accentStrong }]} accessibilityLabel="Becomes:">→</Text>
                <Text style={[type.body, { flex: 1, fontWeight: "500" }]}>{factForYou(p.text)}</Text>
              </View>
            ) : null}
            <Text style={[type.small, { marginTop: space(1) }]}>{reason}</Text>
          </View>
        </View>
      </Press>
      {p.kind === "resolve" ? (
        <Button title="Keep the other one instead" kind="ghost" size="sm" busy={busy} disabled={busy} onPress={onSwap} style={{ alignSelf: "flex-start", marginLeft: 26 }} testID={`knows-review-swap-${p.id}`} />
      ) : null}
    </View>
  );
}
