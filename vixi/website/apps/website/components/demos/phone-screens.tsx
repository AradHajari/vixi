"use client";
import type { ReactNode } from "react";
import { AppTile, Ico, appName as AppNameOf, type AppKey } from "./icons";
import { ChatPane, Chip, TutiFigure, cx } from "./kit";
import { MascotImg } from "@vixi/ui/components/brand/responsive";
import { Fit } from "./fit";
import { PhoneFrame } from "./phone";
import { useT } from "@vixi/ui/components/i18n/provider";
import type { SCENES } from "./scenes";
import type { Scene } from "./scenes/types";
import { getScenario, type ScenarioKey } from "./scenarios";
import { demoMeta } from "./types";
import { IdeaCard } from "./scenes/ideas";

/** Phone-sized chat screen: Vixi title bar + the scripted thread frozen at moment `t`. */
export function ChatScreen({ id, t, scenario = "a", action }: { id: keyof typeof SCENES; t: number | ((scene: Scene) => number); scenario?: ScenarioKey; action?: ReactNode }) {
  const tr = useT();
  const scene = getScenario(id, scenario, tr);
  return (
    <div className="flex h-full flex-col">
      <ScreenBar title="Vixi" pose={demoMeta(id).pose} action={action} />
      <ChatPane script={scene.chat} t={typeof t === "function" ? t(scene) : t} phone className="min-h-0 flex-1 pb-3" />
    </div>
  );
}

/** `action` (e.g. a demo's pause button) takes the place of the decorative "more" dots. */
function ScreenBar({ title, sub, pose = "hello2", action }: { title: string; sub?: string; pose?: string; action?: ReactNode }) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-(--d-line) px-3">
      <Ico name="chevron" size={16} className="rotate-180 text-(--d-muted) rtl:rotate-0" />
      <span className="flex flex-1 items-center justify-center gap-1.5 text-[14px] font-semibold"><TutiFigure size={32} pose={pose} className="-my-1" />{title}{sub && <span className="font-normal text-(--d-muted)">{sub}</span>}</span>
      {action ?? <Ico name="dots" size={16} className="text-(--d-muted)" stroke={3} />}
    </div>
  );
}

function HomeScreen() {
  const tr = useT("demos.phoneScreens.home");
  const tasks: Array<{ app: AppKey; t: string; s: string; done?: boolean }> = [
    { app: "github", t: tr("tasks.0.t"), s: tr("tasks.0.s"), done: true },
    { app: "card", t: tr("tasks.1.t"), s: tr("tasks.1.s") },
    { app: "flights", t: tr("tasks.2.t"), s: tr("tasks.2.s"), done: true },
  ];
  return (
    <div className="flex h-full flex-col px-4 pb-6">
      <div className="mt-3 flex flex-col items-center text-center">
        <div className="relative size-[112px]">
          <div className="dm-glow-soft absolute inset-5 rounded-full" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <MascotImg pose={"morning"} px={256} alt="" width={768} height={768} className="relative h-full w-full object-contain" />
        </div>
        <p className="mt-1 text-[20px] font-semibold tracking-[-0.02em]">{tr("greeting")}</p>
        <p className="text-[12.5px] text-(--d-muted)">{tr("summary")}</p>
      </div>
      <ul className="mt-4 flex flex-col gap-2">
        {tasks.map((x) => (
          <li key={x.t} className="flex items-center gap-2.5 rounded-[14px] border border-(--d-line) bg-(--d-cloud) p-2.5">
            <AppTile app={x.app} size={28} />
            <div className="min-w-0 flex-1 leading-tight"><p className="truncate text-[12.5px] font-semibold">{x.t}</p><p className="truncate text-[11px] text-(--d-muted)">{x.s}</p></div>
            {x.done ? <Ico name="check" size={14} stroke={2.6} className="text-(--d-success-text)" /> : <span className="size-2 rounded-full bg-(--d-iris)" />}
          </li>
        ))}
      </ul>
      <div className="mt-auto flex h-12 items-center gap-2 rounded-full border border-(--d-line) bg-(--d-mist) ps-4 pe-1.5">
        <span className="min-w-0 flex-1 truncate text-[13px]">{tr.rich("composer", { b: (c) => <b>{c}</b> })}</span>
        <span className="inline-flex size-9 items-center justify-center rounded-full bg-(--d-ink) text-(--d-on-ink)"><Ico name="mic" size={16} /></span>
      </div>
    </div>
  );
}

function ConnectScreen() {
  const tr = useT();
  const c = tr.sub("demos.phoneScreens.connect");
  const apps: Array<[AppKey, string, boolean]> = [
    ["gmail", c("apps.gmail"), true], ["calendar", c("apps.calendar"), true], ["slack", c("apps.slack"), true],
    ["github", c("apps.github"), true], ["whatsapp", c("apps.whatsapp"), true], ["claude", c("apps.claude"), true],
    ["codex", c("apps.codex"), false], ["spotify", c("apps.spotify"), false], ["mac", c("apps.mac"), true],
  ];
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-11 shrink-0 items-center justify-center border-b border-(--d-line) text-[14px] font-semibold">{c("title")}</div>
      <ul className="flex-1 overflow-hidden px-3 py-2">
        {apps.map(([a, s, on]) => (
          <li key={a} className="flex items-center gap-2.5 border-b border-(--d-line) py-2">
            <AppTile app={a} size={30} />
            <div className="min-w-0 flex-1 leading-tight"><p className="truncate text-[13px] font-semibold">{a === "mac" ? c("yourMac") : AppNameOf(a, tr)}</p><p className="truncate text-[11px] text-(--d-muted)">{s}</p></div>
            <span className={cx("relative h-[22px] w-[38px] rounded-full", on ? "bg-(--d-success)" : "bg-(--d-line)")}><span className={cx("absolute top-[2px] size-[18px] rounded-full bg-white shadow", on ? "start-[18px]" : "start-[2px]")} /></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function IdeasScreen() {
  const tr = useT("demos.phoneScreens.ideas");
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-11 shrink-0 items-center justify-center gap-1.5 border-b border-(--d-line) text-[14px] font-semibold"><AppTile app="ideas" size={20} />{tr("title")}</div>
      <p className="px-4 pt-3 text-[12.5px] text-(--d-muted)">{tr("lead")}</p>
      <div className="flex flex-col gap-2 p-3">
        {[0, 1, 2, 3].map((i) => <IdeaCard key={i} i={i} t={0} pressAt={1e9} workingAt={1e9} />)}
      </div>
    </div>
  );
}

/** Headlines: messages demos.phoneScreens.headlines.<id>. */
const SCREENS: Array<{ id: string; screen: () => ReactNode }> = [
  { id: "say-it-once", screen: () => <HomeScreen /> },
  { id: "approve", screen: () => <ChatScreen id="memory" t={(s) => s.moments!.approval} /> },
  { id: "book", screen: () => <ChatScreen id="travel" t={(s) => s.moments!.cards} /> },
  { id: "connect", screen: () => <ConnectScreen /> },
  { id: "ideas", screen: () => <IdeasScreen /> },
  { id: "code", screen: () => <ChatScreen id="code" t={(s) => s.duration} /> },
];

export type PhoneScreensProps = { className?: string; ids?: string[] };

/** Six App-Store-style vertical screens (headline above a phone). Static, export-ready: each has data-screen. */
export function PhoneScreens({ className, ids }: PhoneScreensProps) {
  const tr = useT("demos.phoneScreens.headlines");
  const list = ids ? SCREENS.filter((s) => ids.includes(s.id)) : SCREENS;
  return (
    <div className={cx("dm @container w-full", className)}>
      <div className="dm-tabs -mx-4 flex snap-x snap-mandatory gap-4 overflow-x-auto px-4 pb-2 @3xl:mx-0 @3xl:grid @3xl:grid-cols-3 @3xl:gap-6 @3xl:overflow-visible @3xl:px-0">
        {list.map((s) => <PhoneScreen key={s.id} id={s.id} headline={tr(s.id)}>{s.screen()}</PhoneScreen>)}
      </div>
    </div>
  );
}

export function PhoneScreen({ id, headline, children }: { id?: string; headline: string; children: ReactNode }) {
  return (
    <figure data-screen={id} className="relative flex w-[78%] max-w-[360px] shrink-0 snap-center flex-col items-center overflow-hidden rounded-[32px] bg-(--d-mist) px-[7%] pt-9 @3xl:w-auto @3xl:max-w-none" style={{ aspectRatio: "9 / 18.4" }}>
      <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-[55%] bg-[linear-gradient(180deg,transparent_0%,rgba(139,124,255,.16)_40%,rgba(94,200,255,.16)_68%,rgba(95,227,176,.12)_84%,rgba(255,179,138,.2)_100%)]" />
      <figcaption className="relative flex min-h-[2.2em] items-center text-balance text-center text-[22px] font-semibold leading-[1.1] tracking-[-0.03em] @3xl:text-[24px]" style={{ fontFamily: "var(--font-display, 'Inter Tight', var(--font-sans, inherit))" }}>{headline}</figcaption>
      <div className="relative mt-6 w-[88%]" style={{ aspectRatio: "9 / 19.5" }}><Fit w={300} h={650} className="overflow-visible"><PhoneFrame width={300}>{children}</PhoneFrame></Fit></div>
    </figure>
  );
}
