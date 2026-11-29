// "This event / This and following / All events" for edits and deletes of a recurring event (docs/TIME.md §7.1).
// A sheet, not an Alert: Android alerts hold at most three buttons. `const scope = useScopeAsk()` → `await scope.ask("delete")`.
import type { RecurScope } from "@hermes/client";
import { useCallback, useRef, useState } from "react";
import { tr } from "@/i18n";
import { Sheet, SheetOption } from "@/components/ui";

export function useScopeAsk() {
  const [mode, setMode] = useState<"edit" | "delete" | null>(null);
  const resolver = useRef<((s: RecurScope | null) => void) | null>(null);
  const ask = useCallback((m: "edit" | "delete") => new Promise<RecurScope | null>((res) => { resolver.current?.(null); resolver.current = res; setMode(m); }), []);
  const done = (s: RecurScope | null) => { resolver.current?.(s); resolver.current = null; setMode(null); };
  const node = (
    <Sheet open={mode !== null} onClose={() => done(null)} title={mode === "delete" ? tr("Delete repeating event") : tr("Change repeating event")} testID="scope-sheet">
      <SheetOption icon="calendar-outline" label={tr("This event")} description={mode === "delete" ? tr("Delete only this one") : tr("Change only this one")} onPress={() => done("this")} testID="scope-this" />
      <SheetOption icon="play-forward-outline" label={tr("This and following events")} onPress={() => done("following")} testID="scope-following" />
      <SheetOption icon="repeat-outline" label={tr("All events")} description={tr("Every event in the series")} onPress={() => done("all")} testID="scope-all" tone={mode === "delete" ? "danger" : undefined} />
    </Sheet>
  );
  return { ask, node };
}
