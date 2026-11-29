// Native secure sheet for credential requests (HANDOFF B6). Values go straight to the vault via
// fulfilCredential and are never shown in chat, logged, or kept in app state after submit.
import { Fragment, useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { colors, radius, space, type, themed } from "@/theme";
import { SocialLogo } from "./SocialLogo";
import { Button, Field, IconButton, IconTile, Sheet } from "./ui";
import { SOCIAL_PROVIDER_NAMES, siteHostFromInput, socialProvidersFor, type SocialProvider } from "@hermes/protocol";

export interface SecretField { name: string; label: string; secret: boolean }

/** "Continue with Google / Apple" (QA-160): the user signs in on the real site in the in-app browser view; nothing is saved here. */
export interface SocialOption { id: string; name: string }

export function SecretSheet({ visible, title, reason, scope, site, fields, onSubmit, onDecline, onClose, onDismiss, social, cardSocial, onSocial, submitLabel = "Save securely" }: {
  social?: SocialOption[]; /** Connections card: no page yet, so the options follow the website typed in the `site` field. */ cardSocial?: boolean; onSocial?: (id: string, site?: string) => Promise<void>;
  /** `site`: a website login saved into Saved site logins for that site (a site_login request). */
  visible: boolean; title: string; reason?: string | null; scope?: string | null; site?: string | null; fields: SecretField[];
  onSubmit: (values: Record<string, string>) => Promise<void>; onDecline?: () => Promise<void>; onClose: () => void; submitLabel?: string;
  /** The user backed out (X, Android back, iOS swipe-down). Defaults to onClose; onClose also fires after a save. */
  onDismiss?: () => void;
}) {
  const values = useRef<Record<string, string>>({});
  const [filled, setFilled] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<"submit" | "decline" | "social" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [siteInput, setSiteInput] = useState("");
  // True once the sheet was closed by save, decline or an explicit dismiss, so the iOS swipe-down callback cannot decline twice.
  const settled = useRef(false);

  useEffect(() => {
    if (visible) { settled.current = false; values.current = {}; setFilled({}); setErr(null); setBusy(null); setSiteInput(""); }
  }, [visible]);

  const dismiss = () => { if (busy === "submit" || settled.current) return; settled.current = true; (onDismiss ?? onClose)(); };

  const ready = fields.every((f) => filled[f.name]);
  const submit = async () => {
    setBusy("submit"); setErr(null);
    try {
      const v = { ...values.current };
      await onSubmit(v);
      values.current = {};
      settled.current = true;
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't save");
    } finally { setBusy(null); }
  };

  const typedSite = cardSocial ? siteHostFromInput(siteInput) : "";
  const options: SocialOption[] = social ?? (typedSite ? socialProvidersFor(typedSite).map((id) => ({ id, name: SOCIAL_PROVIDER_NAMES[id] })) : []);
  const chooseSocial = async (id: string) => {
    if (!onSocial || busy) return;
    setBusy("social"); setErr(null);
    try { await onSocial(id, cardSocial ? typedSite : undefined); settled.current = true; onClose(); } catch (e) { setErr(e instanceof Error ? e.message : "Couldn't continue"); } finally { setBusy(null); }
  };

  const socialBlock = options.length && onSocial ? (
    <View style={{ marginBottom: space(4), gap: space(2) }} testID="social-login">
      {options.map((p) => (
        <Button key={p.id} title={`Continue with ${p.name}`} leading={<SocialLogo provider={p.id as SocialProvider} color={colors.text} />} kind="secondary" busy={busy === "social"} disabled={!!busy} testID={`social-${p.id}`} onPress={() => chooseSocial(p.id)} />
      ))}
      <Text style={type.small}>Sign in on {site || typedSite} yourself in the browser view (2FA included), then tap Done. Vixi never sees your password.</Text>
      <Text style={[type.small, { textAlign: "center" }]}>or use a password</Text>
    </View>
  ) : null;

  return (
    <Sheet open={visible} onClose={dismiss} title={title} testID="secret-sheet"
      footer={(
        <View style={{ gap: space(2) }}>
          <Button title={submitLabel} onPress={submit} busy={busy === "submit"} disabled={!ready} testID="secret-submit" />
          {onDecline ? (
            <Button title="Decline" kind="secondary" busy={busy === "decline"} testID="secret-decline"
              onPress={async () => { setBusy("decline"); try { await onDecline(); settled.current = true; onClose(); } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); } finally { setBusy(null); } }} />
          ) : null}
        </View>
      )}>
      <View style={styles.head}>
        <IconTile glyph="lock" size={32} />
        <Text style={[type.small, { flex: 1 }]}>{site
          ? `Saved to your site logins for ${site}. Vixi fills it in on that site only and never sees it in chat.`
          : "Goes straight to your encrypted vault. Vixi never sees it in chat."}</Text>
        <IconButton icon="close" size={32} onPress={dismiss} testID="secret-close" label="Close" />
      </View>
      {reason ? <View style={styles.reason}><Text style={type.small}>Why: <Text style={{ color: colors.text }}>{reason}</Text></Text>{scope && !scope.startsWith("connection:") ? <Text style={[type.small, { marginTop: space(1) }]}>Used for: <Text style={{ color: colors.text }}>{scope}</Text></Text> : null}</View> : null}
      {!cardSocial ? socialBlock : null}
      {fields.map((f, i) => (
        <Fragment key={f.name}>
          <Field
            testID={`secret-field-${f.name}`}
            label={f.label}
            secureTextEntry={f.secret}
            autoComplete="off"
            importantForAutofill={f.secret ? "no" : "auto"}
            textContentType={f.secret ? "oneTimeCode" : "none"}
            returnKeyType={i === fields.length - 1 ? "done" : "next"}
            placeholder={f.secret ? "••••••••" : f.label}
            autoCapitalize={cardSocial && f.name === "site" ? "none" : undefined}
            keyboardType={cardSocial && f.name === "site" ? "url" : undefined}
            onChangeText={(t) => { values.current[f.name] = t; setFilled((m) => ({ ...m, [f.name]: t.length > 0 })); if (cardSocial && f.name === "site") setSiteInput(t); }}
          />
          {cardSocial && f.name === "site" ? socialBlock : null}
        </Fragment>
      ))}
      {err ? <Text style={[type.small, { color: colors.dangerText }]} accessibilityLiveRegion="polite">{err}</Text> : null}
    </Sheet>
  );
}

const styles = themed(() => StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: space(3), marginBottom: space(4) },
  reason: { backgroundColor: colors.hover, borderRadius: radius.md, padding: space(3), marginBottom: space(4) },
}));
