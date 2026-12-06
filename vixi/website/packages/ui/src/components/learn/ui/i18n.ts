"use client";
// i18n helpers for the learn screens: localized relative days, tool names and exam countdowns. The plain English
// helpers in format.ts / tokens.ts / ../lib.ts stay for callers that have not moved to these yet.
import { useCallback } from "react";
import { useLocale, useT } from "../../i18n/provider";
import { daysUntil } from "../lib";
import { TOOLS, type ToolKey } from "./tokens";

/** relDay() in the app language: "Today 14:00", "Tomorrow 9:00 AM", a weekday, or a short date. */
export function useRelDay(): (iso: string | null | undefined, now?: number) => string {
  const t = useT("app.learn.ui.rel");
  const locale = useLocale();
  return useCallback((iso, now = Date.now()) => {
    if (!iso) return "";
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return "";
    const d = new Date(ms);
    const day = (x: number) => Math.floor((x - new Date(x).getTimezoneOffset() * 60_000) / 86_400_000);
    const diff = day(ms) - day(now);
    const time = d.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
    if (diff === 0) return t("today", { time });
    if (diff === 1) return t("tomorrow", { time });
    if (diff === -1) return t("yesterday");
    if (diff > 1 && diff < 7) return d.toLocaleDateString(locale, { weekday: "long" });
    return d.toLocaleDateString(locale, { month: "short", day: "numeric" });
  }, [t, locale]);
}

/** The tool's display name ("Flashcards", "Quizzes", "Chat"…) in the app language. */
export function useToolLabel(): (key: ToolKey) => string {
  const t = useT("app.learn.ui.tools");
  return useCallback((key) => (t.has(key) ? t(key) : TOOLS[key].label), [t]);
}

/** examLabel() in the app language: "Exam today" / "Exam in 7 days" / "Exam was 2 days ago", or null. */
export function useExamLabel(): (iso: string | null | undefined, now?: number) => string | null {
  const t = useT("app.learn.ui.exam");
  return useCallback((iso, now = Date.now()) => {
    const d = daysUntil(iso, now);
    if (d === null) return null;
    if (d === 0) return t("today");
    if (d === 1) return t("tomorrow");
    if (d > 1) return t("inDays", { count: d });
    return t("daysAgo", { count: -d });
  }, [t]);
}
