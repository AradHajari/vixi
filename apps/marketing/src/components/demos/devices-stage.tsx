import type { ReactNode } from "react";

import { cx } from "../../ui/cx";
import { useT } from "../../ui/i18n/provider";
import { Fit } from "./fit";
import { Ico, type IconName } from "./icons";
import { bubbleAt, CPS, pressState, Spinner, TYPE_AT, Wave } from "./kit";
import { PhoneFrame } from "./phone";
import { ease, typed } from "./timeline";

/** Something travelling between the phone and the computer, starting at `at`. */
export interface Trip {
  from: "phone" | "computer";
  at: number;
  icon: IconName;
  label: string;
}

const DRAW = 420;
/** How long after `at` a trip arrives. */
export const TRIP = 1300;
const FADE = 700;

const STAGE = { width: 600, height: 380 };
const PHONE = { left: 18, top: 34, width: 124 };
const COMPUTER = { left: 280, top: 52, width: 296, height: 192 };
const LINE = { y: 168, from: PHONE.left + PHONE.width + 10, to: COMPUTER.left - 12 };

function Beam({ t, trips }: { t: number; trips: Trip[] }) {
  const length = LINE.to - LINE.from;
  return (
    <div aria-hidden>
      <svg className="absolute inset-0" width={STAGE.width} height={STAGE.height}>
        <line
          x1={LINE.from}
          x2={LINE.to}
          y1={LINE.y}
          y2={LINE.y}
          stroke="var(--d-line)"
          strokeWidth="1.5"
        />
        {trips.map((trip) => {
          if (t < trip.at || t > trip.at + TRIP + FADE) return null;
          const start = trip.from === "phone" ? LINE.from : LINE.to;
          const reach = length * ease(t, trip.at, trip.at + DRAW);
          return (
            <line
              key={trip.at}
              x1={start}
              x2={trip.from === "phone" ? start + reach : start - reach}
              y1={LINE.y}
              y2={LINE.y}
              stroke="var(--d-iris)"
              strokeWidth="1.75"
              opacity={1 - ease(t, trip.at + TRIP, trip.at + TRIP + FADE)}
            />
          );
        })}
      </svg>
      {trips.map((trip) => {
        const moved = length * ease(t, trip.at + DRAW, trip.at + TRIP);
        const x = trip.from === "phone" ? LINE.from + moved : LINE.to - moved;
        const riding = t >= trip.at + 300 && t < trip.at + TRIP + 60;
        const named = t >= trip.at + 120 && t < trip.at + TRIP + FADE;
        return (
          <div key={trip.at}>
            <span
              className="absolute flex size-[26px] items-center justify-center rounded-[8px] bg-(--d-iris) text-(--d-on-ink) transition-[opacity,left] duration-200 ease-linear"
              style={{ left: x - 13, top: LINE.y - 13, opacity: riding ? 1 : 0 }}
            >
              <Ico name={trip.icon} size={14} stroke={2.2} />
            </span>
            <p
              className="absolute w-[136px] text-balance text-center text-[11.5px] font-medium leading-[14px] text-(--d-iris) transition-opacity duration-300"
              style={{
                left: (LINE.from + LINE.to) / 2 - 68,
                bottom: STAGE.height - LINE.y + 20,
                opacity: named ? 1 : 0,
              }}
            >
              {trip.label}
            </p>
          </div>
        );
      })}
    </div>
  );
}

/** Your phone on the left, your computer on the right, and what travels between them. */
export function DevicesStage({
  t,
  trips,
  phone,
  computer,
}: {
  t: number;
  trips: Trip[];
  phone: ReactNode;
  computer: ReactNode;
}) {
  const tr = useT("demos.devices");
  const caption = "absolute top-[322px] text-center text-[13px] font-medium text-(--d-muted)";
  return (
    <div className="dm-surface h-full bg-(--d-paper)">
      <Fit {...STAGE}>
        <div className="absolute" style={{ left: PHONE.left, top: PHONE.top }}>
          <PhoneFrame width={PHONE.width}>{phone}</PhoneFrame>
        </div>
        <div className="absolute" style={{ left: COMPUTER.left, top: COMPUTER.top }}>
          <div
            className="overflow-hidden rounded-[12px] border-[6px] border-[#1c1c24] shadow-[0_24px_50px_-28px_rgba(20,15,60,.45)]"
            style={{ width: COMPUTER.width, height: COMPUTER.height }}
          >
            {computer}
          </div>
          <div
            className="-mx-[16px] h-[10px] rounded-b-[10px] bg-[linear-gradient(#d7d7de,#a9a9b3)]"
            style={{ width: COMPUTER.width + 32 }}
          />
        </div>
        <Beam t={t} trips={trips} />
        <p className={caption} style={{ left: PHONE.left - 18, width: PHONE.width + 36 }}>
          {tr("phone")}
        </p>
        <p className={caption} style={{ left: COMPUTER.left, width: COMPUTER.width }}>
          {tr("computer")}
        </p>
      </Fit>
    </div>
  );
}

/** The Vixi app on the phone: the spoken request, then whatever comes back. */
export function PhoneThread({
  t,
  prompt,
  status,
  cards,
}: {
  t: number;
  prompt: string;
  /** What it says while the computer works: `[from, to, text]`. */
  status: Array<[number, number, string]>;
  cards: Array<[number, ReactNode]>;
}) {
  const tr = useT("demos.devices");
  const sent = bubbleAt(prompt);
  const listening = t >= TYPE_AT && t < sent;
  const draft = listening ? typed(prompt, t, TYPE_AT, CPS) : "";
  const line = status.find(([from, to]) => t >= from && t < to)?.[2];
  return (
    <div className="flex h-full flex-col text-[10.5px] leading-[14px]">
      <p className="shrink-0 border-b border-(--d-line) py-1.5 text-center text-[11px] font-semibold">
        acme/shop
      </p>
      <div className="dm-chat-scroll flex min-h-0 flex-1 flex-col justify-end gap-1.5 overflow-hidden px-2 pb-2">
        {t >= sent && (
          <p className="dm-rise ms-auto max-w-[92%] rounded-[12px] rounded-ee-[4px] bg-(--d-ink) px-2 py-1 text-(--d-on-ink)">
            {prompt}
          </p>
        )}
        {cards.map(
          ([at, card]) =>
            t >= at && (
              <div key={at} className="dm-rise">
                {card}
              </div>
            ),
        )}
        <p
          className={cx(
            "dm-t flex h-4 items-center gap-1 text-[9.5px] text-(--d-muted)",
            line ? "opacity-100" : "opacity-0",
          )}
        >
          <Spinner size={9} className="shrink-0" />
          <span className="overflow-hidden text-ellipsis whitespace-pre">{line}</span>
        </p>
      </div>
      <div className="shrink-0 px-2 pb-4">
        <div
          className={cx(
            "dm-t flex h-7 items-center gap-1.5 rounded-full border bg-(--d-mist) px-2",
            listening
              ? "border-[color-mix(in_oklab,var(--d-iris)_40%,transparent)]"
              : "border-(--d-line)",
          )}
        >
          {listening && <Wave height={10} className="text-(--d-iris)" />}
          <span className="min-w-0 flex-1 truncate text-[9.5px]">
            {draft || <span className="text-(--d-muted)">{tr("placeholder")}</span>}
          </span>
          <Ico
            name="mic"
            size={10}
            className={listening ? "text-(--d-iris)" : "text-(--d-muted)"}
          />
        </div>
      </div>
    </div>
  );
}

const phoneCard = "max-w-[96%] rounded-[12px] border border-(--d-line) bg-(--d-cloud) p-1.5";

export function PhoneApproval({
  t,
  pressAt,
  title,
  allow,
  done,
}: {
  t: number;
  pressAt: number;
  title: string;
  allow: string;
  done: string;
}) {
  const notNow = useT("demos.ui")("notNow");
  return (
    <div className={phoneCard}>
      <p className="text-[9.5px] font-semibold leading-[12px]">{title}</p>
      {t >= pressAt ? (
        <PhoneDone>{done}</PhoneDone>
      ) : (
        <div className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-1">
          <span className="dm-btn dm-btn-2 h-5 px-1.5 text-[8.5px]">{notNow}</span>
          <span
            className={cx("dm-btn dm-btn-go h-5 min-w-0 px-1 text-[8.5px]", pressState(t, pressAt))}
          >
            <span className="truncate">{allow}</span>
          </span>
        </div>
      )}
    </div>
  );
}

const PhoneDone = ({ children }: { children: ReactNode }) => (
  <p className="dm-fade mt-1 flex items-center gap-1 text-[8.5px] font-medium text-(--d-success-text)">
    <Ico name="check" size={8} stroke={3} />
    {children}
  </p>
);

export function PhoneResult({ title, sub, done }: { title: string; sub: string; done: string }) {
  return (
    <div className={phoneCard}>
      <p className="text-[9.5px] font-semibold leading-[12px]">{title}</p>
      <p className="truncate text-[8.5px] text-(--d-muted)">{sub}</p>
      <PhoneDone>{done}</PhoneDone>
    </div>
  );
}
