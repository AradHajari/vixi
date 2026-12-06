"use client";
/**
 * The phone ↔ Mac stage for the devices films (D2, round 3). No orb, no hub, no mascot: your phone on the left,
 * your Mac on the right, one thin line between them. A request leaves the phone as a small chip that rides the line
 * to the Mac; the Mac shows Vixi doing the work (a Finder-like list, a preview, a terminal); the result rides back
 * and lands on the phone as a card. Every frame is a pure function of `t`.
 *
 * The stage is a picture (phone left, Mac right, the line between), so it keeps that geometry in RTL locales
 * (dir="ltr" on the stage); its text runs in its own direction (dir="auto"). Copy: demos.devices.
 */
import type { ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { Ico } from "./icons";
import { Fit } from "./fit";
import { Spinner, Wave, cx, pressState } from "./kit";
import { PhoneFrame } from "./phone";
import { ease, prog, typed } from "./timeline";

/** One trip along the line. `at` is when the line starts drawing; the chip lands TRIP_LAND ms later. */
export type Trip = { dir: "out" | "back"; at: number; label: string; icon: "mic" | "file" | "check" | "send" | "doc" };
export const TRIP_DRAW = 420;
export const TRIP_LAND = 1300;
const TRIP_FADE = 700;

const W = 600;
const H = 380;
// Geometry (stage px): phone at the left, Mac at the right, the line between them at the screens' middle.
const PHONE = { x: 18, y: 34, w: 124 };
const MAC = { x: 286, y: 52, w: 296, h: 192 };
const LINE = { y: 168, x0: PHONE.x + PHONE.w + 10, x1: MAC.x - 12 };

function tripState(t: number, trip: Trip) {
  const draw = ease(t, trip.at, trip.at + TRIP_DRAW);
  const move = ease(t, trip.at + TRIP_DRAW, trip.at + TRIP_LAND);
  const live = t >= trip.at && t < trip.at + TRIP_LAND + TRIP_FADE;
  const fade = 1 - prog(t, trip.at + TRIP_LAND, trip.at + TRIP_LAND + TRIP_FADE);
  return { draw, move, live, fade, moving: t >= trip.at + TRIP_DRAW - 60 && t < trip.at + TRIP_LAND };
}

function Beam({ t, trips }: { t: number; trips: Trip[] }) {
  const len = LINE.x1 - LINE.x0;
  const active = trips.filter((tr) => tripState(t, tr).live);
  return (
    <div className="absolute inset-0" aria-hidden inert>
      <svg className="absolute inset-0" width={W} height={H}>
        {/* the resting link: a faint hairline, so the two devices always read as connected */}
        <line x1={LINE.x0} x2={LINE.x1} y1={LINE.y} y2={LINE.y} stroke="var(--d-line)" strokeWidth="1.5" strokeLinecap="round" />
        {active.map((tr) => {
          const s = tripState(t, tr);
          const from = tr.dir === "out" ? LINE.x0 : LINE.x1;
          const to = from + (tr.dir === "out" ? 1 : -1) * len * s.draw;
          return <line key={tr.at} x1={from} x2={to} y1={LINE.y} y2={LINE.y} stroke="var(--d-iris)" strokeWidth="1.75" strokeLinecap="round" opacity={0.8 * s.fade} />;
        })}
      </svg>
      {active.map((tr) => {
        const s = tripState(t, tr);
        const x = tr.dir === "out" ? LINE.x0 + len * s.move : LINE.x1 - len * s.move;
        const shown = t >= tr.at + TRIP_DRAW - 120 && t < tr.at + TRIP_LAND + 60;
        return (
          <div key={tr.at}>
            <span className="absolute flex size-[26px] items-center justify-center rounded-[8px] bg-(--d-iris) text-white shadow-[0_4px_14px_-4px_color-mix(in_oklab,var(--d-iris)_70%,transparent)]"
              style={{ left: x - 13, top: LINE.y - 13, opacity: shown ? 1 : 0, transform: `scale(${shown ? 1 : 0.6})`, transition: "opacity 220ms ease, transform 260ms var(--d-ease), left 90ms linear" }}>
              <Ico name={tr.icon} size={14} stroke={2.2} />
            </span>
            <p dir="auto" className="absolute w-[140px] text-center text-[11.5px] font-medium text-(--d-iris)"
              style={{ left: (LINE.x0 + LINE.x1) / 2 - 70, top: LINE.y - 36, opacity: 0.95 * s.fade * (t >= tr.at + 120 ? 1 : 0), transition: "opacity 260ms ease" }}>
              {tr.label}
            </p>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The stage. `phone` and `mac` render the two screens at `t`; `trips` are the request/result rides between them.
 * Fixed 600×380 layout scaled to fit its pane (no layout shift).
 */
export function DevicesStage({ t, trips, phone, mac }: { t: number; trips: Trip[]; phone: (t: number) => ReactNode; mac: (t: number) => ReactNode }) {
  const d = useT("demos.devices");
  return (
    <div className="dm-surface h-full bg-(--d-paper)" data-stage="devices" dir="ltr">
      <Fit w={W} h={H}>
        <div className="relative" style={{ width: W, height: H }}>
          <div className="absolute" style={{ left: PHONE.x, top: PHONE.y }}>
            <PhoneFrame width={PHONE.w}><div className="relative h-full overflow-hidden">{phone(t)}</div></PhoneFrame>
          </div>
          <div className="absolute" style={{ left: MAC.x, top: MAC.y }}>
            <div className="rounded-[12px] border-[6px] border-[#1c1c24] bg-(--d-paper) shadow-[0_24px_50px_-28px_rgba(20,15,60,.45)]" style={{ width: MAC.w, height: MAC.h }}>
              <div className="relative h-full overflow-hidden rounded-[6px] bg-(--d-mist)">{mac(t)}</div>
            </div>
            <div className="-mx-[16px] h-[10px] rounded-b-[10px] bg-[linear-gradient(#d7d7de,#a9a9b3)] shadow-[0_10px_20px_-10px_rgba(0,0,0,.35)]" style={{ width: MAC.w + 32 }} />
          </div>
          <Beam t={t} trips={trips} />
          <p className="absolute text-center text-[13px] font-medium text-(--d-muted)" style={{ left: PHONE.x - 18, width: PHONE.w + 36, top: 322 }} dir="auto">{d("onPhone")}</p>
          <p className="absolute text-center text-[13px] font-medium text-(--d-muted)" style={{ left: MAC.x, width: MAC.w, top: 322 }} dir="auto">{d("onMac")}</p>
        </div>
      </Fit>
    </div>
  );
}

/* ---------- the phone screen: a tiny Vixi thread ---------- */

/**
 * Your request (spoken or typed), then a quiet status line while the Mac works, then whatever lands (`cards`).
 * Cards are [at, node] pairs and rise in as they land.
 */
export function PhoneThread({ t, prompt, typeAt, cps, sentAt, voice, status, cards }: {
  t: number; prompt: string; typeAt: number; cps: number; sentAt: number; voice?: boolean;
  status: Array<[number, number, string]>; cards: Array<[number, (t: number) => ReactNode]>;
}) {
  const d = useT("demos.devices");
  const bare = (s: string) => s.replace(/^Hey Vixi[,،、，]?\s*/, "");
  const text = bare(typed(prompt, t, typeAt, cps));
  const listening = t >= typeAt && t < sentAt;
  const st = status.find(([a, b]) => t >= a && t < b);
  return (
    <div className="flex h-full flex-col text-[10.5px] leading-[14px]">
      <p className="shrink-0 border-b border-(--d-line) py-1.5 text-center text-[11px] font-semibold">Vixi</p>
      <div className="flex min-h-0 flex-1 flex-col justify-end gap-1.5 overflow-hidden px-2 pb-2">
        {t >= sentAt && <p dir="auto" className="dm-rise ms-auto max-w-[92%] rounded-[12px] rounded-ee-[4px] bg-(--d-ink) px-2 py-1 text-(--d-on-ink)">{bare(prompt)}</p>}
        {cards.filter(([at]) => t >= at).map(([at, node]) => <div key={at} dir="auto" className="dm-rise">{node(t)}</div>)}
        <p className={cx("flex h-4 items-center gap-1 whitespace-nowrap text-[9.5px] text-(--d-muted) dm-t", st ? "opacity-100" : "opacity-0")}>{st && <><Spinner size={9} className="shrink-0" /><span dir="auto" className="truncate">{st[2]}</span></>}</p>
      </div>
      <div className="shrink-0 px-2 pb-4">
        <div className={cx("flex h-7 items-center gap-1.5 rounded-full border bg-(--d-mist) px-2 dm-t", listening ? "border-[color-mix(in_oklab,var(--d-iris)_40%,transparent)]" : "border-(--d-line)")}>
          {voice && listening && <Wave bars={4} h={10} className="text-(--d-iris)" />}
          <span dir="auto" className="min-w-0 flex-1 truncate text-[9.5px]">{t < sentAt && text ? text : <span className="text-(--d-muted)">{voice ? "Hey Vixi…" : d("askTuti")}</span>}</span>
          <Ico name="mic" size={10} className={listening && voice ? "text-(--d-iris)" : "text-(--d-muted)"} />
        </div>
      </div>
    </div>
  );
}

/** A file that landed on the phone. */
export function PhoneFile({ name, meta, kind = "PDF", note }: { name: string; meta: string; kind?: string; note?: string }) {
  return (
    <div className="max-w-[96%] rounded-[12px] border border-(--d-line) bg-(--d-cloud) p-1.5">
      <div className="flex items-center gap-1.5">
        <span className="inline-flex h-7 w-6 shrink-0 items-center justify-center rounded-[4px] bg-(--d-danger-soft) text-[6.5px] font-bold text-(--d-danger-text)">{kind}</span>
        <div className="min-w-0 leading-tight"><p className="truncate text-[9.5px] font-semibold">{name}</p><p className="truncate text-[8.5px] text-(--d-muted)">{meta}</p></div>
      </div>
      {note && <p className="mt-1 flex items-center gap-1 text-[8.5px] font-medium text-(--d-success-text)"><Ico name="check" size={8} stroke={3} />{note}</p>}
    </div>
  );
}

/** A question Vixi asks on the phone, with its green action button (pressed at `pressAt`). */
export function PhoneAsk({ t, title, action, pressAt, done }: { t: number; title: string; action: string; pressAt: number; done: string }) {
  const d = useT("demos.devices");
  const ok = t >= pressAt;
  return (
    <div className="max-w-[96%] rounded-[12px] border border-(--d-line) bg-(--d-cloud) p-1.5">
      <p className="text-[9.5px] font-semibold leading-[12px]">{title}</p>
      {ok ? (
        <p className="dm-fade mt-1 flex items-center gap-1 text-[8.5px] font-medium text-(--d-success-text)"><Ico name="check" size={8} stroke={3} />{done}</p>
      ) : (
        <div className="mt-1 grid grid-cols-2 gap-1">
          <span className="dm-btn dm-btn-2 h-5 text-[8.5px]">{d("notNow")}</span>
          <span className={cx("dm-btn dm-btn-go h-5 text-[8.5px]", pressState(t, pressAt))}>{action}</span>
        </div>
      )}
    </div>
  );
}

/* ---------- the Mac screen ---------- */

export type FinderRow = { n: string; k: string; hit?: boolean; folder?: boolean };
/** The Finder sidebar's places (labels: demos.devices.finder.<place>). */
export type FinderPlace = "recents" | "desktop" | "documents" | "downloads";
const PLACES: FinderPlace[] = ["recents", "desktop", "documents", "downloads"];

/** A minimal Finder window: sidebar, a search field Vixi types into, the list narrowing, the target highlighted. */
export function Finder({ t, folder, place, query, queryAt, rows, filterAt, hitAt, dim }: {
  /** `folder`: the window title; `place`: the sidebar item to highlight. */
  t: number; folder: string; place?: FinderPlace; query: string; queryAt: number; rows: FinderRow[]; filterAt: number; hitAt: number; dim?: boolean;
}) {
  const d = useT("demos.devices");
  const q = typed(query, t, queryAt, 12);
  return (
    <div className={cx("absolute inset-0 flex flex-col bg-(--d-paper) dm-t", dim ? "opacity-50" : "opacity-100")}>
      <div className="flex h-7 shrink-0 items-center gap-2 border-b border-(--d-line) bg-(--d-cloud) px-2">
        <span className="flex gap-1">{[0, 1, 2].map((i) => <span key={i} className="size-[7px] rounded-full bg-(--d-line)" />)}</span>
        <span className="text-[10.5px] font-semibold">{folder}</span>
        <span className={cx("ms-auto flex h-[18px] w-[104px] items-center gap-1 rounded-[5px] border px-1.5 text-[9.5px] dm-t", q ? "border-[color-mix(in_oklab,var(--d-iris)_45%,transparent)] bg-(--d-paper)" : "border-transparent bg-(--d-mist)")}>
          <Ico name="search" size={9} className="text-(--d-muted)" />
          <span className="truncate">{q || <span className="text-(--d-muted)">{d("finder.search")}</span>}</span>
        </span>
      </div>
      <div className="flex min-h-0 flex-1">
        <ul className="w-[76px] shrink-0 border-r border-(--d-line) bg-(--d-cloud) px-1.5 py-1.5 text-[9.5px] text-(--d-muted)">
          {PLACES.map((p) => (
            <li key={p} dir="auto" className={cx("rounded-[4px] px-1.5 py-[3px]", (place ? p === place : d(`finder.${p}`) === folder.split("/")[0]) && "bg-(--d-mist) font-medium text-(--d-ink)")}>{d(`finder.${p}`)}</li>
          ))}
        </ul>
        <ul className="min-w-0 flex-1 px-1.5 py-1">
          {rows.map((r) => {
            const hide = !r.hit && t >= filterAt;
            const hit = r.hit && t >= hitAt;
            return (
              <li key={r.n} className={cx("grid dm-t", hide ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100")}>
                <div className="min-h-0 overflow-hidden">
                  <div className={cx("flex items-center gap-1.5 rounded-[5px] px-1.5 py-[4px] text-[10.5px] dm-t", hit && "bg-(--d-iris) text-white")}>
                    <Ico name={r.folder ? "folder" : "file"} size={11} className={hit ? "" : "text-(--d-muted)"} />
                    <span className="min-w-0 flex-1 truncate">{r.n}</span>
                    <span dir="auto" className={cx("shrink-0 text-[9px]", hit ? "text-white/75" : "text-(--d-muted)")}>{r.k}</span>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

/** The file opening on the Mac (a Quick Look-style window over the Finder). */
export function MacPreview({ title, children, foot }: { title: string; children: ReactNode; foot?: ReactNode }) {
  return (
    <div className="dm-pop absolute inset-x-5 inset-y-2 flex flex-col overflow-hidden rounded-[8px] border border-(--d-line) bg-(--d-paper) shadow-[0_12px_30px_-14px_rgba(15,15,40,.35)]">
      <div className="flex h-6 shrink-0 items-center gap-1.5 border-b border-(--d-line) bg-(--d-cloud) px-2">
        <span className="flex gap-1">{[0, 1, 2].map((i) => <span key={i} className="size-[6px] rounded-full bg-(--d-line)" />)}</span>
        <span className="mx-auto truncate text-[9.5px] font-medium text-(--d-muted)">{title}</span>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden px-4 pt-2">{children}</div>
      {foot && <div className="shrink-0 border-t border-(--d-line) px-3 py-1.5 text-[9.5px]">{foot}</div>}
    </div>
  );
}

/** Grey text lines standing in for a document's body. */
export function DocLines({ widths }: { widths: number[] }) {
  return <div className="space-y-[5px]">{widths.map((w, i) => <div key={i} className="h-[3px] rounded bg-(--d-line)" style={{ width: `${w}%` }} />)}</div>;
}

/* ---------- the phone-only strip: the same ride, in the chat thread ---------- */

/**
 * For the phone variant (chat only, no stage): one slim row, phone icon · line · laptop icon, with the same chips
 * riding between them, labelled "Your phone" and "Your Mac".
 */
export function RelayStrip({ t, trips }: { t: number; trips: Trip[] }) {
  const d = useT("demos.devices");
  const active = trips.filter((tr) => tripState(t, tr).live);
  const last = [...trips].reverse().find((tr) => t >= tr.at);
  return (
    <div className="rounded-[16px] border border-(--d-line) bg-(--d-cloud) px-3 py-2.5" data-strip="devices">
      <div className="flex items-center gap-2" dir="ltr">
        <span className="flex flex-col items-center gap-0.5 text-[10.5px] text-(--d-muted)"><Ico name="phone" size={18} className="text-(--d-ink)" />{d("yourPhone")}</span>
        <div className="relative h-6 flex-1">
          <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-(--d-line)" />
          {active.map((tr) => {
            const s = tripState(t, tr);
            const p = tr.dir === "out" ? s.move : 1 - s.move;
            return (
              <span key={tr.at}>
                <span className="absolute top-1/2 h-[1.5px] -translate-y-1/2 bg-(--d-iris)" style={tr.dir === "out" ? { left: 0, width: `${s.draw * 100}%`, opacity: s.fade } : { right: 0, width: `${s.draw * 100}%`, opacity: s.fade }} />
                <span className="absolute top-1/2 flex size-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-[6px] bg-(--d-iris) text-white" style={{ left: `${p * 100}%`, opacity: s.moving ? 1 : 0, transition: "opacity 200ms ease, left 90ms linear" }}>
                  <Ico name={tr.icon} size={11} stroke={2.2} />
                </span>
              </span>
            );
          })}
        </div>
        <span className="flex flex-col items-center gap-0.5 text-[10.5px] text-(--d-muted)"><Ico name="laptop" size={18} className="text-(--d-ink)" />{d("yourMac")}</span>
      </div>
      <p dir="auto" className="mt-1 h-4 text-center text-[11px] font-medium text-(--d-iris)">{last?.label}</p>
    </div>
  );
}
