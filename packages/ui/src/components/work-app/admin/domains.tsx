"use client";
// Admin › Domains: add, verify with a DNS TXT record, auto-join.
import { useState } from "react";
import type { OrgDomain } from "@hermes/client";
import { Glyph } from "../glyphs";
import { Btn, CopyField, EmptyState, ErrorState, Field, LoadingRows, Pill, Section, ago, useAction, useLoad } from "../kit";
import { useT } from "../../i18n/provider";
import { useWork } from "../org";

export function DomainsSection() {
  const t = useT("app.work.admin.domains");
  const { client, toast } = useWork();
  const state = useLoad(() => client.work.domains(), [client]);
  const [domain, setDomain] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [checkErrors, setCheckErrors] = useState<Record<string, string>>({});
  const { busy, run } = useAction();

  const add = () => {
    const v = domain.trim().toLowerCase();
    if (!/^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(v)) { setAddError(t("invalid")); return; }
    setAddError(null);
    void run("add", async () => { await client.work.addDomain(v); setDomain(""); toast(t("added", { domain: v }), "success"); await state.reload(); }, (m) => setAddError(m));
  };
  const check = (d: OrgDomain) => run(`v-${d.domain}`, async () => {
    const r = await client.work.verifyDomain(d.domain);
    setCheckErrors((e) => { const n = { ...e }; delete n[d.domain]; return n; });
    if (r.verifiedAt) toast(t("verifiedToast", { domain: d.domain }), "success");
    await state.reload();
  }, (m) => setCheckErrors((x) => ({ ...x, [d.domain]: m })));

  return (
    <>
      <Section title={t("title")} sub={t("sub")}>
        {state.error && !state.data ? <ErrorState error={state.error} onRetry={state.reload} /> : !state.data ? <LoadingRows n={2} /> : state.data.length === 0 ? (
          <EmptyState icon="globe" title={t("empty.title")}>{t("empty.body")}</EmptyState>
        ) : (
          <ul className="space-y-3">
            {state.data.map((d) => (
              <li key={d.domain} className="card p-4" data-testid="domain-row">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="tile"><Glyph name="globe" /></span>
                    <div className="min-w-0">
                      <p className="group-title truncate">{d.domain}</p>
                      <p className="group-detail">{d.verifiedAt ? t("verifiedAgo", { when: ago(d.verifiedAt) }) : t("waitingDns")} · {d.autoJoin ? t("autoJoinOn") : t("autoJoinOff")}</p>
                    </div>
                  </div>
                  {d.verifiedAt ? <Pill tone="ok" icon="check">{t("verified")}</Pill> : <Pill tone="warn">{t("notVerified")}</Pill>}
                </div>
                {!d.verifiedAt && (
                  <div className="mt-4 space-y-3 border-t border-border pt-4">
                    <p className="text-sm">{t("addRecord")}</p>
                    <dl className="grid gap-3 text-sm sm:grid-cols-[120px_minmax(0,1fr)]">
                      <dt className="text-muted">{t("record.type")}</dt><dd className="font-mono text-fs-13">TXT</dd>
                      <dt className="text-muted">{t("record.host")}</dt><dd className="font-mono text-fs-13">@ <span className="text-muted">{t("record.orDomain", { domain: d.domain })}</span></dd>
                      <dt className="text-muted">{t("record.value")}</dt><dd><CopyField value={d.txtRecord} label={t("record.valueLabel")} testid="txt-record" /></dd>
                    </dl>
                    {checkErrors[d.domain] && <p className="field-help text-danger-text" role="alert">{checkErrors[d.domain]}</p>}
                    <div className="flex flex-wrap items-center gap-3">
                      <Btn kind="primary" size="sm" icon="refresh" busy={busy === `v-${d.domain}`} onClick={() => void check(d)}>{t("checkNow")}</Btn>
                      <span className="field-help !mt-0">{t("dnsDelay")}</span>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={t("add.title")}>
        <form className="card p-4" onSubmit={(e) => { e.preventDefault(); add(); }}>
          <Field label={t("add.label")} htmlFor="dom-new" error={addError} help={t("add.help")}>
            <div className="flex flex-wrap gap-2">
              <input id="dom-new" className="input min-w-0 flex-1 basis-[200px]" placeholder={t("add.placeholder")} value={domain} onChange={(e) => setDomain(e.target.value)} aria-invalid={!!addError} autoCapitalize="off" spellCheck={false} />
              <Btn kind="primary" type="submit" busy={busy === "add"}>{t("add.button")}</Btn>
            </div>
          </Field>
        </form>
      </Section>
    </>
  );
}
