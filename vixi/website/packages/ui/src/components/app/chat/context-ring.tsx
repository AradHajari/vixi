"use client";
// The context ring in the composer's bottom row: how full this chat's context window is. A calm ring at rest (no number);
// hover, keyboard focus or a tap opens a compact, zero-overflow popover with the essential numbers from context_meter.py.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { COMPACTION_LIMIT_PRESETS, type ContextMeter } from "@hermes/protocol";
import { useLocale, useT } from "../../i18n/provider";
import { contextBus } from "../../../lib/context-bus";
import {
  NO_DRAFT, usedKnown, cachedShare, compactionFreed, contextLevel, currentUsed, emptyMeter, formatTokens, mergeMeter, percentLabel, percentOf, shortTokens, untilCompaction, usageRows, type Draft,
} from "../../../lib/context-meter";
import { cx } from "../../ui";
import { useApp } from "../app-root";
import { usePresence } from "./permission-menu";
import "../code/code.css";
import "./composer.css";

const R = 7;
const C = 2 * Math.PI * R;
const REFRESH_DEBOUNCE_MS = 500;
const REFRESH_MIN_GAP_MS = 1500;

/** Loads this chat's meter once, then follows the stream's pushes; reads it again (debounced) only when told something changed. */
export function useContextMeter(sessionId: string | null, modelKey: string | null) {
  const { client } = useApp();
  const [meter, setMeter] = useState<ContextMeter | null>(() => contextBus.latest(sessionId));
  const [compacting, setCompacting] = useState(false);
  const sid = useRef(sessionId);
  sid.current = sessionId;
  const last = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const read = useCallback(() => {
    const id = sid.current;
    if (!id) return;
    last.current = Date.now();
    client.sessionContext(id).then((m) => {
      if (sid.current === id && m) {
        setMeter((p) => mergeMeter(p, m, id));
        contextBus.set(id, m);
      }
    }, () => undefined);
  }, [client]);
  const soon = useCallback(() => {
    clearTimeout(timer.current);
    const wait = Math.max(REFRESH_DEBOUNCE_MS, REFRESH_MIN_GAP_MS - (Date.now() - last.current));
    timer.current = setTimeout(read, wait);
  }, [read]);

  useEffect(() => {
    setMeter(contextBus.latest(sessionId));
    setCompacting(false);
    clearTimeout(timer.current);
    read();
    return () => clearTimeout(timer.current);
  }, [sessionId, modelKey, read]);

  useEffect(() => contextBus.subscribe((s) => {
    if (s.sessionId !== sid.current) return;
    if (s.kind === "meter") setMeter((p) => mergeMeter(p, s.meter, s.sessionId));
    else if (s.kind === "compacting") setCompacting(s.on);
    else soon();
  }), [soon]);

  return { meter, compacting };
}

export function ContextRing({ sessionId, modelKey, tier = null, draft = NO_DRAFT, className }: { sessionId: string | null; modelKey: string | null; tier?: string | null; draft?: Draft; className?: string }) {
  const t = useT("app.chat.contextRing");
  const locale = useLocale();
  const { client, toast } = useApp();
  const { meter, compacting } = useContextMeter(sessionId, modelKey);
  const m = useMemo(() => meter ?? emptyMeter(sessionId ?? ""), [meter, sessionId]);
  const [open, setOpen] = useState(false);
  const [savingLimit, setSavingLimit] = useState(false);
  const { mounted, shown } = usePresence(open);
  const id = useId();
  const wrap = useRef<HTMLSpanElement>(null);
  // Hover and focus only peek; a click (or tap) pins the details open until the next click, Esc or a press elsewhere.
  const pinned = useRef(false);
  useEffect(() => { if (!open) pinned.current = false; }, [open]);

  const { tokens, estimate } = currentUsed(meter, draft);
  const f = percentOf(tokens, m.window_tokens) / 100;
  const markAt = percentOf(m.compact_at_tokens, m.window_tokens) / 100;
  const level = contextLevel(tokens, m.compact_at_tokens, m.window_tokens);
  const n = (v: number) => formatTokens(v, locale);
  const us = untilCompaction(tokens, m.compact_at_tokens);
  const share = cachedShare(m);
  const freed = compactionFreed(m);
  const rows = usageRows(meter);
  const tm = useT("app.chat.model");
  const bd = m.breakdown;
  const known = usedKnown(meter, !!sessionId);
  const approx = estimate && tokens > 0 ? "~" : "";

  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", esc); };
  }, [open]);

  const limitPresets = useMemo(
    () => COMPACTION_LIMIT_PRESETS.filter((v) => v <= m.window_tokens),
    [m.window_tokens],
  );
  const activeOverride = m.compact_at_override ?? null;
  const defaultAt = m.compact_at_default ?? m.compact_at_tokens;

  async function pickLimit(next: number | null) {
    if (!sessionId || savingLimit || next === activeOverride) return;
    setSavingLimit(true);
    try {
      const updated = await client.setSessionCompactionLimit(sessionId, next);
      if (updated) contextBus.set(sessionId, updated);
    } catch {
      toast(t("limitFailed"), "error");
    } finally {
      setSavingLimit(false);
    }
  }

  const when = (sec: number) => {
    const mins = Math.round((Date.now() / 1000 - sec) / 60);
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    return mins < 60 ? rtf.format(-Math.max(0, mins), "minute") : mins < 1440 ? rtf.format(-Math.round(mins / 60), "hour") : rtf.format(-Math.round(mins / 1440), "day");
  };

  return (
    <span ref={wrap} className={cx("tm cmp-ctx", className)} data-level={known ? level : "ok"} data-unknown={!known || undefined} data-testid="context-ring" data-busy={compacting || undefined}
      onPointerEnter={(e) => { if (e.pointerType === "mouse") setOpen(true); }} onPointerLeave={(e) => { if (e.pointerType === "mouse" && !pinned.current) setOpen(false); }}>
      <button type="button" className="icon-btn cmp-ctx-btn" aria-expanded={open} aria-describedby={mounted ? id : undefined}
        aria-label={known ? t("label", { used: `${approx}${n(tokens)}`, window: n(m.window_tokens) }) : t("notMeasured")}
        onClick={() => { const pin = !pinned.current; pinned.current = pin; setOpen(pin); }} onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) setOpen(true); }}>
        <svg className="tm-ring" viewBox="0 0 18 18" aria-hidden>
          <circle className="bg" cx="9" cy="9" r={R} />
          <circle className="fg" cx="9" cy="9" r={R} strokeDasharray={C} strokeDashoffset={C * (1 - f)} />
          <line className="mark" x1="9" y1="0.4" x2="9" y2="3.6" transform={`rotate(${Math.round(markAt * 360)} 9 9)`} />
        </svg>
      </button>
      {mounted && (
        <div id={id} role="tooltip" data-state={shown && open ? "open" : "closed"} className="menu pop tm-pop cmp-ctx-pop">
          <div className="cmp-ctx-head">
            <span className="cmp-ctx-title">
              <b>{t("title")}</b>
              {(tier || m.model) && <span className="cmp-ctx-model" title={m.model ?? undefined}>{[tier ? tm(`tier.${tier}`) : null, m.model].filter(Boolean).join(" · ")}</span>}
            </span>
            {known
              ? <span className="cmp-ctx-num">{approx}{shortTokens(tokens)} / {shortTokens(m.window_tokens)} {t("tokens")} · {approx}{percentLabel(percentOf(tokens, m.window_tokens))}</span>
              : <span className="cmp-ctx-num">{t("notMeasured")}</span>}
          </div>
          {known && (
            <div className="tm-bar cmp-ctx-bar" aria-hidden>
              <i style={{ width: `${f * 100}%` }} />
              <u style={{ insetInlineStart: `${markAt * 100}%` }} />
            </div>
          )}
          {!known ? <p className="cmp-ctx-note">{t("notMeasuredNote")}</p>
            : compacting ? <p className="cmp-ctx-line">{t("summarizing")}</p>
            : level === "full" ? <p className="cmp-ctx-line cmp-ctx-warn">{t("full")}</p>
            : <p className={cx("cmp-ctx-line cmp-ctx-sub", level !== "ok" && "cmp-ctx-warn")}>
                {us.tokens > 0 ? t("untilSummary", { pct: us.pct, at: shortTokens(m.compact_at_tokens) }) : t("pastSummary", { at: shortTokens(m.compact_at_tokens) })}
              </p>}

          {known && bd && (
            <section>
              <dl className="cmp-ctx-kv">
                <dt>{t("bdSystem")}</dt><dd>{shortTokens(bd.system_tools)}</dd>
                <dt>{t("bdMessages")}</dt><dd>{shortTokens(bd.messages)}</dd>
                {bd.images > 0 && <><dt>{t("bdImages", { count: m.images })}</dt><dd>{shortTokens(bd.images)}</dd></>}
                {share !== null && <><dt>{t("bdCached")}</dt><dd>{share}%</dd></>}
              </dl>
            </section>
          )}

          {(rows.chat || rows.last || rows.helpers) && (
            <section>
              <dl className="cmp-ctx-kv">
                {rows.last && (
                  <>
                    <dt>{t("lastCall")}</dt>
                    <dd>
                      <span>{shortTokens(rows.last.total)}</span>
                      {rows.last.hit != null && <em>{rows.last.hit}%</em>}
                      {rows.last.cost && <b>{rows.last.cost}</b>}
                    </dd>
                  </>
                )}
                {rows.chat && (
                  <>
                    <dt>{t("thisChat")}</dt>
                    <dd>
                      <span>{shortTokens(rows.chat.total)}</span>
                      {rows.chat.hit != null && <em>{rows.chat.hit}%</em>}
                      {rows.chat.cost && <b>{rows.chat.cost}</b>}
                    </dd>
                  </>
                )}
                {rows.helpers && (
                  <>
                    <dt>{t("helpers", { count: rows.helpers.sessions })}</dt>
                    <dd>
                      <span>{shortTokens(rows.helpers.total)}</span>
                      {rows.helpers.hit != null && <em>{rows.helpers.hit}%</em>}
                      {rows.helpers.cost && <b>{rows.helpers.cost}</b>}
                    </dd>
                  </>
                )}
              </dl>
              {rows.helpers && rows.withHelpers && (
                <div className="cmp-ctx-total" data-testid="ctx-with-helpers">
                  <span>{t("rTotal")}</span>
                  <b>{rows.withHelpers}</b>
                </div>
              )}
            </section>
          )}

          {sessionId && limitPresets.length > 1 && (
            <section className="cmp-ctx-limit">
              <div className="cmp-ctx-limit-head">
                <span>{t("limitTitle")}</span>
                <span className="cmp-ctx-limit-cur">
                  {activeOverride == null ? t("limitDefault", { at: shortTokens(defaultAt) }) : t("limitThisChat", { at: shortTokens(m.compact_at_tokens) })}
                </span>
              </div>
              <div className="cmp-ctx-chips" role="radiogroup" aria-label={t("limitTitle")}>
                <button
                  type="button" role="radio" aria-checked={activeOverride == null} disabled={savingLimit}
                  className={cx("cmp-ctx-chip", activeOverride == null && "on")}
                  data-testid="ctx-limit-default"
                  onClick={() => void pickLimit(null)}
                >
                  {t("limitAuto")}
                </button>
                {limitPresets.map((v) => {
                  const on = activeOverride === v;
                  return (
                    <button
                      key={v} type="button" role="radio" aria-checked={on} disabled={savingLimit}
                      className={cx("cmp-ctx-chip", on && "on")}
                      data-testid={`ctx-limit-${Math.round(v / 1000)}k`}
                      onClick={() => void pickLimit(v)}
                    >
                      {shortTokens(v)}
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {m.compactions.count > 0 && (
            <section>
              <p className="cmp-ctx-note">
                {t("compactions", { count: m.compactions.count })}
                {freed ? ` · ${t("lastFreed", { when: when(m.compactions.last!.at), before: shortTokens(freed.before), after: shortTokens(freed.after) })}`
                  : m.compactions.last ? ` · ${t("last", { when: when(m.compactions.last.at) })}` : ""}
              </p>
            </section>
          )}
        </div>
      )}
    </span>
  );
}
