/**
 * The hero visual of the education pages: three small, still product cards fanned like a hand of study cards, each
 * with its tool's pastel as a header tint, and Vixi standing beside them. Static and server-rendered (no demo runs
 * here; the live ones are further down). Copy: eduSite.fan.<kind>.
 */
import type { ReactNode } from "react";
import { Mascot } from "@vixi/ui/components/brand/mascot-image";
import { HAND_LINES, plot } from "@/components/demos/edu-play/logic";
import type { Translator } from "@vixi/ui/lib/i18n/format";
import { FAN_TOOL, type FanKind } from "@/lib/edu";
import type { MascotPose } from "@vixi/ui/lib/brand";
import { cx } from "@vixi/ui/lib/cx";
import { GlyphTile, type EduGlyph } from "./glyphs";
import { toolStyle } from "./tool";
import "@/components/demos/edu-play/edu-play.css";
import "./edu-site.css";

const GLYPH: Record<FanKind, EduGlyph> = { card: "cards", quiz: "quiz", graph: "graph", grade: "grade", capture: "capture", lms: "lms", sso: "sso", policy: "policy" };

const Check = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 20 20" className={cx("size-3.5 shrink-0", className)} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m5 10.4 3.2 3 6.8-7" /></svg>
);

function Body({ kind, f }: { kind: FanKind; f: Translator }) {
  const muted = "text-[12px] text-muted";
  switch (kind) {
    case "card":
      return (
        <>
          <p className="font-display text-[16px] font-semibold leading-snug tracking-[-0.01em] text-ink">{f("card.title")}</p>
          <div className="mt-3 grid grid-cols-4 gap-1 text-center text-[10.5px] leading-tight">
            {["again", "hard", "good", "easy"].map((r) => (
              <span key={r} className={cx("rounded-lg px-1 py-1.5", r === "good" ? "tool-tile font-semibold" : "bg-mist text-muted")}>{f(`card.${r}`)}</span>
            ))}
          </div>
        </>
      );
    case "quiz":
      return (
        <>
          <p className="text-[14px] font-semibold leading-snug text-ink">{f("quiz.title")}</p>
          <p className="mt-2.5 flex items-center gap-2 rounded-xl bg-[var(--success-soft)] px-2.5 py-2 text-[12.5px] font-medium text-[var(--success-text)]"><Check />{f("quiz.answer")}</p>
          <p className={cx("mt-2", muted)}>{f("quiz.cite")}</p>
        </>
      );
    case "graph": {
      const V = { xMin: -6.6, xMax: 6.6, yMin: -3, yMax: 3, width: 220, height: 84 };
      return (
        <>
          <p className="font-mono text-[12px] text-ink" dir="ltr">y = 2 · sin(x)</p>
          <svg viewBox="0 0 220 84" className="mt-1.5 h-[84px] w-full" aria-hidden>
            <line x1="0" x2="220" y1="42" y2="42" stroke="var(--line)" /><line x1="110" x2="110" y1="0" y2="84" stroke="var(--line)" />
            <path d={plot("sin", 2, 1, V, 90)} fill="none" stroke="var(--iris)" strokeWidth="2.4" strokeLinecap="round" />
          </svg>
          <div className="mt-1 flex items-center gap-2" dir="ltr"><span className="text-[11px] font-semibold italic">a</span><span className="relative h-1 flex-1 rounded-full bg-line"><span className="absolute inset-y-0 start-0 w-[45%] rounded-full bg-[var(--iris)]" /><span className="absolute top-1/2 size-3.5 -translate-y-1/2 rounded-full bg-paper shadow ring-1 ring-line" style={{ insetInlineStart: "calc(45% - 7px)" }} /></span><span className="text-[11px] tabular-nums text-muted">2.0</span></div>
        </>
      );
    }
    case "grade":
      return (
        <>
          <div className="ep-paper ep-hand relative rounded-lg px-3 py-2 text-[14px] leading-[1.3]" dir="ltr">
            {HAND_LINES.map((l, i) => <span key={i} className="relative block w-fit">{l}{i === 2 && <span className="absolute -end-5 top-0 inline-flex size-4 items-center justify-center rounded-full bg-[var(--tone-grade)] font-sans text-[9.5px] font-bold text-white">1</span>}</span>)}
          </div>
          <p className="mt-2 flex items-center justify-between text-[12px]"><span className="font-semibold text-ink">{f("grade.deduction")}</span><span className="tabular-nums text-muted" dir="ltr">3/5</span></p>
        </>
      );
    case "capture":
      return (
        <>
          <div className="flex items-center gap-3">
            <span className="grid size-16 shrink-0 grid-cols-5 grid-rows-5 gap-[2px] rounded-md bg-white p-1.5 ring-1 ring-line" aria-hidden>
              {Array.from({ length: 25 }, (_, i) => <span key={i} className={cx("rounded-[1px]", [0, 1, 2, 4, 5, 7, 9, 10, 12, 13, 15, 19, 20, 21, 22, 24, 17].includes(i) ? "bg-[#0b0b10]" : "")} />)}
            </span>
            <p className="text-[13px] font-semibold leading-snug text-ink">{f("capture.title")}</p>
          </div>
          <p className="mt-2.5 flex items-center gap-1.5 text-[12px] font-medium text-[var(--success-text)]"><span className="size-1.5 rounded-full bg-[var(--success)]" />{f("capture.received")}</p>
        </>
      );
    case "lms":
      return (
        <>
          <p className="text-[14px] font-semibold text-ink">{f("lms.title")}</p>
          <ul className="mt-2 space-y-1 text-[12px]">
            {[0, 1, 2].map((i) => <li key={i} className="flex items-center justify-between gap-2"><span className="truncate text-muted">{f(`lms.rows.${i}`)}</span><span className="inline-flex items-center gap-1 text-[var(--success-text)]"><Check />{f("lms.returned")}</span></li>)}
          </ul>
        </>
      );
    case "sso":
      return (
        <>
          <p className="text-[14px] font-semibold text-ink">{f("sso.title")}</p>
          <ul className="mt-2 space-y-1.5">
            {["Google", "Microsoft", "SAML"].map((x) => <li key={x} className="flex items-center justify-between rounded-lg bg-mist px-2.5 py-1.5 text-[12px] font-medium text-ink"><span>{x}</span><Check className="text-[var(--success-text)]" /></li>)}
          </ul>
        </>
      );
    case "policy":
      return (
        <>
          <p className={muted}>{f("policy.mode")}</p>
          <p className="mt-1.5 grid grid-cols-3 rounded-full bg-mist p-0.5 text-center text-[11px] font-medium">
            {[0, 1, 2].map((i) => <span key={i} className={cx("truncate rounded-full px-1 py-1", i === 1 ? "bg-paper text-ink shadow-sm" : "text-muted")}>{f(`policy.modes.${i}`)}</span>)}
          </p>
          <p className="mt-2.5 flex items-center justify-between text-[12px] text-ink"><span>{f("policy.answers")}</span><span className="relative inline-flex h-4 w-7 rounded-full bg-line"><span className="absolute start-0.5 top-0.5 size-3 rounded-full bg-white shadow-sm" /></span></p>
        </>
      );
  }
}

function FanCard({ kind, f, i, className }: { kind: FanKind; f: Translator; i: number; className?: string }) {
  const tool = FAN_TOOL[kind];
  return (
    <div data-i={i} className={cx("edu-fan-card w-[230px] overflow-hidden sm:w-[250px]", className)} style={toolStyle(tool)}>
      <div className="tool-tile flex items-center gap-2 px-3.5 py-2.5">
        <GlyphTile g={GLYPH[kind]} size={22} className="!bg-transparent" tool={tool} />
        <span className="truncate text-[12px] font-semibold">{f(`${kind}.kicker`)}</span>
      </div>
      <div className="p-3.5">{(<Body kind={kind} f={f} />) as ReactNode}</div>
    </div>
  );
}

export function HeroFan({ kinds, t, pose }: { kinds: readonly [FanKind, FanKind, FanKind]; t: Translator; pose: MascotPose }) {
  const f = t.sub("eduSite.fan");
  return (
    <div aria-hidden inert className="edu-fan relative mx-auto h-[300px] w-full max-w-[400px] sm:h-[420px] sm:max-w-[520px]">
      <FanCard kind={kinds[0]} f={f} i={0} className="start-0 top-0 -rotate-[5deg] sm:start-0 sm:top-6" />
      <FanCard kind={kinds[2]} f={f} i={2} className="end-0 top-0 hidden rotate-[4deg] sm:block" />
      <FanCard kind={kinds[1]} f={f} i={1} className="end-0 top-[128px] z-10 rotate-[2deg] sm:end-auto sm:start-[22%] sm:top-[178px]" />
      <div className="edu-float absolute bottom-0 start-4 z-20 size-[104px] sm:-bottom-2 sm:start-auto sm:end-0 sm:size-[128px]">
        <Mascot pose={pose} size={128} priority float={false} className="size-full object-contain" sizes="128px" />
      </div>
    </div>
  );
}
