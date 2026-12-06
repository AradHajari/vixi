"use client";
// The agent's plan (todo list) as a thread card at the top of the turn: title + "2 of 5" badge, a thin progress bar,
// numbered steps that tick as they finish, the running step in ink with sheen text.
import { memo } from "react";
import type { PlanItem } from "../../../lib/chat";
import { useT } from "../../i18n/provider";
import { cx } from "../../ui";
import { ToolGlyph, UiGlyph } from "./tool-icons";

export const PlanCard = memo(function PlanCard({ items, live }: { items: PlanItem[]; live: boolean }) {
  const t = useT("app.chat.plan");
  const steps = items.filter((i) => i.status !== "cancelled");
  const done = steps.filter((i) => i.status === "completed").length;
  const pct = steps.length ? Math.round((done / steps.length) * 100) : 0;
  return (
    <section className="card vc vx-rise" data-testid="plan-card" aria-label={t("title")}>
      <header className="vc-head">
        <span className="tile" aria-hidden><ToolGlyph name="list" /></span>
        <div className="vc-head-text"><p className="vc-title">{t("title")}</p></div>
        <span className={cx("badge tabular-nums", done === steps.length && steps.length > 0 && "badge-success")} aria-live="polite">{t("progress", { done, total: steps.length })}</span>
      </header>
      <div className="vc-body">
        <div className="vc-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><span style={{ transform: `scaleX(${pct / 100})` }} /></div>
        <ol>
          {items.map((s, i) => (
            <li key={s.id ?? i} className="ct-plan-step" data-status={s.status} data-live={s.status === "in_progress" && live ? "" : undefined}>
              <span className="ct-plan-mark" aria-hidden>
                {s.status === "completed" ? <UiGlyph name="check" className="size-3" strokeWidth={2.6} /> : s.status === "cancelled" ? <UiGlyph name="x" className="size-3" strokeWidth={2.4} /> : i + 1}
              </span>
              <span className={cx("ct-plan-text min-w-0", s.status === "in_progress" && live && "vx-sheen")}>{s.content}</span>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
});
