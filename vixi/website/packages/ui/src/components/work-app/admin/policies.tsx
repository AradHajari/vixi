"use client";
// Admin › Policies: per org / role / teammate: approval mode ceiling, deny list, always-ask list, browser domains.
import { useEffect, useMemo, useState } from "react";
import type { AgentDto as Agent, PolicyDto as Policy, PolicyRulesInput as OrgPolicyRules } from "@hermes/client";

type WorkApprovalMode = "manual" | "smart" | "auto";
import { cx } from "../../ui";
import { Glyph } from "../glyphs";
import { Btn, ErrorState, LoadingRows, Pill, Section, ago, useAction, useLoad } from "../kit";
import { useT } from "../../i18n/provider";
import { useWork } from "../org";

const MODES: WorkApprovalMode[] = ["manual", "smart", "auto"];
const ORDER: WorkApprovalMode[] = ["manual", "smart", "auto"];
const ROLES = ["admin", "member", "guest", "viewer"] as const;
interface Scope { scope: Policy["scope"]; scopeId: string | null; name: string; sub: string }

export function PoliciesSection() {
  const t = useT("app.work.admin.policies");
  const { client } = useWork();
  const state = useLoad(async () => {
    const [policies, agents] = await Promise.all([client.work.policies(), client.work.agents().catch(() => [] as Agent[])]);
    return { policies, agents: agents.filter((a) => a.stage !== "retired") };
  }, [client]);
  const [sel, setSel] = useState<string>("org:");
  const d = state.data;
  const scopes: Scope[] = useMemo(() => [
    { scope: "org", scopeId: null, name: t("scopes.org"), sub: t("scopes.orgSub") },
    ...ROLES.map((r) => ({ scope: "role" as const, scopeId: r, name: t(`scopes.roles.${r}`), sub: t("scopes.role") })),
    ...(d?.agents ?? []).map((a) => ({ scope: "agent" as const, scopeId: a.id, name: a.name, sub: t("scopes.agent") })),
  ], [d, t]);
  if (state.error && !d) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (!d) return <LoadingRows n={4} />;
  const current = scopes.find((s) => `${s.scope}:${s.scopeId ?? ""}` === sel) ?? scopes[0]!;
  const find = (s: Scope) => d.policies.find((p) => p.scope === s.scope && (p.scopeId ?? null) === s.scopeId) ?? null;
  const orgMode = find(scopes[0]!)?.rules.mode ?? "smart";
  return (
    <div className="grid gap-6 xl:grid-cols-[220px_minmax(0,1fr)] xl:items-start">
      <nav aria-label={t("scopesLabel")}>
        <label className="xl:hidden"><span className="label">{t("policyFor")}</span>
          <select className="select" value={sel} onChange={(e) => setSel(e.target.value)}>
            {scopes.map((s) => <option key={`${s.scope}:${s.scopeId ?? ""}`} value={`${s.scope}:${s.scopeId ?? ""}`}>{s.name}</option>)}
          </select>
        </label>
        <ul className="-ms-2.5 hidden space-y-0.5 xl:block">
          {scopes.map((s) => {
            const k = `${s.scope}:${s.scopeId ?? ""}`;
            const has = !!find(s);
            return (
              <li key={k}>
                <button type="button" onClick={() => setSel(k)} aria-current={k === sel ? "true" : undefined}
                  className={cx("menu-item", k === sel && "bg-[var(--hover)]")}>
                  <span className="min-w-0 flex-1"><span className="block truncate">{s.name}</span><span className="menu-hint">{s.sub}{!has && s.scope !== "org" ? ` · ${t("inherits")}` : ""}</span></span>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
      <PolicyEditor key={sel} scope={current} agent={d.agents.find((a) => a.id === current.scopeId) ?? null} policy={find(current)} orgMode={orgMode} onAgentSaved={(a) => state.setData((x) => ({ ...x!, agents: x!.agents.map((y) => (y.id === a.id ? a : y)) }))} onSaved={(p) => state.setData((x) => ({ ...x!, policies: [...x!.policies.filter((y) => !(y.scope === p.scope && (y.scopeId ?? null) === (p.scopeId ?? null))), p] }))} />
    </div>
  );
}

function PolicyEditor({ scope, agent, policy, orgMode, onSaved, onAgentSaved }: { scope: Scope; agent: Agent | null; policy: Policy | null; orgMode: WorkApprovalMode; onSaved: (p: Policy) => void; onAgentSaved: (a: Agent) => void }) {
  const t = useT("app.work.admin.policies");
  const domainError = (d: string) => /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(d) ? null : t("validate.domain");
  const { client, toast, who } = useWork();
  const [rules, setRules] = useState<OrgPolicyRules>(policy?.rules ?? {});
  const [domains, setDomains] = useState(agent?.browserDomains ?? { allow: [], deny: [] });
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useAction();
  useEffect(() => { setRules(policy?.rules ?? {}); }, [policy]);
  const isOrg = scope.scope === "org";
  const clean = (r: OrgPolicyRules): OrgPolicyRules => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined)) as OrgPolicyRules;
  const save = () => { setError(null); void run("save", async () => {
    const p = await client.work.savePolicy({ scope: scope.scope, scopeId: scope.scopeId, rules: clean(rules) });
    onSaved(p);
    if (agent && (domains.allow.join() !== agent.browserDomains.allow.join() || domains.deny.join() !== agent.browserDomains.deny.join())) onAgentSaved(await client.work.updateAgent(agent.id, { browserDomains: domains }));
    toast(t("saved", { name: scope.name }), "success");
  }, (m) => setError(m)); };
  const mode = rules.mode;
  return (
    <div className="min-w-0 space-y-4" data-testid="policy-editor">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-fs-15 font-semibold tracking-tight">{scope.name}</h2>
          <p className="text-fs-13 text-muted">{policy?.updatedAt ? (policy.updatedBy ? t("changedBy", { when: ago(policy.updatedAt), name: who(policy.updatedBy) }) : t("changed", { when: ago(policy.updatedAt) })) : isOrg ? t("defaults") : t("inheritsOrg")}</p>
        </div>
        {!policy && !isOrg && <Pill>{t("inheritsOrg")}</Pill>}
      </div>

      <Section title={t("mode.title")} sub={isOrg ? t("mode.subOrg") : t("mode.subScope", { mode: t(`mode.options.${orgMode}.label`) })}>
        <div role="radiogroup" aria-label={t("mode.title")} className="grid gap-2 sm:grid-cols-3">
          {MODES.map((m) => {
            const tooLoose = !isOrg && ORDER.indexOf(m) > ORDER.indexOf(orgMode);
            const checked = (mode ?? (isOrg ? "smart" : undefined)) === m;
            return (
              <button key={m} type="button" role="radio" aria-checked={checked} disabled={tooLoose} className="wk-choice"
                onClick={() => setRules((r) => ({ ...r, mode: m }))} title={tooLoose ? t("mode.tooLoose") : undefined}>
                <span className="wk-check"><Glyph name="check" /></span>
                <span className="pe-6 text-sm font-medium">{t(`mode.options.${m}.label`)}</span>
                <span className="text-fs-13 text-muted !text-fs-13">{t(`mode.options.${m}.desc`)}</span>
              </button>
            );
          })}
        </div>
        {!isOrg && mode && <button type="button" className="mt-2 text-sm text-muted underline" onClick={() => setRules((r) => { const n = { ...r }; delete n.mode; return n; })}>{t("mode.useOrg")}</button>}
      </Section>

      <ListEditor title={t("deny.title")} sub={t("deny.sub")} id="deny" placeholder="gmail.delete*" values={rules.deny ?? []} onChange={(v) => setRules((r) => ({ ...r, deny: v }))} validate={(v) => /^[a-z0-9_*.-]+$/i.test(v) ? null : t("validate.tool")} />
      <ListEditor title={t("approve.title")} sub={t("approve.sub")} id="approve" placeholder="quickbooks.pay_bill" values={rules.approve ?? []} onChange={(v) => setRules((r) => ({ ...r, approve: v }))} validate={(v) => /^[a-z0-9_*.-]+$/i.test(v) ? null : t("validate.tool")} />
      {(scope.scope === "agent" || scope.scope === "workflow") && (
        <ListEditor title={t("tools.title")} sub={t("tools.sub")} id="tools" placeholder="hubspot.*" values={rules.tools ?? []}
          onChange={(v) => setRules((r) => ({ ...r, tools: v.length ? v : undefined }))} validate={(v) => /^[a-z0-9_*.:-]+$/i.test(v) ? null : t("validate.toolAllow")} />
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="card p-4">
          <label htmlFor="pol-max" className="text-sm font-medium">{t("maxRisk.title")}</label>
          <p className="text-fs-13 text-muted mt-0.5">{t("maxRisk.sub")}</p>
          <select id="pol-max" className="select mt-3" value={rules.maxScore ?? ""} onChange={(e) => setRules((r) => ({ ...r, maxScore: e.target.value === "" ? undefined : Number(e.target.value) }))}>
            <option value="">{t("maxRisk.none")}</option><option value="0">{t("maxRisk.readOnly")}</option><option value="1">{t("maxRisk.low")}</option><option value="2">{t("maxRisk.medium")}</option><option value="3">{t("maxRisk.high")}</option>
          </select>
        </div>
        <div className="card p-4">
          <label htmlFor="pol-ttl" className="text-sm font-medium">{t("ttl.title")}</label>
          <p className="text-fs-13 text-muted mt-0.5">{t("ttl.sub")}</p>
          <select id="pol-ttl" className="select mt-3" value={rules.approvalTtlHours ?? ""} onChange={(e) => setRules((r) => ({ ...r, approvalTtlHours: e.target.value === "" ? undefined : Number(e.target.value) }))}>
            <option value="">{isOrg ? t("ttl.default") : t("ttl.inherit")}</option><option value="4">{t("ttl.h4")}</option><option value="24">{t("ttl.h24")}</option><option value="72">{t("ttl.d3")}</option><option value="168">{t("ttl.w1")}</option>
          </select>
        </div>
      </div>
      {agent && (
        <div className="grid gap-4 md:grid-cols-2">
          <ListEditor title={t("browser.allowTitle")} sub={t("browser.allowSub", { name: agent.name })} id="ballow" placeholder="vanta.com" values={domains.allow}
            onChange={(v) => setDomains((d) => ({ ...d, allow: v }))} validate={domainError} />
          <ListEditor title={t("browser.denyTitle")} id="bdeny" placeholder="*.example.com" values={domains.deny}
            onChange={(v) => setDomains((d) => ({ ...d, deny: v }))} validate={domainError} />
        </div>
      )}
      {error && <p className="error-box" role="alert">{error}</p>}
      <div className="flex justify-end"><Btn kind="primary" busy={busy === "save"} onClick={save}>{t("save")}</Btn></div>
    </div>
  );
}

function ListEditor({ title, sub, id, placeholder, values, onChange, validate }: { title: string; sub?: string; id: string; placeholder: string; values: string[]; onChange: (v: string[]) => void; validate: (v: string) => string | null }) {
  const t = useT("app.work.admin.policies");
  const c = useT("app.common");
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const add = () => {
    const v = text.trim();
    if (!v) return;
    const e = validate(v);
    if (e) { setErr(e); return; }
    if (!values.includes(v)) onChange([...values, v]);
    setText(""); setErr(null);
  };
  return (
    <div className="card p-4">
      <label htmlFor={`pol-${id}`} className="text-sm font-medium">{title}</label>
      {sub && <p className="text-fs-13 text-muted mt-0.5">{sub}</p>}
      <ul className="mt-3 flex min-h-[26px] flex-wrap gap-1.5" aria-label={title}>
        {values.length === 0 && <li className="text-sm text-faint-text">{c("none")}</li>}
        {values.map((v) => (
          <li key={v} className="badge !h-7 !pe-1 font-mono">
            {v}
            <button type="button" className="grid size-5 place-items-center rounded-full hover:bg-[var(--pressed)]" aria-label={t("removeItem", { item: v })} title={t("removeItem", { item: v })} onClick={() => onChange(values.filter((x) => x !== v))}><Glyph name="x" className="size-3" /></button>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex gap-2">
        <input id={`pol-${id}`} className="input min-w-0 flex-1 font-mono" placeholder={placeholder} value={text} aria-invalid={!!err}
          onChange={(e) => { setText(e.target.value); setErr(null); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} autoCapitalize="off" spellCheck={false} />
        <Btn size="sm" onClick={add} className="self-center">{c("add")}</Btn>
      </div>
      {err && <p className="field-help text-danger-text" role="alert">{err}</p>}
    </div>
  );
}
