"use client";
// Admin › Single sign-on: OIDC or SAML, require SSO, values for the identity provider, SCIM token (shown once).
import { useEffect, useState } from "react";
import { type OrgSsoView as OrgSso, type PutSsoInput } from "@hermes/client";
import { Modal, Toggle } from "../../ui";
import { Glyph } from "../glyphs";
import { Btn, CopyField, ErrorState, Field, Pill, Section, Seg, ago, useAction, useLoad } from "../kit";
import { useT } from "../../i18n/provider";
import { useWork } from "../org";
import { PlanLock } from "../plan-lock";
import { planLocked } from "../work-data";

type Errors = Partial<Record<"issuer" | "clientId" | "clientSecret" | "metadataUrl" | "entityId" | "ssoUrl" | "certificate", string>>;

/** English fallbacks for validateSso when no translator is passed (unit tests); the screen passes its own. */
const SSO_EN: Record<string, string> = {
  issuer: "Use the https:// address of your identity provider.", clientId: "Client ID is required.", clientSecret: "Client secret is required.",
  metadataUrl: "The metadata URL must start with https://", entityId: "Add the entity ID, or a metadata URL above.", ssoUrl: "Add the https:// sign-in URL, or a metadata URL above.",
  certificateMissing: "Paste the signing certificate, or a metadata URL above.", certificate: "The certificate should be PEM text starting with -----BEGIN CERTIFICATE-----",
};
/** Client-side checks before saving (the server checks again). `t` resolves `errors.<key>` in the active language. */
export function validateSso(kind: "oidc" | "saml", f: Record<string, string>, hasSecret: boolean, t?: (key: string) => string): Errors {
  const e: Errors = {};
  const m = (k: string) => (t ? t(`errors.${k}`) : SSO_EN[k]!);
  if (kind === "oidc") {
    if (!/^https:\/\/[^\s/]+/.test(f.issuer?.trim() ?? "")) e.issuer = m("issuer");
    if (!f.clientId?.trim()) e.clientId = m("clientId");
    if (!f.clientSecret?.trim() && !hasSecret) e.clientSecret = m("clientSecret");
  } else {
    const url = f.metadataUrl?.trim() ?? "";
    if (url && !/^https:\/\//.test(url)) e.metadataUrl = m("metadataUrl");
    if (!url) {
      if (!f.entityId?.trim()) e.entityId = m("entityId");
      if (!/^https:\/\//.test(f.ssoUrl?.trim() ?? "")) e.ssoUrl = m("ssoUrl");
      if (!f.certificate?.trim()) e.certificate = m("certificateMissing");
    }
    if (f.certificate?.trim() && !/BEGIN CERTIFICATE/.test(f.certificate)) e.certificate = m("certificate");
  }
  return e;
}

export function SsoSection() {
  const t = useT("app.work.admin.sso");
  const { cur } = useWork();
  if (!["owner", "security_admin"].includes(cur.membership.role)) return <ErrorState error={t("onlyOwner")} />;
  // Team: no form to fill in and fail on save; the plan lock says how to get it (the server refuses with 403 anyway).
  return planLocked(cur.org.plan, "sso") ? <LockedSso /> : <SsoEditor />;
}

function SsoEditor() {
  const t = useT("app.work.admin.sso");
  const { client, toast } = useWork();
  const state = useLoad(() => client.work.sso(), [client]);
  const sso = state.data;
  if (state.error && !sso) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (!sso) return <div className="skel h-[420px] rounded-2xl" aria-busy="true" aria-label={t("loading")} />;
  return <SsoForm sso={sso} onSaved={(s) => { state.setData(s); toast(t("saved"), "success"); }} />;
}

/** Plan lock, plus (for an org that moved down from Business with SSO set up) what's still enforced, read-only. */
function LockedSso() {
  const t = useT("app.work.admin.sso");
  const { client } = useWork();
  const state = useLoad(() => client.work.sso(), [client]);
  const sso = state.data;
  return (
    <div className="space-y-4">
      <PlanLock feature="sso" />
      {sso?.kind && (
        <div className="card p-4" data-testid="sso-readonly">
          <p className="flex flex-wrap items-center gap-2 font-medium">
            {t("locked.current", { kind: sso.kind.toUpperCase() })}
            {sso.enforce && <Pill tone="warn">{t("locked.enforced")}</Pill>}
          </p>
          <p className="text-fs-13 text-muted mt-1">{t("locked.body")}</p>
        </div>
      )}
    </div>
  );
}

function SsoForm({ sso, onSaved }: { sso: OrgSso; onSaved: (s: OrgSso) => void }) {
  const t = useT("app.work.admin.sso");
  const cm = useT("app.common");
  const { client, toast } = useWork();
  const [kind, setKind] = useState<"oidc" | "saml">(sso.kind ?? "oidc");
  const c = sso.config as Record<string, unknown>;
  const str = (k: string) => (typeof c[k] === "string" ? (c[k] as string) : "");
  const hasCert = Array.isArray(c.certFingerprints) && c.certFingerprints.length > 0;
  const [f, setF] = useState<Record<string, string>>({ issuer: str("issuer"), clientId: str("clientId"), clientSecret: "", metadataUrl: str("metadataUrl"), entityId: str("idpIssuer"), ssoUrl: str("entryPoint"), certificate: "" });
  const [enforce, setEnforce] = useState(sso.enforce);
  const [errors, setErrors] = useState<Errors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [scim, setScim] = useState(sso.scim.enabled);
  const { busy, run } = useAction();
  useEffect(() => { setErrors({}); setServerError(null); }, [kind]);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { setF((x) => ({ ...x, [k]: e.target.value })); setErrors((x) => ({ ...x, [k]: undefined })); };

  const save = () => {
    const e = validateSso(kind, f, kind === sso.kind && c.hasClientSecret === true, t);
    if (kind === "saml" && sso.kind === "saml" && !f.metadataUrl && !f.certificate && f.entityId && f.ssoUrl) delete e.certificate;
    setErrors(e); setServerError(null);
    if (Object.keys(e).length) return;
    const body: PutSsoInput = kind === "oidc"
      ? { kind, enforce, config: { issuer: f.issuer!.trim(), clientId: f.clientId!.trim(), ...(f.clientSecret ? { clientSecret: f.clientSecret } : {}) } }
      : { kind, enforce, config: f.metadataUrl ? { metadataUrl: f.metadataUrl.trim() } : f.certificate ? { idpIssuer: f.entityId!.trim(), entryPoint: f.ssoUrl!.trim(), certs: [f.certificate.trim()] } : {} };
    void run("save", async () => { const s = await client.work.saveSso(body); setF((x) => ({ ...x, clientSecret: "", certificate: "" })); onSaved(s); }, (m) => setServerError(m));
  };
  const rotate = () => run("scim", async () => { const r = await client.work.rotateScimToken(); setToken(r.token); setScim(true); setConfirmRotate(false); toast(t("scim.created"), "success"); }, (m) => toast(m, "error"));
  const inv = (k: keyof Errors) => ({ "aria-invalid": !!errors[k], "aria-describedby": errors[k] ? `sso-${k}-err` : undefined });

  return (
    <>
      <Section title={t("idp.title")} sub={sso.kind ? (sso.updatedAt ? t("idp.setUpSaved", { kind: sso.kind.toUpperCase(), when: ago(sso.updatedAt) }) : t("idp.setUp", { kind: sso.kind.toUpperCase() })) : t("idp.sub")}
        action={sso.kind && <Pill tone={sso.enforce ? "ok" : undefined} icon={sso.enforce ? "lock" : undefined}>{sso.enforce ? t("idp.required") : cm("optional")}</Pill>}>
        <form className="card p-4" onSubmit={(e) => { e.preventDefault(); save(); }} noValidate data-testid="sso-form">
          <Seg label={t("protocol")} value={kind} onChange={setKind} options={[{ value: "oidc", label: "OIDC" }, { value: "saml", label: "SAML" }]} />
          <div className="mt-5">
            {kind === "oidc" ? (
              <>
                <Field label={t("oidc.issuer")} htmlFor="sso-issuer" error={errors.issuer} help={t("oidc.issuerHelp")}>
                  <input id="sso-issuer" className="input" value={f.issuer} onChange={set("issuer")} placeholder="https://" autoCapitalize="off" spellCheck={false} {...inv("issuer")} />
                </Field>
                <Field label={t("oidc.clientId")} htmlFor="sso-clientId" error={errors.clientId}>
                  <input id="sso-clientId" className="input" value={f.clientId} onChange={set("clientId")} autoCapitalize="off" spellCheck={false} {...inv("clientId")} />
                </Field>
                <Field label={t("oidc.clientSecret")} htmlFor="sso-clientSecret" error={errors.clientSecret} help={sso.kind === "oidc" && c.hasClientSecret === true ? t("oidc.secretSaved") : t("oidc.secretNew")}>
                  <input id="sso-clientSecret" type="password" className="input font-mono" value={f.clientSecret} onChange={set("clientSecret")} autoComplete="new-password" {...inv("clientSecret")} />
                </Field>
              </>
            ) : (
              <>
                <Field label={t("saml.metadataUrl")} htmlFor="sso-metadataUrl" error={errors.metadataUrl} help={t("saml.metadataHelp")}>
                  <input id="sso-metadataUrl" className="input" value={f.metadataUrl} onChange={set("metadataUrl")} placeholder="https://" autoCapitalize="off" spellCheck={false} {...inv("metadataUrl")} />
                </Field>
                <div className="divider my-4" />
                <Field label={t("saml.entityId")} htmlFor="sso-entityId" error={errors.entityId}>
                  <input id="sso-entityId" className="input" value={f.entityId} onChange={set("entityId")} autoCapitalize="off" spellCheck={false} {...inv("entityId")} />
                </Field>
                <Field label={t("saml.ssoUrl")} htmlFor="sso-ssoUrl" error={errors.ssoUrl}>
                  <input id="sso-ssoUrl" className="input" value={f.ssoUrl} onChange={set("ssoUrl")} placeholder="https://" autoCapitalize="off" spellCheck={false} {...inv("ssoUrl")} />
                </Field>
                <Field label={t("saml.certificate")} htmlFor="sso-certificate" error={errors.certificate} help={hasCert ? t("saml.certSaved") : undefined}>
                  <textarea id="sso-certificate" className="textarea font-mono text-xs" rows={4} value={f.certificate} onChange={set("certificate")} placeholder="-----BEGIN CERTIFICATE-----" spellCheck={false} {...inv("certificate")} />
                </Field>
              </>
            )}
          </div>
          <div className="mt-5 flex items-start justify-between gap-4 rounded-2xl bg-[var(--hover)] px-4 py-3">
            <div>
              <p className="text-sm font-medium" id="sso-enforce-l">{t("enforce.title")}</p>
              <p className="text-fs-13 text-muted">{t("enforce.sub")}</p>
            </div>
            <Toggle checked={enforce} onChange={setEnforce} label={t("enforce.title")} />
          </div>
          {serverError && <p className="error-box mt-4" role="alert">{serverError}</p>}
          <div className="mt-5 flex justify-end"><Btn kind="primary" type="submit" busy={busy === "save"}>{t("save")}</Btn></div>
        </form>
      </Section>

      <Section title={t("paste.title")}>
        <div className="card p-4 space-y-4">
          {kind === "oidc" ? (
            <>
              <div><p className="label">{t("paste.redirect")}</p><CopyField value={sso.sp.redirectUri} label={t("paste.redirectCopy")} /></div>
              <div><p className="label">{t("paste.start")}</p><CopyField value={sso.sp.startUrl} label={t("paste.startCopy")} /></div>
            </>
          ) : (
            <>
              <div><p className="label">{t("paste.acs")}</p><CopyField value={sso.sp.acsUrl} label={t("paste.acs")} /></div>
              <div><p className="label">{t("paste.entity")}</p><CopyField value={sso.sp.entityId} label={t("paste.entityCopy")} /></div>
              <div><p className="label">{t("saml.metadataUrl")}</p><CopyField value={sso.sp.metadataUrl} label={t("paste.metadataCopy")} /></div>
            </>
          )}
        </div>
      </Section>

      <Section title={t("scim.title")} sub={t("scim.sub")}>
        <div className="card p-4 space-y-4">
          <div><p className="label">{t("scim.baseUrl")}</p><CopyField value={sso.sp.scimBaseUrl} label={t("scim.baseUrl")} /></div>
          {token ? (
            <div className="space-y-2">
              <p className="label">{t("scim.bearer")}</p>
              <CopyField value={token} label={t("scim.tokenCopy")} testid="scim-token" />
              <p className="banner"><Glyph name="alert" className="text-warn" />{t("scim.copyNow")}</p>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-fs-13 text-muted">{scim ? (sso.scim.tokenCreatedAt ? t("scim.activeCreated", { when: ago(sso.scim.tokenCreatedAt) }) : t("scim.active")) : t("scim.none")}</p>
              <Btn kind={scim ? "secondary" : "primary"} icon="key" busy={busy === "scim"} onClick={() => (scim ? setConfirmRotate(true) : void rotate())}>{scim ? t("scim.rotate") : t("scim.create")}</Btn>
            </div>
          )}
        </div>
      </Section>

      <Modal open={confirmRotate} onClose={() => setConfirmRotate(false)} size="sm" title={t("scim.rotateTitle")} description={t("scim.rotateDescription")}
        footer={<><Btn kind="ghost" onClick={() => setConfirmRotate(false)}>{cm("cancel")}</Btn><Btn kind="primary" busy={busy === "scim"} onClick={() => void rotate()}>{t("scim.rotate")}</Btn></>} />
    </>
  );
}
