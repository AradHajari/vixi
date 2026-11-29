// "Confirm your email" in place: invites only open for a confirmed address, and a password sign-up never confirmed it.
// Sends a 6-digit code and confirms it here (keeps the session and password), then calls `onVerified` (the Work tab
// reloads the invites; Join retries the link). Either way the store's user is marked confirmed, so the card goes away.
import { useState } from "react";
import { Platform, View } from "react-native";
import { sanitizeServerCopy } from "@/lib/policy";
import { sendVerifyEmailCode, useStore, verifyEmail } from "@/lib/store";
import { space } from "@/theme";
import { Btn, Card, CardHead, ErrorText, haptic, Input, T } from "./ui";

/** True when the signed-in address still needs confirming (false when unknown, e.g. an older server). */
export const useNeedsEmailVerify = () => useStore((s) => s.user?.emailVerified === false);

export function VerifyEmailCard({ onVerified, reason = "invites", testID = "verify-email" }: { onVerified: () => void | Promise<void>; reason?: "invites" | "accept"; testID?: string }) {
  const email = useStore((s) => s.user?.email ?? "");
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [devCode, setDevCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fail = (e: unknown) => setErr(e instanceof Error ? sanitizeServerCopy(e.message, Platform.OS) : String(e));

  const send = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await sendVerifyEmailCode();
      if (r.verified) { await onVerified(); return; }
      setSent(true); setCode(""); setDevCode(r.devCode ?? null);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const confirm = async () => {
    setBusy(true); setErr(null);
    try { await verifyEmail(code); haptic.success(); await onVerified(); } catch (e) { fail(e); } finally { setBusy(false); }
  };

  return (
    <Card testID={testID}>
      <CardHead icon="mail-outline" lines={4} title="Confirm your email"
        subtitle={sent ? `Enter the 6-digit code we sent to ${email}.`
          : reason === "accept" ? `Invites only open for a confirmed address. We'll email a code to ${email}.`
          : `Confirm ${email} to see the invites sent to it.`} />
      {sent ? (
        <View style={{ marginTop: space(3) }}>
          <Input testID="verify-code" value={code} onChangeText={(v) => setCode(v.replace(/\D/g, "").slice(0, 6))} keyboardType="number-pad"
            textContentType="oneTimeCode" autoComplete="one-time-code" maxLength={6} placeholder="123456" accessibilityLabel="Code" autoFocus />
          {devCode ? <T kind="faint" style={{ marginTop: space(2) }}>{`Test code: ${devCode}`}</T> : null}
          <ErrorText testID="verify-error">{err}</ErrorText>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space(2), marginTop: space(3) }}>
            <Btn title="Send a new code" kind="ghost" small disabled={busy} onPress={() => void send()} />
            <Btn title="Confirm" small busy={busy} disabled={code.length !== 6} onPress={() => void confirm()} testID="verify-confirm" />
          </View>
        </View>
      ) : (
        <>
          <ErrorText testID="verify-error">{err}</ErrorText>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", marginTop: space(3) }}>
            <Btn title="Email me a code" small busy={busy} onPress={() => void send()} testID="verify-send" />
          </View>
        </>
      )}
    </Card>
  );
}
