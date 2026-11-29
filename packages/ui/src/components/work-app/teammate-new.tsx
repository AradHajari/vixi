"use client";
// New teammate: pick a starter kit (or start from scratch), then a short guided setup. It always starts in shadow mode.
import { useRouter } from "../../platform/router";
import { useEffect, useMemo, useState } from "react";
import { HermesApiError, type Kit as StarterKit, type Space } from "@hermes/client";
import { kitConnections, kitGlyph } from "./work-data";
import { errorMessage } from "../../lib/hermes";
import { cx } from "../ui";
import { Glyph } from "./glyphs";
import { Btn, ErrorState, Field, Head, LoadingCards, Page, PROVIDER, money, useLoad } from "./kit";
import { useWork } from "./org";
import { SpacePicker } from "./space-picker";
import { useLocale, useT } from "../i18n/provider";

// Labels live in app.work.teammates.new.steps.<id>.
const STEPS = ["name", "owner", "spaces", "budget", "review"] as const;

/** The kit's Space kinds ("company", "team"…) → the caller's Spaces of that kind (company: all of them; others: the first). */
function matchSpaces(kinds: string[], spaces: Space[]): string[] {
  const out = new Set<string>();
  for (const k of kinds) {
    const mine = spaces.filter((s) => s.kind === k && s.role);
    for (const s of k === "company" ? mine : mine.slice(0, 1)) out.add(s.id);
  }
  return [...out];
}

export function NewTeammate() {
  const t = useT("app.work.teammates.new");
  const common = useT("app.common");
  const { client, myId } = useWork();
  const router = useRouter();
  const kits = useLoad(() => client.work.templates(), [client]);
  const members = useLoad(() => client.work.members().catch(() => []), [client]);
  const spaces = useLoad(() => client.work.spaces(), [client]);
  const [kit, setKit] = useState<StarterKit | "scratch" | null>(null);
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [job, setJob] = useState("");
  const [summary, setSummary] = useState("");
  const [owner, setOwner] = useState(myId);
  const [spaceIds, setSpaceIds] = useState<string[]>([]);
  const [budget, setBudget] = useState("50");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  /** Spaces the server refused (403 details.spaceIds): the caller or the owner can't read them. */
  const [noAccess, setNoAccess] = useState<string[]>([]);
  // A teammate never reads more than its owner: when an admin picks someone else, only that person's Spaces are offered.
  const ownerSpaces = useLoad(() => (owner === myId ? Promise.resolve(null) : client.work.spaceIdsFor(owner).catch(() => null)), [client, owner, myId]);
  const ownerCan = (id: string) => !ownerSpaces.data || ownerSpaces.data.includes(id);
  useEffect(() => { if (ownerSpaces.data) setSpaceIds((ids) => ids.filter((id) => ownerSpaces.data!.includes(id))); }, [ownerSpaces.data]);

  const choose = (k: StarterKit | "scratch") => {
    setKit(k); setStep(0); setErrors({}); setFailed(null);
    if (k === "scratch") { setName(""); setJob(""); setSummary(""); setSpaceIds([]); }
    else { setName(k.agentTemplate.name); setJob(k.agentTemplate.job); setSummary(k.agentTemplate.summary); setSpaceIds(matchSpaces(k.agentTemplate.spaces, spaces.data ?? [])); setBudget(String(k.agentTemplate.budgetCentsMonth / 100)); }
  };
  // ?kit=<id> from the gallery's starter kit strip.
  useEffect(() => {
    if (!kits.data || kit) return;
    const id = new URLSearchParams(window.location.search).get("kit");
    const k = id ? kits.data.find((x) => x.id === id) : null;
    if (k) choose(k);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kits.data]);
  useEffect(() => {
    if (kit && kit !== "scratch" && spaces.data && !spaceIds.length) setSpaceIds(matchSpaces(kit.agentTemplate.spaces, spaces.data));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spaces.data]);

  const people = useMemo(() => (members.data ?? []).filter((m) => m.kind === "person" && m.status === "active").sort((a, b) => a.name.localeCompare(b.name)), [members.data]);
  const budgetCents = Math.round(Number(budget) * 100);
  const displayName = name.trim() || t("teammateFallback");

  function validate(...steps: number[]): boolean {
    const e: Record<string, string> = {};
    if (steps.includes(0)) {
      if (!name.trim()) e.name = t("err.name");
      else if (!/^[A-Za-z][A-Za-z0-9 .'-]*$/.test(name.trim())) e.name = t("err.nameChars");
      if (job.trim().length < 10) e.job = t("err.job");
    }
    if (steps.includes(3) && (!Number.isFinite(Number(budget)) || Number(budget) < 0 || budget.trim() === "")) e.budget = t("err.budget");
    setErrors(e);
    return !Object.keys(e).length;
  }
  const next = () => { if (validate(step)) setStep((s) => Math.min(STEPS.length - 1, s + 1)); };

  async function create() {
    if (!validate(0, 3)) { setStep(name.trim() && job.trim().length >= 10 ? 3 : 0); return; }
    setBusy(true); setFailed(null);
    try {
      const k = kit === "scratch" ? null : kit;
      // A kit creates the teammate and its workflows (as drafts); then the edited job and budget are saved.
      let a = k
        ? (await client.work.fromKit({ kitId: k.id, name: name.trim(), ownerId: owner, spaceIds })).agent
        : await client.work.createAgent({ name: name.trim(), job: job.trim(), ...(summary.trim() ? { summary: summary.trim() } : {}), ownerId: owner, spaceIds, budget: budgetCents, stage: "shadow" });
      if (k && (job.trim() !== a.job || summary.trim() !== (a.summary ?? "") || budgetCents !== a.budgetCentsMonth)) a = await client.work.updateAgent(a.id, { job: job.trim(), summary: summary.trim(), budget: budgetCents });
      router.push(`/app/work/teammates/${a.id}`);
    } catch (e) {
      const refused = e instanceof HermesApiError && e.status === 403 && Array.isArray(e.details?.spaceIds) ? (e.details.spaceIds as string[]) : [];
      if (refused.length) { setNoAccess(refused); setStep(2); } else setFailed(errorMessage(e));
      setBusy(false);
    }
  }

  if (!kit) {
    return (
      <Page>
        <Head back={{ href: "/app/work/teammates", label: t("back") }} title={t("title")} lede={t("pickKit")} />
        {kits.error ? <ErrorState error={kits.error} onRetry={kits.reload} /> : !kits.data ? <LoadingCards n={6} h={176} /> : (
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 vx-stagger">
            {kits.data.map((k) => (
              <li key={k.id}>
                <button type="button" className="wk-choice h-full w-full" onClick={() => choose(k)} data-testid={`kit-${k.id}`} aria-label={t("kitAria", { name: k.name, description: k.description })}>
                  <span className="tile"><Glyph name={kitGlyph(k.id)} /></span>
                  <span className="mt-1 font-medium">{k.name}</span>
                  <span className="text-xs text-faint-text">{k.who}</span>
                  <span className="text-fs-13 text-muted">{k.description}</span>
                  <span className="mt-auto pt-2 text-xs text-muted"><Glyph name="chart" className="me-1 inline size-3.5 align-[-2px]" />{k.proofMetric}</span>
                </button>
              </li>
            ))}
            <li>
              <button type="button" className="wk-choice h-full w-full border-dashed" onClick={() => choose("scratch")} data-testid="kit-scratch">
                <span className="tile"><Glyph name="plus" /></span>
                <span className="mt-1 font-medium">{t("scratch")}</span>
                <span className="text-fs-13 text-muted">{t("scratchBody")}</span>
              </button>
            </li>
          </ul>
        )}
      </Page>
    );
  }

  const k = kit === "scratch" ? null : kit;
  return (
    <Page narrow>
      <button type="button" className="btn btn-ghost btn-sm page-back mb-3" onClick={() => setKit(null)}><Glyph name="back" className="size-4 rtl:-scale-x-100" />{t("allKits")}</button>
      <Head title={k ? t("setUp", { name: k.name }) : t("title")} lede={k ? k.description : t("describeJob")} />
      <ol className="mb-6 flex gap-1.5" aria-label={t("stepsLabel")}>
        {STEPS.map((s, i) => (
          <li key={s} className="min-w-0 flex-1">
            <button type="button" className="block w-full text-start" onClick={() => { if (i < step || validate(step)) setStep(i); }} aria-current={i === step ? "step" : undefined}>
              <span className={cx("block h-[3px] rounded-full transition-colors", i < step ? "bg-[var(--fill)]" : i === step ? "bg-accent" : "bg-[var(--pressed)]")} />
              <span className={cx("mt-2 hidden truncate text-xs sm:block", i === step ? "font-medium text-text" : "text-muted")}>{t(`steps.${s}`)}</span>
            </button>
          </li>
        ))}
      </ol>
      <p className="text-xs font-medium text-faint-text mb-3 sm:hidden">{t("stepOf", { n: step + 1, total: STEPS.length, name: t(`steps.${STEPS[step]!}`) })}</p>

      <div className="card p-4" style={{ minHeight: 260 }}>
        {step === 0 && <>
          <Field label={t("fields.name")} htmlFor="tm-name" error={errors.name} help={t("fields.nameHelp")}>
            <input id="tm-name" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} aria-invalid={!!errors.name} autoFocus />
          </Field>
          <Field label={t("fields.summary")} htmlFor="tm-summary" help={t("fields.summaryHelp")}>
            <input id="tm-summary" className="input" value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={400} />
          </Field>
          <Field label={t("fields.job")} htmlFor="tm-job" error={errors.job} help={t("fields.jobHelp")}>
            <textarea id="tm-job" className="textarea" rows={5} value={job} onChange={(e) => setJob(e.target.value)} aria-invalid={!!errors.job} />
          </Field>
        </>}
        {step === 1 && (
          <Field label={t("fields.owner")} htmlFor="tm-owner" help={t("fields.ownerHelp")}>
            <select id="tm-owner" className="select" value={owner} onChange={(e) => setOwner(e.target.value)}>
              {!people.some((p) => p.userId === myId) && <option value={myId}>{t("me")}</option>}
              {people.map((p) => <option key={p.userId} value={p.userId}>{p.userId === myId ? t("nameMe", { name: p.name }) : p.name}</option>)}
            </select>
          </Field>
        )}
        {step === 2 && (
          <fieldset>
            <legend className="label">{t("spacesLegend")}</legend>
            <p className="field-help mb-3 !mt-0">{t("spacesHelp")}</p>
            {!spaces.data ? <div className="skel h-32" /> : (
              <SpacePicker spaces={spaces.data} selected={spaceIds} onChange={setSpaceIds} ownerCan={ownerCan} refused={noAccess} onUnrefuse={(id) => setNoAccess((x) => x.filter((n) => n !== id))} />
            )}
            <p className="field-help mt-3">{t("spacesPrivateNote")}</p>
            {k && k.requiredConnections.length > 0 && <ConnectionsNote kit={k} />}
          </fieldset>
        )}
        {step === 3 && (
          <Field label={t("fields.budget")} htmlFor="tm-budget" error={errors.budget} help={t("fields.budgetHelp")}>
            <div className="relative max-w-[200px]">
              <span className="pointer-events-none absolute start-3.5 top-1/2 -translate-y-1/2 text-muted">$</span>
              <input id="tm-budget" className="input tabular-nums !ps-7" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} aria-invalid={!!errors.budget} />
            </div>
          </Field>
        )}
        {step === 4 && (
          <div className="space-y-4">
            <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[140px_minmax(0,1fr)]">
              <dt className="text-muted">{t("fields.name")}</dt><dd className="font-medium">{name}</dd>
              <dt className="text-muted">{t("fields.owner")}</dt><dd>{owner === myId ? t("you") : people.find((p) => p.userId === owner)?.name ?? "—"}</dd>
              <dt className="text-muted">{t("steps.spaces")}</dt><dd>{spaceIds.length ? spaceIds.map((id) => spaces.data?.find((s) => s.id === id)?.name).filter(Boolean).join(", ") : t("noneYet")}</dd>
              <dt className="text-muted">{t("steps.budget")}</dt><dd className="tabular-nums">{t("perMonth", { amount: money(budgetCents) })}</dd>
              {k && <><dt className="text-muted">{t("tools")}</dt><dd className="flex flex-wrap gap-1.5">{k.agentTemplate.tools.map((tool) => <span key={tool} className="badge font-mono text-fs-13">{tool}</span>)}</dd></>}
            </dl>
            {k && k.requiredConnections.length > 0 && <ConnectionsNote kit={k} />}
            <div className="banner"><Glyph name="eye" /><span>{t.rich("shadowNotice", { b: (c) => <strong className="font-medium text-text">{c}</strong> })}</span></div>
            {failed && <ErrorState error={failed} />}
          </div>
        )}
      </div>

      <div className="mt-5 flex flex-wrap justify-between gap-2">
        <Btn kind="ghost" icon="back" onClick={() => (step === 0 ? setKit(null) : setStep(step - 1))}>{common("back")}</Btn>
        {step < STEPS.length - 1
          ? <Btn kind="primary" onClick={next}>{common("next")}</Btn>
          : <Btn kind="primary" icon="eye" busy={busy} onClick={create} data-testid="create-teammate">{t("create", { name: displayName })}</Btn>}
      </div>
    </Page>
  );
}

function ConnectionsNote({ kit }: { kit: StarterKit }) {
  const t = useT("app.work.teammates.new");
  const locale = useLocale();
  const or = new Intl.ListFormat(locale, { type: "disjunction" });
  return (
    <div className="banner mt-4"><Glyph name="link" />
      <span>{t("worksBest", { list: (() => { const seen = new Set<string>(); return kitConnections(kit).map((c) => or.format(c.providers.filter((p) => !seen.has(p) && !!seen.add(p)).map((p) => PROVIDER[p]?.label ?? p))).filter(Boolean).join(", "); })() })}</span>
    </div>
  );
}
