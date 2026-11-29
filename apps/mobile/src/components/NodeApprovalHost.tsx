// A Mac action waiting for you (Vixi wants to click/type on your computer). Shows the same line the Mac's own sheet
// shows; hold + Face ID approves here, and whichever of the phone or the Mac answers first wins. Declines on its own
// when the time is up. Hidden while a PhoneKit approval is on screen (one sheet at a time).
import { approvalSecondsLeft, canAllowOnPhone, HermesApiError } from "@hermes/client";
import { useEffect, useState } from "react";
import { AppState, Text, View } from "react-native";
import { decideError } from "@/components/work/ApprovalCard";
import { answerNodeApproval, currentNodeApproval, postponeNodeApproval, refreshNodeApprovals, useStore } from "@/lib/store";
import { colors, space, type } from "@/theme";
import { HoldToApprove } from "./HoldToApprove";
import { Button, Sheet } from "./ui";

export function NodeApprovalHost() {
  const current = useStore(currentNodeApproval);
  const phoneBusy = useStore((s) => s.phoneApprovals.length > 0);
  const [left, setLeft] = useState(60);
  const [note, setNote] = useState<string | null>(null);
  const id = current?.id;
  useEffect(() => {
    if (!current) return;
    setNote(null);
    const tick = () => setLeft(approvalSecondsLeft(current));
    tick();
    const t = setInterval(tick, 1000);
    // The event usually dismisses this the moment the Mac answers; the refetch is the fallback when a frame is missed.
    const poll = setInterval(() => { if (AppState.currentState === "active") void refreshNodeApprovals(); }, 15_000);
    return () => { clearInterval(t); clearInterval(poll); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(() => { if (current && left <= 0) void refreshNodeApprovals(); }, [current, left]);
  if (!current || phoneBusy || left <= 0) return null;
  const canAllow = canAllowOnPhone(current);
  const decide = async (allow: boolean) => {
    try {
      const won = await answerNodeApproval(current, allow, `Allow: ${current.summary}`.slice(0, 120));
      if (!won) setNote("Already answered on your Mac.");
    } catch (e) {
      // Allow needs this phone's Face ID / fingerprint signature, and the Mac checks it. Nothing was allowed; it is still open.
      if (e instanceof HermesApiError && e.code === "signature_rejected") setNote("Your Mac didn't accept this phone's confirmation. Allow it on the Mac instead.");
      else if (e instanceof HermesApiError && e.code === "computer_update_required") setNote("Update Vixi AI on that Mac to allow its actions from your phone.");
      else setNote(decideError(e));
      throw e;
    }
  };
  return (
    <Sheet key={current.id} open onClose={() => postponeNodeApproval(current.id)} title={`Vixi wants to use ${current.nodeName}`} testID="node-approval"
      footer={(
        <View style={{ gap: space(2) }}>
          {canAllow ? (
            <HoldToApprove testID="node-approve" prompt={`Allow: ${current.summary}`} biometric={false} verifiesInside label="Hold + confirm to approve" onApproved={() => decide(true)} />
          ) : null}
          <View style={{ flexDirection: "row", gap: space(2) }}>
            <Button title="Later" kind="ghost" style={{ flex: 1 }} onPress={() => postponeNodeApproval(current.id)} testID="node-later" />
            <Button title="Decline" kind="secondary" style={{ flex: 1 }} onPress={() => void decide(false).catch(() => undefined)} testID="node-decline" />
          </View>
        </View>
      )}>
      <Text style={type.heading} testID="node-approval-summary">{current.summary}</Text>
      {current.label ? <Text style={[type.small, { marginTop: space(1) }]} testID="node-approval-helper">{current.label}</Text> : null}
      <Text style={[type.small, { marginTop: space(2) }]}>
        Your Mac is asking too. Whichever you answer first counts. Declines automatically in {left}s.
      </Text>
      {note ? <Text style={[type.small, { color: colors.warnText, marginTop: space(2) }]} testID="node-approval-note">{note}</Text> : null}
      {canAllow ? null : (
        <Text style={[type.small, { color: colors.warnText, marginTop: space(2) }]} testID="node-update-needed">
          Update Vixi AI on {current.nodeName} to allow its actions from your phone. You can still decline here, or allow it on the Mac.
        </Text>
      )}
    </Sheet>
  );
}
