import type { CSSProperties, ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { Icon, type IconName } from "@/components/marketing/icons";
import { StatusBadge } from "@/components/marketing/section";
import { EverydayCard, Gallery } from "./part1/gallery";
import "./part1/part1.css";

type T = Awaited<ReturnType<typeof getTranslations<"home.features.items">>>;

/** One staggered row inside a result (rises in after the surface lands). */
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

function Row({ i, icon, children, end }: { i: number; icon: IconName; children: ReactNode; end?: ReactNode }) {
  return (
    <Step i={i} className="flex items-center gap-2.5 text-[13px]">
      <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-mist text-ink"><Icon name={icon} className="size-3.5" /></span>
      <span className="min-w-0 flex-1 truncate text-ink">{children}</span>
      {end}
    </Step>
  );
}

const Code = ({ t }: { t: T }) => {
  const agents = t.raw("code.agents") as [string, string, string][];
  return (
    <div className="space-y-2.5">
      {agents.map(([n, tests, diff], i) => (
        <Step key={n} i={i} className={"flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13px] " + (i === 0 ? "bg-mist ev-inset" : "")}>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold text-ink">{n}</span>
            <span className="block truncate text-[12px] text-muted">{tests}</span>
          </span>
          <span className="shrink-0 text-[12px] font-medium tabular-nums text-muted">{diff}</span>
          {i === 0 ? <span className="ev-inset shrink-0 rounded-full bg-paper px-2 py-0.5 text-[11px] font-semibold text-success-text">{t("code.best")}</span> : <span className="w-[38px] shrink-0" />}
        </Step>
      ))}
      <Step i={2} className="flex items-center gap-2 px-1 pt-1 text-[13px] text-ink">
        <Icon name="branch" className="size-[15px]" />
        <span className="truncate">{t("code.pr")}</span>
      </Step>
    </div>
  );
};

const Payments = ({ t }: { t: T }) => (
  <>
    <Step i={0} className="flex items-start justify-between gap-3">
      <span className="min-w-0">
        <span className="block truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">{t("payments.flight")}</span>
        <span className="block truncate text-[12px] text-muted">{t("payments.trip")}</span>
      </span>
      <span className="shrink-0 font-display text-[22px] font-semibold tabular-nums tracking-[-0.02em] text-ink">{t("payments.amount")}</span>
    </Step>
    <Step i={1} className="mt-3">
      <span className="ev-track block h-1.5 overflow-hidden rounded-full"><span className="ev-grow block h-full w-[64%] rounded-full bg-success" style={{ "--i": 1 } as CSSProperties} /></span>
      <span className="mt-2 block text-[12px] text-muted">{t("payments.limit")}</span>
    </Step>
    <div className="mt-3 space-y-2 border-t border-line pt-3">
      <Row i={2} icon="lock">{t("payments.pay")}</Row>
      <Row i={3} icon="card">{t("payments.card")}</Row>
    </div>
  </>
);

const Memory = ({ t }: { t: T }) => (
  <>
    <Step i={0} className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">{t("memory.head")}</Step>
    <Step i={1} className="mt-2.5 text-[11px] font-medium uppercase tracking-[0.04em] text-muted">{t("memory.used")}</Step>
    <ul className="mt-2 space-y-2">
      {(t.raw("memory.facts") as string[]).map((f, i) => (
        <li key={f} className="ev-step flex items-center gap-2.5" style={{ "--i": i + 2 } as CSSProperties}>
          <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-mist text-ink"><Icon name="spark" className="size-3" /></span>
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{f}</span>
        </li>
      ))}
    </ul>
  </>
);

const Mac = ({ t }: { t: T }) => (
  <div className="space-y-2.5">
    <Step i={0} className="ms-auto w-fit max-w-[88%] truncate rounded-2xl rounded-ee-md bg-bubble px-3 py-1.5 text-[13px] text-bubble-fg">{t("mac.ask")}</Step>
    <Step i={1} className="ev-inset flex items-center gap-2.5 rounded-xl bg-mist px-3 py-2.5">
      <Icon name="laptop" className="size-[18px] text-ink" />
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-semibold text-ink">{t("mac.file")}</span>
        <span className="block truncate text-[12px] text-muted">{t("mac.found")}</span>
      </span>
    </Step>
    <Row i={2} icon="phone">{t("mac.sent")}</Row>
  </div>
);

const Email = ({ t }: { t: T }) => (
  <div className="space-y-2.5">
    {(t.raw("email.rows") as [string, string, string][]).map(([who, what, tag], i) => (
      <Row key={who} i={i} icon="mail" end={<span className="shrink-0 rounded-full bg-mist px-2 py-0.5 text-[11px] font-medium text-muted">{tag}</span>}>
        <span className="font-semibold">{who}</span> <span className="text-muted">· {what}</span>
      </Row>
    ))}
  </div>
);

const Calendar = ({ t }: { t: T }) => {
  const days = t.raw("calendar.days") as string[];
  const blocks: [number, number, "busy" | "focus"][][] = [[[8, 30, "busy"], [52, 34, "focus"]], [[20, 40, "focus"]], [[8, 30, "busy"], [60, 28, "busy"]]];
  return (
    <div className="space-y-2">
      {days.map((d, i) => (
        <Step key={d} i={i} className="flex items-center gap-2.5">
          <span className="w-8 shrink-0 text-[12px] font-medium text-muted">{d}</span>
          <span className="ev-track relative h-8 flex-1 overflow-hidden rounded-lg">
            {blocks[i]!.map(([l, w, kind], k) => (
              <span key={k} className={"ev-grow absolute inset-y-1 flex items-center truncate rounded-md px-1.5 text-[10.5px] font-medium " + (kind === "busy" ? "ev-busy text-muted" : "ev-focus")} style={{ left: `${l}%`, width: `${w}%`, "--i": i + k } as CSSProperties}>
                {kind === "busy" ? t("calendar.busy") : t("calendar.focus")}
              </span>
            ))}
          </span>
        </Step>
      ))}
    </div>
  );
};

const Travel = ({ t }: { t: T }) => (
  <>
    <Step i={0} className="flex items-center justify-between gap-3 text-ink" >
      <span dir="ltr" className="font-display text-[22px] font-semibold tracking-[-0.02em]">{t("travel.from")}</span>
      <span aria-hidden className="flex flex-1 items-center gap-1.5 text-muted"><span className="h-px flex-1 bg-line" /><Icon name="plane" className="size-[15px]" /><span className="h-px flex-1 bg-line" /></span>
      <span dir="ltr" className="font-display text-[22px] font-semibold tracking-[-0.02em]">{t("travel.to")}</span>
    </Step>
    <Step i={1} className="mt-1 flex items-baseline justify-between gap-3 text-[12px] text-muted">
      <span className="truncate">{t("travel.flight")}</span>
      <span dir="ltr" className="shrink-0 font-medium text-ink">{t("travel.seat")}</span>
    </Step>
    <div className="mt-3 space-y-2 border-t border-dashed border-line pt-3">
      <Row i={2} icon="map">{t("travel.hotel")}</Row>
      <Row i={3} icon="chat">{t("travel.told")}</Row>
    </div>
  </>
);

const Chats = ({ t }: { t: T }) => (
  <>
    <Step i={0} className="flex items-center gap-2 text-[13px] font-semibold text-ink"><Icon name="hash" className="size-4" />{t("chats.channel")}</Step>
    <ul className="mt-3 space-y-2 border-t border-line pt-3">
      {(t.raw("chats.points") as string[]).map((p, i) => (
        <li key={p} className="ev-step flex items-center gap-2 text-[13px] text-ink" style={{ "--i": i + 1 } as CSSProperties}>
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-muted/60" />
          <span className="truncate">{p}</span>
        </li>
      ))}
    </ul>
  </>
);

const Research = ({ t }: { t: T }) => (
  <>
    <Step i={0} className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">{t("research.head")}</Step>
    <div className="mt-3 space-y-2.5">
      {(t.raw("research.sources") as [string, string][]).map(([site, what], i) => (
        <Row key={site} i={i + 1} icon="globe"><span className="font-medium">{site}</span> <span className="text-muted">· {what}</span></Row>
      ))}
    </div>
  </>
);

const Automations = ({ t }: { t: T }) => (
  <div className="space-y-2.5">
    {(t.raw("automations.rows") as [string, string][]).map(([name, when], i) => (
      <Row key={name} i={i} icon="clock" end={<span className="shrink-0 text-[12px] tabular-nums text-muted">{when}</span>}>{name}</Row>
    ))}
  </div>
);

const ITEMS: { key: string; icon: IconName; Result: (p: { t: T }) => ReactNode; soon?: boolean }[] = [
  { key: "code", icon: "branch", Result: Code },
  { key: "payments", icon: "card", Result: Payments, soon: true },
  { key: "memory", icon: "spark", Result: Memory },
  { key: "mac", icon: "laptop", Result: Mac },
  { key: "email", icon: "mail", Result: Email },
  { key: "calendar", icon: "calendar", Result: Calendar },
  { key: "travel", icon: "plane", Result: Travel, soon: true },
  { key: "chats", icon: "hash", Result: Chats },
  { key: "research", icon: "search", Result: Research },
  { key: "automations", icon: "clock", Result: Automations },
];

/** "What Vixi does": a gallery of finished tasks, each one request and its result as the app would show it. */
export async function Features() {
  const f = await getTranslations("home.features");
  const t = await getTranslations("home.features.items");
  return (
    <section id="features" aria-labelledby="features-title" className="section-tight relative overflow-x-clip bg-paper !pt-4 text-ink sm:!pt-8">
      <div className="container-wide">
        <h2 id="features-title" className="max-w-[760px] text-balance font-display text-[30px] font-semibold leading-[1.1] tracking-[-0.03em] sm:text-[40px]">{f("title")}</h2>
        <p className="lead mt-4 max-w-[560px]">{f("lead")}</p>
      </div>
      <Gallery label={f("galleryLabel")} previous={f("previous")} next={f("next")} className="mt-8 sm:mt-10">
        {ITEMS.map(({ key, icon, Result, soon }) => (
          <EverydayCard key={key} labelledBy={`ev-${key}`} className="w-[82%] max-w-[372px] shrink-0 snap-start sm:w-[46%] lg:w-[31%]">
            <span className="flex items-center justify-between gap-2">
              <span className="icon-tile size-9 rounded-[10px] bg-paper text-ink"><Icon name={icon} className="size-[18px]" /></span>
              {soon && <StatusBadge status="soon">{t(`${key}.soon`)}</StatusBadge>}
            </span>
            <h3 id={`ev-${key}`} className="mt-5 text-balance font-display text-[26px] font-semibold leading-[1.12] tracking-[-0.025em] text-ink sm:text-[28px]">{t(`${key}.name`)}</h3>
            <p className="mt-2 min-h-[44px] text-pretty text-[16px] leading-[22px] text-muted">{t(`${key}.line`)}</p>
            <div className="ev-surface mt-auto">
              <Result t={t} />
              <div className="ev-done mt-4 flex items-center gap-2 border-t border-line pt-3.5 text-[13px] font-medium text-ink">
                <Check />
                <span className="truncate">{t(`${key}.done`)}</span>
              </div>
            </div>
          </EverydayCard>
        ))}
      </Gallery>
    </section>
  );
}
