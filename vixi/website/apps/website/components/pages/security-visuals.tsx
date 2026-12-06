"use client";
import type { ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { Mascot } from "@vixi/ui/components/brand/mascot";
import { AppGlyph, type AppId } from "@/components/marketing";
import { cx } from "@vixi/ui/lib/cx";
import { ApprovalActions, ApprovalScope, ApprovalText, FolderToggles, MemoryList, ModeSelector, PaymentApproval, type Mode } from "./interactive";

/* Product-UI mocks for /security. Decorative illustrations of real flows; text is real, so they read as figures. */

function Sheet({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cx("rounded-[28px] border border-line bg-paper p-5 shadow-[var(--shadow)] sm:p-6", className)}>{children}</div>
  );
}

function Stage({ children, className, tone = "mist" }: { children: ReactNode; className?: string; tone?: "mist" | "paper" }) {
  return (
    <figure className={cx("relative overflow-hidden rounded-[clamp(24px,2.6vw,34px)] px-4 py-10 sm:px-10 sm:py-14", tone === "mist" ? "bg-mist" : "bg-paper ring-1 ring-line", className)}>
      {children}
    </figure>
  );
}

const Lock = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={cx("size-3.5", className)} fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden><rect x="3" y="7" width="10" height="7" rx="1.8" /><path d="M5.3 7V5.2a2.7 2.7 0 0 1 5.4 0V7" /></svg>
);

/** "Vixi wants to send an email" approval card. Send and Not now work, then the card resets. */
export function ApprovalVisual() {
  const t = useT("pageVisuals.security.approval");
  return (
    <Stage>
      <Sheet className="mx-auto max-w-[420px]">
        <ApprovalScope>
          <div className="flex items-center gap-3">
            <Mascot pose="mail" size={44} alt="" className="-my-1 size-11 shrink-0 object-contain" />
            <div className="min-w-0">
              <p className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{t("title")}</p>
              <ApprovalText className="text-[13px] text-muted" idle={<p>{t("waiting")}</p>} done={<p>{t("sent")}</p>} denied={<p>{t("denied")}</p>} />
            </div>
          </div>
          <div className="mt-5 rounded-2xl bg-mist p-4 text-[14px] leading-relaxed">
            <p className="text-muted"><span className="text-muted">{t("to")}</span>&nbsp; {t("toName")}</p>
            <p className="mt-0.5 text-muted"><span className="text-muted">{t("subject")}</span>&nbsp; {t("subjectText")}</p>
            <p className="mt-3 text-ink">{t("body")}</p>
          </div>
          <ApprovalActions className="mt-5" deny={t("deny")} approve={t("approve")} done={t("done")} />
        </ApprovalScope>
      </Sheet>
      <figcaption className="sr-only">{t("caption")}</figcaption>
    </Stage>
  );
}

/** The approval floors from @hermes/protocol APPROVAL_FLOORS: these ask in every mode. */
const FLOORS: Array<{ app: AppId; key: string }> = [
  { app: "gmail", key: "messages" },
  { app: "stripe", key: "payments" },
  { app: "files", key: "uploads" },
  { app: "terminal", key: "security" },
];

/** The approvals setting: one Manual / Smart / Auto mode (a working control), and the actions that ask in every mode. */
export function PermissionDial({ mode = "smart" }: { mode?: Mode }) {
  const t = useT("pageVisuals.security.dial");
  return (
    <Sheet className="mx-auto w-full max-w-[560px] !p-2 sm:!p-3">
      <div className="flex items-center justify-between px-3 pb-2 pt-2 sm:px-4">
        <p className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{t("title")}</p>
        <p className="text-[12.5px] text-muted">{t("settings")}</p>
      </div>
      <div className="border-t border-line px-3 pb-2 pt-4 sm:px-4">
        <ModeSelector defaultMode={mode} />
      </div>
      <ul className="divide-y divide-line border-t border-line">
        <li className="px-3 pb-1 pt-4 text-[12.5px] font-medium text-muted sm:px-4">{t("everyMode")}</li>
        {FLOORS.map((r) => (
          <li key={r.key} className="flex items-center gap-3 px-3 py-3 sm:px-4">
            <AppGlyph app={r.app} size={30} decorative />
            <span className="min-w-0 flex-1 truncate text-[15px] text-ink">{t(`floors.${r.key}`)}</span>
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-3 py-1.5 text-[12px] font-medium text-accent-strong sm:text-[13px]"><Lock />{t("always")}</span>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

/** The signed-payment sheet: a working limit choice and a green Approve. Designed for an ink band. */
export function PaymentSeal() {
  const t = useT("pageVisuals.security.payment");
  return (
    <div className="relative mx-auto w-full max-w-[440px]">
      <Sheet className="relative !bg-cloud !p-6 sm:!p-7">
        <PaymentApproval
          header={<>
            <div className="flex items-center gap-3">
              <AppGlyph app="duffel" size={40} decorative />
              <div className="min-w-0">
                <p className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{t("merchant")}</p>
                <p className="truncate text-[13px] text-muted">{t("trip")}</p>
              </div>
            </div>
            <p className="mt-6 font-display text-[52px] font-semibold leading-none tracking-[-0.04em] text-ink tabular-nums" dir="ltr">{t("total")}</p>
          </>}
        />
      </Sheet>
    </div>
  );
}

/** The vault: saved logins and keys, masked; a chat line showing what Vixi actually sees. */
export function VaultVisual() {
  const t = useT("pageVisuals.security.vault");
  const items = [
    { app: "github" as const, name: "github.com", who: "alex@gmail.com", secret: "••••••••••••" },
    { app: "duffel" as const, name: "delta.com", who: t("person"), secret: "••••••••••" },
    { app: "browser" as const, name: "target.com", who: "alex@gmail.com", secret: "•••••••••" },
  ];
  return (
    <Stage>
      <div className="mx-auto max-w-[460px] space-y-4">
        <Sheet className="!p-2 sm:!p-3">
          <div className="flex items-center gap-2 px-3 pb-2 pt-2 text-[15px] font-semibold tracking-[-0.01em] text-ink sm:px-4"><Lock className="size-4" />{t("title")}</div>
          <ul className="divide-y divide-line">
            {items.map((it) => (
              <li key={it.name} className="flex items-center gap-3 px-3 py-3 sm:px-4">
                <AppGlyph app={it.app} size={30} decorative />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[14.5px] text-ink" dir="ltr">{it.name}</p>
                  <p className="truncate text-[12.5px] text-muted">{it.who}</p>
                </div>
                <span aria-hidden className="font-mono text-[12.5px] tracking-wider text-muted">{it.secret}</span>
              </li>
            ))}
          </ul>
        </Sheet>
        <div className="flex items-start px-1">
          <div className="rounded-[18px] rounded-ss-md bg-paper px-4 py-2.5 text-[14px] leading-relaxed text-ink ring-1 ring-line">
            {t("chat")}
            <span className="mt-2 flex w-fit items-center gap-1.5 rounded-full bg-mist px-2.5 py-1 text-[12px] font-medium text-muted"><Lock />{t("filled")}</span>
          </div>
        </div>
      </div>
      <figcaption className="sr-only">{t("caption")}</figcaption>
    </Stage>
  );
}

/** Activity history: what Vixi did today and what's planned. */
export function ActivityVisual() {
  const tr = useT("pageVisuals.security.activity");
  const done = tr.raw<Array<[string, string]>>("done");
  const planned = tr.raw<Array<[string, string]>>("planned");
  return (
    <ol className="relative space-y-4 text-[14.5px]">
      <span aria-hidden className="absolute bottom-3 start-[9px] top-3 w-px bg-line" />
      {done.map(([t, at]) => (
        <li key={t} className="relative flex items-center gap-3.5">
          <span className="relative z-10 inline-flex size-[19px] shrink-0 items-center justify-center rounded-full bg-[var(--success)] text-white">
            <svg viewBox="0 0 12 12" className="size-2.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m2.5 6.3 2.2 2.1 4.8-4.8" /></svg>
          </span>
          <span className="min-w-0 flex-1 truncate text-ink">{t}</span>
          <span className="shrink-0 text-[13px] tabular-nums text-muted">{at}</span>
        </li>
      ))}
      <li className="relative flex items-center gap-3.5 pt-1">
        <span className="relative z-10 size-[19px] shrink-0" aria-hidden />
        <span className="text-[12px] font-semibold uppercase tracking-[0.06em] text-muted">{tr("comingUp")}</span>
      </li>
      {planned.map(([t, at]) => (
        <li key={t} className="relative flex items-center gap-3.5">
          <span className="relative z-10 size-[19px] shrink-0 rounded-full border-[1.5px] border-dashed border-[var(--border-strong)] bg-cloud" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-ink">{t}</span>
          <span className="shrink-0 text-[13px] tabular-nums text-muted">{at}</span>
        </li>
      ))}
    </ol>
  );
}

/** Memory: facts you can edit or forget (with undo). */
export function MemoryVisual() {
  const t = useT("pageVisuals.security");
  return <MemoryList facts={t.raw<string[]>("memoryFacts")} />;
}

/** Folder access on your computer: a switch per folder. */
export function FoldersVisual() {
  const t = useT("pageVisuals.security.folders");
  const rows = [["~/Projects", true], ["~/Documents/Receipts", true], ["~/Documents/Taxes", false], ["~/Desktop", false], ["~/Downloads", true]] as const;
  return (
    <Stage>
      <Sheet className="mx-auto max-w-[460px] !p-2 sm:!p-3">
        <FolderToggles device={t("device")} rows={rows} glyph={<AppGlyph app="files" size={30} decorative />} />
      </Sheet>
      <figcaption className="sr-only">{t("caption")}</figcaption>
    </Stage>
  );
}
