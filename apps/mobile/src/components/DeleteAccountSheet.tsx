// Settings → Delete account. Apple 5.1.1(v): in-app, with a deliberate confirmation (type the account email).
import { useState } from "react";
import { Text, View } from "react-native";
import { DELETE_ACCOUNT_WARNING, deleteAccountError, emailConfirms } from "@/lib/account";
import { colors, space, type } from "@/theme";
import { Button, Field, Sheet } from "./ui";

export function DeleteAccountSheet({ open, onClose, email, onDelete, sendCode }: {
  open: boolean; onClose: () => void; email: string | undefined; onDelete: (email: string, proof: { password?: string; code?: string }) => Promise<void>;
  sendCode: () => Promise<void>;
}) {
  const [typed, setTyped] = useState("");
  const [proof, setProof] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const close = () => { if (busy) return; setProof(""); setTyped(""); setErr(null); onClose(); };
  const go = async () => {
    setBusy(true); setErr(null);
    try { await onDelete(typed.trim(), codeSent && /^\d{6}$/.test(proof.trim()) ? { code: proof.trim() } : { password: proof }); setTyped(""); setProof(""); } catch (e) { setErr(deleteAccountError(e)); }
    setBusy(false);
  };
  return (
    <Sheet open={open} onClose={close} title="Delete account" testID="delete-account-sheet"
      footer={(
        <View style={{ gap: space(2) }}>
          <Button testID="delete-account-confirm" title="Delete my account" kind="danger" busy={busy} disabled={!emailConfirms(typed, email) || !proof.trim()} onPress={go} />
          <Button title="Cancel" kind="ghost" onPress={close} disabled={busy} />
        </View>
      )}>
      <View>
        <Text style={[type.body, { color: colors.textDim, marginBottom: space(4) }]}>{DELETE_ACCOUNT_WARNING}</Text>
        <Field testID="delete-account-email" label={`Type ${email ?? "your email"} to confirm`} placeholder={email ?? "you@example.com"}
          value={typed} onChangeText={setTyped} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} />
        <Field testID="delete-account-proof" label="Password, or the 6-digit code we email you" value={proof} onChangeText={setProof} secureTextEntry autoCapitalize="none" autoCorrect={false} />
        <Button testID="delete-account-send-code" title={codeSent ? "Code sent. Send again" : "Email me a code"} kind="secondary" size="md" style={{ marginBottom: space(3), alignSelf: "flex-start" }}
          onPress={async () => { setErr(null); try { await sendCode(); setCodeSent(true); } catch (e) { setErr(deleteAccountError(e)); } }} disabled={busy} />
        {err ? <Text style={[type.small, { color: colors.dangerText }]} accessibilityLiveRegion="polite" testID="delete-account-error">{err}</Text> : null}
      </View>
    </Sheet>
  );
}
