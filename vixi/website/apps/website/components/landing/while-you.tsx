import type { CSSProperties, ReactNode } from "react";
import { Section } from "@/components/marketing";
import { Ico } from "@/components/demos/icons";
import { getT } from "@/lib/i18n/server";
import type { Translator } from "@vixi/ui/lib/i18n/format";
import { EverydayCard, Gallery } from "./client";

/*
 * "Everyday tasks": an Apple-style highlights gallery of code-built product moments. Each card is one request
 * (the headline) and its finished result, set as the real UI would show it. No photos.
 *
 * The previous photo gallery's stills are kept, unused, in public/brand/gallery/*.webp (960×1200, GalleryPicture in
 * components/brand/responsive.tsx); the older live phone-thread version is in ./while-you-live.tsx.
 *
 * Copy: landing.everyday.items.<key> (name + line on the card, done under the illustration; label/ask are kept for the usage test). The UI details come from the matching demo scenario
 * (demos.scenarios.*), so names, prices and times match the demos in every locale. Scenarios per
 * components/demos/usage.ts (HOME_USAGE.everyday); the payment card is its own example (EVERYDAY_OWN there: a
 * flight paid for someone else, since flights are what Vixi can pay for today). Live features only.
 */
type Item = { key: string; icon: string; Result: (p: { t: Translator }) => ReactNode };

const ITEMS: Item[] = [
  { key: "code", icon: "pr", Result: CodeCompare },
  { key: "payments", icon: "card", Result: PaidFlight },
  { key: "subs", icon: "bulb", Result: MemoryUsed },
  { key: "mac", icon: "laptop", Result: PhoneToMac },
  { key: "slack", icon: "hash", Result: GroupBooked },
  { key: "calendar", icon: "calendar", Result: WeekFixed },
  { key: "travel", icon: "plane", Result: TripFixed },
  { key: "inbox", icon: "mail", Result: Outreach },
];
export const EVERYDAY_ITEMS = ITEMS.map((i) => i.key);

/** One staggered step inside a result (fades and rises in after the surface lands). */
function Step({ i, className, children }: { i: number; className?: string; children: ReactNode }) {
  return <div className={"ev-step " + (className ?? "")} style={{ "--i": i } as CSSProperties}>{children}</div>;
}

function Check() {
  return (
    <svg viewBox="0 0 16 16" className="ev-check size-[18px] shrink-0 text-success" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m3.5 8.4 2.9 2.9 6.1-6.6" pathLength={1} />
    </svg>
  );
}

/* ---------- results (round 6: each card shows the FINISHED result of a bigger, combined workflow) ---------- */
/* The previous single-idea results are kept below, unused (OldResults), in case they return. */

const R = "landing.everyday.res";

function Row({ i, icon, children, end }: { i: number; icon: string; children: ReactNode; end?: ReactNode }) {
  return (
    <Step i={i} className="flex items-center gap-2.5 text-[13px]">
      <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-mist text-ink"><Ico name={icon} size={14} /></span>
      <span className="min-w-0 flex-1 truncate text-ink">{children}</span>
      {end}
    </Step>
  );
}

/** Coding: two agents ran, tests and diff compared, the better fix became the PR. */
function CodeCompare({ t }: { t: Translator }) {
  const s = t.sub(`${R}.code`);
  const agents = [
    { n: s("claude"), tests: s("claudeTests"), diff: s("claudeDiff"), win: true },
    { n: s("codex"), tests: s("codexTests"), diff: s("codexDiff"), win: false },
  ];
  return (
    <div className="space-y-2.5">
      {agents.map((a, i) => (
        <Step key={i} i={i} className={"flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13px] " + (a.win ? "bg-mist ev-inset" : "")}>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold text-ink">{a.n}</span>
            <span className="block truncate text-[12px] text-muted">{a.tests}</span>
          </span>
          <span className="ltr shrink-0 text-[12px] font-medium text-muted tabular-nums">{a.diff}</span>
          {a.win ? <span className="shrink-0 rounded-full bg-paper px-2 py-0.5 text-[11px] font-semibold text-success-text ev-inset">{s("best")}</span> : <span className="w-[38px] shrink-0" />}
        </Step>
      ))}
      <Step i={2} className="flex items-center gap-2 px-1 pt-1 text-[13px] text-ink">
        <Ico name="pr" size={15} className="shrink-0" />
        <span className="truncate">{s("pr")}</span>
      </Step>
    </div>
  );
}

/** Payments: a paid flight, the limit it fit in, Face ID and the card. */
function PaidFlight({ t }: { t: Translator }) {
  const s = t.sub(`${R}.pay`);
  return (
    <>
      <Step i={0} className="flex items-start justify-between gap-3">
        <span className="min-w-0">
          <span className="block truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">{s("flight")}</span>
          <span className="block truncate text-[12px] text-muted">{s("trip")}</span>
        </span>
        <span className="font-display text-[22px] font-semibold leading-none tracking-[-0.02em] text-ink tabular-nums">$320</span>
      </Step>
      <Step i={1} className="mt-3.5">
        <div className="h-1.5 overflow-hidden rounded-full bg-mist"><div className="h-full w-[64%] rounded-full bg-success" /></div>
        <div className="mt-1.5 truncate text-[12px] text-muted">{s("limit")}</div>
      </Step>
      <div className="mt-3 space-y-2 border-t border-line pt-3 text-[13px]">
        <Step i={2} className="flex items-center gap-2 text-muted"><Ico name="face" size={16} className="shrink-0 text-ink" /><span className="truncate">{s("pay")}</span></Step>
        <Step i={3} className="flex items-center gap-2 text-muted"><Ico name="card" size={16} className="shrink-0 text-ink" /><span className="ltr truncate">Visa ·· 1881</span></Step>
      </div>
    </>
  );
}

/** Memory: the facts used to plan, then the result. */
function MemoryUsed({ t }: { t: Translator }) {
  const s = t.sub(`${R}.mem`);
  return (
    <>
      <Step i={0} className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">{s("head")}</Step>
      <Step i={1} className="mt-2.5 text-[11px] font-medium uppercase tracking-[0.04em] text-muted">{s("used")}</Step>
      <ul className="mt-2 space-y-2">
        {["f1", "f2", "f3"].map((k, i) => (
          <li key={k} className="ev-step flex items-center gap-2.5" style={{ "--i": i + 2 } as CSSProperties}>
            <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-mist text-ink"><Ico name="bulb" size={13} /></span>
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{s(k)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Phone to computer: asked from the phone, found on the Mac, sent back. */
function PhoneToMac({ t }: { t: Translator }) {
  const s = t.sub(`${R}.mac`);
  return (
    <div className="space-y-2.5">
      <Step i={0} className="ml-auto w-fit max-w-[88%] truncate rounded-2xl rounded-br-md bg-ink px-3 py-1.5 text-[13px] text-paper">{s("ask")}</Step>
      <Step i={1} className="flex items-center gap-2.5 rounded-xl bg-mist px-3 py-2.5 ev-inset">
        <Ico name="laptop" size={18} className="shrink-0 text-ink" />
        <span className="min-w-0">
          <span className="ltr block truncate text-[13px] font-medium text-ink">{s("found")}</span>
          <span className="block truncate text-[12px] text-muted">{s("where")}</span>
        </span>
      </Step>
      <Row i={2} icon="phone">{s("sent")}</Row>
    </div>
  );
}

/** Chats: the group asked, Vixi planned and booked. */
function GroupBooked({ t }: { t: Translator }) {
  const s = t.sub(`${R}.chat`);
  return (
    <div className="space-y-2">
      <Step i={0} className="w-fit max-w-[85%] truncate rounded-2xl rounded-bl-md bg-mist px-3 py-1.5 text-[13px] text-ink">{s("m1")}</Step>
      <Step i={1} className="ml-auto line-clamp-2 w-fit max-w-[88%] rounded-2xl rounded-br-md bg-ink px-3 py-1.5 text-[13px] leading-[18px] text-paper">{s("m2")}</Step>
      <Step i={2} className="ml-auto w-fit max-w-[88%] truncate rounded-2xl rounded-br-md bg-ink px-3 py-1.5 text-[13px] text-paper">{s("m3")}</Step>
    </div>
  );
}

/** Calendar: the week with focus time blocked and the clashes fixed. */
function WeekFixed({ t }: { t: Translator }) {
  return <Focus t={t} />;
}

/** Travel: the cancelled trip rebooked end to end. */
function TripFixed({ t }: { t: Translator }) {
  const s = t.sub(`${R}.trip`);
  const seat = t.sub("demos.scenarios.travel.d");
  return (
    <>
      <Step i={0} className="ltr flex items-center justify-between gap-3 text-ink">
        <span className="font-display text-[22px] font-semibold tracking-[-0.02em]">SFO</span>
        <span className="flex flex-1 items-center gap-1.5 text-muted"><span className="h-px flex-1 bg-line" /><Ico name="plane" size={15} /><span className="h-px flex-1 bg-line" /></span>
        <span className="font-display text-[22px] font-semibold tracking-[-0.02em]">BOS</span>
      </Step>
      <Step i={1} className="mt-1 flex items-baseline justify-between gap-3 text-[12px] text-muted">
        <span className="truncate">{s("flight")}</span>
        <span className="ltr shrink-0 font-medium text-ink">{seat("card.sub").length ? "14C" : ""}</span>
      </Step>
      <div className="ev-perf my-3" aria-hidden />
      <div className="space-y-2">
        <Row i={2} icon="pin">{s("hotel")}</Row>
        <Row i={3} icon="bubble">{s("told")}</Row>
      </div>
    </>
  );
}

/** Email: outreach sent, with the replies and the follow-ups. */
function Outreach({ t }: { t: Translator }) {
  const s = t.sub(`${R}.out`);
  return (
    <>
      <Step i={0} className="flex items-end justify-between gap-3">
        <span className="min-w-0">
          <span className="block truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">{s("sent")}</span>
          <span className="block truncate text-[12px] text-muted">{s("sentSub")}</span>
        </span>
        <span className="shrink-0 rounded-full bg-mist px-2.5 py-1 text-[11px] font-medium text-ink ev-inset">{s("replied")}</span>
      </Step>
      <Step i={1} className="mt-3 flex gap-1" aria-hidden>
        {Array.from({ length: 12 }, (_, i) => <span key={i} className={"h-5 flex-1 rounded-[5px] " + (i < 3 ? "bg-success/70" : "bg-mist ev-inset")} />)}
      </Step>
      <div className="mt-3 space-y-2">
        <Row i={2} icon="calendar">{s("follow")}</Row>
        <Row i={3} icon="mail">{s("tone")}</Row>
      </div>
    </>
  );
}

/* ---------- old single-idea results, kept unused ---------- */


/** A paid receipt: payee, amount, what it was for, the phone approval and the card. Flights are the live payment. */
export function Payment({ t }: { t: Translator }) {
  const p = t.sub("landing.everyday.items.payments");
  let amount = "$320";
  try { amount = new Intl.NumberFormat(t.locale, { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(320); } catch { /* keep */ }
  return (
    <>
      <Step i={0} className="flex items-start justify-between gap-3">
        <span className="min-w-0">
          <span className="block truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">Flight to Boston</span>
          <span className="block truncate text-[12px] text-muted">{p("flightFor")}</span>
        </span>
        <span className="font-display text-[22px] font-semibold leading-none tracking-[-0.02em] text-ink tabular-nums">{amount}</span>
      </Step>
      <div className="mt-3.5 space-y-2 border-t border-line pt-3.5 text-[13px]">
        <Step i={1} className="flex items-center gap-2 text-muted">
          <Ico name="face" size={16} className="shrink-0 text-ink" />
          <span className="truncate">{p("approved")}</span>
        </Step>
        <Step i={2} className="flex items-center gap-2 text-muted">
          <Ico name="card" size={16} className="shrink-0 text-ink" />
          <span className="ltr truncate">Visa ·· 1881</span>
        </Step>
      </div>
    </>
  );
}

export function Receipt({ t }: { t: Translator }) {
  const s = t.sub("demos.scenarios.email.c");
  return (
    <>
      <Step i={0} className="flex items-baseline gap-2 text-[13px]">
        <span className="text-muted">{s("approval.to")}</span>
        <span className="font-medium text-ink">{s("nadia")}</span>
      </Step>
      <Step i={1} className="mt-1.5 truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">{s("draftSubject")}</Step>
      <Step i={2} className="mt-3.5 flex items-center gap-2.5 rounded-xl bg-mist px-3 py-2.5">
        <span className="inline-flex size-8 items-center justify-center rounded-lg bg-paper text-muted ev-inset"><Ico name="file" size={16} /></span>
        <span className="min-w-0">
          <span className="ltr block truncate text-[13px] font-medium text-ink">Invoice-1042.pdf</span>
          <span className="block truncate text-[12px] text-muted">{s("open.attachMeta")}</span>
        </span>
      </Step>
    </>
  );
}

function Focus({ t }: { t: Translator }) {
  const focus = t("demos.scenarios.calendar.c.ev.focus");
  const days = t.raw<string[]>("demos.scenarios.calendar.c.focusDays");
  const short = new Intl.DateTimeFormat(t.locale, { weekday: "short" });
  // Mon 19 – Fri 23 Oct 2026. Track = 8:00–12:00; focus 8–10, Wednesday 10–12 (around the 8:30 hiring sync).
  const labels = [19, 20, 21, 22, 23].map((d, i) => { try { return short.format(new Date(2026, 9, d, 12)); } catch { return days[i] ?? ""; } });
  return (
    <div className="grid grid-cols-5 gap-1.5" aria-hidden>
      {labels.map((l, i) => {
        const wed = i === 2;
        return (
          <div key={i} className="min-w-0">
            <div className="truncate text-center text-[11px] font-medium text-muted">{l}</div>
            <div className="ev-track relative mt-2 h-[108px] rounded-[10px]">
              {wed && <span className="ev-busy absolute inset-x-1 top-[14%] h-[26%] rounded-[7px]" />}
              <span className="ev-grow ev-focus absolute inset-x-1 overflow-hidden rounded-[7px] px-1.5 pt-1 text-[10px] font-semibold leading-[13px]" style={{ top: wed ? "52%" : "4%", height: "44%", "--i": i } as CSSProperties}>
                <span className="block truncate">{focus}</span>
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function Seat({ t }: { t: Translator }) {
  const s = t.sub("demos.scenarios.travel.d");
  return (
    <>
      <Step i={0} className="ltr flex items-center justify-between gap-3 text-ink" >
        <span className="font-display text-[22px] font-semibold tracking-[-0.02em]">SFO</span>
        <span className="flex flex-1 items-center gap-1.5 text-muted">
          <span className="h-px flex-1 bg-line" />
          <Ico name="plane" size={15} />
          <span className="h-px flex-1 bg-line" />
        </span>
        <span className="font-display text-[22px] font-semibold tracking-[-0.02em]">BOS</span>
      </Step>
      <Step i={1} className="mt-1 truncate text-[12px] text-muted">{s("card.sub")}</Step>
      <div className="ev-perf my-3.5" aria-hidden />
      <Step i={2} className="flex items-end justify-between gap-3">
        <span className="flex items-baseline gap-2.5">
          <span className="ltr font-display text-[34px] font-semibold leading-none tracking-[-0.03em] text-ink">14C</span>
          <span className="ltr text-[13px] text-muted line-through decoration-1">22E</span>
        </span>
        <span className="ltr text-[12px] font-medium text-muted">Flight 604</span>
      </Step>
    </>
  );
}

export function Decision({ t }: { t: Translator }) {
  const s = t.sub("demos.scenarios.slack.c");
  return (
    <>
      <Step i={0} className="flex items-baseline gap-1.5 text-[13px]">
        <span className="font-semibold text-ink">{s("marta")}</span>
        <span className="truncate text-muted">{s("surface.direct")}</span>
      </Step>
      <Step i={1} className="mt-1.5 line-clamp-3 text-[14px] leading-[20px] text-ink">{s("summary")}</Step>
      <Step i={2} className="mt-3 flex items-center gap-1.5 text-[12px] font-medium text-muted">
        <Ico name="link" size={14} />
        <span className="truncate">{s("surface.link")}</span>
      </Step>
    </>
  );
}

export function Review({ t }: { t: Translator }) {
  const s = t.sub("demos.scenarios.code.c");
  const findings = s.raw<string[]>("findings");
  const kinds = ["bug", "bug", "nit"] as const;
  return (
    <>
      <Step i={0} className="flex items-center justify-between gap-3">
        <span className="ltr text-[15px] font-semibold tracking-[-0.01em] text-ink">Pull request</span>
        <span className="truncate rounded-full bg-mist px-2.5 py-1 text-[11px] font-medium text-muted">{s("sheet.changes")}</span>
      </Step>
      <ul className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2">
        {findings.slice(0, 3).map((f, i) => (
          <li key={i} className="ev-step col-span-2 grid grid-cols-subgrid items-center text-[13px]" style={{ "--i": i + 1 } as CSSProperties}>
            <span className={"text-[11px] font-semibold " + (kinds[i] === "bug" ? "text-ink" : "text-muted")}>{s(`kind.${kinds[i]}`)}</span>
            <span className="truncate text-muted">{f}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

export function Backup({ t }: { t: Translator }) {
  const s = t.sub("demos.scenarios.devices.c");
  return (
    <>
      <Step i={0} className="flex items-center gap-3">
        <span className="ev-mac inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-mist text-ink"><Ico name="laptop" size={20} /></span>
        <span className="min-w-0">
          <span className="block truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">{s("phone.off")}</span>
          <span className="block truncate text-[12px] text-muted">{s("mac.machine")}</span>
        </span>
      </Step>
      <div className="mt-3.5 space-y-2 border-t border-line pt-3.5 text-[13px]">
        <Step i={1} className="flex items-center justify-between gap-3">
          <span className="truncate text-muted">{s("trips.backup")}</span>
          <span className="ltr shrink-0 font-medium text-ink">11:42</span>
        </Step>
        <Step i={2} className="flex items-center justify-between gap-3">
          <span className="truncate text-muted">{s("mac.drive")}</span>
          <span className="ltr shrink-0 font-medium text-ink">{s("mac.size").split(" · ")[0]}</span>
        </Step>
      </div>
    </>
  );
}

export function Subscriptions({ t }: { t: Translator }) {
  // The "Memory" card: facts Vixi already knows (landing.memory.stages), used to pick the dinner spot.
  const stages = t.raw<{ items: string[] }[]>("landing.memory.stages");
  const facts = [...(stages[1]?.items ?? []), stages[2]?.items?.[1] ?? ""].filter(Boolean);
  return (
    <ul className="space-y-2.5">
      {facts.map((f, i) => (
        <li key={i} className="ev-step flex items-center gap-3" style={{ "--i": i } as CSSProperties}>
          <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-mist text-ink"><Ico name="bulb" size={14} /></span>
          <span className="block min-w-0 flex-1 truncate text-[14px] font-medium text-ink">{f}</span>
        </li>
      ))}
    </ul>
  );
}

export async function WhileYou() {
  const t = await getT("");
  const e = t.sub("landing.everyday");
  return (
    <Section id="features" tight container="none" aria-labelledby="while-title" className="!pt-4 sm:!pt-8">
      <div className="container-wide">
        <h2 id="while-title" className="max-w-[760px] text-balance font-display text-[30px] font-semibold leading-[1.1] tracking-[-0.03em] sm:text-[40px]">
          {e("title")}
        </h2>
        <p className="lead mt-4 max-w-[560px]">{e("lead")}</p>
      </div>
      <Gallery label={e("galleryLabel")} className="mt-8 sm:mt-10">
        {ITEMS.map(({ key, icon, Result }) => (
          <EverydayCard key={key} labelledBy={`ev-${key}`} className="w-[82%] max-w-[372px] shrink-0 snap-start sm:w-[46%] lg:w-[31%]">
            <span className="icon-tile flex size-9 items-center justify-center rounded-[10px] bg-paper text-ink"><Ico name={icon} size={18} /></span>
            <h3 id={`ev-${key}`} dir="auto" className="mt-5 text-balance font-display text-[26px] font-semibold leading-[1.12] tracking-[-0.025em] text-ink sm:text-[28px]">{e(`items.${key}.name`)}</h3>
            <p dir="auto" className="mt-2 min-h-[44px] text-pretty text-[16px] leading-[22px] text-muted">{e(`items.${key}.line`)}</p>
            <div className="ev-surface mt-5">
              <div className="ev-body">
                <Result t={t} />
              </div>
              <div className="ev-done mt-4 flex items-center gap-2 border-t border-line pt-3.5 text-[13px] font-medium text-ink">
                <Check />
                <span className="truncate">{e(`items.${key}.done`)}</span>
              </div>
            </div>
          </EverydayCard>
        ))}
      </Gallery>
    </Section>
  );
}
