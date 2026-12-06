"use client";
// Web page panel: a page the user pins next to the chat, in a sandboxed iframe. Sites that refuse to be embedded
// (X-Frame-Options / frame-ancestors, or our own CSP frame-src) get a clean "Open in a new tab" card instead.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useT } from "../../i18n/provider";
import type { PanelSpec } from "./types";
import { useDock } from "./context";
import { Empty, Skeleton } from "../../ui";
import { Glyph, Spin, cx } from "./glyphs";
import { hostLabel, normalizeUrl, refusesEmbed } from "./model";

type Load = "loading" | "loaded" | "blocked";
const LOAD_TIMEOUT = 10_000;

export function WebPanel({ panel }: { panel: PanelSpec }) {
  const t = useT("app.workspace.web");
  const { updatePanel } = useDock();
  const url = panel.url ?? null;
  const [draft, setDraft] = useState(url ?? "");
  const [error, setError] = useState(false);
  const [state, setState] = useState<Load>("loading");
  const [nonce, setNonce] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => { setDraft(url ?? ""); }, [url]);
  useEffect(() => { if (!url) input.current?.focus(); }, [url]);

  // Load tracking: CSP violations for this origin, a known refuser, or no load event in time → fallback.
  useEffect(() => {
    if (!url) return;
    if (refusesEmbed(url)) { setState("blocked"); return; }
    setState("loading");
    let origin = "";
    try { origin = new URL(url).origin; } catch { /* normalised already */ }
    const onViolation = (e: SecurityPolicyViolationEvent) => {
      if (!/frame-src|child-src|default-src/.test(e.effectiveDirective || e.violatedDirective)) return;
      if (!e.blockedURI || e.blockedURI.startsWith(origin) || origin.startsWith(e.blockedURI)) setState("blocked");
    };
    document.addEventListener("securitypolicyviolation", onViolation);
    const t = setTimeout(() => setState((s) => (s === "loading" ? "blocked" : s)), LOAD_TIMEOUT);
    return () => { document.removeEventListener("securitypolicyviolation", onViolation); clearTimeout(t); };
  }, [url, nonce]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const u = normalizeUrl(draft);
    if (!u) { setError(true); return; }
    setError(false);
    updatePanel(panel.id, { url: u, title: hostLabel(u) });
    setNonce((n) => n + 1);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <form onSubmit={submit} className="flex items-center gap-1 px-4 pb-3 pt-1">
        <label className="search ws-address">
          {url && state === "loading" ? <Spin size={14} /> : <Glyph name="globe" size={14} />}
          <span className="sr-only">{t("address")}</span>
          <input ref={input} value={draft} onChange={(e) => { setDraft(e.target.value); setError(false); }} inputMode="url" autoComplete="url" spellCheck={false}
            placeholder={t("placeholder")} aria-invalid={error || undefined} />
        </label>
        {url && (
          <>
            <button type="button" className="icon-btn" aria-label={t("reload")} title={t("reload")} onClick={() => setNonce((n) => n + 1)}><Glyph name="reload" size={18} /></button>
            <a href={url} target="_blank" rel="noopener noreferrer" className="icon-btn" aria-label={t("openNewTab")} title={t("openNewTab")}><Glyph name="external" size={18} /></a>
          </>
        )}
      </form>
      {error && <p className="vx-fade px-5 pb-2 text-fs-13 text-danger-text" role="alert">{t("invalid")}</p>}
      <div className="relative min-h-0 flex-1">
        {!url ? (
          <div className="vx-rise grid h-full place-items-center">
            <Empty icon={<Glyph name="web" size={22} />} title={t("pin.title")}>{t("pin.body")}</Empty>
          </div>
        ) : state === "blocked" ? (
          <div className="vx-rise grid h-full place-items-center">
            <Empty icon={<Glyph name="globe" size={22} />} title={t("blocked.title")}
              action={<a href={url} target="_blank" rel="noopener noreferrer" className="btn btn-primary"><Glyph name="external" size={16} />{t("openNewTab")}</a>}>
              {t("blocked.body", { host: hostLabel(url) })}
            </Empty>
          </div>
        ) : (
          <>
            <iframe
              key={`${url}#${nonce}`} src={url} title={panel.title || hostLabel(url)}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups" referrerPolicy="no-referrer"
              onLoad={() => setState((s) => (s === "blocked" ? s : "loaded"))}
              className={cx("absolute inset-x-2 top-0 bottom-2 h-[calc(100%-8px)] w-[calc(100%-16px)] rounded-md border-0 bg-white shadow-[var(--e-1)] transition-opacity duration-200", state === "loaded" ? "opacity-100" : "opacity-0")}
            />
            {state === "loading" && <div className="absolute inset-0 space-y-3 p-5" aria-hidden><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3 w-3/4" /><Skeleton className="h-40 !rounded-[12px]" /><Skeleton className="h-3 w-2/3" /><Skeleton className="h-3 w-1/2" /></div>}
          </>
        )}
      </div>
      {url && state === "loaded" && (
        <p className="px-4 pb-3 pt-1 text-fs-12 text-faint-text">
          {t.rich("blank", { link: (c) => <a href={url} target="_blank" rel="noopener noreferrer" className="link">{c}</a> })}
        </p>
      )}
    </div>
  );
}
