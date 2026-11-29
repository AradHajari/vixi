"use client";
// Activity panel: every tool call of this chat, grouped by turn, filterable, each row expandable to its detail.
import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../i18n/provider";
import { describeTool, isBrowserTool, type ToolCall } from "@hermes/client";
import { BrowserSnapshot } from "./browser";
import { useDock, useWorkspace } from "./context";
import { CopyButton, StatusMark, ToolDetail, callDuration, callJson, useCallLabel, elementLabels } from "./details";
import { Empty } from "../../ui";
import { Glyph, cx } from "./glyphs";
import { CATEGORY_LABEL, categoriesOf, filterOf, turnsOf } from "./model";
import type { ToolCategory } from "@hermes/client";

export function ActivityPanel() {
  const t = useT("app.workspace.activity");
  const w = useWorkspace();
  const turns = useMemo(() => turnsOf(w.feed.messages), [w.feed.messages]);
  const all = useMemo(() => turns.flatMap((t) => t.calls), [turns]);
  const cats = useMemo(() => categoriesOf(all), [all]);
  const labels = useMemo(() => new Map(turns.map((t) => [t.id, elementLabels(t.calls)])), [turns]);
  const [filter, setFilter] = useState<string>("all");
  const categoryLabel: Record<string, string> = {
    browser: t("categories.browser"), terminal: t("categories.terminal"), code: t("categories.code"), file: t("categories.files"), files: t("categories.files"),
    search: t("categories.search"), web: t("categories.web"), memory: t("categories.memory"), message: t("categories.messages"), email: t("categories.email"),
    calendar: t("categories.calendar"), payment: t("categories.payments"), media: t("categories.media"), device: t("categories.devices"), plan: t("categories.plans"),
    agent: t("categories.subtasks"), credential: t("categories.logins"), schedule: t("categories.schedules"), home: t("categories.home"), music: t("categories.music"),
    github: t("categories.github"), other: t("categories.other"),
  };
  const [openIds, setOpenIds] = useState<Set<string>>(() => new Set());
  const focus = w.focusedCallId;
  const { focusTick } = useDock();
  useEffect(() => {
    if (!focus || !all.some((c) => c.id === focus)) return;
    setFilter("all");
    setOpenIds((s) => (s.has(focus) ? s : new Set(s).add(focus)));
    const t = setTimeout(() => document.getElementById(`ws-act-${focus}`)?.scrollIntoView({ block: "start", behavior: "smooth" }), 300);
    return () => clearTimeout(t);
  }, [focus, focusTick]); // eslint-disable-line react-hooks/exhaustive-deps -- only when a step is focused
  useEffect(() => { if (filter !== "all" && !cats.includes(filter)) setFilter("all"); }, [cats, filter]);

  if (!all.length) {
    return (
      <div className="vx-rise grid h-full place-items-center">
        <Empty icon={<Glyph name="activity" size={22} />} title={t("empty.title")}>{t("empty.body")}</Empty>
      </div>
    );
  }

  const toggle = (id: string) => setOpenIds((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const visible = (c: ToolCall) => {
    const d = describeTool(c.name, c.args, c.preview);
    if (d.quiet) return false;
    return filter === "all" || filterOf(d.category) === filter;
  };

  return (
    <div className="flex min-h-full flex-col">
      {cats.length > 1 && (
        <div className="ws-scroll-x sticky top-0 z-[1] flex gap-2 overflow-x-auto bg-bg px-4 pb-3 pt-1" role="toolbar" aria-label={t("filter")}>
          {["all", ...cats].map((c) => (
            <button key={c} type="button" aria-pressed={filter === c} onClick={() => setFilter(c)} className="chip chip-filter">
              {c === "all" ? t("all") : categoryLabel[c] ?? CATEGORY_LABEL[c as ToolCategory] ?? c}
            </button>
          ))}
        </div>
      )}
      <div className="space-y-5 px-2 pb-6 pt-1">
        {turns.map((turn) => {
          const calls = turn.calls.filter(visible);
          if (!calls.length) return null;
          const running = turn.message.status === "streaming";
          return (
            <section key={turn.id} aria-label={t("turn", { index: turn.index })} className="vx-rise">
              <header className="mb-1 flex items-baseline gap-2 px-2">
                <p className="min-w-0 flex-1 truncate text-fs-13 font-medium text-muted">{turn.prompt ? <>“{turn.prompt}”</> : t("turn", { index: turn.index })}</p>
                <span className={cx("shrink-0 text-fs-12", running ? "vx-sheen" : "text-faint-text")}>{running ? t("working") : t("stepCount", { count: calls.length })}</span>
              </header>
              <ul className="vx-stagger">
                {calls.map((c) => (
                  <ActivityRow key={c.id} call={c} open={openIds.has(c.id)} onToggle={() => toggle(c.id)} turnCalls={turn.calls} element={labels.get(turn.id)?.get(c.id)} />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function ActivityRow({ call, open, onToggle, turnCalls, element }: { call: ToolCall; open: boolean; onToggle: () => void; turnCalls: ToolCall[]; element?: string }) {
  const t = useT("app.workspace.details");
  const w = useWorkspace();
  const d = useCallLabel(call, element)!;
  const dur = callDuration(call);
  const browser = isBrowserTool(call.name);
  const bodyId = `ws-act-body-${call.id}`;
  const ref = useRef<HTMLLIElement>(null);
  // Mounted after the first open so collapsing animates the content out instead of emptying it first.
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  return (
    <li ref={ref} id={`ws-act-${call.id}`}>
      <button type="button" aria-expanded={open} aria-controls={bodyId} onClick={onToggle} className="ws-row" data-running={call.status === "running" || undefined}>
        <span className="tile tile-sm"><Glyph name={d.icon} size={14} /></span>
        <span className="min-w-0 flex-1 truncate">
          <span className={cx(call.status === "running" && "vx-sheen")}>{d.label}</span>{d.target && <span className="text-muted"> {d.target}</span>}
        </span>
        {dur && <span className="shrink-0 text-fs-12 tabular-nums text-faint-text">{dur}</span>}
        <StatusMark status={call.status} stopped={call.stopped} size={14} />
        <Glyph name="chevron" size={14} className={cx("shrink-0 text-faint-text transition-transform duration-200 rtl:-scale-x-100", open && "rotate-90")} />
      </button>
      <div id={bodyId} className="vx-collapse" data-open={open} role="region" aria-label={d.label} inert={!open}>
        <div>
          {mounted && (
            <div className="space-y-3 px-2 pb-4 pt-2">
              {browser ? <BrowserSnapshot call={call} turnCalls={turnCalls} /> : <ToolDetail call={call} turnCalls={turnCalls} />}
              <div className="-ms-1 flex flex-wrap items-center gap-1">
                {browser && <button type="button" className="btn btn-ghost btn-sm" onClick={() => w.focusCall(call.id)}><Glyph name="web" size={14} />{t("openInBrowser")}</button>}
                <CopyButton text={() => callJson(call)} label={t("copyDetails")} />
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => w.pinTool(call)}><Glyph name="pin" size={14} />{t("pin")}</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </li>
  );
}
