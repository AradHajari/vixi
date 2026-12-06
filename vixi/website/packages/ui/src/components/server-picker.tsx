"use client";
/**
 * Which server this app signs in to (installed apps only: `host.server`). Vixi Cloud by default; a self-hosted server is
 * looked up, checked, and shown by name before anything is trusted. The rules are in @hermes/client `server.ts`.
 */
import { parseServerAddress, ServerError, type DiscoveredServer, type ServerErrorCode } from "@hermes/client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { chooseServer } from "../lib/server-switch";
import { getHost, type Host } from "../platform/host";
import { Icon } from "./app/icons";
import "./app/pages.css";
import { useT } from "./i18n/provider";
import { Modal, Spinner } from "./ui";
import "./auth.css";

type Server = NonNullable<Host["server"]>;
/** A product name: not translated. */
const CLOUD = "Vixi Cloud";
const hostOf = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/.*$/, "");

/** The quiet line under the sign-in form. Nothing on the web, where the page's own server is the only one. */
export function ServerControl({ server = getHost().server }: { server?: Server }) {
  return server ? <Control server={server} /> : null;
}

function Control({ server }: { server: Server }) {
  const t = useT("app.selfHosted.server");
  const [open, setOpen] = useState(false);
  return (
    <div className="au-links">
      <button type="button" className="btn btn-ghost btn-sm" data-testid="server-control" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Icon name="globe" className="size-4" />
        <span>{t("label")}: <bdi>{server.current ? hostOf(server.current.origin) : CLOUD}</bdi></span>
      </button>
      {/* Remounted per opening: a half-typed address or an unconfirmed server never survives closing it. */}
      {open && <Picker server={server} onClose={() => setOpen(false)} />}
    </div>
  );
}

function Picker({ server, onClose }: { server: Server; onClose: () => void }) {
  const t = useT("app.selfHosted.server");
  const cancel = useT("app.common")("cancel");
  const [own, setOwn] = useState(!!server.current);
  const [address, setAddress] = useState(server.current?.origin ?? "");
  const [found, setFound] = useState<DiscoveredServer | null>(null);
  const [trustOthers, setTrustOthers] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ServerErrorCode | "failed" | null>(null);
  const fail = (e: unknown) => setError(e instanceof ServerError ? e.code : "failed");
  // Picking "Self-hosted server" asks for one thing next, the address: the cursor goes there (the field appears with the pick).
  const picked = useRef(false);
  useEffect(() => { if (own && picked.current) document.getElementById("server-address")?.focus(); picked.current = false; }, [own]);
  // A refused address keeps the cursor in the field, with the reason under it.
  useEffect(() => { if (error && own && !found) document.getElementById("server-address")?.focus(); }, [error]); // eslint-disable-line react-hooks/exhaustive-deps

  async function apply(to: DiscoveredServer | null) {
    setBusy(true); setError(null);
    // The app restarts on the new server, so a success never comes back here in the installed apps.
    try { await chooseServer(server, to && { origin: to.origin, apiUrl: to.apiUrl, edgeUrl: to.edgeUrl, webUrl: to.webUrl }); onClose(); }
    catch (e) { fail(e); setBusy(false); }
  }

  async function look(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!own) { if (server.current) await apply(null); else onClose(); return; }
    setBusy(true); setError(null); setTrustOthers(false);
    try { setFound(await server.discover(parseServerAddress(address).origin)); } catch (err) { fail(err); }
    setBusy(false);
  }

  const errorLine = error && <p id="server-error" role="alert" className="field-error" data-testid="server-error">{t(`errors.${error}`)}</p>;

  if (found) {
    const blocked = found.otherHosts.length > 0 && !trustOthers;
    return (
      <Modal
        open size="sm" onClose={() => { if (!busy) onClose(); }} title={t("confirmTitle")} description={t("confirmBody")}
        footer={<>
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { setFound(null); setError(null); }}>{t("back")}</button>
          <button type="button" className="btn btn-primary" data-testid="server-connect" disabled={busy || blocked} onClick={() => void apply(found)}>{busy && <Spinner />}{t("connect")}</button>
        </>}
      >
        <div className="au-stack vx-fade" data-testid="server-confirm">
          <div className="group">
            <div className="group-row">
              <span aria-hidden className="tile"><Icon name="globe" className="" /></span>
              <span className="pg-row-text"><span className="group-title" dir="ltr" data-testid="server-host">{hostOf(found.origin)}</span></span>
            </div>
          </div>
          {found.insecure && <p className="au-note" role="note" data-testid="server-insecure">{t("insecureNote")}</p>}
          {found.otherHosts.length > 0 && (
            <div className="au-note" data-testid="server-others">
              <p>{t("otherHosts")}</p>
              <ul className="mt-2 grid gap-1">{found.otherHosts.map((h) => <li key={h} dir="ltr" className="break-all font-medium">{h}</li>)}</ul>
              <label className="mt-3 flex min-h-11 items-center gap-2">
                <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={trustOthers} onChange={(e) => setTrustOthers(e.target.checked)} data-testid="server-trust-others" />
                {t("otherConfirm")}
              </label>
            </div>
          )}
          {found.needsSetup && <p className="au-subhead">{t("needsSetup")}</p>}
          {errorLine}
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      open size="sm" onClose={() => { if (!busy) onClose(); }} title={t("title")} description={t("lead")}
      footer={<>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>{cancel}</button>
        <button type="submit" form="server-form" className="btn btn-primary" data-testid="server-continue" disabled={busy}>{busy && <Spinner />}{t("continue")}</button>
      </>}
    >
      <form id="server-form" className="au-stack" onSubmit={(e) => void look(e)} noValidate>
        <div role="radiogroup" aria-label={t("title")} className="group">
          {([false, true] as const).map((o) => (
            <button key={String(o)} type="button" role="radio" aria-checked={own === o} className="group-row st-pick" data-testid={o ? "server-own" : "server-cloud"} onClick={() => { picked.current = o && !own; setOwn(o); setError(null); if (o && own) document.getElementById("server-address")?.focus(); }}>
              <span className="pg-row-text">
                <span className="group-title">{o ? t("own") : CLOUD}</span>
                <span className="group-detail">{t(o ? "ownHint" : "cloudHint")}</span>
              </span>
              <Icon name="check" className="menu-check st-pick-mark" />
            </button>
          ))}
        </div>
        {own && (
          <div className="au-field">
            <label htmlFor="server-address" className="label">{t("address")}</label>
            <input
              id="server-address" className="input" type="text" inputMode="url" autoComplete="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} dir="ltr"
              placeholder="vixi.example.com" value={address} onChange={(e) => { setAddress(e.target.value); setError(null); }}
              aria-invalid={!!error} aria-describedby={error ? "server-error server-note" : "server-note"}
            />
            {errorLine}
            <p className="field-help" id="server-note">{t("localNote")}</p>
          </div>
        )}
        {!own && errorLine}
        <p className="au-subhead">{t("separate")}</p>
      </form>
    </Modal>
  );
}
