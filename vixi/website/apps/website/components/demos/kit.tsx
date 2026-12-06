import { createContext, useContext, useState, type CSSProperties, type ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { AppTile, Ico, type AppKey, type IconName } from "./icons";
import { ChatScroll } from "./chat-scroll";
import { engage } from "./hooks";
import { streamed, typed, typedEnd } from "./timeline";
import { MascotImg } from "@vixi/ui/components/brand/responsive";

export function cx(...c: Array<string | false | null | undefined>) { return c.filter(Boolean).join(" "); }

export const MASCOT = (pose: string) => `/brand/mascot/${pose}.webp`;

/**
 * Vixi as the whole mascot: the full prism body, transparent, never cropped, masked or put in a circle. For profile
 * headers and app labels only; chat messages carry no avatar (Arad: assistant replies are plain, left-aligned).
 */
export function TutiFigure({ size: base = 30, pose = "hello2", className }: { size?: number; pose?: string; className?: string }) {
  // Every pose renders 1.6x its nominal size so Vixi reads at header size; the devices slide was the reference.
  const size = Math.round(base * 1.6);
  return (
    <MascotImg pose={pose} px={size} alt="" aria-hidden width={size} height={size} draggable={false} decoding="async" loading="lazy"
      className={cx("inline-block shrink-0 select-none object-contain", className)} style={{ width: size, height: size }} />
  );
}

export function Spinner({ size = 12, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={cx("dm-spin", className)} aria-hidden>
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity=".22" strokeWidth="2" />
      <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function Person({ name, hue, size = 26, className }: { name: string; hue: string; size?: number; className?: string }) {
  const initials = name.split(" ").map((s) => s[0]).join("").slice(0, 2);
  return (
    <span aria-hidden className={cx("inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white", className)}
      style={{ width: size, height: size, fontSize: size * 0.38, background: hue, letterSpacing: "-0.02em" }}>
      {initials}
    </span>
  );
}

export const HUES = {
  violet: "linear-gradient(140deg,#b3a6ff,#7b6cf2)",
  sky: "linear-gradient(140deg,#8fdcff,#4aa8f0)",
  mint: "linear-gradient(140deg,#8ff0c6,#2fbf88)",
  peach: "linear-gradient(140deg,#ffc6a3,#f78f62)",
  rose: "linear-gradient(140deg,#ffb3c8,#f0708f)",
  ink: "linear-gradient(140deg,#5a5a68,#24242e)",
  sand: "linear-gradient(140deg,#f2d49a,#d9a656)",
};

export function Chip({ children, tone = "plain", className, style }: { children: ReactNode; tone?: "plain" | "iris" | "success" | "warn" | "danger" | "prism"; className?: string; style?: CSSProperties }) {
  const tones: Record<string, string> = {
    plain: "bg-(--d-mist) text-(--d-muted) border-(--d-line)",
    iris: "bg-(--d-iris-soft) text-(--d-iris-text) border-transparent",
    success: "bg-(--d-success-soft) text-(--d-success-text) border-transparent",
    warn: "bg-[color-mix(in_oklab,#f5a524_14%,transparent)] text-(--d-warn-text) border-transparent",
    danger: "bg-(--d-danger-soft) text-(--d-danger-text) border-transparent",
    // "prism" is kept as an alias: the spectrum is reserved for the hero word, the signed seal and the thinking shimmer.
    prism: "bg-(--d-iris-soft) text-(--d-iris-text) border-transparent",
  };
  return <span className={cx("inline-flex max-w-full items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11.5px] font-medium leading-[18px]", tones[tone], className)} style={style}>{children}</span>;
}

/* ---------- chat ---------- */

/** `label` is the done label; `running` (optional) shows while the step is in progress ("Reading…" → "Read 38 emails"). */
export type ChatStep = { label: string; at: number; done: number; running?: string; icon?: IconName };
/** `only: "phone"` blocks render in the phone variant alone (where there is no app surface beside the chat). */
export type ChatBlock = ({ at: number; text: string; wps?: number } | { at: number; node: (t: number) => ReactNode }) & { only?: "phone" };
export type ChatScript = {
  prompt: string;
  /** Optional, scenario-specific line from Vixi in the idle frame. Never a stock hello shared across demos. */
  greeting?: string;
  /** Deprecated and ignored: threads start with your request (no earlier history). */
  earlier?: { day: string; you: string; tuti: string };
  voice?: boolean;
  typeAt?: number;
  cps?: number;
  /** Status line under Vixi's name: [at, text]. */
  status: Array<[number, string]>;
  steps: ChatStep[];
  blocks: ChatBlock[];
  doneAt: number;
  doneLabel?: string;
};

export const TYPE_AT = 250;
export const CPS = 46;
/** The quiet beat between your message landing and Vixi starting, so a viewer can read the request first. */
export const TUTI_DELAY = 650;
/** When your message bubble appears in the thread. */
export function bubbleAt(prompt: string, typeAt = TYPE_AT, cps = CPS) { return typedEnd(prompt, typeAt, cps) + 380; }
/**
 * When Vixi starts on the request: the base every script times its steps from. It sits TUTI_DELAY after the bubble
 * lands, so all scenarios get the same reading pause without retiming them one by one.
 */
export function sendAt(prompt: string, typeAt = TYPE_AT, cps = CPS) { return bubbleAt(prompt, typeAt, cps) + TUTI_DELAY; }

/** The tool a step belongs to, read from its words (steps carry no icon of their own unless `icon` is set). */
export function stepIcon(label: string): IconName {
  const l = label.toLowerCase();
  const rules: Array<[RegExp, IconName]> = [
    [/remember|memory|usual|from memory/, "bookmark"],
    [/\.pdf|pdf|deck|slides|sheet|spreadsheet/, "file"],
    [/weather|rain|forecast/, "rain"],
    [/calendar|clash|reminder|invite|meeting|free\b/, "calendar"],
    [/flight|seat|trip|hotel|boarding|airport|itinerary|travel/, "plane"],
    [/slack|#\w|channel|thread/, "hash"],
    [/mail|inbox|gmail|draft|repl(y|ies)/, "mail"],
    [/chat|whatsapp|message|group|told|post/, "bubble"],
    [/pay|paid|\$|card|limit|face id|bill|budget|invoice|receipt|subscription|checkout/, "card"],
    [/shopify|store|stock|supplier|restock|shop|cart|order|customers|caf[eé]s/, "store"],
    [/pull request|\bpr\b|merge|review|diff/, "pr"],
    [/test|code|claude|codex|bug|branch|\bci\b|build|deploy|terminal/, "terminal"],
    [/file|doc|drive|folder|export|attach/, "file"],
    [/map|place|spot|venue|restaurant|trail|location|near/, "pin"],
    [/phone|\bmac\b|laptop|device|computer/, "laptop"],
    [/search|found|find|read|checked|looked|scan|looking/, "search"],
  ];
  for (const [re, ic] of rules) if (re.test(l)) return ic;
  return "bolt";
}

/** The small outlined tile that carries a step's tool icon; it takes the row's colour (ink while running, green when done). */
export function StepGlyph({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <span aria-hidden className="inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size, borderRadius: size * 0.28, background: "color-mix(in oklab, currentColor 7%, transparent)", boxShadow: "inset 0 0 0 1px color-mix(in oklab, currentColor 14%, transparent)" }}>
      <Ico name={name} size={Math.round(size * 0.56)} stroke={1.8} />
    </span>
  );
}

export function StepPill({ s, t }: { s: ChatStep; t: number }) {
  const done = t >= s.done;
  // Apple-style tool step, one per row: a tool icon, the words, then a spinner while it runs or a check once it is done.
  // No pill, border or background; ink while it runs, green (icon, text and check) when done.
  return (
    <li data-ci className={cx("dm-pop flex w-full items-center gap-2.5 bg-transparent px-0 py-[3px] text-[13px] font-medium leading-[18px] dm-t", done ? "text-(--d-success-text)" : "text-(--d-ink)")}>
      <StepGlyph name={s.icon ?? stepIcon(s.label)} />
      <span className="min-w-0 flex-1 truncate">{done ? s.label : (s.running ?? s.label)}</span>
      {done ? <Ico name="check" size={14} stroke={2.6} className="shrink-0" /> : <Spinner size={12} className="shrink-0 text-(--d-muted)" />}
    </li>
  );
}

/**
 * True inside a demo region that is aria-hidden but still answers the mouse (a non-interactive chat thread, the hero reel's
 * scene): its few controls (the "N steps" line) stay clickable but leave the tab order, so no focusable element sits under
 * aria-hidden (axe aria-hidden-focus). Regions that need no pointer input at all use `inert` instead.
 */
export const HiddenPane = createContext(false);

/** Several finished steps folded into one line once other UI (a card, an approval, the answer) has appeared: chevron + icons + "N steps". Click it to open or close the list. */
export function StepsStrip({ steps }: { steps: ChatStep[] }) {
  const tr = useT("demos.reel2");
  const [open, setOpen] = useState(false);
  const hidden = useContext(HiddenPane);
  return (
    <div data-ci className="dm-fade">
      <button type="button" tabIndex={hidden ? -1 : undefined} aria-expanded={open} onClick={(e) => { engage(e.currentTarget); setOpen((o) => !o); }} data-steps-toggle
        className="group -ms-1 flex h-[26px] items-center gap-1.5 rounded-lg px-1 text-[12.5px] font-medium text-(--d-success-text) transition-opacity hover:opacity-75 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--d-iris)">
        <Ico name="chevron" size={13} stroke={2.4} className={cx("shrink-0 transition-transform duration-200 rtl:-scale-x-100", open && "rotate-90 rtl:rotate-90")} />
        <span className="flex shrink-0 -space-x-1">{steps.map((s, i) => <span key={i} className="rounded-[6px] bg-(--d-paper) ring-2 ring-(--d-paper)"><StepGlyph name={s.icon ?? stepIcon(s.label)} /></span>)}</span>
        <span className="shrink-0">{tr("stepsN", { n: steps.length })}</span>
      </button>
      {open && <ul className="dm-fade mt-1 flex flex-col items-start gap-0.5" aria-label={tr("stepsN", { n: steps.length })}>{steps.map((s) => <StepPill key={s.label} s={s} t={1e9} />)}</ul>}
    </div>
  );
}

/**
 * The chat thread. It starts with your request: no profile block, no earlier history. (`intro` is accepted for old
 * callers and ignored.) Your bubble lands, Vixi waits a beat (TUTI_DELAY), then works.
 */
export function ChatPane({ script, t, className, phone = false, interactive = false }: { script: ChatScript; t: number; className?: string; phone?: boolean; intro?: ReactNode; interactive?: boolean }) {
  const typeAt = script.typeAt ?? TYPE_AT;
  const cps = script.cps ?? CPS;
  const sent = bubbleAt(script.prompt, typeAt, cps);
  const start = sendAt(script.prompt, typeAt, cps);
  const composerText = t < sent ? typed(script.prompt, t, typeAt, cps) : "";
  const typing = t >= typeAt && t < sent;
  const firstStep = script.steps[0]?.at ?? start + 600;
  const status = [...script.status].reverse().find(([at]) => t >= at)?.[1];
  // The status line never lags the result: once the last block (the receipt, the "Sent" card…) has landed after the
  // last "…ing" status, the line settles to its done state a beat later, even if the script's doneAt is later still.
  const lastStatusAt = Math.max(-Infinity, ...script.status.map(([at]) => at));
  const lastBlockAt = Math.max(-Infinity, ...script.blocks.map((b) => b.at));
  const settleAt = lastBlockAt > lastStatusAt ? Math.min(script.doneAt, lastBlockAt + 300) : script.doneAt;
  const done = t >= settleAt;
  const tutiAt = start + 100;
  const thinking = t >= tutiAt && t < firstStep;
  const tr = useT("demos.ui");

  // Hidden from assistive tech: the thread types and streams many times a second. Each demo's group label (title +
  // request) is the text alternative, so screen readers get one calm summary instead of a stream of updates.
  // `interactive`: the thread holds real controls (the code compare picker), so it stays exposed.
  return (
    <div className={cx("flex min-h-0 flex-col", className)} aria-hidden={interactive ? undefined : true}>
      <HiddenPane.Provider value={!interactive}>
      <ChatScroll frame={t} className="gap-3 px-3 pb-3 pt-6 @3xl:px-4">
        {script.greeting && <p data-ci className="dm-rise max-w-[86%] self-start rounded-[18px] rounded-es-[6px] bg-(--d-mist) px-3 py-1.5 text-[13.5px] leading-[19px] text-(--d-muted)">{script.greeting}</p>}
        {t >= sent && (
          <div data-ci className="dm-rise flex flex-col items-end gap-1">
            <p className="max-w-[86%] rounded-[20px] rounded-ee-[6px] bg-(--d-ink) px-3.5 py-2 text-[14px] leading-[20px] text-(--d-on-ink)">
              {script.prompt}
            </p>
            {script.voice && <span className="inline-flex items-center gap-1 pe-1 text-[11px] text-(--d-muted)"><Ico name="mic" size={11} />{tr("spokenOnPhone")}</span>}
          </div>
        )}
        {t >= tutiAt && (
          <div className="dm-rise flex">
            <div className="min-w-0 flex-1">
              <div data-ci className="mb-1.5 leading-tight">
                <p className={cx("flex items-center gap-1 text-[12px]", done ? "text-(--d-success-text)" : "text-(--d-muted)")} aria-live="off">
                  {done ? <><Ico name="check" size={12} stroke={2.4} />{script.doneLabel ?? tr("done")}</> : <span className="dm-shimmer">{thinking || !status ? tr("thinking") : status}</span>}
                </p>
              </div>
              {script.steps.some((s) => t >= s.at) && (
                <ul className="mb-2 flex flex-col items-start gap-0.5" aria-label={tr("steps")}>
                  {(() => {
                    const vis = script.steps.filter((s) => t >= s.at);
                    const shown = script.blocks.filter((b) => t >= b.at && (!b.only || phone));
                    return vis.length >= 2 && vis.every((s) => t >= s.done) && shown.length > 0
                      ? <StepsStrip steps={vis} />
                      : vis.map((s) => <StepPill key={s.label} s={s} t={t} />);
                  })()}
                </ul>
              )}
              <div className="flex flex-col gap-2">
                {(() => { const shown = script.blocks.filter((b) => t >= b.at && (!b.only || phone)); return shown.map((b, i) => {
                  const grp = "node" in b ? (b.node as unknown as { __steps?: ChatStep[] }).__steps : undefined;
                  if (grp) {
                    const vis = grp.filter((s) => t >= s.at);
                    const later = shown.slice(i + 1).some((x) => !("node" in x && (x.node as unknown as { __steps?: ChatStep[] }).__steps));
                    if (vis.length >= 2 && vis.every((s) => t >= s.done) && later) return <div key={i} data-ci><StepsStrip steps={vis} /></div>;
                  }
                  return "text" in b ? (
                    <p key={i} data-ci className="text-[14px] leading-[21px]">
                      {streamed(b.text, t, b.at, b.wps ?? 18)}
                      {streamed(b.text, t, b.at, b.wps ?? 18).length < b.text.length && <span className="dm-caret text-(--d-iris)" />}
                    </p>
                  ) : <div key={i} data-ci className="dm-rise">{b.node(t)}</div>;
                }); })()}
              </div>
            </div>
          </div>
        )}
      </ChatScroll>
      <div className="px-3 pb-3 @3xl:px-4 @3xl:pb-4">
        <div className={cx("flex h-11 items-center gap-2 rounded-full border bg-(--d-mist) ps-4 pe-1.5 dm-t", typing ? "border-[color-mix(in_oklab,var(--d-iris)_35%,transparent)]" : "border-(--d-line)")}>
          {script.voice && typing && <Wave bars={5} className="text-(--d-iris)" />}
          <span className="min-w-0 flex-1 truncate text-[14px]">
            {composerText ? <>{composerText}<span className="dm-caret text-(--d-iris)" /></> : <span className="text-(--d-muted)">{script.voice ? tr("listening") : tr("askAnything")}</span>}
          </span>
          <Ico name="mic" size={17} className="text-(--d-muted)" />
          <span key={t >= sent - 380 && t < sent + 200 ? "p" : "n"} className={cx("inline-flex size-8 items-center justify-center rounded-full dm-t", composerText ? "bg-(--d-ink) text-(--d-on-ink)" : "bg-(--d-line) text-(--d-muted)", t >= sent - 380 && t < sent + 200 && "dm-press")}>
            <Ico name="send" size={15} stroke={2.2}/>
          </span>
        </div>
      </div>
      </HiddenPane.Provider>
    </div>
  );
}

export function Wave({ bars = 5, className, h = 14 }: { bars?: number; className?: string; h?: number }) {
  return (
    <span className={cx("inline-flex items-center gap-[2.5px]", className)} style={{ height: h }} aria-hidden>
      {Array.from({ length: bars }, (_, i) => (
        <span key={i} className="dm-wavebar block w-[2.5px] rounded-full bg-current" style={{ height: h, animationDelay: `${(i * 137) % 600}ms`, animationDuration: `${800 + ((i * 211) % 400)}ms` }} />
      ))}
    </span>
  );
}

/* ---------- approvals and action buttons ---------- */

/** Vixi's permission modes. Sending as you and paying ask ("ask") by default, unless allowed in Settings → Auto mode. */
export type ActMode = "ask" | "smart" | "auto";
/** Moments around a scripted tap at `at`: a cursor-free hover, then a 180 ms press, then the result. */
export const PRESS = { hover: 520, down: 180 } as const;
export function pressState(t: number, at: number): "" | "is-hover" | "is-down" {
  if (t >= at || t < at - PRESS.hover) return "";
  return t >= at - PRESS.down ? "is-down" : "is-hover";
}

/**
 * A scripted button (Send, Approve, Pay $229, Merge…). `at` is when the tap completes; before it the button
 * shows a hover shade and a 0.97 press. `tone`: "go" (green, the approving action), "two" (secondary), "ink".
 */
export function ActButton({ t, at, children, tone = "go", className }: { t: number; at?: number; children: ReactNode; tone?: "go" | "two" | "ink"; className?: string }) {
  return (
    <span className={cx("dm-btn h-8 px-3.5 text-[13px]", tone === "go" ? "dm-btn-go" : tone === "two" ? "dm-btn-2" : "dm-btn-ink", at !== undefined && pressState(t, at), className)}>{children}</span>
  );
}

/**
 * Height-animating show/hide (grid rows 0fr ↔ 1fr). Sheets use it to swap a tall draft for its short result line, so
 * the sheet shrinks to fit the result instead of keeping the draft's height with empty space above the result.
 */
export function Collapse({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) {
  return (
    <div className={cx("grid grid-cols-[minmax(0,1fr)] dm-t", open ? "grid-rows-[1fr] opacity-100" : "pointer-events-none grid-rows-[0fr] opacity-0", className)} aria-hidden={open ? undefined : true} inert={!open}>
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

/** The result line that replaces the buttons ("Sent to Ruth ✓"). */
export function DoneLine({ children, note, className }: { children: ReactNode; note?: ReactNode; className?: string }) {
  return (
    <p className={cx("flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-(--d-success-text)", className)}>
      <Ico name="check" size={13} stroke={2.4} className="shrink-0" /><span className="truncate">{children}</span>
      {note && <span className="ms-auto shrink-0 font-normal text-(--d-muted)">{note}</span>}
    </p>
  );
}

/**
 * The action row of a draft or approval: buttons, then (crossfading in the same slot, so nothing moves) the result.
 * - ask: you tap `allowLabel` (green); `denyLabel` is the quiet secondary.
 * - smart: low-risk steps run on their own after a short countdown you can undo ("Sending in 3s · Undo").
 * - auto: done straight away, with a "Done automatically" note.
 */
export function ActionRow({ t, at, approveAt, allowLabel, doneLabel, denyLabel, mode = "ask", smartVerb, autoNote, className }: {
  t: number; at: number; approveAt: number; allowLabel: ReactNode; doneLabel: ReactNode; denyLabel?: ReactNode; mode?: ActMode;
  /** Smart mode: the verb in the countdown, e.g. "Adding". */
  smartVerb?: string; autoNote?: ReactNode; className?: string;
}) {
  const tr = useT("demos.ui");
  const done = mode === "auto" ? true : t >= approveAt;
  const left = Math.max(0, Math.ceil((approveAt - t) / 1000));
  return (
    <div className={cx("dm-stack min-h-8", className)}>
      {mode === "ask" && (
        <div className={cx("grid grid-cols-[1fr_1.4fr] gap-2", done && "is-gone")}>
          <ActButton t={t} tone="two">{denyLabel ?? tr("notNow")}</ActButton>
          <ActButton t={t} at={approveAt}>{allowLabel}</ActButton>
        </div>
      )}
      {mode === "smart" && (
        <div className={cx("flex h-8 items-center gap-2.5 rounded-full bg-(--d-mist) ps-3.5 pe-1 text-[12.5px]", done && "is-gone")}>
          <span className="relative h-1 w-10 shrink-0 overflow-hidden rounded-full bg-(--d-line)">
            <span className="dm-countdown absolute inset-0 rounded-full bg-(--d-go)" style={{ transform: `scaleX(${Math.min(1, Math.max(0, (t - at) / Math.max(1, approveAt - at)))})` }} />
          </span>
          <span className="min-w-0 flex-1 truncate font-medium tabular-nums">{tr("countdown", { verb: smartVerb ?? tr("doingIt"), seconds: Math.max(1, left) })}</span>
          <ActButton t={t} tone="two" className="h-6 bg-(--d-paper) px-2.5 text-[12px]">{tr("undo")}</ActButton>
        </div>
      )}
      <div className={cx("flex h-8 items-center", !done && "is-off")}>
        <DoneLine note={mode === "auto" ? autoNote ?? tr("doneAutomatically") : mode === "smart" ? tr("undo") : undefined}>{doneLabel}</DoneLine>
      </div>
    </div>
  );
}

export function ApprovalCard({ t, at, approveAt, kind, title, merchant, rows, allowLabel, doneLabel, denyLabel, mode = "ask", smartVerb, children }: {
  t: number; at: number; approveAt: number; kind: string; title: string;
  merchant?: { app: AppKey; name: string; sub?: string };
  rows?: Array<[string, ReactNode]>;
  allowLabel?: ReactNode; doneLabel?: ReactNode; denyLabel?: ReactNode; mode?: ActMode; smartVerb?: string; children?: ReactNode;
}) {
  const tr = useT("demos.ui");
  const approved = mode === "auto" || t >= approveAt;
  return (
    <div className={cx("dm-card-in rounded-[18px] border p-3 dm-t", approved ? "border-(--d-line) bg-(--d-cloud)" : "border-[color-mix(in_oklab,var(--d-ink)_14%,var(--d-line))] bg-(--d-paper) shadow-[var(--d-raise)]")}>
      <p className="text-[12.5px] leading-[17px]"><span className="font-semibold">{tr.has(`kind.${kind}`) ? tr(`kind.${kind}`) : kind}</span><span className="text-(--d-muted)"> · {title}</span></p>
      {merchant && (
        <div className="mt-2.5 flex items-center gap-2.5 rounded-xl bg-(--d-mist) p-2">
          <AppTile app={merchant.app} size={30} />
          <div className="min-w-0 leading-tight">
            <p className="truncate text-[13px] font-semibold">{merchant.name}</p>
            {merchant.sub && <p className="truncate text-[11.5px] text-(--d-muted)">{merchant.sub}</p>}
          </div>
        </div>
      )}
      {children}
      {rows && (
        <dl className="mt-2 divide-y divide-(--d-line) text-[12.5px]">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-3 py-1.5"><dt className="shrink-0 text-(--d-muted)">{k}</dt><dd className="min-w-0 truncate text-end font-medium tabular-nums">{v}</dd></div>
          ))}
        </dl>
      )}
      <ActionRow className="mt-2.5" t={t} at={at} approveAt={approveAt} allowLabel={allowLabel ?? tr("allow")} doneLabel={doneLabel ?? tr("allowed")} denyLabel={denyLabel} mode={mode} smartVerb={smartVerb} />
    </div>
  );
}

/** Small rich result card for the chat thread. */
export function ResultCard({ icon, title, sub, right, children, className }: { icon: ReactNode; title: ReactNode; sub?: ReactNode; right?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cx("dm-card-in rounded-[16px] border border-(--d-line) bg-(--d-cloud) p-2.5", className)}>
      <div className="flex items-center gap-2.5">
        {icon}
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-[13px] font-semibold">{title}</p>
          {sub && <p className="truncate text-[11.5px] text-(--d-muted)">{sub}</p>}
        </div>
        {right}
      </div>
      {children}
    </div>
  );
}

/* ---------- app surface window ---------- */

export function AppWindow({ app, title, sub, right, children, className, bodyClass, dark }: {
  app?: AppKey; title: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; bodyClass?: string; dark?: boolean;
}) {
  return (
    <div className={cx("dm-surface flex h-full min-h-0 flex-col", dark ? "dm-term" : "bg-(--d-paper)", className)}>
      <div className={cx("flex h-11 shrink-0 items-center gap-2.5 border-b px-3.5", dark ? "border-(--d-term-line)" : "border-(--d-line)")}>
        {app && <AppTile app={app} size={22} />}
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-[13px] font-semibold">{title}</p>
          {sub && <p className={cx("truncate text-[11px]", dark ? "text-white/50" : "text-(--d-muted)")}>{sub}</p>}
        </div>
        {right}
      </div>
      <div className={cx("relative min-h-0 flex-1", bodyClass)}>{children}</div>
    </div>
  );
}
