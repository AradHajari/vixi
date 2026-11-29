"use client";
// Admin › Slack: install the Vixi AI for Work Slack app for the workspace (OAuth), see its status, remove it.
import { openSafe } from "../../../lib/safe-open";
import { useEffect } from "react";
import { Glyph } from "../glyphs";
import { Btn, EmptyState, ErrorState, Pill, ago, useAction, useLoad } from "../kit";
import { useT } from "../../i18n/provider";
import { useWork } from "../org";

export function SlackSection() {
  const t = useT("app.work.admin.slack");
  const { client, toast } = useWork();
  const state = useLoad(() => client.work.slackIntegration(), [client]);
  const { busy, run } = useAction();
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("slack");
    if (q === "installed") toast(t("connectedToast"), "success");
    else if (q === "error") toast(t("errorToast"), "error");
  }, [toast, t]);
  const d = state.data;
  if (state.error && !d) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (!d) return <div className="skel h-[160px] rounded-2xl" aria-busy="true" aria-label={t("loading")} />;
  const active = d.install?.status === "active";
  const install = () => run("install", async () => { const { url } = await client.work.slackInstallUrl(); openSafe(url); setTimeout(() => void state.reload(), 1500); }, (m) => toast(m, "error"));
  if (!d.configured) return <EmptyState icon="chat" title={t("unavailable.title")}>{t("unavailable.body")}</EmptyState>;
  return (
    <div className="card p-4 flex flex-wrap items-center gap-4" data-testid="slack-integration">
      <span className="tile tile-lg"><Glyph name="hash" /></span>
      <div className="min-w-0 flex-1 basis-[240px]">
        <p className="font-medium">{active ? t("connectedTo", { team: d.install!.teamName ?? d.install!.teamId }) : t("notConnected")}</p>
        <p className="text-fs-13 text-muted">{active ? t("installed", { when: ago(d.install!.installedAt) }) : d.install ? t("removedReason", { reason: d.install.disabledReason ?? t("disconnected") }) : t("idle")}</p>
      </div>
      {active ? <><Pill tone="ok" icon="check">{t("active")}</Pill><Btn kind="ghost" busy={busy === "remove"} onClick={() => run("remove", async () => { await client.work.disconnectSlack(); toast(t("removedToast")); await state.reload(); }, (m) => toast(m, "error"))}>{t("remove")}</Btn></>
        : <Btn kind="primary" icon="plus" busy={busy === "install"} onClick={install}>{t("add")}</Btn>}
    </div>
  );
}
