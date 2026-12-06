"use client";
// Changes to the list that Vixi or an agent proposed on their own (docs/AGENTS.md §2). Nothing has changed until the
// person accepts one. Each suggestion is one compact row: what would change, why, and Accept / Dismiss. The Tasks page
// shows them as a strip above the list; the chat card for `todo_suggest` lists the same rows (chat/time/todo-cards.tsx).
import { useEffect, useRef, useState } from "react";
import type { TodoListDto, TodoSuggestionDto, UserAgentDto } from "@hermes/client";
import { Icon } from "../app/icons";
import { useLocale, useT } from "../i18n/provider";
import type { TimeStore } from "../calendar/use-time";
import { fmtTaskDay, repeatOf } from "./task-parts";
import "./tasks.css";

type T = (k: string, v?: Record<string, string | number>) => string;
interface Lookup { byId: (id: string | null | undefined) => UserAgentDto | undefined; lists: TodoListDto[]; today: string; locale: string }

const ICON: Record<TodoSuggestionDto["kind"], string> = { add: "plus", update: "edit", complete: "check", delete: "trash" };

/** What a suggestion would do, in one line ("Add “Book a table”"), and the details it would set ("Tomorrow · For Atlas"). */
export function describeSuggestion(s: TodoSuggestionDto, t: T, x: Lookup): { what: string; facts: string[] } {
  const f = s.fields ?? {};
  const facts: string[] = [];
  const day = (d: string) => fmtTaskDay(d, x.today, x.locale, t);
  if (s.kind === "update" && f.title && f.title !== s.title) facts.push(t("suggest.fact.rename", { title: f.title }));
  if (f.dueDate) facts.push(t("suggest.fact.due", { day: day(f.dueDate) }));
  else if (f.dueAt) facts.push(t("suggest.fact.due", { day: day(localDay(f.dueAt)) }));
  if (f.plannedFor) facts.push(t("suggest.fact.planned", { day: day(f.plannedFor) }));
  if (s.kind === "update" && (f.dueDate === null || f.plannedFor === null) && !f.dueDate && !f.plannedFor) facts.push(t("suggest.fact.noDay"));
  if (f.priority !== undefined) facts.push(t(`suggest.fact.priority.${f.priority}`));
  if (f.agentId) facts.push(t("suggest.fact.owner", { name: x.byId(f.agentId)?.name ?? t("owner.agent") }));
  else if (f.assignee === "vixi") facts.push(t("suggest.fact.owner", { name: t("owner.vixi") }));
  else if (f.assignee === "me" || (s.kind === "update" && f.agentId === null)) facts.push(t("suggest.fact.ownerMe"));
  if (f.listId) { const l = x.lists.find((y) => y.id === f.listId); if (l) facts.push(t("suggest.fact.list", { name: l.name })); }
  if (f.recurrence) { const r = repeatOf(f.recurrence); facts.push(t(`repeat.${r}`)); }
  if (typeof f.notes === "string" && f.notes.trim()) facts.push(t("suggest.fact.notes"));
  return { what: t(`suggest.what.${s.kind}`, { title: s.kind === "add" ? f.title ?? s.title : s.title }), facts };
}
function localDay(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/** The toast line after a suggestion was applied ("Added “Book a table”"). */
export const appliedText = (s: TodoSuggestionDto, t: T) => t(`suggest.applied.${s.kind}`, { title: s.kind === "add" ? s.fields?.title ?? s.title : s.title });

/** Keeps items that left the list for one fold (so their row can close instead of vanishing). */
export function useLingering<V extends { id: string }>(items: V[], ms = 340): Array<{ item: V; gone: boolean }> {
  const [, bump] = useState(0);
  const last = useRef<V[]>([]);
  const ghosts = useRef(new Map<string, { item: V; after: string | null; until: number }>());
  const ids = new Set(items.map((x) => x.id));
  for (let i = 0; i < last.current.length; i++) {
    const x = last.current[i]!;
    if (!ids.has(x.id) && !ghosts.current.has(x.id)) ghosts.current.set(x.id, { item: x, after: last.current[i - 1]?.id ?? null, until: Date.now() + ms });
  }
  for (const id of [...ghosts.current.keys()]) if (ids.has(id) || ghosts.current.get(id)!.until <= Date.now()) ghosts.current.delete(id);
  last.current = items;
  const pending = ghosts.current.size;
  useEffect(() => {
    if (!pending) return;
    const i = setTimeout(() => bump((n) => n + 1), ms + 20);
    return () => clearTimeout(i);
  });
  const out: Array<{ item: V; gone: boolean }> = items.map((item) => ({ item, gone: false }));
  for (const g of ghosts.current.values()) {
    const at = g.after ? out.findIndex((o) => o.item.id === g.after) : -1;
    out.splice(at + 1, 0, { item: g.item, gone: true });
  }
  return out;
}

/** One suggestion: icon, what + details, why (and who, when an agent proposed it), Dismiss and Accept. */
export function SuggestionRow({ s, gone, store, lookup, as: Tag = "li" }: { s: TodoSuggestionDto; gone?: boolean; store: TimeStore; lookup: Lookup; as?: "li" | "div" }) {
  const t = useT("app.tasks");
  const [busy, setBusy] = useState<null | "accept" | "dismiss">(null);
  const { what, facts } = describeSuggestion(s, t, lookup);
  const who = lookup.byId(s.agentId);
  const accept = () => { setBusy("accept"); void store.acceptSuggestion(s, appliedText(s, t)).finally(() => setBusy(null)); };
  const dismiss = () => { setBusy("dismiss"); void store.dismissSuggestion(s).finally(() => setBusy(null)); };
  return (
    <Tag className="tk-sug vx-collapse" data-open={!gone} data-kind={s.kind} data-testid="task-suggestion">
      <div inert={gone || undefined}>
        <div className="tk-sug-in">
          <span className="tile" aria-hidden><Icon name={ICON[s.kind]} strokeWidth={s.kind === "complete" ? 2 : 1.7} /></span>
          <div className="tk-sug-text">
            <p className="tk-sug-what">{what}</p>
            {facts.length > 0 && <p className="tk-sug-facts">{facts.join(" · ")}</p>}
            {(s.reason || who) && (
              <p className="tk-sug-why">
                {who && <span className="tk-sug-who"><span className="tk-emoji" aria-hidden>{who.emoji}</span>{who.name}</span>}
                {s.reason}
              </p>
            )}
          </div>
          <div className="tk-sug-acts">
            <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={dismiss} aria-label={t("suggest.dismissThis", { what })} data-testid="suggestion-dismiss">{t("suggest.dismiss")}</button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={accept} aria-label={t("suggest.acceptThis", { what })} data-testid="suggestion-accept">{t("suggest.accept")}</button>
          </div>
        </div>
      </div>
    </Tag>
  );
}

/** How many rows the strip shows before "Show all". */
const STRIP_MAX = 3;

/** "Suggested by Vixi": the open suggestions above the list, with Accept all. Folds away when there are none. */
export function SuggestionStrip({ store, suggestions, byId, lists, today }: { store: TimeStore; suggestions: TodoSuggestionDto[]; byId: Lookup["byId"]; lists: TodoListDto[]; today: string }) {
  const t = useT("app.tasks");
  const locale = useLocale();
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const shown = all ? suggestions : suggestions.slice(0, STRIP_MAX);
  const rows = useLingering(shown);
  const lookup: Lookup = { byId, lists, today, locale };
  const acceptAll = () => {
    setBusy(true);
    void store.acceptSuggestions(suggestions, (n) => t("suggest.appliedAll", { count: n })).finally(() => setBusy(false));
  };
  const open = suggestions.length > 0;
  return (
    <section className="vx-collapse tk-sugs" data-open={open} aria-label={t("suggest.title")} data-testid="task-suggestions">
      <div inert={!open || undefined}>
        <div className="tk-sugs-head">
          <h2 className="section-title"><Icon name="sparkle" className="size-3.5" />{t("suggest.title")}<span className="tk-count">{suggestions.length || ""}</span></h2>
          {suggestions.length > 1 && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={acceptAll} data-testid="suggestion-accept-all">{t("suggest.acceptAll")}</button>}
        </div>
        <ul className="group tk-sug-list">
          {rows.map(({ item, gone }) => <SuggestionRow key={item.id} s={item} gone={gone} store={store} lookup={lookup} />)}
        </ul>
        {suggestions.length > STRIP_MAX && (
          <button type="button" className="btn btn-ghost btn-sm tk-sugs-more" aria-expanded={all} onClick={() => setAll((a) => !a)}>
            {all ? t("suggest.showFewer") : t("suggest.showAll", { count: suggestions.length })}
          </button>
        )}
      </div>
    </section>
  );
}
