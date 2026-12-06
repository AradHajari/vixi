"use client";
// Chat cards for the todo tools that came with agents (docs/AGENTS.md §5): the line a deleted todo leaves behind (with
// Undo), and the suggestions a `todo_suggest` call made, as the same rows the Tasks page shows, to accept or dismiss
// right in the thread. Suggestions stay live through the shared time store, so one handled on the Tasks page goes here too.
import { useEffect, useMemo, useState } from "react";
import type { ToolCall } from "@hermes/client";
import Link from "../../../../platform/router";
import { useLocale, useT } from "../../../i18n/provider";
import { Spinner } from "../../../ui";
import { useAgents } from "../../../agents/use-agents";
import { todayKey, useTime } from "../../../calendar/use-time";
import { SuggestionRow, useLingering } from "../../../tasks/suggestions";
import { DoneLine, Head, Shell } from "./cards";

/** "Deleted “Renew passport”" with Undo (the change id of the delete), where the todo's card would have been. */
export function TodoDeletedLine({ title, call, changeId }: { title: string; call: ToolCall; changeId: string | null }) {
  const t = useT("app.tasks");
  return <DoneLine text={title ? t("suggest.applied.delete", { title }) : t("card.deleted")} call={call} changeId={changeId} />;
}

/** The suggestions one `todo_suggest` call made: what would change and why, Accept / Dismiss per row, Accept all. */
export function TodoSuggestionsCard({ ids }: { ids: string[] }) {
  const t = useT("app.tasks");
  const locale = useLocale();
  const { store, state } = useTime();
  const { byId } = useAgents();
  const [busy, setBusy] = useState(false);
  useEffect(() => { void store.loadSuggestions().catch(() => undefined); }, [store]);
  const open = useMemo(() => { const want = new Set(ids); return state.suggestions.filter((s) => want.has(s.id)); }, [state.suggestions, ids]);
  const rows = useLingering(open);
  const lookup = { byId, lists: state.lists, today: todayKey(), locale };
  const loading = !state.suggestionsLoaded;
  const acceptAll = () => {
    setBusy(true);
    void store.acceptSuggestions(open, (n) => t("suggest.appliedAll", { count: n })).finally(() => setBusy(false));
  };
  return (
    <Shell testid="time-suggestions-card" label={t("suggest.title")}>
      <Head icon="sparkle" title={t("card.suggestions", { count: loading ? ids.length : Math.max(open.length, 1) })} sub={open.length || loading ? t("card.suggestionsSub") : undefined}
        end={loading ? <Spinner className="size-4" /> : undefined} />
      {!loading && (
        <div className="vc-body">
          {rows.length > 0
            ? <ul className="vc-rows tk-sug-list">{rows.map(({ item, gone }) => <SuggestionRow key={item.id} s={item} gone={gone} store={store} lookup={lookup} />)}</ul>
            : <p className="text-muted" role="status">{t("card.handled")}</p>}
        </div>
      )}
      <div className="vc-foot">
        {open.length > 1 && <button type="button" className="btn btn-ghost" disabled={busy} onClick={acceptAll} data-testid="suggestion-accept-all">{t("suggest.acceptAll")}</button>}
        <Link href="/app/tasks" className="btn btn-secondary">{t("card.openTasks")}</Link>
      </div>
    </Shell>
  );
}
