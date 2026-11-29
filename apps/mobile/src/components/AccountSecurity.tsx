// Settings → sign-in methods and your data: set/change password, confirm your email (keeps the password), download your data.
import { HermesApiError, type DataExport } from "@hermes/client";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Alert, Platform, Text, View } from "react-native";
import { Button, Field, Row, Sheet } from "@/components/ui";
import { hermes } from "@/lib/hermes";
import { sanitizeServerCopy } from "@/lib/policy";
import { setState, useStore } from "@/lib/store";
import { colors, space, type } from "@/theme";

const msg = (e: unknown) => sanitizeServerCopy(e instanceof Error ? e.message : String(e), Platform.OS, (e as { code?: string })?.code);
const digits = (v: string) => v.replace(/\D/g, "").slice(0, 6);
export const PASSWORD_CLEARED_LEAD = "For your security we removed the password that was set before this email was confirmed. Choose a new one, or keep signing in with email codes.";

/** Set or change the password: current password, an emailed code, or nothing right after signing in on this phone. */
export function PasswordSheet({ open, onClose, lead }: { open: boolean; onClose: () => void; lead?: string | null }) {
  const user = useStore((s) => s.user);
  const has = !!user?.hasPassword;
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [useCode, setUseCode] = useState(false);
  const [code, setCode] = useState("");
  const [devCode, setDevCode] = useState<string | null>(null);
  const [needProof, setNeedProof] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (open) { setCurrent(""); setNext(""); setUseCode(false); setCode(""); setDevCode(null); setNeedProof(false); setErr(null); } }, [open]);

  const sendCode = async () => {
    setErr(null);
    try { const r = await hermes.sendReauthCode("password"); setUseCode(true); setDevCode(r.devCode ?? null); } catch (e) { setErr(msg(e)); }
  };
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const u = await hermes.setPassword(next, useCode ? { code } : has && current ? { current } : {});
      setState({ user: u });
      onClose();
      Alert.alert(has ? "Password changed" : "Password set", "You can now sign in with it on any device.");
    } catch (e) {
      if (e instanceof HermesApiError && e.code === "reauth_required") setNeedProof(true);
      setErr(msg(e));
    } finally { setBusy(false); }
  };
  const ok = next.length >= 8 && (!useCode || code.length === 6);
  return (
    <Sheet open={open} onClose={() => !busy && onClose()} title={has ? "Change password" : "Set a password"} testID="password-sheet"
      footer={(
        <View style={{ gap: space(2) }}>
          <Button testID="password-save" title="Save password" busy={busy} disabled={!ok} onPress={() => void save()} />
          <Button title="Cancel" kind="ghost" onPress={onClose} disabled={busy} />
        </View>
      )}>
      <View>
        <Text style={[type.body, { color: colors.textDim, marginBottom: space(4) }]}>{lead ?? (has ? "Choose a new password for signing in on any device." : "Set a password to sign in without an email code.")}</Text>
        {has && !useCode ? <Field testID="password-current" label="Current password" value={current} onChangeText={setCurrent} secureTextEntry textContentType="password" autoCapitalize="none" /> : null}
        {useCode ? (
          <>
            <Field testID="password-code" label={`Code sent to ${user?.email ?? "your email"}`} value={code} onChangeText={(v) => setCode(digits(v))} keyboardType="number-pad" textContentType="oneTimeCode" />
            {devCode ? <Text style={[type.small, { marginBottom: space(3) }]}>Staging code: {devCode}</Text> : null}
          </>
        ) : (has || needProof) ? (
          <Button testID="password-use-code" title="Use an email code instead" kind="secondary" size="md" style={{ marginBottom: space(3), alignSelf: "flex-start" }} onPress={() => void sendCode()} disabled={busy} />
        ) : null}
        <Field testID="password-new" label="New password" placeholder="At least 8 characters" value={next} onChangeText={setNext} secureTextEntry textContentType="newPassword" autoCapitalize="none" />
        {err ? <Text style={[type.small, { color: colors.dangerText }]} accessibilityLiveRegion="polite" testID="password-error">{err}</Text> : null}
      </View>
    </Sheet>
  );
}

/** A password account whose email was never confirmed: confirming here keeps the password if someone later signs in by code. */
export function VerifyEmailRow() {
  const user = useStore((s) => s.user);
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [devCode, setDevCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!user || user.emailVerified !== false || !user.hasPassword) return null;
  const send = async () => {
    setErr(null); setCode(""); setOpen(true);
    try { const r = await hermes.verifyEmailStart(); setDevCode(r.devCode ?? null); } catch (e) { setErr(msg(e)); }
  };
  const confirm = async () => {
    setBusy(true); setErr(null);
    try { setState({ user: await hermes.verifyEmail(code) }); setOpen(false); Alert.alert("Email confirmed", "You can always sign in with your password or an email code."); }
    catch (e) { setErr(msg(e)); } finally { setBusy(false); }
  };
  return (
    <>
      <Row icon="mail-unread-outline" title="Confirm your email" subtitle="So you can always sign in with your password. We'll email you a code." onPress={() => void send()} testID="settings-verify-email" />
      <Sheet open={open} onClose={() => !busy && setOpen(false)} title="Confirm your email" testID="verify-email-sheet"
        footer={(
          <View style={{ gap: space(2) }}>
            <Button testID="verify-email-confirm" title="Confirm" busy={busy} disabled={code.length !== 6} onPress={() => void confirm()} />
            <Button title="Send a new code" kind="ghost" onPress={() => void send()} disabled={busy} />
          </View>
        )}>
        <View>
          <Text style={[type.body, { color: colors.textDim, marginBottom: space(4) }]}>Enter the 6-digit code we sent to {user.email}.</Text>
          <Field testID="verify-email-code" label="Code" value={code} onChangeText={(v) => setCode(digits(v))} keyboardType="number-pad" textContentType="oneTimeCode" />
          {devCode ? <Text style={[type.small, { marginBottom: space(3) }]}>Staging code: {devCode}</Text> : null}
          {err ? <Text style={[type.small, { color: colors.dangerText }]} accessibilityLiveRegion="polite">{err}</Text> : null}
        </View>
      </Sheet>
    </>
  );
}

const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** "Download your data": request, wait (live event or a 15 s check), then save/share the zip. */
export function DataExportRow({ refreshKey = 0 }: { refreshKey?: number }) {
  const [rec, setRec] = useState<DataExport | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => hermes.dataExport().then(setRec, () => setRec(null)), []);
  useEffect(() => { void load(); }, [load, refreshKey]);
  useEffect(() => {
    if (rec?.state !== "preparing") return;
    const i = setInterval(() => void load(), 15_000);
    return () => clearInterval(i);
  }, [rec?.state, load]);

  const request = async () => {
    setBusy(true);
    try { setRec(await hermes.requestDataExport()); } catch (e) { Alert.alert("Couldn't start the download", msg(e)); } finally { setBusy(false); }
  };
  const download = async () => {
    if (!rec) return;
    setBusy(true);
    try {
      const res = await hermes.downloadDataExport(rec.id);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const f = new File(Paths.cache, `vixi-ai-data-${rec.createdAt.slice(0, 10)}.zip`);
      if (f.exists) f.delete();
      f.create();
      f.write(bytes);
      if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(f.uri, { mimeType: "application/zip", UTI: "public.zip-archive", dialogTitle: "Your Vixi AI data" });
      else Alert.alert("Saved", f.uri);
    } catch (e) {
      if (e instanceof HermesApiError && e.status === 404) void load();
      Alert.alert("Couldn't download", msg(e));
    } finally { setBusy(false); }
  };

  const subtitle = rec?.state === "preparing" ? "Preparing... we'll email you when it's ready"
    : rec?.state === "ready" ? `Ready to download (${size(rec.size ?? 0)})${rec.expiresAt ? ` until ${new Date(rec.expiresAt).toLocaleDateString()}` : ""}`
    : rec?.state === "failed" ? "We couldn't prepare your download. Try again."
    : "Chats, memory, files, activity and payment history in one file";
  return (
    <Row icon="download-outline" title="Download your data" subtitle={subtitle} testID="settings-data-export"
      onPress={busy || rec === undefined || rec?.state === "preparing" ? undefined : rec?.state === "ready" ? () => void download() : () => void request()}
      right={busy || rec?.state === "preparing" ? <ActivityIndicator color={colors.textDim} />
        : rec?.state === "ready" ? <Button title="New download" kind="ghost" size="sm" onPress={() => void request()} testID="settings-data-export-again" /> : undefined} />
  );
}
