import type { CSSProperties } from "react";
import type { MascotPose } from "../../lib/brand";
import { MascotPicture } from "./responsive";
import "./vixi.css";

/** Ambient loops (vixi.css): bounded, so they are restarted now and then; one-shot moves (in, wave, hop, droop) never are. */
export const VIXI_AMBIENT = new Set(["vixi-float", "vixi-blink", "vixi-look", "vixi-bounce", "vixi-breathe", "vixi-shadow"]);
/** How often a finished ambient loop starts again while the page is on screen (ms). */
export const VIXI_RESTART_MS = 60_000;

/** Restarts finished ambient loops of every Vixi in `root` (none while hidden). Returns how many restarted. */
export function restartVixiLoops(root: Pick<Document, "querySelectorAll" | "hidden">): number {
  if (root.hidden) return 0;
  let n = 0;
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(".vixi"))) {
    for (const a of el.getAnimations?.({ subtree: true }) ?? []) {
      const name = (a as Animation & { animationName?: string }).animationName;
      if (name && VIXI_AMBIENT.has(name) && a.playState === "finished") { a.currentTime = 0; a.play(); n++; }
    }
  }
  return n;
}

/**
 * Once per page: a hidden document pauses every Vixi (`data-vixi-hidden` on <html>, vixi.css), and finished ambient loops
 * restart every VIXI_RESTART_MS and when the page comes back. Idle loops therefore cost nothing between restarts.
 */
export function installVixiMotion(doc: Document | undefined = typeof document === "undefined" ? undefined : document): () => void {
  if (!doc || (doc as Document & { __vixiMotion?: boolean }).__vixiMotion) return () => undefined;
  (doc as Document & { __vixiMotion?: boolean }).__vixiMotion = true;
  const sync = () => {
    if (doc.hidden) doc.documentElement.setAttribute("data-vixi-hidden", "");
    else { doc.documentElement.removeAttribute("data-vixi-hidden"); restartVixiLoops(doc); }
  };
  sync();
  doc.addEventListener("visibilitychange", sync);
  const iv = setInterval(() => restartVixiLoops(doc), VIXI_RESTART_MS);
  return () => { doc.removeEventListener("visibilitychange", sync); clearInterval(iv); (doc as Document & { __vixiMotion?: boolean }).__vixiMotion = false; };
}
installVixiMotion();

/**
 * What Vixi is doing. The mascot shows state, never decoration alone (docs/design/SYSTEM.md "Vixi the mascot"):
 * - `idle`     slow float + a blink every few seconds (the default for a resting screen)
 * - `wave`     greets once (empty chat, sign-in), then settles into idle by itself
 * - `thinking` looks one way, then the other (waiting for the first words of an answer)
 * - `working`  a small steady bounce (running tools, creating or waking your Vixi)
 * - `done`     one happy hop, then idle
 * - `error`    droops and stays down (offline, not found, something broke)
 * - `sleep`    slow breathing (your Vixi is asleep)
 */
export type VixiState = "idle" | "wave" | "thinking" | "working" | "done" | "error" | "sleep";

/** The art each state wears unless `pose` says otherwise. */
const ART: Record<VixiState, MascotPose> = { idle: "hello2", wave: "wave", thinking: "hello2", working: "hello2", done: "hello2", error: "hello2", sleep: "sleep" };

/**
 * Vixi, alive. One per view. No hooks: usable in server and client components.
 *
 *   <Vixi state="wave" size={96} />            greeting on an empty screen
 *   <Vixi state="thinking" size={22} />        beside a status line
 *   <Vixi state="working" pose="build" size={136} priority />
 *
 * `size`: rendered square in px. `pose`: other art from MASCOT_POSES (the motion still follows `state`).
 * `alt`: empty by default (decorative; the words beside it say the state). `priority`: eager-load a hero image.
 * `enter={false}`: no arrival pop (a small inline Vixi whose state changes often). `shadow`: ground shadow, on from 64 px.
 * Changing `state` restarts the motion; a changed art crossfades in.
 */
export function Vixi({ state = "idle", size = 80, pose, alt = "", priority = false, enter = true, shadow, className, style }: {
  state?: VixiState; size?: number; pose?: MascotPose; alt?: string; priority?: boolean; enter?: boolean; shadow?: boolean; className?: string; style?: CSSProperties;
}) {
  const art = pose ?? ART[state];
  return (
    <span className={className ? `vixi ${className}` : "vixi"} data-state={state} data-enter={enter ? undefined : "false"} data-testid="vixi"
      role={alt ? "img" : undefined} aria-label={alt || undefined} aria-hidden={alt ? undefined : true}
      style={{ ["--vixi" as string]: `${size}px`, ...style }}>
      {(shadow ?? size >= 64) && <span className="vixi-shadow" aria-hidden />}
      <span className="vixi-fig" key={art}>
        <MascotPicture pose={art} alt="" width={size} height={size} loading={priority ? "eager" : "lazy"} fetchPriority={priority ? "high" : undefined} decoding="async" draggable={false} />
      </span>
    </span>
  );
}
