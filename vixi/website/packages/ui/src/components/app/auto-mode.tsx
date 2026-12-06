"use client";
// Settings → Auto mode (docs/AUTO-MODE.md): the risky actions Vixi may do without asking while a chat is on Auto.
import { useState, type ReactNode } from "react";
import { alwaysAsks, AUTO_ACTION_INFO, type AutoAction, type AutoAllow, type Settings } from "@hermes/protocol";
import { allowedCount, currentAutoAllow, saveAutoAllow, switchState, withAction, withAll, type ConfirmMethod } from "../../lib/auto-allow";
import { errorMessage } from "../../lib/hermes";
import { brandCopy } from "../../lib/format";
import { useT } from "../i18n/provider";
import { ErrorBox, Toggle } from "../ui";
import { useApp } from "./app-root";
import { AutoAllowConfirm, useAutoAllowApi } from "./auto-allow-confirm";
import { Icon } from "./icons";
import { Row, Rows, Section } from "./pages-ui";

export function AutoModeCard() {
  const t = useT("app.settings.autoMode");
  const ux = useT("app.pagesUx");
  const { client, settings, setSettings, toast, instance } = useApp();
  const saved = currentAutoAllow(settings);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A change that allows something new and needs the person to confirm it's them (AutoAllowConfirm).
  const [pending, setPending] = useState<{ next: AutoAllow; methods: ConfirmMethod[] } | null>(null);
  const api = useAutoAllowApi();

  function applySaved(s: Settings) {
    setSettings(s);
    // Asleep or in line: it reads Settings when it starts (the edge would only answer 429).
    if (instance.status === "running") void client.refreshInstanceSettings().catch(() => undefined);
    toast(t("saved"), "success");
  }

  async function save(next: AutoAllow): Promise<void> {
    setBusy(true); setError(null);
    try {
      const r = await saveAutoAllow(api, saved, next);
      if (r.ok) applySaved(r.settings);
      else if ("confirm" in r) setPending({ next, methods: r.methods });
      else setError(errorMessage(r.error));
    } finally { setBusy(false); }
  }

  const count = allowedCount(saved);
  const everyday = AUTO_ACTION_INFO.filter((i) => !i.dangerous);
  const risky = AUTO_ACTION_INFO.filter((i) => i.dangerous);
  const onChange = (k: AutoAction, v: boolean) => void save(withAction(saved, k, v));
  return (
    <Section id="auto-mode" title={t("title")} info={<><span className="block">{t("description")}</span><span className="mt-2 block" data-testid="auto-all-about"><span className="block font-medium text-text">{t("all")}</span>{t("allHint")}</span></>}>
      {error && <div className="mb-3"><ErrorBox>{error}</ErrorBox></div>}
      <div className="pg-stack" data-testid="auto-mode">
        <Rows>
          <Row
            title={<span className="flex flex-wrap items-center gap-2">{t("all")}{saved.all && <span className="badge badge-warn vx-pop">{t("allOn")}</span>}</span>}
            htmlFor="auto-all"
            detail={ux("autoAll")}
          >
            <Toggle id="auto-all" label={t("all")} checked={saved.all} disabled={busy} onChange={(v) => void save(withAll(saved, v))} />
          </Row>
        </Rows>
        <AutoGroup id="everyday" title={t("groupEveryday")} items={everyday} saved={saved} busy={busy} onChange={onChange} />
        <AutoGroup id="risky" title={t("groupRisky")} items={risky} saved={saved} busy={busy} onChange={onChange} />
      </div>
      <p className="note pg-section-note" data-testid="auto-mode-summary">
        <Icon name="shield" className="" />
        <span>{settings.reviewMode === "auto" ? t("summaryAuto", { count }) : t("summaryNotAuto", { count })}</span>
      </p>

      <AutoAllowConfirm pending={pending?.next ?? null} prev={saved} methods={pending?.methods ?? []} onClose={() => setPending(null)} onSaved={(s) => { applySaved(s); setPending(null); }} />
    </Section>
  );
}

/** One expandable group of Auto-mode switches: the header shows how many are on; the rows slide open. */
function AutoGroup({ id, title, items, saved, busy, onChange }: {
  id: string; title: string; items: readonly (typeof AUTO_ACTION_INFO)[number][]; saved: AutoAllow; busy: boolean; onChange: (k: AutoAction, v: boolean) => void;
}) {
  const t = useT("app.settings.autoMode");
  const [open, setOpen] = useState(false);
  const on = items.filter((i) => switchState(saved, i.key).checked).length;
  const body: ReactNode = items.map((i) => {
    const s = switchState(saved, i.key);
    const label = t(`actions.${i.key}.label`);
    return (
      <Row
        key={i.key}
        htmlFor={`auto-${i.key}`}
        title={<span className="flex flex-wrap items-center gap-2">{label}{alwaysAsks(i.key)
          ? <span className="badge" data-testid={`auto-always-asks-${i.key}`}>{t("alwaysAsks")}</span>
          : i.dangerous && <span className="badge badge-danger" data-testid={`auto-risky-${i.key}`}>{t("risky")}</span>}</span>}
        detail={brandCopy(t(`actions.${i.key}.description`))}
      >
        <Toggle id={`auto-${i.key}`} label={label} checked={s.checked} disabled={busy || s.disabled} onChange={(v) => onChange(i.key as AutoAction, v)} />
      </Row>
    );
  });
  return (
    <Rows data-testid={`auto-group-${id}`}>
      <button type="button" aria-expanded={open} aria-controls={`auto-g-${id}`} onClick={() => setOpen((o) => !o)} className="group-row">
        <span className="pg-row-text"><span className="group-title">{title}</span></span>
        <span className="group-value tabular-nums">{t("groupCount", { on, total: items.filter((i) => !alwaysAsks(i.key)).length })}</span>
        <Icon name="chevron-down" className="st-caret" />
      </button>
      <div id={`auto-g-${id}`} className="vx-collapse st-sub" data-open={open}>
        <div inert={!open}>{body}</div>
      </div>
    </Rows>
  );
}
