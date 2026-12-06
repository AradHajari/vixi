"use client";
// Model pill + menu for the composer: this chat's named model option (Best = highest thinking, Fast = low thinking) or
// Default (medium thinking; the client sends tier null, upstream `/model reset`). The pill names the pick itself, so Default
// reads "Default", never the tier the server maps it to. The instance applies a pick through upstream's session model lock (sidecar model_choice.py), so it
// sticks to the chat on every device and survives reloads. Never shows model ids.
import { isSelfHosted } from "../../../lib/edition";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ModelChoiceState, ModelTier, SessionModelTier } from "@hermes/protocol";
import { useT } from "../../i18n/provider";
import { errorMessage } from "../../../lib/hermes";
import { modelView, type ModelView } from "../../../lib/composer";
import { useRouter } from "../../../platform/router";
import { Spinner, Toggle, cx } from "../../ui";
import { useApp } from "../app-root";
import { Caret, MenuItem, MenuPopover } from "./permission-menu";
import "./composer.css";

/**
 * Loads and changes this chat's model choice. Before the chat exists the pick is kept locally and handed to onSend (the
 * chat applies it right after creating the session, before the first message); after that it goes to the server.
 * `view` is null while loading and on an instance without named options (older image, or none on the plan): no pill.
 */
export function useModelChoice(sessionId: string | null) {
  const { client, toast } = useApp();
  const t = useT("app.chat.model");
  const [server, setServer] = useState<ModelChoiceState | null>(null);
  const [pending, setPending] = useState<SessionModelTier | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  /** A pick made before the chat existed, to confirm once it does. */
  const carried = useRef<SessionModelTier | undefined>(undefined);

  useEffect(() => {
    let live = true;
    const want = carried.current;
    carried.current = undefined;
    client.sessionModel(sessionId).then(async (s) => {
      if (!live) return;
      setServer(s);
      if (sessionId && want !== undefined && s.choice !== want) {
        try { const n = await client.setSessionModel(sessionId, want); if (live) setServer(n); } catch { /* shown as-is */ }
      }
    }, () => { if (live) setServer(null); });
    return () => { live = false; };
  }, [client, sessionId]);

  const view = server ? modelView(server, pending, !!sessionId) : null;

  const setChoice = useCallback(async (tier: SessionModelTier) => {
    if (!sessionId) { setPending(tier); return; }
    const prev = server;
    setServer((s) => (s ? { ...s, choice: tier, effective: tier ?? s.default } : s));
    setBusy(true);
    try { setServer(await client.setSessionModel(sessionId, tier)); }
    catch (e) { setServer(prev); toast(t("changeFailed", { error: errorMessage(e) }), "error"); }
    finally { setBusy(false); }
  }, [client, server, sessionId, toast, t]);

  /** Call when a message is sent: returns the local pick (if any) and resets it. */
  const takePending = useCallback((): SessionModelTier | undefined => {
    if (sessionId || pending === undefined) return undefined;
    const p = pending;
    carried.current = p;
    setPending(undefined);
    return p;
  }, [pending, sessionId]);

  return { view, busy, setChoice, takePending };
}

function ModelGlyph({ className = "size-[15px]" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 3.5l1.9 4.6 4.6 1.9-4.6 1.9L12 16.5l-1.9-4.6L5.5 10l4.6-1.9z" />
      <path d="M18.5 15.5l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8z" />
    </svg>
  );
}

/** The pill (the chat's pick: Default, Best or Fast; a dot when the chat has its own pick) and its menu: Default, then each option. */
export function ModelMenu({ view, busy, onChoice, align = "start", thinking, onThinking }: {
  view: ModelView; busy?: boolean; onChoice: (tier: SessionModelTier) => void; align?: "start" | "end";
  /** "Think longer" lives in this menu: the switch and its state. */
  thinking?: boolean; onThinking?: () => void;
}) {
  const t = useT("app.chat.model");
  const tc = useT("app.chat.composer");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const close = useCallback((o?: { refocus?: boolean }) => { setOpen(false); if (o?.refocus) trigger.current?.focus(); }, []);
  const name = (tier: ModelTier | null) => (tier ? t(`tier.${tier}`) : t("default"));
  const own = view.choice !== null;
  const pick = (tier: SessionModelTier) => { setOpen(false); if (tier !== view.choice) onChoice(tier); };

  return (
    <div ref={wrap} className="sm:relative">
      <button
        ref={trigger} type="button" data-testid="model-choice" data-tier={view.choice ?? "default"} data-chat={own ? "1" : undefined}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        aria-label={t("pillLabel", { tier: name(view.choice) })} title={t("triggerTitle")}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } }}
        className="chip"
      >
        <span className="cmp-mode-icon">
          {busy ? <Spinner className="size-3.5" label={t("saving")} /> : <ModelGlyph />}
          {(own || thinking) && <span className="cmp-mode-dot" aria-hidden />}
        </span>
        <span className="max-w-[7rem] truncate max-[440px]:sr-only">{name(view.choice)}</span>
        <Caret />
      </button>
      <MenuPopover fit open={open} onClose={close} anchor={wrap} label={t("label")} id={menuId} align={align}
        className="w-[19rem] max-w-[calc(100vw-1.5rem)] max-sm:inset-x-0 max-sm:w-auto max-sm:max-w-none">
        <p className="menu-label">{t("label")}</p>
        <MenuItem radio checked={!own} testid="model-default" onSelect={() => pick(null)}
          hint={t("defaultHint")}>{t("default")}</MenuItem>
        {view.state.tiers.filter((x) => x.available || !isSelfHosted()).map(({ id, available }) => (
          <MenuItem key={id} radio={available} checked={view.choice === id} testid={`model-${id}`}
            onSelect={() => (available ? pick(id) : (setOpen(false), router.push("/app/billing")))}
            hint={available ? t(`desc.${id}`) : t("locked")}>
            <span className={cx(!available && "text-muted")}>{name(id)}</span>
          </MenuItem>
        ))}
        <p className="menu-note">{t("keepsHistory")}</p>
        {onThinking && (
          <>
            <div className="menu-sep" />
            <div className="cmp-switch-row">
              <span className="min-w-0 flex-1">
                <span className="block text-fs-14 text-text">{tc("thinkingOn")}</span>
                <span className="menu-hint">{thinking ? tc("thinkingOnTitle") : tc("thinkingOffTitle")}</span>
              </span>
              <Toggle id="toggle-thinking" checked={!!thinking} onChange={onThinking} label={thinking ? tc("thinkingOnLabel") : tc("thinkingOffLabel")} />
            </div>
          </>
        )}
      </MenuPopover>
    </div>
  );
}
