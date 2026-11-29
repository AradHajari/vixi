"use client";
// Smart team or Full team (QA-023, docs/SWARM.md §8a): the card a Free or Plus chat shows before multi-agent work. It is a
// run question (`meta.choice`), so it shares everything the question cards have: answered from any device, restored after
// a refresh, and the 20 s answer timer (held while you read) that takes the recommended Smart team when you do not answer.
// `TeamChoiceView` is presentational (rendered by tests and by the card); `TeamChoiceCard` wires it to the run + timer.
import { useState } from "react";
import { effectiveRunStatus, isSwarmRunActive, type SwarmMessage, type UiSwarmRun } from "@hermes/client";
import { TEAM_CHOICE_OPTIONS, parseTeamChoiceMeta, teamChoiceModeOf, type TeamChoiceMeta, type TeamChoiceMode } from "@hermes/protocol";
import { useT } from "../../../i18n/provider";
import { Spinner, cx } from "../../../ui";
import { UiGlyph } from "../tool-icons";
import { HelpersGlyph } from "./device-chip";
import { TimerPill, useCardTimer, type TimerView } from "../answer-timer";
import { useSwarm } from "./context";
import "./swarm.css";

export interface TeamChoiceViewProps {
  meta: TeamChoiceMeta;
  /** Still waiting for an answer (false once answered, expired or the run ended). */
  open: boolean;
  /** What was chosen, once it was. */
  chosen?: TeamChoiceMode | null;
  /** The answer came from the clock, not a tap. */
  byTimer?: boolean;
  seconds?: number;
  busy?: TeamChoiceMode | null;
  timer?: TimerView | null;
  onPick?: (mode: TeamChoiceMode) => void;
  cardRef?: (el: HTMLDivElement | null) => void;
}

export function TeamChoiceView({ meta, open, chosen = null, byTimer = false, seconds = 20, busy = null, timer = null, onPick, cardRef }: TeamChoiceViewProps) {
  const t = useT("app.chat.swarm.teamChoice");
  const tt = useT("app.chat.timer");
  const label = (m: TeamChoiceMode) => t(m === "smart" ? "smartLabel" : "fullLabel");
  // The timer line reads "Picking “Smart team” in 14 s" with the translated name, not the raw answer.
  const view = timer ? { ...timer, choice: label("smart") } : null;
  return (
    <div ref={cardRef} className="card vc vx-rise" role="group" aria-label={t("kicker")} data-testid="team-choice-card" data-state={open ? "open" : "answered"}>
      <div className="vc-head">
        <span className="tile" aria-hidden><HelpersGlyph className="size-[18px]" /></span>
        <div className="vc-head-text"><p className="vc-title">{t("kicker")}</p></div>
        {open && <TimerPill view={view} />}
      </div>
      <div className="vc-body">
        <p className="text-muted">{t("body", { fullX: meta.fullX, smartX: meta.smartX, cap: meta.cap })}</p>
        {meta.nearLimit !== null && <p className="vc-note" data-tone="warn" data-testid="team-choice-near">{t("near", { percent: meta.nearLimit })}</p>}
        {open ? (
          <div className="vc-rows">
            {TEAM_CHOICE_OPTIONS.map((m) => {
              const rec = m === "smart";
              return (
                <button key={m} type="button" className="vc-row" disabled={!!busy} onClick={() => onPick?.(m)} data-testid={`team-choice-${m}`} data-recommended={rec || undefined}>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{t(rec ? "smartButton" : "fullButton")}</span>
                    <span className="block text-fs-13 leading-[18px] text-muted">{t(rec ? "smartHint" : "fullHint", { cap: meta.cap, fullX: meta.fullX, smartX: meta.smartX })}</span>
                  </span>
                  {rec && <span className="badge shrink-0">{tt("recommended")}</span>}
                  {busy === m ? <Spinner className="size-4" /> : <UiGlyph name="chevron" className="ct-chev" strokeWidth={2} />}
                </button>
              );
            })}
          </div>
        ) : (
          <p className="vc-result vx-fade" data-tone="ok" data-testid="team-choice-answer" aria-live="polite">
            <UiGlyph name="check" strokeWidth={2} />
            <span className="min-w-0">{chosen ? (byTimer ? tt("answeredAfter", { seconds, text: label(chosen) }) : t("chosen", { choice: label(chosen) })) : t("answeredElsewhere")}</span>
          </p>
        )}
      </div>
    </div>
  );
}

export function TeamChoiceCard({ run, q, answer }: { run: UiSwarmRun; q: SwarmMessage; answer: SwarmMessage | null }) {
  const meta = parseTeamChoiceMeta(q.meta);
  const { actions } = useSwarm();
  const [busy, setBusy] = useState<TeamChoiceMode | null>(null);
  const open = !answer && !q.read_at && isSwarmRunActive(effectiveRunStatus(run));
  const timer = useCardTimer(String(q.id), open && !busy);
  if (!meta) return null;
  const pick = async (m: TeamChoiceMode) => {
    if (!actions || busy) return;
    setBusy(m);
    await actions.answer(run.id, q.id, m, q.from_id);
    setBusy(null);
  };
  const after = typeof answer?.meta?.after_s === "number" ? answer.meta.after_s : 20;
  return (
    <TeamChoiceView meta={meta} open={open} chosen={answer ? teamChoiceModeOf(answer.body) : run.choice?.mode ?? null} byTimer={answer?.meta?.via === "timer"} seconds={after}
      busy={busy} timer={timer.view} onPick={pick} cardRef={timer.ref} />
  );
}
