"use client";
// Connect Shopify (start kind `shop_install`): the store address first, then one-tap install when this deployment has the
// Shopify app (the wait reuses the Connections OAuthDialog), or a custom-app Admin API token otherwise / on request.
import { useState, type FormEvent } from "react";
import type { Connection, ShopifyStore } from "@hermes/client";
import { getHost } from "../../platform/host";
import { safeOpenUrl } from "../../lib/safe-open";
import { errorMessage } from "../../lib/hermes";
import { adminAppsUrl, connectErrorAction, looksLikeAdminToken, shopInput } from "../../lib/shopify-connect";
import { useT } from "../i18n/provider";
import { ErrorBox, Modal, SecretInput, Spinner } from "../ui";
import { useApp } from "./app-root";
import { Icon } from "./icons";

export function ShopifyConnectDialog({ c, oauthConfigured, onClose, onInstall, onConnected }: {
  c: Connection;
  oauthConfigured: boolean;
  onClose: () => void;
  /** One-tap install started: `url` is Shopify's authorize page, `popup` the window it opened in (null = blocked). */
  onInstall: (url: string, popup: Window | null) => void;
  onConnected: (store: ShopifyStore) => void;
}) {
  const { client } = useApp();
  const t = useT("app.connections.shopify");
  const paste = useT("app.connections.paste");
  const common = useT("app.common");
  // Reconnecting: the card's account is the shop domain.
  const [shop, setShop] = useState(c.account ?? "");
  const [mode, setMode] = useState<"oauth" | "token">(oauthConfigured ? "oauth" : "token");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<null | "oauth" | "token">(null);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const input = shopInput(shop);
  const ok = input.kind === "ok";

  async function continueToShopify() {
    if (input.kind !== "ok" || busy) return;
    // Open the window synchronously at the click (before awaiting) so browsers don't block it.
    const popup = window.open("about:blank", "hermes-connect", "popup,width=520,height=700");
    setBusy("oauth"); setErr(null);
    try {
      const { url } = await client.shopify.connectStart(input.shop);
      const safe = safeOpenUrl(url);
      if (popup && !popup.closed) { if (safe) popup.location.href = safe; else popup.close(); }
      onInstall(url, safe ? popup : null);
    } catch (e) {
      popup?.close();
      if (connectErrorAction(e) === "use_token") { setMode("token"); setNotice(t("notConfigured")); }
      else setErr(errorMessage(e));
    } finally { setBusy(null); }
  }

  async function submitToken(e: FormEvent) {
    e.preventDefault();
    if (input.kind !== "ok" || !token.trim() || busy) return;
    setBusy("token"); setErr(null);
    try {
      const store = await client.shopify.connectToken({ shop: input.shop, token: token.trim() });
      setToken("");
      onConnected(store);
    } catch (e2) { setErr(errorMessage(e2)); } finally { setBusy(null); }
  }

  const tokenMode = mode === "token";
  return (
    <Modal
      open onClose={onClose} size="sm" title={paste("title", { name: c.name })} description={t("description")}
      footer={<>
        <button type="button" className="btn btn-ghost" onClick={onClose}>{common("cancel")}</button>
        {tokenMode ? (
          <button type="submit" form="shopify-form" className="btn btn-primary" disabled={!ok || !token.trim() || !!busy} data-testid="shopify-connect-store">
            {busy === "token" && <Spinner />}{t("connectStore")}
          </button>
        ) : (
          <button type="button" className="btn btn-primary" disabled={!ok || !!busy} onClick={() => void continueToShopify()} data-testid="shopify-continue">
            {busy === "oauth" && <Spinner />}{t("continue")}
          </button>
        )}
      </>}
    >
      <form id="shopify-form" onSubmit={submitToken} className="cn-flow" data-testid="shopify-connect" noValidate>
        <div>
          <label htmlFor="shopify-shop" className="label">{t("shopLabel")}</label>
          <input
            id="shopify-shop" className="input" value={shop} autoFocus={!c.account} data-autofocus={!c.account || undefined} inputMode="url" autoCapitalize="none" autoComplete="off"
            spellCheck={false} placeholder={t("shopPlaceholder")} aria-invalid={input.kind === "invalid" || undefined} aria-describedby="shopify-shop-hint"
            onChange={(e) => { setShop(e.target.value); setErr(null); }}
          />
          {/* The line keeps its height in every state, so typing never moves the dialog. */}
          <p id="shopify-shop-hint" aria-live="polite" className={input.kind === "invalid" ? "field-error flex min-h-[18px] items-center gap-1.5" : "field-help flex min-h-[18px] items-center gap-1.5"}>
            {input.kind === "ok" && <><Icon name="check" className="size-3.5 shrink-0 text-success" />{t("willConnect", { shop: input.shop })}</>}
            {input.kind === "invalid" && t("invalidShop")}
            {input.kind !== "ok" && input.kind !== "invalid" && !tokenMode && t("continueHint")}
          </p>
        </div>

        {!tokenMode ? (
          <p className="field-help !mt-0"><button type="button" className="link" onClick={() => { setMode("token"); setErr(null); }} data-testid="shopify-use-token">{t("useToken")}</button></p>
        ) : (
          <>
            {(!oauthConfigured || notice) && (
              <p className="text-fs-14 leading-5 text-muted" data-testid="shopify-token-intro">{notice ? `${notice} ` : ""}{t("tokenIntro")}</p>
            )}
            <button type="button" className="btn btn-secondary btn-block" disabled={!ok} onClick={() => { if (input.kind === "ok") void getHost().openExternal(adminAppsUrl(input.shop)); }}
              data-testid="shopify-open-admin">
              <Icon name="external" className="size-4" />{t("openAdmin")}
            </button>
            <div>
              <label htmlFor="shopify-token" className="label">{t("tokenLabel")}</label>
              <SecretInput id="shopify-token" value={token} onChange={(v) => { setToken(v); setErr(null); }} placeholder="shpat_…" />
              {token.trim() && !looksLikeAdminToken(token) && <p className="field-help">{t("tokenLooksOff")}</p>}
            </div>
            <p className="note"><Icon name="shield" className="" />{paste("vaultNote")}</p>
            {oauthConfigured && !notice && (
              <p className="field-help !mt-0"><button type="button" className="link" onClick={() => { setMode("oauth"); setNotice(null); setErr(null); }} data-testid="shopify-back-oauth">{t("backToOAuth")}</button></p>
            )}
          </>
        )}
        {err && <ErrorBox>{err}</ErrorBox>}
      </form>
    </Modal>
  );
}
