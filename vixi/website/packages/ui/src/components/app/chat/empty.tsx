"use client";
// New chat: Vixi and one question above the composer, four starters under it (GET /v1/starters; docs/qa/2026-10-29/fixes/onboarding-starters.md).
// Every starter works right now, except at most one connect-first tile: it connects its app in place, then runs.
import type { Starter, StarterIcon } from "@hermes/protocol";
import { useEffect, useRef, useState } from "react";
import { Vixi } from "../../brand/mascot";
import { LearnGlyph } from "../../learn/ui/glyphs";
import { useT } from "../../i18n/provider";
import { Skeleton, Spinner, cx } from "../../ui";
import { ConnIcon } from "../connect-flow";
import { ToolGlyph, UiGlyph, type UiGlyphName } from "./tool-icons";

const UI_ICONS = new Set<StarterIcon>(["inbox", "plane", "compose"]);
const LEARN_ICONS = new Set<StarterIcon>(["cards", "quiz", "chart", "grade", "school"]);

export function StarterGlyph({ icon, className = "size-[18px]" }: { icon: StarterIcon; className?: string }) {
  if (UI_ICONS.has(icon)) return <UiGlyph name={icon as UiGlyphName} className={className} />;
  if (LEARN_ICONS.has(icon)) return <LearnGlyph name={icon} className={className} />;
  return <ToolGlyph name={icon} className={className} />;
}

/**
 * The connect-first tile's live state (chat.tsx derives it from the connect flow). "blocked": the sign-in window could
 * not open (popup blocked, or a shell without popups); tapping the tile again opens the sign-in page outside the app.
 */
export interface StarterConnectState { key: string; phase: "connecting" | "blocked" | "connected" }

/** A starter's words: translated catalog text when the entry has i18n, else the server's (model starters). */
function useStarterText() {
  const t = useT("app");
  return (s: Starter) => {
    // A catalog entry this build does not know yet (a newer server) keeps the server's English.
    if (!s.i18n || !t.has(`${s.i18n}.text`)) return { label: s.label, text: s.text };
    return { label: t(`${s.i18n}.label`), text: t(`${s.i18n}.text`) };
  };
}

/** New chat, above the composer: Vixi waves, then one question. */
export function ChatHero() {
  const t = useT("app.chat.empty");
  return (
    <div className="ct-hero" data-testid="chat-empty">
      <Vixi state="wave" size={88} priority />
      <h2 className="ct-hero-title vx-rise">{t("title")}</h2>
    </div>
  );
}

/** New chat, under the composer: four equal quiet tiles. */
export function ChatStarters({ starters, loading, onStarter, connect }: {
  starters: Starter[] | null; loading: boolean; onStarter: (s: Starter, text: string) => void;
  connect?: StarterConnectState | null;
}) {
  const words = useStarterText();
  // A background refresh never swaps tiles under the pointer or focus: hold it until the person moves away.
  const [shown, setShown] = useState(starters);
  const [gen, setGen] = useState(0);
  const held = useRef<Starter[] | null | undefined>(undefined);
  const busy = useRef(false);
  useEffect(() => {
    if (sameKeys(shown, starters)) { if (shown !== starters) setShown(starters); return; }
    if (busy.current && shown) { held.current = starters; return; }
    setShown(starters); setGen((g) => g + 1);
  }, [starters]); // eslint-disable-line react-hooks/exhaustive-deps
  const release = () => {
    busy.current = false;
    if (held.current !== undefined) { const next = held.current; held.current = undefined; setShown(next); setGen((g) => g + 1); }
  };

  const role = shown?.find((s) => s.i18n?.startsWith("learn."))
    ? (shown.some((s) => s.key.startsWith("teacher")) ? "teacher" : "student") : undefined;

  if (!shown) {
    return (
      <div className="ct-starters" aria-busy={loading || undefined} data-testid="starters-loading">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="ct-starter" aria-hidden>
            <Skeleton className="size-6" /><Skeleton className="mt-1 h-3.5 w-3/5" /><Skeleton className="h-3 w-full" />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div
      key={gen} className={cx(gen ? "vx-fade" : "vx-stagger", "ct-starters")}
      data-role={role} data-testid="starters"
      onPointerEnter={() => { busy.current = true; }}
      onPointerLeave={(e) => { if (!e.currentTarget.contains(document.activeElement)) release(); }}
      onFocus={() => { busy.current = true; }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null) && !e.currentTarget.matches(":hover")) release(); }}
    >
      {shown.map((s) => (
        <StarterTile key={s.key} s={s} words={words(s)} onPick={onStarter} connect={connect && connect.key === s.key ? connect : null} />
      ))}
    </div>
  );
}

const sameKeys = (a: Starter[] | null, b: Starter[] | null) => (a?.map((s) => s.key).join() ?? "") === (b?.map((s) => s.key).join() ?? "") && !!a === !!b;

function StarterTile({ s, words, onPick, connect }: {
  s: Starter; words: { label: string; text: string };
  onPick: (s: Starter, text: string) => void; connect: StarterConnectState | null;
}) {
  const t = useT("app.chat.empty");
  const prefill = s.action === "prefill";
  const text = prefill ? `${words.text.trim()}…` : words.text;
  const aria = prefill ? t("fillTopic", { text: words.text.trim() })
    : s.connect ? t("connectThen", { name: s.connect.name, label: words.label })
    : t("suggestionLabel", { label: words.label, text: words.text });
  return (
    <button
      type="button" onClick={() => onPick(s, words.text)} data-testid="suggestion" data-starter={s.key}
      data-prefill={prefill ? "true" : undefined} data-connect={s.connect?.id} aria-label={aria}
      aria-busy={connect?.phase === "connecting" || undefined} className="ct-starter"
    >
      <span className="tile tile-sm"><StarterGlyph icon={s.icon} /></span>
      <span className="ct-starter-label">{words.label}</span>
      <span className="ct-starter-text">{text}</span>
      {s.connect && <ConnectPill s={s} state={connect} />}
    </button>
  );
}

function ConnectPill({ s, state }: { s: Starter; state: StarterConnectState | null }) {
  const t = useT("app.chat.empty");
  const conn = s.connect!;
  const phase = state?.phase ?? "idle";
  return (
    <span className={cx("badge mt-1", phase === "connected" && "badge-success", phase === "blocked" && "badge-accent")} data-phase={phase} aria-live="polite">
      {phase === "connecting" ? <Spinner className="size-3" />
        : phase === "connected" ? <UiGlyph name="check" className="size-3.5" />
        : phase === "blocked" ? <UiGlyph name="external" className="size-3.5" />
        : <ConnIcon c={{ icon: conn.id, name: conn.name }} size={14} />}
      <span>{phase === "connecting" ? t("connecting") : phase === "connected" ? t("connected") : phase === "blocked" ? t("openSignIn") : t("connect", { name: conn.name })}</span>
    </span>
  );
}
