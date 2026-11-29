import { HermesApiError, isFullEmail } from "@hermes/client";
import { signInError, UPDATE_URL } from "@/lib/signInError";
import { Redirect, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Keyboard, KeyboardAvoidingView, Linking, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { easeLayout } from "@/lib/layoutAnim";
import Animated, { FadeIn } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ConsentLine } from "@/components/Legal";
import { TavixLogo, Vixi } from "@/components/brand";
import { ServerControl } from "@/components/ServerControl";
import { SocialLogo } from "@/components/SocialLogo";
import { Button, Field, Press } from "@/components/ui";
import { IS_E2E } from "@/lib/config";
import { hermes } from "@/lib/hermes";
import { currentServer, isSelfHosted } from "@/lib/server";
import { signInWithGoogle, signInWithSso, ssoDiscover } from "@/lib/sso";
import { afterSignIn, setState, useStore } from "@/lib/store";
import { colors, font, radius, size, space, type, themed, weight } from "@/theme";
import { DURATION, easeOut, motion } from "@/lib/motion";
import { sanitizeServerCopy } from "@/lib/policy";

type Mode = "signin" | "signup" | "code" | "reset";

export default function SignIn() {
  const signedIn = useStore((s) => s.signedIn);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  // The address the last code went to: the code step stays across segment switches (sending again voids the code
  // already in the inbox), so only "Use a different email" and "Send a new code" start over.
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [needsUpdate, setNeedsUpdate] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const notice = useStore((s) => s.notice);
  // Sign-in providers the server has turned on (features.google). Unknown / offline: no Google button.
  const [googleOn, setGoogleOn] = useState(false);
  useEffect(() => { hermes.config().then((c) => setGoogleOn(!!c.features?.google)).catch(() => undefined); }, []);

  // (E2E builds drop the password textContentType: the simulator's Strong Password UI swallows typed input.)
  // With the keyboard up the hero collapses so every field stays above it (small phones, Create account has three).
  const [kb, setKb] = useState(false);
  useEffect(() => {
    if (Platform.OS === "web") return;
    const [show, hide] = Platform.OS === "ios" ? ["keyboardWillShow", "keyboardWillHide"] : ["keyboardDidShow", "keyboardDidHide"];
    const a = Keyboard.addListener(show as "keyboardDidShow", () => { easeLayout(); setKb(true); });
    const b = Keyboard.addListener(hide as "keyboardDidHide", () => { easeLayout(); setKb(false); });
    return () => { a.remove(); b.remove(); };
  }, []);

  if (signedIn && !busy) return <Redirect href="/" />;

  // Server copy goes through sanitizeServerCopy (store policy); the update notice is our own copy.
  const showError = (e: unknown) => { const r = signInError(e, { signup: mode === "signup" }); setErr(r.update ? r.text : sanitizeServerCopy(r.text, Platform.OS)); setNeedsUpdate(r.update); };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) {
      if (e instanceof HermesApiError && e.code === "sso_required") { setBusy(false); void sso(); return; }
      showError(e);
      setBusy(false);
    }
  };
  const done = async (isNew: boolean) => {
    // An email code removed a password set before the address was confirmed: say why and offer a new one.
    const cleared = hermes.lastNotice === "password_cleared";
    hermes.lastNotice = null;
    afterSignIn();
    const me = await hermes.me().catch(() => null);
    if (me) setState({ user: me.user, instance: me.instance, settings: me.settings });
    const needsCreate = isNew || (me && me.instance.status !== "running");
    router.replace(needsCreate ? "/creating" : "/");
    if (cleared) router.push("/settings/account?password=cleared");
    setBusy(false);
  };
  // Reselecting the current segment does nothing; switching keeps a sent sign-in code. The password reset is its own flow: entering or leaving it starts over.
  const switchMode = (m: Mode) => {
    if (m === mode) return;
    if (m === "reset" || mode === "reset") { setCodeSentTo(null); setResent(false); setCode(""); setDevCode(null); setNewPassword(""); }
    setMode(m); setErr(null);
  };

  const sso = () => run(async () => {
    const e = email.trim().toLowerCase();
    if (!isFullEmail(e)) { setErr("Enter your work email first."); setBusy(false); return; }
    const d = await ssoDiscover(e);
    if (!d.sso) { setErr("Your company doesn't use single sign-on with Vixi AI. Sign in with your password or an email code."); setBusy(false); return; }
    const r = await signInWithSso(d, e);
    if (!r.ok) { if (!r.cancelled) showError(r.message); setBusy(false); return; }
    await done(false);
  });

  const google = () => run(async () => {
    const r = await signInWithGoogle();
    if (!r.ok) { if (!r.cancelled) showError(new Error(r.message)); setBusy(false); return; }
    await done(false);
  });

  const codeStep = (mode === "code" || mode === "reset") && codeSentTo !== null && codeSentTo === email.trim().toLowerCase();

  const submit = () => run(async () => {
    const e = email.trim().toLowerCase();
    if (mode === "signin") { await hermes.login(e, password); await done(false); }
    else if (mode === "signup") { await hermes.signup(e, password, name.trim() || e.split("@")[0]); await done(true); }
    else if (mode === "reset" && codeStep) { await hermes.resetPassword(e, code.trim(), newPassword); await done(false); }
    else if (!codeStep) {
      const r = await hermes.magicStart(e);
      setCodeSentTo(e); setResent(false); setCode(""); setDevCode(r.devCode ?? null); setBusy(false);
    } else { await hermes.magicVerify(e, code.trim(), name.trim() || undefined); await done(false); }
  });

  const resend = () => run(async () => {
    const r = await hermes.magicStart(email.trim().toLowerCase());
    setResent(true); setCode(""); setDevCode(r.devCode ?? null); setBusy(false);
  });
  const otherEmail = () => { setCodeSentTo(null); setResent(false); setCode(""); setDevCode(null); setErr(null); };

  const valid = isFullEmail(email) && (mode === "code" ? (!codeStep || code.trim().length >= 4)
    : mode === "reset" ? (!codeStep || (code.trim().length === 6 && newPassword.length >= 8))
    : password.length >= (mode === "signup" ? 8 : 1));

  const title = mode === "signin" ? "Sign in to Vixi" : mode === "signup" ? "Create your account" : mode === "code" ? "Sign in with a code" : "Reset your password";
  const lead = mode === "reset" ? "We'll email you a code. Enter it with a new password and you're signed in."
    : mode === "code" ? "We'll email you a 6-digit code. No password needed."
    : "Say it once. Vixi handles the rest.";
  const link = (m: Mode, label: string) => (
    <Press key={m} testID={`auth-mode-${m}`} accessibilityLabel={label} role="link" hitSlop={12} style={styles.linkHit} onPress={() => switchMode(m)} disabled={busy}>
      <Text style={styles.link}>{label}</Text>
    </Press>
  );

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "web" ? undefined : "padding"} style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView contentContainerStyle={[styles.wrap, { paddingTop: insets.top + (kb ? space(2) : space(10)), paddingBottom: insets.bottom + space(6) }]} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        <View style={styles.col}>
          {kb ? null : (
            <Animated.View entering={motion(FadeIn.duration(DURATION.slow).easing(easeOut))} style={styles.brand}>
              <TavixLogo size={20} color={colors.text} />
              <Vixi pose="wave" size={88} style={{ marginTop: space(6) }} />
            </Animated.View>
          )}
          {/* The heading and the form crossfade in place when the mode changes: nothing above them moves. */}
          <Animated.View key={`head-${mode}`} entering={motion(FadeIn.duration(DURATION.base).easing(easeOut))} style={styles.head} testID={mode === "reset" ? "auth-reset" : undefined}>
            <Text style={[type.title, { textAlign: "center" }]} accessibilityRole="header" maxFontSizeMultiplier={1.3}>{title}</Text>
            <Text style={[type.body, styles.lead]}>{lead}</Text>
          </Animated.View>
          {notice === "signed_out" ? <Text style={styles.note} testID="auth-signed-out">You were signed out on this device. Sign in again to continue.</Text> : null}
          <Animated.View key={`form-${mode}-${codeStep ? "code" : "start"}`} entering={motion(FadeIn.duration(DURATION.base).easing(easeOut))}>
            {mode === "signup" || (mode === "code" && codeStep) ? (
              <Field testID="auth-name" label="Name" placeholder="Your name" value={name} onChangeText={setName} autoCapitalize="words" textContentType="name" maxLength={80} />
            ) : null}
            <Field testID="auth-email" label="Email" placeholder="you@example.com" value={email} onChangeText={setEmail} keyboardType="email-address" textContentType="emailAddress" autoComplete="email" editable={!codeStep} />
            {mode !== "code" && mode !== "reset" ? (
              <>
                <Field testID="auth-password" label="Password" placeholder={mode === "signup" ? "At least 8 characters" : "Password"} value={password} onChangeText={setPassword} secureTextEntry textContentType={IS_E2E ? undefined : mode === "signup" ? "newPassword" : "password"} onSubmitEditing={() => valid && submit()} />
                {mode === "signin" ? <Press testID="auth-forgot" accessibilityLabel="Forgot password?" role="link" hitSlop={12} style={[styles.linkHit, { alignSelf: "flex-end", marginTop: -space(2), marginBottom: space(2) }]} onPress={() => switchMode("reset")}><Text style={styles.link}>Forgot password?</Text></Press> : null}
              </>
            ) : codeStep ? (
              <>
                <Text style={[type.small, { marginBottom: space(3) }]} testID={resent ? "auth-code-resent" : "auth-code-sent"}>
                  {resent ? `We sent a new code to ${email.trim()}. Earlier codes no longer work.` : `We sent a 6-digit code to ${email.trim()}.`}
                </Text>
                <Field testID="auth-code" label="Code from your email" placeholder="123456" value={code} onChangeText={setCode} keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" />
                {devCode ? <Text style={[type.small, { marginBottom: space(3) }]} testID="auth-devcode">Staging code: {devCode}</Text> : null}
                {mode === "reset" ? <Field testID="auth-new-password" label="New password" placeholder="At least 8 characters" value={newPassword} onChangeText={setNewPassword} secureTextEntry textContentType={IS_E2E ? undefined : "newPassword"} onSubmitEditing={() => valid && submit()} /> : null}
                <View style={styles.codeLinks}>
                  <Button testID="auth-other-email" title="Use a different email" kind="ghost" size="sm" onPress={otherEmail} disabled={busy} />
                  <Button testID="auth-resend" title="Send a new code" kind="ghost" size="sm" onPress={resend} disabled={busy} />
                </View>
              </>
            ) : null}
            {err ? <Text style={styles.err} testID="auth-error" accessibilityLiveRegion="polite">{err}</Text> : null}
            {err && needsUpdate ? <Button testID="auth-update" title="Update Vixi AI" kind="secondary" style={{ marginBottom: space(3) }} onPress={() => void Linking.openURL(UPDATE_URL)} /> : null}
            <Button testID="auth-submit" title={mode === "signin" ? "Sign in" : mode === "signup" ? "Create account" : !codeStep ? "Email me a code" : mode === "reset" ? "Set password and sign in" : "Verify code"} onPress={submit} busy={busy} disabled={!valid} style={{ marginTop: space(1) }} />
            {mode === "reset" ? <Button testID="auth-reset-back" title="Back to sign in" kind="ghost" style={{ marginTop: space(2) }} onPress={() => switchMode("signin")} disabled={busy} /> : (
              <>
                <View style={styles.or}><View style={styles.orLine} /><Text style={styles.orText}>or</Text><View style={styles.orLine} /></View>
                {googleOn ? <Button testID="auth-google" title="Continue with Google" kind="secondary" leading={<SocialLogo provider="google" size={18} />} style={{ marginBottom: space(2) }} onPress={google} disabled={busy} /> : null}
                {isSelfHosted() ? null : <Button testID="auth-sso" title="Continue with SSO" kind="secondary" icon="business-outline" onPress={sso} disabled={busy} />}
                <View style={styles.modes} testID="auth-mode" accessibilityRole="radiogroup">
                  {mode !== "signin" ? link("signin", "Sign in with a password") : null}
                  {mode !== "signup" ? link("signup", "Create account") : null}
                  {mode !== "code" ? link("code", "Email me a code instead") : null}
                </View>
              </>
            )}
          </Animated.View>
          {/* Vixi Cloud's terms do not cover somebody else's server. */}
          {currentServer() ? null : <ConsentLine style={styles.legal} />}
          <ServerControl disabled={busy} />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = themed(() => StyleSheet.create({
  wrap: { paddingHorizontal: space(6), flexGrow: 1, alignItems: "center" },
  col: { width: "100%", maxWidth: 400 },
  brand: { alignItems: "center", marginBottom: space(4) },
  // Two lines of lead are reserved, so a longer lead never pushes the fields down.
  head: { alignItems: "center", marginBottom: space(6) },
  lead: { color: colors.textDim, textAlign: "center", marginTop: space(2), minHeight: 44 },
  err: { color: colors.dangerText, fontSize: size.label, lineHeight: 18, fontFamily: font.text, marginTop: -space(1), marginBottom: space(3) },
  note: { color: colors.text, backgroundColor: colors.hover, borderRadius: radius.field, paddingHorizontal: space(4), paddingVertical: space(3), marginBottom: space(4), fontSize: size.ui, lineHeight: 20, fontFamily: font.text, overflow: "hidden" },
  linkHit: { minHeight: 32, justifyContent: "center" },
  link: { color: colors.accentStrong, fontSize: size.ui, fontWeight: weight.medium, fontFamily: font.text },
  codeLinks: { flexDirection: "row", flexWrap: "wrap", gap: space(2), marginBottom: space(3), marginLeft: -space(3) },
  or: { flexDirection: "row", alignItems: "center", gap: space(3), marginVertical: space(4) },
  orLine: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  orText: { color: colors.textFaint, fontSize: size.caption, fontFamily: font.text },
  modes: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", columnGap: space(5), rowGap: 0, marginTop: space(4) },
  legal: { fontSize: size.caption, lineHeight: 16, color: colors.textDim, marginTop: space(4) },
}));
