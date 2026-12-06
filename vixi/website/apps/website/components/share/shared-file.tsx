"use client";
// The public page behind a file link (`/s/<token>`, docs/FILES.md §6): what a friend without a Vixi account sees. Clean
// card in the chat file card's look: thumbnail or kind glyph, name, "PDF · 2.1 MB", expiry, Download, inline preview for
// images, video, audio and PDF. The bytes come from the edge; Download is a plain link, so it works without JavaScript.
import { useState } from "react";
import { fileKindLabel, formatBytes } from "@hermes/client";
import type { PublicFileLink } from "@hermes/protocol";
import { TavixLogo } from "@vixi/ui/components/brand/logo";
import { KindGlyph } from "@vixi/ui/components/app/chat/file-chip";
import { I18nProvider, useLocale, useT } from "@vixi/ui/components/i18n/provider";
import type { Locale } from "@vixi/ui/lib/i18n/config";
import type { Messages } from "@vixi/ui/lib/i18n/format";
import { Spinner } from "@vixi/ui/components/ui";

export type SharedFileState = "ready" | "expired" | "stopped" | "error" | "unavailable" | "rateLimited";

export function SharedFile({ locale, messages, state, link }: { locale: Locale; messages: Messages; state: SharedFileState; link: PublicFileLink | null }) {
  return (
    <I18nProvider locale={locale} messages={messages}>
      <main className="flex min-h-dvh flex-col items-center justify-center bg-bg px-5 py-10 text-text">
        {state === "ready" && link ? <Ready link={link} /> : <Gone state={state} />}
        <Footer />
      </main>
    </I18nProvider>
  );
}

function Ready({ link }: { link: PublicFileLink }) {
  const t = useT("app.share");
  const locale = useLocale();
  const [preparing, setPreparing] = useState(false);
  const date = (() => { try { return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(link.expiresAt)); } catch { return link.expiresAt.slice(0, 10); } })();
  const mime = link.mime.split(";")[0]!.trim().toLowerCase();
  const kind = link.kind;
  const preview = link.previewable && link.previewUrl;
  return (
    <section className="w-full max-w-[440px]" aria-labelledby="shared-name" data-testid="shared-file">
      <p className="mb-3 text-center text-[13px] font-medium text-muted">{t("title")}</p>
      <div className="overflow-hidden rounded-[20px] border border-border bg-surface shadow-[0_24px_80px_-24px_rgb(11_11_16/0.25)]">
        {preview && mime.startsWith("image/") ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={link.previewUrl!} alt="" className="max-h-[52dvh] w-full bg-surface-2 object-contain" />
        ) : preview && mime.startsWith("video/") ? (
          <video src={link.previewUrl!} controls preload="metadata" playsInline className="max-h-[52dvh] w-full bg-black" />
        ) : null}
        <div className="flex items-center gap-3.5 p-4">
          <span className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-[14px] bg-surface-2 text-muted">
            {link.thumbUrl && !(preview && (mime.startsWith("image/") || mime.startsWith("video/")))
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={link.thumbUrl} alt="" className="size-full object-cover" />
              : <KindGlyph kind={kind} className="size-7" />}
          </span>
          <div className="min-w-0 flex-1">
            <h1 id="shared-name" className="truncate text-[16px] font-semibold tracking-[-0.01em]" dir="auto" title={link.name}>{link.name}</h1>
            <p className="mt-0.5 text-[13px] tabular-nums text-muted">{[fileKindLabel(kind), formatBytes(link.size)].filter(Boolean).join(" · ")}</p>
          </div>
        </div>
        {preview && mime.startsWith("audio/") && <div className="px-4 pb-3"><audio src={link.previewUrl!} controls preload="metadata" className="w-full" /></div>}
        <div className="flex flex-col gap-2 border-t border-border p-4">
          <a href={link.downloadUrl} download={link.name} rel="noreferrer" className="btn btn-primary h-11 w-full justify-center gap-2 text-[15px]"
            onClick={() => { setPreparing(true); setTimeout(() => setPreparing(false), 45_000); }} data-testid="shared-download">
            {preparing ? <><Spinner className="size-4" />{t("preparing")}</> : t("download")}
          </a>
          {preview && mime === "application/pdf" && (
            <a href={link.previewUrl!} target="_blank" rel="noreferrer noopener" className="btn btn-ghost h-10 w-full justify-center text-[14px]">{t("preview")}</a>
          )}
          <p className="pt-1 text-center text-[12px] text-faint">{t("expires", { date })}</p>
        </div>
      </div>
    </section>
  );
}

function Gone({ state }: { state: SharedFileState }) {
  const t = useT("app.share");
  const [title, body] = state === "expired" ? [t("expired.title"), t("expired.body")]
    : state === "stopped" ? [t("stopped.title"), t("stopped.body")]
    : [state === "rateLimited" ? t("rateLimited") : t("error"), null];
  return (
    <section className="w-full max-w-[400px] rounded-[20px] border border-border bg-surface p-7 text-center" data-testid="shared-gone" data-state={state}>
      <span className="mx-auto mb-4 grid size-12 place-items-center rounded-full bg-surface-2 text-muted">
        <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1M4 4l16 16" />
        </svg>
      </span>
      <h1 className="text-[17px] font-semibold tracking-[-0.01em]">{title}</h1>
      {body && <p className="mt-2 text-[14px] leading-relaxed text-muted">{body}</p>}
      {(state === "error" || state === "unavailable" || state === "rateLimited") && (
        <a href="?" className="btn btn-ghost mt-4 h-10 px-4 text-[14px]">{t("retry")}</a>
      )}
    </section>
  );
}

function Footer() {
  const t = useT("app.share");
  return (
    <a href="/" className="mt-8 inline-flex items-center gap-2 text-[13px] text-muted hover:text-text">
      <span dir="ltr"><TavixLogo size={16} label="Vixi AI" /></span>
      <span>{t("sharedWith")}</span>
    </a>
  );
}
