"use client";
// "Changes by Vixi": what the agent and automations changed in the calendar, todos and automations (GET /v1/changes,
// last 30 days), newest first, each with Undo (POST /v1/changes/:id/undo, then the affected data is reloaded).
import type { ChangeDto } from "@hermes/client";
import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "../../lib/hermes";
import Link from "../../platform/router";
import { useLocale } from "../i18n/provider";
import { Empty, ErrorBox, Skeleton } from "../ui";
import { Icon } from "../app/icons";
import { fmtShortDay, fmtTime, isSameDay } from "./dates";
import { Sheet } from "./sheet";
import type { TimeStore } from "./use-time";

type T = (k: string, v?: Record<string, string | number>) => string;
const ICON: Record<ChangeDto["entity"], string> = { event: "calendar", todo: "check-circle", automation: "bolt" };

export function ChangesSheet({ open, onClose, store, t, tc }: { open: boolean; onClose: () => void; store: TimeStore; t: T; tc: T }) {
  const locale = useLocale();
  const [rows, setRows] = useState<ChangeDto[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    setFailed(false);
    try { setRows((await store.client.time.changes()).filter((c) => c.actor === "agent" || c.actor === "automation")); }
    catch { setFailed(true); }
  }, [store]);
  useEffect(() => { if (open) void load(); }, [open, load]);

  const undo = async (c: ChangeDto) => {
    setBusy(c.id);
    try {
      const done = await store.client.time.undo(c.id);
      setRows((r) => r?.map((x) => (x.id === c.id ? { ...x, ...done, undoneAt: done?.undoneAt ?? new Date().toISOString(), canUndo: false } : x)) ?? r);
      if (c.entity === "event") void store.refreshView();
      else if (c.entity === "todo") void store.loadTodos(true).catch(() => undefined);
      else void store.loadAutomations().catch(() => undefined);
      store.notify({ text: `${tc("undone")}: ${c.summary}`, kind: "info" });
    } catch (e) {
      store.notify({ text: errorMessage(e) || t("changes.failed"), kind: "error" });
      void load();
    } finally { setBusy(null); }
  };

  const now = new Date();
  return (
    <Sheet open={open} onClose={onClose} label={t("changes.title")} closeLabel={t("drawer.close")} testid="changes-sheet" header={<h2>{t("changes.title")}</h2>}>
      <div aria-busy={rows === null && !failed}>
        {failed ? (
          <ErrorBox onRetry={() => void load()} retryLabel={tc("retry")}>{t("changes.failed")}</ErrorBox>
        ) : rows === null ? (
          <div className="cal-changes-skel" aria-hidden>
            {[0, 1, 2].map((i) => <div key={i}><Skeleton className="size-8 shrink-0" /><div className="grid flex-1 gap-1.5"><Skeleton className="h-3.5 w-48 max-w-full" /><Skeleton className="h-3 w-28" /></div></div>)}
          </div>
        ) : rows.length === 0 ? (
          <div data-testid="changes-empty"><Empty icon={<Icon name="clock" className="size-5" />} title={t("changes.empty")} /></div>
        ) : (
          <ul className="group vx-fade">
            {rows.map((c) => {
              const at = new Date(c.createdAt);
              const undone = !!c.undoneAt;
              return (
                <li key={c.id} className="group-row cal-change" data-undone={undone || undefined} data-testid="change-row">
                  <span className="tile" aria-hidden><Icon name={ICON[c.entity] ?? "sparkle"} className="size-[18px]" /></span>
                  <span className="cal-change-main">
                    <span className="group-title block">{c.summary}</span>
                    <span className="group-detail block">
                      {c.actor === "automation" ? t("changes.byAutomation") : t("changes.byVixi")} · {isSameDay(at, now) ? fmtTime(at, locale) : `${fmtShortDay(at, locale)} ${fmtTime(at, locale)}`}
                      {c.sessionId && <> · <Link className="link" href={`/app?s=${encodeURIComponent(c.sessionId)}`}>{t("changes.openChat")}</Link></>}
                    </span>
                  </span>
                  {undone ? <span className="badge">{tc("undone")}</span>
                    : c.canUndo ? <button type="button" className="btn btn-secondary btn-sm" disabled={busy === c.id} onClick={() => void undo(c)}>{tc("undo")}</button>
                    : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Sheet>
  );
}
