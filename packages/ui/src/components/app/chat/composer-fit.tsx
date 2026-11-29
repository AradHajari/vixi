"use client";
import { useEffect, useState } from "react";

/** A translated sentence with a name in it, the name clipped by CSS so the rest of the sentence always shows. */
export const NAME_MARK = "\u2063NAME\u2063";
export function NameIn({ text, name }: { text: string; name: string }) {
  const at = text.indexOf(NAME_MARK);
  if (at < 0) return <>{text}</>;
  // (The text around the name keeps its spaces: flex items would drop "Talking to "'s trailing one.)
  return (
    <span className="cmp-namein">
      <span className="cmp-namein-t">{text.slice(0, at)}</span><bdi className="cmp-namein-n" title={name}>{name}</bdi><span className="cmp-namein-t">{text.slice(at + NAME_MARK.length)}</span>
    </span>
  );
}

/** A sentence with a name in it, on one line: the name (with its own "…" when cut) keeps its direction in any page. */
export function NameInline({ text, name }: { text: string; name: string }) {
  const at = text.indexOf(NAME_MARK);
  if (at < 0) return <>{text}</>;
  return <>{text.slice(0, at)}<bdi>{name}</bdi>{text.slice(at + NAME_MARK.length)}</>;
}

/**
 * A placeholder fitted to the input's width: Chromium clips a textarea's placeholder mid-letter and ignores
 * text-overflow. A sentence that names someone cuts the name (at the measured width, ending in "…") and keeps the rest
 * whole; a sentence without one (`name` "") ends in "…" at a word. The room is the text box (the input less its padding).
 * Re-fits when the input resizes and when the web font lands (its letters are wider than the fallback's the first fit
 * may have measured). Without a canvas (tests) the whole sentence goes in.
 */
export function useFittedPlaceholder(ta: { current: HTMLTextAreaElement | null }, make: ((name: string) => string) | null, name: string, short?: string): string {
  const [width, setWidth] = useState(0);
  const [, setFonts] = useState(0);
  useEffect(() => {
    const el = ta.current;
    if (!el || !make || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    const refit = () => setFonts((n) => n + 1);
    fonts?.addEventListener?.("loadingdone", refit);
    void fonts?.ready?.then(refit);
    return () => { ro.disconnect(); fonts?.removeEventListener?.("loadingdone", refit); };
  }, [ta, make !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!make) return "";
  const el = ta.current;
  const full = make(name);
  if (!el || !width || typeof document === "undefined") return full;
  const ctx = fitCanvas();
  if (!ctx) return full;
  const cs = getComputedStyle(el);
  ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const room = width - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0) - 2;
  const fits = (t: string) => ctx.measureText(t).width <= room;
  if (fits(full)) return full;
  if (!name) return cutToFit(full, fits);
  // "Message {name}…" with the name cut: one "…", also when the name sits in an isolate (…⁩…).
  const cut = (n: number) => make(`${name.slice(0, n).trimEnd()}…`).replace(/…(\u2069?)…/u, "…$1");
  let lo = 0, hi = name.length;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (fits(cut(mid))) lo = mid; else hi = mid - 1; }
  const out = fittedChoice(lo, name.length, lo ? cut(lo) : full, short);
  // The sentence without the name can still be too long for a very narrow input.
  return fits(out) ? out : cutToFit(out, fits);
}
/**
 * A name inside a placeholder (plain text: no <bdi> there) in its own direction, so a cut English name on an Arabic page
 * keeps its "…" at its own end ("انتهى Check the chang…. ارجع…", not "انتهى ….Check the chang"): a first-strong isolate
 * when the page is RTL or the name has RTL letters; an LTR name on an LTR page stays plain text.
 */
export function isolateName(name: string, rtlPage = typeof document !== "undefined" && document.documentElement.dir === "rtl"): string {
  return name && (rtlPage || /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/u.test(name)) ? `\u2068${name}\u2069` : name;
}
/** `text` cut at its end to what `fits`, ending in "…": at a word where one fits, else at a letter (pure, tested). */
export function cutToFit(text: string, fits: (t: string) => boolean): string {
  if (fits(text)) return text;
  const end = (t: string) => `${t.replace(/[\s.,;:!?。、，–-]+$/u, "")}…`;
  const words = text.split(" ");
  for (let n = words.length - 1; n >= 1; n--) { const t = end(words.slice(0, n).join(" ")); if (fits(t)) return t; }
  let lo = 0, hi = text.length;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (fits(end(text.slice(0, mid)))) lo = mid; else hi = mid - 1; }
  return lo ? end(text.slice(0, lo)) : "…";
}
/**
 * Which placeholder to show once the name was cut to `kept` of its `total` characters: a name cut below a few letters
 * ("Cl… is done.") says nothing, so a sentence without the name (`short`, the chip names it) goes in instead.
 */
export function fittedChoice(kept: number, total: number, cut: string, short?: string): string {
  return short && kept < Math.min(MIN_NAME, total) ? short : cut;
}
const MIN_NAME = 6;
let canvas: CanvasRenderingContext2D | null | undefined;
const fitCanvas = () => {
  if (canvas === undefined) { try { canvas = document.createElement("canvas").getContext("2d"); } catch { canvas = null; } }
  return canvas;
};

// A long name is cut at a word where it can be; the cut is marked with "…" unless the sentence it sits in already ends in one
// ("Message {name}…" would otherwise read "Message Clean the old build fol……").
export const cutName = (n: string): { text: string; cut: boolean } => {
  const s = n.replace(/\s+/g, " ").trim();
  if (s.length <= 28) return { text: s, cut: false };
  const head = s.slice(0, 27);
  const sp = head.lastIndexOf(" ");
  return { text: (sp >= 16 ? head.slice(0, sp) : head).replace(/[\s.,;:–-]+$/, ""), cut: true };
};
export const shortName = (n: string) => { const c = cutName(n); return c.cut ? `${c.text}…` : c.text; };

/**
 * Toasts on phones sit just above the docked composer (app.css reads `--cmp-clear`): its height changes with the helper
 * dock, the asks above it and the keyboard, so it is measured instead of guessed.
 */
export function useToastClearance(form: { current: HTMLFormElement | null }) {
  useEffect(() => {
    const el = form.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const fit = () => root.style.setProperty("--cmp-clear", `${Math.max(0, Math.round(window.innerHeight - el.getBoundingClientRect().top)) + 8}px`);
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    window.addEventListener("resize", fit);
    fit();
    return () => { ro.disconnect(); window.removeEventListener("resize", fit); root.style.removeProperty("--cmp-clear"); };
  }, [form]);
}

/** One line (24 px) + 14 px above and 6 px below. */
export const MIN_H = 44;

/** A finger is the main input (phone, tablet without a trackpad): no keyboard hints, separate photo / camera picks. */
export function useTouchFirst() {
  const [touch, setTouch] = useState(false);
  useEffect(() => {
    const m = matchMedia("(hover: none) and (pointer: coarse)");
    setTouch(m.matches);
    const on = () => setTouch(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return touch;
}


export function ClipGlyph({ className = "size-[17px]" }: { className?: string }) {
  return <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M20 11.5l-7.8 7.8a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8" /></svg>;
}
export function ImageGlyph({ className = "size-[17px]" }: { className?: string }) {
  return <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><circle cx="9" cy="9.5" r="1.6" /><path d="M20.5 15.5l-4.5-4.5-9 8.5" /></svg>;
}
export function CameraGlyph({ className = "size-[17px]" }: { className?: string }) {
  return <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M4 8.5A2 2 0 0 1 6 6.5h2l1.5-2h5l1.5 2h2a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" /><circle cx="12" cy="13" r="3.5" /></svg>;
}

export function BulbGlyph({ on }: { on: boolean }) {
  return <svg viewBox="0 0 24 24" className="size-[18px]" fill={on ? "currentColor" : "none"} fillOpacity={on ? 0.16 : 0} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M9.2 17.5h5.6M10 20.5h4M12 3.5a5.6 5.6 0 0 0-3.4 10.1c.6.5.9 1.2.9 1.9v.5h5v-.5c0-.7.3-1.4.9-1.9A5.6 5.6 0 0 0 12 3.5Z" /></svg>;
}
