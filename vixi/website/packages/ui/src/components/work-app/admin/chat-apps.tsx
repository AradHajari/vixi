"use client";
// Admin › Microsoft Teams and Admin › Google Chat: connect the Vixi AI for Work app for the org, see its status, remove it.
// Teams: Microsoft's admin-consent page maps the Microsoft 365 tenant to the org. Google Chat: the org's verified
// domains are mapped, then a Workspace admin installs the app from the Marketplace listing.
import { openSafe } from "../../../lib/safe-open";
import { useEffect } from "react";
import type { ChatIntegrationView } from "@hermes/client";
import { Glyph } from "../glyphs";
import { Btn, BtnLink, EmptyState, ErrorState, Pill, ago, useAction, useLoad } from "../kit";
import { useT } from "../../i18n/provider";
import { useWork } from "../org";

type Platform = "teams" | "gchat";
const COPY: Record<Platform, { label: string; glyph: string }> = {
  teams: { label: "Microsoft Teams", glyph: "users" },
  gchat: { label: "Google Chat", glyph: "chat" },
};

function ChatAppSection({ platform }: { platform: Platform }) {
  const t = useT("app.work.admin.chatApps");
  const { client, toast, can } = useWork();
  const c = COPY[platform];
  const state = useLoad(() => (platform === "teams" ? client.work.teamsIntegration() : client.work.gchatIntegration()), [client, platform]);
  const { busy, run } = useAction();
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get(platform);
    if (q === "installed") toast(t("connectedToast", { label: c.label }), "success");
    else if (q === "error") toast(t("errorToast", { label: c.label }), "error");
  }, [toast, platform, c.label, t]);
  const d = state.data;
  if (state.error && !d) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (!d) return <div className="skel h-[160px] rounded-2xl" aria-busy="true" aria-label={t("loading")} />;
  if (!d.configured) return <EmptyState icon={c.glyph} title={t("unavailable.title", { label: c.label })}>{t("unavailable.body", { label: c.label })}</EmptyState>;
  const active = d.install?.status === "active";
  const install = () => run("install", async () => {
    const { url } = platform === "teams" ? await client.work.teamsInstallUrl() : await client.work.gchatInstallUrl();
    openSafe(url);
    setTimeout(() => void state.reload(), 1500);
  }, (m) => toast(m, "error"));
  const remove = () => run("remove", async () => {
    if (platform === "teams") await client.work.disconnectTeams(); else await client.work.disconnectGchat();
    toast(t("removedToast", { label: c.label }));
    await state.reload();
  }, (m) => toast(m, "error"));
  return (
    <div className="flex flex-col gap-4">
      <div className="card p-4 flex flex-wrap items-center gap-4" data-testid={`${platform}-integration`}>
        <span className="tile tile-lg"><Glyph name={c.glyph} /></span>
        <div className="min-w-0 flex-1 basis-[240px]">
          <p className="font-medium">{active ? (d.install!.installedAt ? t("connectedAgo", { when: ago(d.install!.installedAt) }) : t("connected")) : t("notConnected")}</p>
          <p className="text-fs-13 text-muted">{active ? (platform === "teams" ? t("teams.active", { tenant: d.install!.externalId }) : t("gchat.active", { domains: d.install!.domains.join(", ") })) : d.install ? t("removedReason", { reason: d.install.disabledReason ?? t("disconnected") }) : t(`${platform}.idle`)}</p>
        </div>
        {active
          ? <><Pill tone="ok" icon="check">{t("active")}</Pill>{can("org.manage") && <Btn kind="ghost" busy={busy === "remove"} onClick={remove}>{t("remove")}</Btn>}</>
          : can("org.manage") && <Btn kind="primary" icon="plus" busy={busy === "install"} onClick={install}>{t(`${platform}.add`)}</Btn>}
      </div>
      {platform === "gchat" && !active && (
        <p className="banner"><Glyph name="info" /><span>{t.rich("gchat.needsDomain", { link: (x) => <BtnLink href="/app/work/admin/domains" size="sm" kind="ghost">{x}</BtnLink> })}</span></p>
      )}
    </div>
  );
}

export const TeamsSection = () => <ChatAppSection platform="teams" />;
export const GChatSection = () => <ChatAppSection platform="gchat" />;
