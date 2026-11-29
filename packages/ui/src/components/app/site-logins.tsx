"use client";
// Saved site logins (QA-160): every site Vixi can sign in to for the user and how (password, or the user's own Google / Apple
// sign-in kept as a browser session), with a re-sign-in and a remove action. Never shows a secret.
import { useCallback, useEffect, useState } from "react";
import { SOCIAL_PROVIDER_NAMES, isSocialProvider, type SiteLoginRow } from "@hermes/protocol";
import { errorMessage } from "../../lib/hermes";
import { useT } from "../i18n/provider";
import { useRouter } from "../../platform/router";
import { ErrorBox, Modal, Spinner } from "../ui";
import { useApp } from "./app-root";
import { Icon } from "./icons";
import { RowsSkeleton } from "./pages-ui";
import { SocialLogo } from "./social-logo";

export function SiteLoginsModal({ open, onClose, onAdd }: { open: boolean; onClose: () => void; onAdd: () => void }) {
  const t = useT("app.connections.siteLogins");
  const { client, toast, bumpConnections } = useApp();
  const router = useRouter();
  const [rows, setRows] = useState<SiteLoginRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setRows(await client.siteLogins()); setError(null); } catch (e) { setError(errorMessage(e)); }
  }, [client]);
  useEffect(() => { if (open) void load(); }, [open, load]);

  const methodLabel = (r: SiteLoginRow) => r.method === "password" ? t("methodPassword") : isSocialProvider(r.method) ? t("methodSocial", { provider: SOCIAL_PROVIDER_NAMES[r.method] }) : t("methodBrowser");
  async function remove(r: SiteLoginRow) {
    setBusy(r.id);
    try { await client.removeSiteLogin(r.id); toast(t("removed", { site: r.site }), "success"); bumpConnections(); await load(); }
    catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }
  // A new sign-in is done by the user in the browser view: Vixi opens the site and hands the page over.
  const signInAgain = (r: SiteLoginRow) => { onClose(); router.push(`/app?q=${encodeURIComponent(t("signInAgainPrompt", { site: r.site }))}`); };

  return (
    <Modal open={open} onClose={onClose} title={t("title")} description={t("description")}
      footer={<><button type="button" className="btn btn-ghost" onClick={onClose}>{t("close")}</button><button type="button" className="btn btn-primary" data-testid="site-logins-add" onClick={onAdd}>{t("add")}</button></>}>
      <div data-testid="site-logins">
        {rows === null && !error && <RowsSkeleton rows={2} />}
        {error && <ErrorBox onRetry={load}>{error}</ErrorBox>}
        {rows?.length === 0 && (
          <div className="group" role="status">
            <div className="group-row"><span aria-hidden className="tile"><Icon name="key" /></span><span className="pg-row-text"><span className="group-detail">{t("empty")}</span></span></div>
          </div>
        )}
        {!!rows?.length && (
          <div className="group vx-fade">
            {rows.map((r) => (
              <div key={r.id} data-testid={`site-login-${r.site}`} data-method={r.method} className="group-row cn-row">
                <span aria-hidden className="tile cn-icon">{isSocialProvider(r.method) ? <SocialLogo provider={r.method} className="" /> : r.site.replace(/^www\./, "").slice(0, 1)}</span>
                <span className="pg-row-text">
                  <span className="group-title truncate">{r.site}</span>
                  <span className="group-detail">{methodLabel(r)}</span>
                </span>
                <span className="pg-row-end">
                  {r.method !== "password" && <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => signInAgain(r)}>{t("signInAgain")}</button>}
                  <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => remove(r)} aria-label={t("removeLabel", { site: r.site })}>{busy === r.id ? <Spinner className="size-3" /> : t("remove")}</button>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
