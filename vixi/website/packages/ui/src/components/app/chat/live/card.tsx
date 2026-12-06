"use client";
// A live card in the thread, drawn where its ui_show call was, always at the card's latest version.
// One shell for every card (docs/design/SYSTEM.md, "Cards made by Vixi"): header (tile + title + subtitle + state
// badge + collapse chevron), body (16 padding, 12 between nodes), footer (actions on the right, one primary).
// Open while it needs you; once final it settles to the header and a one-line result, and the chevron reopens it.
import { Component, memo, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  UI_SCHEMA, actionState, cardActions, formErrors, uiActionText, validateCard, walkNodes,
  type UiCard, type UiCardState, type UiTone,
} from "@hermes/protocol";
import { useT } from "../../../i18n/provider";
import { Spinner, cx } from "../../../ui";
import { ToolGlyph, UiGlyph } from "../tool-icons";
import { CardCtx, type CardApi } from "./card-context";
import { useLiveActions, useLiveIndex } from "./context";
import { DrawnCheck } from "./icons";
import { actionValues } from "./logic";
import { useHeightTween } from "./motion";
import { Footer, Nodes } from "./nodes";
import "./live.css";

const BADGE: Record<UiTone, string> = { neutral: "", working: "badge-accent", success: "badge-success", warning: "badge-warn", danger: "badge-danger" };

/** The card a ui_show call renders (latest state across the session); nothing if the call has no card. */
export const LiveCard = memo(function LiveCard({ callId }: { callId: string }) {
  const card = useLiveIndex().byCall.get(callId);
  if (!card) return null;
  return <Guarded card={card} />;
});

/** Any card (gallery, tests): validated, and a crash inside falls back to the summary. */
export function Guarded({ card }: { card: UiCardState }) {
  const valid = useMemo(() => card.spec?.schema === UI_SCHEMA && validateCard(card.spec).length === 0, [card.spec]);
  if (!valid) return <Fallback spec={card.spec} />;
  return <Boundary fallback={<Fallback spec={card.spec} />}><CardView card={card} /></Boundary>;
}

class Boundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: unknown) { console.warn("live card failed to render", e); }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

/** An unknown node type, schema version or broken spec: the card's title and one-line summary in the same shell. */
function Fallback({ spec }: { spec: Partial<UiCard> | undefined }) {
  const t = useT("app.chat.live");
  const title = typeof spec?.title === "string" ? spec.title : "";
  const summary = typeof spec?.summary === "string" && spec.summary.trim() ? spec.summary : t("fallback");
  return (
    <section className="card lc-card vx-rise" data-testid="live-card" data-fallback="" aria-label={title || undefined}>
      <div className="lc-head">
        <span className="tile lc-tile-quiet" aria-hidden><ToolGlyph name="sparkle" className="size-[18px]" /></span>
        <span className="lc-head-text">
          {title && <span className="lc-title">{title}</span>}
          <span className="lc-sub lc-sub-wrap">{summary}</span>
        </span>
      </div>
    </section>
  );
}

function CardView({ card }: { card: UiCardState }) {
  const t = useT("app.chat.live");
  const live = useLiveActions();
  const latest = useLiveIndex().cards.get(card.cardId) ?? card;
  const spec = card.spec;
  const bodyId = useId();
  const [open, setOpen] = useState(!spec.done);
  // The body mounts the first time the card is open (a final card from history stays light until asked).
  const [mounted, setMounted] = useState(open);
  useEffect(() => { if (open) setMounted(true); }, [open]);
  // A card that just became final settles: the body folds away and the result line takes its place.
  const wasDone = useRef(!!spec.done);
  useEffect(() => { if (spec.done && !wasDone.current) setOpen(false); wasDone.current = !!spec.done; }, [spec.done]);

  // Local edits (not sent yet) belong to the version the user saw. When the card moves on underneath them, they are
  // kept until the user refreshes ("This card changed"); a move that answers our own click just syncs.
  const [edits, setEdits] = useState<Record<string, unknown>>({});
  const [seen, setSeen] = useState(card.version);
  const [stale, setStale] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const sentFor = useRef<number | null>(null);
  const dirty = Object.keys(edits).length > 0;
  useEffect(() => {
    if (card.version === seen) return;
    if (sentFor.current !== null || !dirty) { sentFor.current = null; setEdits({}); setShowErrors(false); setSeen(card.version); setStale(false); }
    else setStale(true);
  }, [card.version]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => { setEdits({}); setSeen(card.version); setStale(false); setShowErrors(false); };

  const values = useMemo(() => actionValues(spec, edits), [spec, edits]);
  const errors = useMemo(() => (showErrors ? formErrors(spec, values) : {}), [showErrors, spec, values]);
  const all = useMemo(() => cardActions(spec), [spec]);
  const waiting = live?.pending.get(card.cardId) === card.version;
  const ready = !card.cardId.startsWith("pending:");
  const canAct = !!live && ready && !spec.done && !live.busy && !waiting && !stale;
  const [sent, setSent] = useState<string | null>(null);
  useEffect(() => { if (!waiting) setSent(null); }, [waiting]);

  const act = useCallback((actionId: string, extra?: Record<string, unknown>) => {
    const a = all.find((x) => x.id === actionId);
    if (!a || !live || a.disabled) return;
    const st = actionState(latest, seen);
    if (st === "stale") { setStale(true); return; }
    if (st !== "ok") return;
    const vals = actionValues(spec, edits, extra);
    // Moving forward validates the inputs; a quiet action (Cancel, Not now) never blocks on them.
    if (a.style === "primary" || a.hold) {
      const errs = formErrors(spec, vals);
      if (Object.keys(errs).length) { setShowErrors(true); return; }
    }
    const text = uiActionText({ card_id: card.cardId, version: card.version, action_id: a.id, label: a.label, values: vals });
    if (live.send(text)) { sentFor.current = card.version; setSent(a.id); live.markPending(card.cardId, card.version); }
  }, [all, live, latest, seen, spec, edits, card.cardId, card.version]);

  const api = useMemo<CardApi>(() => ({
    card, spec, values, errors, act, canAct, waiting, sent, editable: !spec.done,
    setValue: (id, v) => setEdits((e) => ({ ...e, [id]: v })),
    action: (id) => all.find((a) => a.id === id),
  }), [card, spec, values, errors, act, canAct, waiting, sent, all]);

  // Actions a node fires itself (a tapped option, slot or row) are not repeated in the footer.
  const footer = useMemo(() => {
    const used = new Set<string>();
    // (A multi-choice never sends by itself, so its action stays a footer button.)
    walkNodes(spec.body, (n) => { if ("action" in n && typeof n.action === "string" && !(n.type === "choice" && n.multi)) used.add(n.action); });
    return (spec.actions ?? []).filter((a) => !used.has(a.id));
  }, [spec]);

  const tone = spec.tone ?? "neutral";
  const bodyRef = useRef<HTMLDivElement>(null);
  // The spec, not the version: while a ui_update streams in, its new spec shows before the version moves.
  useHeightTween(bodyRef, spec);
  const toggle = () => setOpen((o) => !o);
  const errorCount = Object.keys(errors).length;
  return (
    <CardCtx.Provider value={api}>
      <section
        className="card lc-card vx-rise"
        data-testid="live-card" data-card={card.cardId} data-card-id={card.cardId} data-state={spec.state ?? undefined} data-version={card.version} data-tone={tone}
        data-done={spec.done ? "true" : undefined} data-open={open}
        aria-label={spec.title}
      >
        {/* The whole header toggles (a big target); the chevron is the control assistive tech sees. */}
        <header className="lc-head lc-head-toggle" onClick={toggle}>
          <span className={cx("tile", spec.done && "lc-tile-quiet")} aria-hidden><ToolGlyph name={spec.glyph ?? "sparkle"} className="size-[18px]" /></span>
          <span className="lc-head-text">
            <span className="lc-title">{spec.title}</span>
            {spec.subtitle && <span className="lc-sub">{spec.subtitle}</span>}
          </span>
          {spec.state && (
            <span key={`${spec.state}:${tone}`} className={cx("badge vx-pop", BADGE[tone])} data-tone={tone} data-testid="live-state" aria-live="polite">
              {tone === "working" && <Spinner className="size-3" label={spec.state} />}
              {tone === "success" && <DrawnCheck className="size-3" />}
              {spec.state}
            </span>
          )}
          <button type="button" className="icon-btn icon-btn-sm lc-chev" aria-expanded={open} aria-controls={bodyId} aria-label={open ? t("hideDetails") : t("showDetails")} title={open ? t("hideDetails") : t("showDetails")}>
            <UiGlyph name="chevron-down" strokeWidth={2} />
          </button>
        </header>

        {/* Closed: the one-line result (the card's summary). */}
        <div className="vx-collapse" data-open={!open} aria-hidden={open} inert={open || undefined}>
          <div><p className="lc-result" data-testid="live-result">{spec.done && tone !== "danger" && <span className="lc-result-mark"><DrawnCheck className="size-3" /></span>}<span>{spec.summary}</span></p></div>
        </div>

        <div className="vx-collapse" id={bodyId} data-open={open} aria-hidden={!open} inert={!open || undefined}>
          <div>
            {mounted && (
              <>
                <div ref={bodyRef} className="lc-body" data-testid="live-body">
                  <Nodes nodes={spec.body} />
                  {stale && (
                    <div className="lc-note vx-fade" role="status">
                      <UiGlyph name="retry" className="size-4 shrink-0" />
                      <span className="min-w-0 flex-1">{t("changed")}</span>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={refresh}>{t("refresh")}</button>
                    </div>
                  )}
                </div>
                <Footer actions={footer} note={errorCount ? t("fixFields", { count: errorCount }) : undefined} />
              </>
            )}
          </div>
        </div>
      </section>
    </CardCtx.Provider>
  );
}
