"use client";
// Onboarding wizard: create org → verify domain → connect Slack/Drive/Notion → pick 2 kits → invite the team.
import { openSafe } from "../../lib/safe-open";
import { useRouter, useSearchParams } from "../../platform/router";
import { useEffect, useRef, useState } from "react";
import { kitGlyph } from "./work-data";
import { HermesApiError, type OrgDomain, type SourceProvider, type Space, type Kit as StarterKit } from "@hermes/client";
import { ORG_PLANS, pooledCreditsCents } from "@hermes/protocol";
import { errorMessage } from "../../lib/hermes";
import { onboardingPlan, type WorkIntent } from "../../lib/work-intent";
import { cx } from "../ui";
import { useApp } from "../app/app-root";
import { Glyph } from "./glyphs";
import { Btn, CopyField, Field, InviteResultList, PROVIDER, money } from "./kit";
import { useT } from "../i18n/provider";
import { setOrg, useOrgState } from "./org";
import { useSeatTopUp } from "./seat-payment";

const STEPS = ["company", "domain", "apps", "kits", "invite"] as const;

export function Onboarding() {
  const t = useT("app.work.onboarding");
  const s = useOrgState();
  const router = useRouter();
  // The plan picked on the site (/signup?plan=work&tier=…) arrives as ?plan=team|business&interval=month|year.
  const intent = onboardingPlan(useSearchParams());
  const planName = ORG_PLANS.find((p) => p.id === intent.tier)!.name;
  const [step, setStep] = useState<number | null>(null);
  useEffect(() => {
    if (step !== null || s.status === "loading") return;
    // Coming from the site but already in a company (an earlier sign-up, or domain auto-join): go to the workspace.
    if (s.cur && intent.fromSite) { router.replace("/app/work"); return; }
    // Someone who already has an org and opens the wizard on purpose resumes after step 1.
    setStep(s.cur ? 1 : 0);
  }, [s.status, s.cur, step, intent.fromSite, router]);
  const at = step ?? 0;
  return (
    <div className="wk-scroll">
      <div className="page vx-route">
        <p className="text-xs font-medium text-faint-text text-balance !leading-snug" data-testid="onboarding-plan">{t("progress", { plan: planName, step: at + 1, total: STEPS.length })}</p>
        <div className="mt-3 grid grid-cols-5 gap-1.5" aria-hidden>
          {STEPS.map((x, i) => <span key={x} className={cx("h-1 rounded-full transition-colors", i < at ? "bg-[var(--fill)]" : i === at ? "bg-accent" : "bg-[var(--pressed)]")} />)}
        </div>
        <ol className="sr-only">{STEPS.map((x, i) => <li key={x} aria-current={i === at ? "step" : undefined}>{t(`steps.${x}`)}</li>)}</ol>
        <div className="mt-8" data-testid={`onboarding-step-${at + 1}`}>
          {step === null ? <div className="skel h-64" /> :
            at === 0 ? <CreateStep onDone={() => setStep(1)} /> :
            at === 1 ? <DomainStep onDone={() => setStep(2)} /> :
            at === 2 ? <ConnectStep onDone={() => setStep(3)} /> :
            at === 3 ? <KitsStep onDone={() => setStep(4)} /> : <InviteStep plan={intent} />}
        </div>
      </div>
    </div>
  );
}

function StepHead({ title, lede }: { title: string; lede: string }) {
  return <><h1 className="page-title">{title}</h1><p className="page-lead">{lede}</p></>;
}

function CreateStep({ onDone }: { onDone: () => void }) {
  const t = useT("app.work.onboarding.create");
  const { client, user } = useApp();
  const guess = user.email.split("@")[1] ?? "";
  const free = /^(gmail|googlemail|outlook|hotmail|yahoo|icloud|proton)\./.test(guess) || /\.test$/.test(guess);
  const [name, setName] = useState("");
  const [domain, setDomain] = useState(free ? "" : guess);
  const [errors, setErrors] = useState<{ name?: string; domain?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);
  async function submit() {
    const e: typeof errors = {};
    if (!name.trim()) e.name = t("nameRequired");
    if (domain.trim() && !/^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/i.test(domain.trim())) e.domain = t("domainInvalid");
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      setOrg(await client.work.createOrg({ name: name.trim(), domain: domain.trim().toLowerCase() || undefined }));
      onDone();
    } catch (err) { setErrors({ form: errorMessage(err) }); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
      <StepHead title={t("title")} lede={t("lede")} />
      <div className="card p-4 mt-7">
        <Field label={t("name")} htmlFor="ob-name" error={errors.name}>
          <input id="ob-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus aria-invalid={!!errors.name} placeholder={t("namePlaceholder")} autoComplete="organization" />
        </Field>
        <Field label={t("domain")} htmlFor="ob-domain" error={errors.domain} help={t("domainHelp")}>
          <input id="ob-domain" className="input" value={domain} onChange={(e) => setDomain(e.target.value)} aria-invalid={!!errors.domain} placeholder="acme.com" inputMode="url" autoCapitalize="off" spellCheck={false} />
        </Field>
        {errors.form && <p className="field-help text-danger-text" role="alert">{errors.form}</p>}
      </div>
      <div className="mt-6 flex justify-end"><Btn kind="primary" type="submit" busy={busy} icon="send">{t("submit")}</Btn></div>
    </form>
  );
}

function DomainStep({ onDone }: { onDone: () => void }) {
  const t = useT("app.work.onboarding.domain");
  const c = useT("app.common");
  const { client } = useApp();
  const [domains, setDomains] = useState<OrgDomain[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { client.work.domains().then(setDomains, (e) => { setDomains([]); setError(errorMessage(e)); }); }, [client]);
  const d = domains?.[0];
  async function check() {
    if (!d) return;
    setChecking(true); setError(null);
    try { const v = await client.work.verifyDomain(d.domain); setDomains([v]); } catch (e) { setError(errorMessage(e)); } finally { setChecking(false); }
  }
  return (
    <div>
      <StepHead title={t("title")} lede={t("lede")} />
      <div className="card p-4 mt-7">
        {domains === null ? <div className="skel h-40" /> : !d ? (
          <p className="text-fs-13 text-muted">{t("none")}</p>
        ) : d.verifiedAt ? (
          <p className="banner wk-banner-ok" data-testid="domain-verified"><Glyph name="check" /><span>{t.rich("verified", { domain: d.domain, b: (x) => <span className="font-medium text-text">{x}</span> })}</span></p>
        ) : (
          <ol className="space-y-4 text-sm">
            <li><p className="font-medium">{t("step1", { domain: d.domain })}</p><p className="text-fs-13 text-muted">{t("step1Sub")}</p></li>
            <li>
              <p className="font-medium">{t("step2")}</p>
              <dl className="mt-2 grid grid-cols-[70px_1fr] items-center gap-2 text-fs-13">
                <dt className="text-muted">{t("type")}</dt><dd className="font-mono text-fs-13">TXT</dd>
                <dt className="text-muted">{t("name")}</dt><dd className="font-mono text-fs-13">@ <span className="text-faint-text">({d.domain})</span></dd>
                <dt className="text-muted">{t("value")}</dt><dd><CopyField value={d.txtRecord} label={t("valueLabel")} testid="txt-value" /></dd>
              </dl>
            </li>
            <li><p className="font-medium">{t("step3")}</p><p className="text-fs-13 text-muted">{t("step3Sub")}</p></li>
          </ol>
        )}
        {error && <p className="field-help text-danger-text" role="alert">{error}</p>}
      </div>
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        {d && !d.verifiedAt ? <><Btn kind="ghost" onClick={onDone}>{t("later")}</Btn><Btn kind="primary" busy={checking} onClick={check} icon="refresh">{t("checkNow")}</Btn></> : <Btn kind="primary" onClick={onDone}>{c("continue")}</Btn>}
      </div>
    </div>
  );
}

const APPS: Array<{ id: SourceProvider }> = [{ id: "slack" }, { id: "drive" }, { id: "notion" }];

function ConnectStep({ onDone }: { onDone: () => void }) {
  const t = useT("app.work.onboarding.connect");
  const c = useT("app.common");
  const { client } = useApp();
  const [company, setCompany] = useState<Space | null>(null);
  const [state, setState] = useState<Record<string, "idle" | "busy" | "done">>({});
  const [uploaded, setUploaded] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    client.work.spaces().then((l) => setCompany(l.find((s) => s.kind === "company") ?? null), (e) => setError(errorMessage(e)));
    client.work.slackIntegration().then((r) => { if (r.install?.status === "active") setState((s) => ({ ...s, slack: "done" })); }, () => undefined);
  }, [client]);
  /** Slack: the Vixi AI for Work app is installed once for the workspace (OAuth in a new tab). Drive and Notion sync
   *  through a person's own connection, attached to a Space later. */
  async function connect(p: SourceProvider) {
    setState((s) => ({ ...s, [p]: "busy" })); setError(null);
    try {
      if (p === "slack") {
        const { url } = await client.work.slackInstallUrl();
        openSafe(url);
        for (let i = 0; i < 60; i++) {
          const r = await client.work.slackIntegration();
          if (r.install?.status === "active") { setState((s) => ({ ...s, slack: "done" })); return; }
          await new Promise((res) => setTimeout(res, 2000));
        }
        setState((s) => ({ ...s, slack: "idle" }));
      } else {
        window.open("/app/connections", "_blank", "noopener");
        setState((s) => ({ ...s, [p]: "idle" }));
      }
    } catch (e) { setError(errorMessage(e)); setState((s) => ({ ...s, [p]: "idle" })); }
  }
  /** Files straight into the company Space: no app needed, everyone in the company can ask about them. */
  async function upload(files: File[]) {
    if (!files.length) return;
    setState((s) => ({ ...s, upload: "busy" })); setError(null);
    try {
      // Files picked before the Space list arrived still go to the company Space.
      const target = company ?? (await client.work.spaces()).find((x) => x.kind === "company");
      if (!target) throw new Error(t("spaceNotReady"));
      for (const f of files) {
        if (f.size > 20 * 1024 * 1024) throw new Error(t("tooBig", { name: f.name }));
        await client.work.uploadFile(target.id, { name: f.name, mime: f.type || undefined, contentBase64: await fileToBase64(f, t("readError")) });
        setUploaded((u) => [...u, f.name]);
      }
      setState((s) => ({ ...s, upload: "done" }));
    } catch (e) { setError(errorMessage(e)); setState((s) => ({ ...s, upload: uploaded.length ? "done" : "idle" })); }
    finally { if (fileInput.current) fileInput.current.value = ""; }
  }
  const n = Object.values(state).filter((v) => v === "done").length;
  return (
    <div>
      <StepHead title={t("title")} lede={t("lede")} />
      <ul className="group mt-7">
        {APPS.map((a) => (
          <li key={a.id} className="group-row">
            <span className="tile"><Glyph name={PROVIDER[a.id]!.glyph} /></span>
            <div className="min-w-0 flex-1"><p className="group-title">{PROVIDER[a.id]!.label}</p><p className="group-detail">{t(`apps.${a.id}`)}</p></div>
            {state[a.id] === "done" ? <span className="badge badge-success" data-testid={`connected-${a.id}`}><Glyph name="check" />{t("connected")}</span>
              : <Btn size="sm" kind="secondary" busy={state[a.id] === "busy"} disabled={!company} onClick={() => connect(a.id)}>{a.id === "slack" ? t("install") : t("connect")}</Btn>}
          </li>
        ))}
        <li className="group-row">
          <span className="tile"><Glyph name={PROVIDER.upload!.glyph} /></span>
          <div className="min-w-0 flex-1">
            <p className="group-title">{t("upload.title")}</p>
            <p className="group-detail truncate">{uploaded.length ? t("upload.summary", { count: uploaded.length, space: company?.name ?? t("upload.defaultSpace"), names: uploaded.join(", ") }) : t("upload.hint")}</p>
          </div>
          <label htmlFor="ob-files" className="sr-only">{t("upload.label", { space: company?.name ?? t("upload.defaultSpace") })}</label>
          <input id="ob-files" ref={fileInput} type="file" multiple className="sr-only" accept=".pdf,.docx,.xlsx,.md,.markdown,.txt,.html,.htm,.csv" onChange={(e) => void upload([...(e.target.files ?? [])])} />
          {state.upload === "done" ? <span className="badge badge-success" data-testid="connected-upload"><Glyph name="check" />{t("upload.count", { count: uploaded.length })}</span> : null}
          <Btn size="sm" kind="secondary" busy={state.upload === "busy"} disabled={!company} onClick={() => fileInput.current?.click()}>{uploaded.length ? t("upload.more") : t("upload.button")}</Btn>
        </li>
      </ul>
      <p className="text-fs-13 text-muted mt-3">{t("landing", { name: company?.name ?? t("defaultCompany") })}</p>
      {error && <p className="field-help text-danger-text" role="alert">{error}</p>}
      <div className="mt-6 flex justify-end gap-2"><Btn kind={n ? "primary" : "ghost"} onClick={onDone}>{n ? c("continue") : t("skip")}</Btn></div>
    </div>
  );
}

const fileToBase64 = (f: File, failMessage: string) => new Promise<string>((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).replace(/^data:[^,]*,/, ""));
  r.onerror = () => rej(new Error(failMessage));
  r.readAsDataURL(f);
});

function KitsStep({ onDone }: { onDone: () => void }) {
  const t = useT("app.work.onboarding.kits");
  const { client, user } = useApp();
  const [kits, setKits] = useState<StarterKit[] | null>(null);
  const [pick, setPick] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { client.work.templates().then(setKits, (e) => { setKits([]); setError(errorMessage(e)); }); }, [client]);
  const toggle = (id: string) => setPick((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= 2 ? [p[1]!, id] : [...p, id]));
  async function create() {
    setBusy(true); setError(null);
    try {
      for (const id of pick) {
        const k = kits!.find((x) => x.id === id)!;
        await client.work.fromKit({ kitId: k.id, ownerId: user.id });
      }
      onDone();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <div>
      <StepHead title={t("title")} lede={t("lede")} />
      <ul className="mt-7 grid gap-2.5 sm:grid-cols-2">
        {kits === null ? Array.from({ length: 6 }, (_, i) => <li key={i} className="skel h-[104px] rounded-2xl" />) : kits.map((k) => (
          <li key={k.id}>
            <button type="button" className="wk-choice h-full w-full" aria-pressed={pick.includes(k.id)} onClick={() => toggle(k.id)} data-testid={`ob-kit-${k.id}`}>
              <span className="wk-check"><Glyph name="check" /></span>
              <span className="flex items-center gap-2 pe-7"><Glyph name={kitGlyph(k.id)} className="size-4 text-muted" /><span className="text-sm font-medium">{k.name}</span></span>
              <span className="text-fs-13 leading-snug text-muted">{k.description}</span>
            </button>
          </li>
        ))}
      </ul>
      {error && <p className="field-help text-danger-text" role="alert">{error}</p>}
      <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
        <span className="me-auto text-sm text-muted">{t("picked", { n: pick.length })}</span>
        <Btn kind="ghost" onClick={onDone}>{t("skip")}</Btn>
        <Btn kind="primary" busy={busy} disabled={pick.length === 0} onClick={create}>{pick.length === 2 ? t("startBoth") : t("startShadow")}</Btn>
      </div>
    </div>
  );
}

type InviteRole = "admin" | "member" | "viewer" | "guest";
const INVITE_ROLES: InviteRole[] = ["member", "admin", "viewer", "guest"];

function InviteStep({ plan: chosen }: { plan: WorkIntent }) {
  const t = useT("app.work.onboarding.invite");
  const { client } = useApp();
  const router = useRouter();
  const s = useOrgState();
  const [emails, setEmails] = useState("");
  const [roles, setRoles] = useState<Record<string, InviteRole>>({});
  const [seats, setSeats] = useState(5);
  const [stage, setStage] = useState<"form" | "seats" | "done">("form");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string[]>([]);
  const [links, setLinks] = useState<Array<{ email: string; url: string; emailed: boolean }>>([]);
  const topUp = useSeatTopUp();
  const list = [...new Set(emails.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))];
  const roleOf = (e: string): InviteRole => roles[e] ?? "member";
  // Seats are bought on the plan picked on the site (Team by default; switchable here), billed monthly or yearly.
  // Viewers are free.
  const [planId, setPlanId] = useState<"team" | "business">(chosen.tier === "business" ? "business" : "team");
  const team = ORG_PLANS.find((p) => p.id === planId)!;
  const interval = chosen.interval;
  const price = team.seatPriceCents![interval];
  const paid = list.filter((e) => roleOf(e) !== "viewer");
  useEffect(() => { setSeats((n) => Math.min(team.maxSeats ?? n, Math.max(team.minSeats, n, paid.length + 1))); }, [paid.length, team.minSeats, team.maxSeats]);
  /** Invites everyone not invited yet, one call per role (free viewers first). Returns false when seats ran out. */
  async function send(): Promise<boolean> {
    const badEmail = list.find((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
    if (!list.length) { setError(t("noEmail")); return false; }
    if (badEmail) { setError(t("badEmail", { email: badEmail })); return false; }
    setBusy(true); setError(null);
    const done = [...sent];
    try {
      for (const role of ["viewer", "guest", "member", "admin"] as InviteRole[]) {
        const batch = list.filter((e) => roleOf(e) === role && !done.includes(e));
        if (!batch.length) continue;
        const r = await client.work.invite({ emails: batch, role });
        done.push(...r.invited.map((i) => i.email.toLowerCase()), ...r.skipped.map((i) => i.email.toLowerCase()));
        const made = r.invited.map((i) => ({ email: i.email, url: i.url, emailed: i.emailed }));
        if (made.length) setLinks((l) => [...l, ...made]);
        setSent([...done]);
      }
      setStage("done");
      return true;
    } catch (e) {
      if (e instanceof HermesApiError && e.code === "upgrade_required") { setStage("seats"); setError(null); } else setError(errorMessage(e));
      return false;
    } finally { setBusy(false); }
  }
  /** Buys the picked seat count (one payment sheet when the card is charged), then sends the invites that are left. */
  async function buySeats() {
    setBusy(true); setError(null);
    try {
      if (!(await topUp.buy({ plan: team.id, seats, interval }))) return; // sheet closed: keep the list as typed
      const cur = await client.work.currentOrg();
      if (cur) setOrg(cur);
    } catch (e) { setError(errorMessage(e)); return; } finally { setBusy(false); }
    await send();
  }
  if (stage === "done") {
    return (
      <div className="text-center" data-testid="onboarding-done">
        <span className="tile tile-lg mx-auto"><Glyph name="check" /></span>
        <h1 className="page-title mt-4">{t("ready", { name: s.cur?.org.name ?? t("defaultName") })}</h1>
        <p className="page-lead mx-auto">{sent.length ? t("doneSent", { count: sent.length }) : t("done")}</p>
        {links.length > 0 && <div className="mx-auto mt-4 max-w-lg"><InviteResultList rows={links} /></div>}
        <div className="mt-6 flex justify-center"><Btn kind="primary" onClick={() => router.push("/app/work")}>{t("open")}</Btn></div>
      </div>
    );
  }
  return (
    <div>
      <StepHead title={t("title")} lede={t("lede")} />
      <div className="card p-4 mt-7">
        <Field label={t("emails")} htmlFor="ob-emails" help={t("emailsHelp")} error={stage === "form" ? error : null}>
          <textarea id="ob-emails" className="textarea" rows={3} value={emails} onChange={(e) => setEmails(e.target.value)} placeholder={t("emailsPlaceholder")} />
        </Field>
        {list.length > 0 && (
          <ul className="group mt-4" aria-label={t("roles")} data-testid="invite-roles">
            {list.map((e) => (
              <li key={e} className="group-row !min-h-[48px] flex-wrap">
                <span className="min-w-0 flex-1 truncate text-sm">{e}</span>
                {sent.includes(e) ? <span className="badge badge-success"><Glyph name="check" />{t("invited")}</span> : (
                  <label className="flex items-center gap-2 text-sm text-muted">
                    <span className="sr-only">{t("roleFor", { email: e })}</span>
                    <select className="select !h-9 !w-auto !py-0" value={roleOf(e)} onChange={(ev) => setRoles((r) => ({ ...r, [e]: ev.target.value as InviteRole }))} data-testid={`invite-role-${e}`}>
                      {INVITE_ROLES.map((r) => <option key={r} value={r}>{t(`role.${r}`)}</option>)}
                    </select>
                  </label>
                )}
              </li>
            ))}
          </ul>
        )}
        {stage === "seats" && (
          <div className="mt-5 rounded-xl bg-[var(--hover)] p-4" data-testid="seat-picker" role="group" aria-labelledby="ob-seats-l">
            <p id="ob-seats-l" className="text-sm font-medium">{t("seatsIntro", { seats: s.cur?.org.seats ?? 1, people: paid.length })}</p>
            <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label={t("plan")}>
              {(["team", "business"] as const).map((id) => {
                const p = ORG_PLANS.find((x) => x.id === id)!;
                return (
                  <button key={id} type="button" role="radio" aria-checked={planId === id} data-testid={`plan-${id}`}
                    className={`btn ${planId === id ? "btn-primary" : "btn-secondary"}`} onClick={() => setPlanId(id)}>
                    {t("planOption", { plan: p.name, price: money(p.seatPriceCents![interval]) })}
                  </button>
                );
              })}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1">
                <button type="button" className="icon-btn" aria-label={t("fewer")} title={t("fewer")} onClick={() => setSeats((n) => Math.max(Math.max(team.minSeats, paid.length + 1), n - 1))}><Glyph name="minus" /></button>
                <span className="tabular-nums w-12 text-center text-fs-15 font-semibold" aria-live="polite">{seats}</span>
                <button type="button" className="icon-btn" aria-label={t("more")} title={t("more")} onClick={() => setSeats((n) => Math.min(team.maxSeats ?? 75, n + 1))}><Glyph name="plus" /></button>
              </div>
              <p className="text-sm text-muted" data-testid="seat-price">{t.rich("seatPrice", { plan: team.name, price: money(price), interval, total: interval === "year" ? t("perYear", { amount: money(price * seats * 12) }) : t("perMonth", { amount: money(price * seats) }), b: (x) => <span className="font-medium text-text">{x}</span> })}</p>
            </div>
            <p className="mt-2 text-xs text-muted">{t("includes", { amount: money(pooledCreditsCents(planId) * seats) })}</p>
            {error && <p className="field-help text-danger-text" role="alert">{error}</p>}
          </div>
        )}
      </div>
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <Btn kind="ghost" onClick={() => router.push("/app/work")}>{t("skip")}</Btn>
        {stage === "seats"
          ? <Btn kind="primary" busy={busy} onClick={buySeats}>{t("addSeats", { count: seats })}</Btn>
          : <Btn kind="primary" busy={busy} onClick={() => void send()} icon="send">{t("send")}</Btn>}
      </div>
      {topUp.sheet}
    </div>
  );
}
