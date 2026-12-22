/**
 * The films in the hero. Each has the same shape, so it reads at a glance: the request, five steps
 * (one of them from memory), a result, an approval that presses itself, and one follow-through line.
 */
import { type ReactNode, useState } from "react";

import type { MascotPose } from "../../ui/brand/poses";
import { cx } from "../../ui/cx";
import type { Translator } from "../../ui/i18n/format";
import { useT } from "../../ui/i18n/provider";
import { engage } from "./hooks";
import { AppTile, type DemoApp, Ico } from "./icons";
import { ApprovalCard, CheckChip, Chip, Collapse, Spinner } from "./kit";
import { DiffCount } from "./surfaces";

/** Script times. `result` is when the steps fold away and `tap` when the button is pressed. */
const AT = { step: 800, gap: 950, result: 5700, approve: 7500, tap: 9100, follow: 9900 } as const;
export const FILM_DURATION = 12_000;

/** A film's copy lives at `demos.reel.films.<id>`; `dt` counts from the result. */
export interface ReelFilm {
  id: string;
  pose: MascotPose;
  steps: readonly [DemoApp, DemoApp, DemoApp, DemoApp, DemoApp];
  /** Which step comes from memory. */
  memory: number;
  follow: DemoApp;
  result: (t: Translator, dt: number) => ReactNode;
}

function Row({
  app,
  title,
  sub,
  end,
}: {
  app: DemoApp;
  title: ReactNode;
  sub: ReactNode;
  end?: ReactNode;
}) {
  return (
    <div className="dm-pop flex min-w-0 items-center gap-2.5 rounded-[14px] border border-(--d-line) bg-(--d-paper) p-2">
      <AppTile app={app} size={28} />
      <div className="min-w-0 flex-1 leading-tight">
        <p className="truncate text-[13px] font-semibold">{title}</p>
        <p className="truncate text-[11.5px] text-(--d-muted)">{sub}</p>
      </div>
      {end}
    </div>
  );
}

function TwoAgents({ t, dt }: { t: Translator; dt: number }) {
  const agents = [
    { app: "claude", name: "Claude Code", tests: 49, add: 9, del: 2, at: 0 },
    { app: "codex", name: "Codex", tests: 50, add: 38, del: 11, at: 450 },
  ] as const;
  const picked = dt >= 1500;
  return (
    <div className="grid grid-cols-2 gap-2">
      {agents.map((agent) => {
        const wins = picked && agent.app === "claude";
        return (
          <div
            key={agent.app}
            className={cx(
              "dm-pop dm-t min-w-0 rounded-[14px] border bg-(--d-paper) p-2.5",
              wins
                ? "border-transparent shadow-[inset_0_0_0_1.5px_var(--d-success),var(--d-raise)]"
                : "border-(--d-line)",
            )}
          >
            <p className="flex items-center gap-2 text-[13px] font-semibold">
              <AppTile app={agent.app} size={22} />
              <span className="truncate">{agent.name}</span>
            </p>
            <dl className="mt-2 space-y-1 text-[12px]">
              <div className="flex justify-between gap-2">
                <dt className="text-(--d-muted)">{t("result.tests")}</dt>
                <dd className="font-semibold tabular-nums text-(--d-success-text)">
                  {dt >= agent.at + 250 ? (
                    t("result.passed", { count: agent.tests })
                  ) : (
                    <Spinner size={11} />
                  )}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-(--d-muted)">{t("result.change")}</dt>
                <dd>{dt >= agent.at + 650 && <DiffCount add={agent.add} del={agent.del} />}</dd>
              </div>
            </dl>
            <div className="mt-2 flex h-[22px] items-center">
              {picked &&
                (wins ? (
                  <CheckChip className="dm-pop">{t("result.pick")}</CheckChip>
                ) : (
                  <Chip className="dm-fade">{t("result.other")}</Chip>
                ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function PullRequests({ t, dt }: { t: Translator; dt: number }) {
  const chips = [
    <CheckChip key="ready">{t("result.rows.0.2")}</CheckChip>,
    <Chip key="change" tone="warn">
      {t("result.rows.1.2")}
    </Chip>,
  ];
  return (
    <div className="flex flex-col gap-2">
      {chips.map(
        (chip, i) =>
          dt >= i * 500 && (
            <Row
              key={chip.key}
              app="github"
              title={t(`result.rows.${i}.0`)}
              sub={t(`result.rows.${i}.1`)}
              end={chip}
            />
          ),
      )}
    </div>
  );
}

function Remembered({ t, dt }: { t: Translator; dt: number }) {
  return (
    <div className="flex flex-col gap-2">
      {[0, 1].map(
        (i) =>
          dt >= i * 500 && (
            <Row
              key={i}
              app="memory"
              title={t(`result.rows.${i}.0`)}
              sub={t(`result.rows.${i}.1`)}
              end={
                <Chip tone="iris">
                  <Ico name="bookmark" size={11} />
                  {t("result.remembered")}
                </Chip>
              }
            />
          ),
      )}
    </div>
  );
}

function Invoices({ t, dt }: { t: Translator; dt: number }) {
  const amounts = ["$48.00", "$48.00", "$52.00"];
  return (
    <div className="dm-pop rounded-[14px] border border-(--d-line) bg-(--d-paper) px-3 py-1.5">
      <ul className="divide-y divide-(--d-line) text-[12.5px]">
        {amounts.map((amount, i) => (
          <li key={t(`result.months.${i}`)} className="flex items-center gap-2 py-1.5">
            <Ico name="file" size={13} className="text-(--d-muted)" />
            <span className="min-w-0 flex-1 truncate">{t(`result.months.${i}`)}</span>
            <span className="tabular-nums">{amount}</span>
            <span
              className={cx(
                "dm-t text-(--d-success-text)",
                dt >= 250 + i * 350 ? "opacity-100" : "opacity-0",
              )}
            >
              <Ico name="check" size={13} stroke={2.6} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Sheet({ t, dt }: { t: Translator; dt: number }) {
  const amounts = ["$48.00", "$48.00", "$52.00", "$148.00"];
  return (
    <div className="dm-pop overflow-hidden rounded-[14px] border border-(--d-line) bg-(--d-paper)">
      <p className="flex items-center gap-2 border-b border-(--d-line) px-2.5 py-1.5 text-[12px] font-semibold">
        <AppTile app="sheet" size={20} />
        <span className="flex-1">Budget.xlsx</span>
        <Chip tone="iris">{t("result.background")}</Chip>
      </p>
      <div className="grid grid-cols-4 text-[11.5px] tabular-nums">
        {amounts.map((amount, i) => (
          <div
            key={t(`result.columns.${i}`)}
            className={cx(
              "border-e border-(--d-line) px-2.5 py-1.5 last:border-e-0",
              i === 3 && "bg-(--d-cloud)",
            )}
          >
            <p className="truncate text-(--d-muted)">{t(`result.columns.${i}`)}</p>
            <p className="h-4 truncate font-semibold">
              {dt >= 300 + i * 350 && <span className="dm-fade">{amount}</span>}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

function PhoneAndMac({ t, dt }: { t: Translator; dt: number }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
      {(["computer", "phone"] as const).map((app, i) => (
        <div key={app} className="contents">
          {i === 1 && (
            <Ico
              name="chevron"
              size={16}
              className={cx("dm-t text-(--d-muted)", dt >= 700 ? "opacity-100" : "opacity-0")}
            />
          )}
          <div
            className={cx(
              "dm-t min-w-0 rounded-[14px] border bg-(--d-paper) p-2.5",
              i === 0 && "border-(--d-line)",
              i === 1 &&
                "border-transparent shadow-[inset_0_0_0_1.5px_var(--d-success),var(--d-raise)]",
              i === 1 && dt < 900 && "opacity-0",
            )}
          >
            <AppTile app={app} size={26} />
            <p className="mt-2 truncate text-[12.5px] font-semibold">{t(`result.${app}.0`)}</p>
            <p className="truncate text-[11px] text-(--d-muted)">{t(`result.${app}.1`)}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

export const REEL: readonly ReelFilm[] = [
  {
    id: "coding",
    pose: "code",
    steps: ["github", "claude", "codex", "memory", "terminal"],
    memory: 3,
    follow: "github",
    result: (t, dt) => <TwoAgents t={t} dt={dt} />,
  },
  {
    id: "memory",
    pose: "memory",
    steps: ["memory", "terminal", "files", "terminal", "github"],
    memory: 0,
    follow: "memory",
    result: (t, dt) => <Remembered t={t} dt={dt} />,
  },
  {
    id: "pullRequests",
    pose: "branch",
    steps: ["github", "files", "memory", "terminal", "github"],
    memory: 2,
    follow: "github",
    result: (t, dt) => <PullRequests t={t} dt={dt} />,
  },
  {
    id: "chrome",
    pose: "read",
    steps: ["chrome", "chrome", "chrome", "memory", "files"],
    memory: 3,
    follow: "chrome",
    result: (t, dt) => <Invoices t={t} dt={dt} />,
  },
  {
    id: "computer",
    pose: "idea",
    steps: ["computer", "sheet", "memory", "sheet", "sheet"],
    memory: 2,
    follow: "computer",
    result: (t, dt) => <Sheet t={t} dt={dt} />,
  },
  {
    id: "phone",
    pose: "devices",
    steps: ["phone", "terminal", "memory", "terminal", "files"],
    memory: 2,
    follow: "phone",
    result: (t, dt) => <PhoneAndMac t={t} dt={dt} />,
  },
];

function Steps({ film, t, at }: { film: ReelFilm; t: Translator; at: number }) {
  const label = useT("demos.ui")("steps");
  return (
    <ul className="flex flex-col gap-1 pb-0.5" aria-label={label}>
      {film.steps.map((app, i) => {
        const from = AT.step + i * AT.gap;
        if (at < from) return null;
        const done = at >= from + AT.gap - 80;
        return (
          <li
            key={t(`steps.${i}`)}
            className={cx(
              "dm-pop dm-t flex h-[30px] items-center gap-2.5 px-1 text-[13.5px] font-medium",
              done ? "text-(--d-success-text)" : "text-(--d-ink)",
            )}
          >
            <AppTile app={app} size={20} />
            <span className="min-w-0 flex-1 truncate">{t(`steps.${i}`)}</span>
            {done ? (
              <Ico name="check" size={14} stroke={2.6} className="shrink-0" />
            ) : (
              <Spinner size={12} className="shrink-0 text-(--d-muted)" />
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function FilmView({ film, at, still }: { film: ReelFilm; at: number; still: boolean }) {
  const t = useT(`demos.reel.films.${film.id}`);
  const stepsN = useT("demos.ui")("stepsN", { n: film.steps.length });
  const [open, setOpen] = useState(false);
  const folded = at >= AT.result;
  return (
    <>
      <p className="ms-auto max-w-[92%] shrink-0 text-pretty rounded-[20px] rounded-ee-[6px] bg-(--d-ink) px-3.5 py-2 text-[14.5px] leading-[20px] text-(--d-on-ink) sm:max-w-[88%] sm:px-4 sm:text-[15.5px] sm:leading-[21px]">
        {t("request")}
      </p>
      <Collapse open={!folded} className="shrink-0">
        <Steps film={film} t={t} at={at} />
      </Collapse>
      <Collapse open={folded} className="shrink-0">
        <button
          type="button"
          tabIndex={-1}
          onClick={(event) => {
            engage(event.currentTarget);
            setOpen(!open);
          }}
          className="flex h-[26px] w-full items-center gap-1.5 rounded-lg text-[12.5px] font-medium text-(--d-success-text) transition-opacity hover:opacity-75"
        >
          <Ico
            name="chevron"
            size={13}
            stroke={2.4}
            className={cx("shrink-0 transition-transform duration-200", open && "rotate-90")}
          />
          <span className="flex shrink-0 -space-x-1 max-[430px]:hidden">
            {film.steps.map((app, i) => (
              <span
                key={t(`steps.${i}`)}
                className="rounded-[6px] bg-(--d-paper) ring-2 ring-(--d-paper)"
              >
                <AppTile app={app} size={20} />
              </span>
            ))}
          </span>
          <span className="shrink-0">{stepsN}</span>
          <Chip tone="iris" className="ms-auto min-w-0">
            <Ico name="bookmark" size={11} className="shrink-0" />
            <span className="truncate">{t(`steps.${film.memory}`)}</span>
          </Chip>
        </button>
      </Collapse>
      <Collapse open={folded && open} className="shrink-0">
        <Steps film={film} t={t} at={at} />
      </Collapse>
      {folded && (
        <div className={cx("shrink-0", !still && "dm-reel-card")}>
          {film.result(t, still ? Infinity : at - AT.result)}
        </div>
      )}
      {at >= AT.approve && (
        <div className="shrink-0">
          <ApprovalCard
            t={at}
            approveAt={AT.tap}
            copy={{
              kind: t("approval.kind"),
              title: t("approval.title"),
              rows: t.raw<Array<[string, string]>>("approval.rows"),
              allow: t("approval.allow"),
              done: t("approval.done"),
            }}
          />
          {at >= AT.follow && (
            <p className="dm-pop mt-2 flex items-center gap-2 px-1 text-[13px] font-medium text-(--d-success-text)">
              <AppTile app={film.follow} size={20} />
              <span className="min-w-0 truncate">{t("follow")}</span>
            </p>
          )}
        </div>
      )}
    </>
  );
}
