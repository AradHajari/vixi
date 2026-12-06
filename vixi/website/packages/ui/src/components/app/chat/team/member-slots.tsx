"use client";
// The parts of a helper's chat that other lanes own, fitted into its thread (ol.ct-thread wants <li> rows): its own
// helpers (the inline tree, U2), its ask_user questions and approval asks (U4's cards), its result (the Run card's Result).
import { useMemo } from "react";
import { memberKey as keyOf, parseMemberKey, questions, swarmMs, type HermesClient, type MemberKey, type SwarmMessage, type Tree } from "@hermes/client";
import { useT } from "../../../i18n/provider";
import { goalTitle } from "../../../../lib/swarm-ui";
import { useSwarm } from "../swarm/context";
import { HelpersGlyph } from "../swarm/device-chip";
import { MemberAskCard, useMemberAsks } from "../swarm/helper-approval-card";
import { QuestionCard } from "../swarm/run-card";
import { parseTeamChoiceMeta } from "@hermes/protocol";
import { TeamChoiceCard } from "../swarm/team-choice-card";
import { TeamTree } from "./team-tree";

export { Result as HelperResult } from "../swarm/run-card";

/** This helper's own helpers: the tree's inline variant, rooted at it. */
export function SubHelpers({ tree, current, rootKey, onOpen }: { tree: Tree; current: MemberKey; rootKey: MemberKey; onOpen: (key: MemberKey, el: HTMLElement | null) => void }) {
  if (!tree.nodes[rootKey]?.children.length) return null;
  return <TeamTree variant="inline" tree={tree} current={current} rootKey={rootKey} onOpen={onOpen} />;
}

/**
 * This helper's approval asks and those of its own helpers at any depth (open ones answer here, then how they ended),
 * with the person's steers to those helpers in between, oldest first, inline at the bottom of its chat. A parent's chat
 * so shows what its sub-helpers needed from the person and what they were told, as the main chat does.
 */
export function HelperAsks({ memberKey, client }: { memberKey: MemberKey; client?: HermesClient | null }) {
  const { run, rows, ids } = useMemberAsks(memberKey, client);
  const k = parseMemberKey(memberKey);
  const self = k?.memberId ?? "";
  const messages = run?.messages;
  const steers = useMemo(() => (messages ?? []).filter((m) => m.from_id === "user" && m.kind === "steer" && m.to_id !== self && ids.has(m.to_id) && m.body.trim()), [messages, ids, self]);
  if (!run || (!rows.length && !steers.length)) return null;
  const items = [
    ...rows.map((r) => ({ at: r.at, el: <MemberAskCard key={r.kind === "live" ? r.entry.a.request_id : r.a.request_id} row={r} run={run} /> })),
    ...steers.map((m) => ({ at: steerAt(m), el: <ChildSteer key={`steer:${m.id}`} m={m} runId={run.id} goal={run.members[m.to_id]?.goal ?? ""} /> })),
  ].sort((x, y) => x.at - y.at);
  return <li className="mc-asks" data-testid="member-asks">{items.map((x) => x.el)}</li>;
}

/** When the person sent a steer (ms): a local echo's id is its send time, else its created_at. */
const steerAt = (m: SwarmMessage) => (m.id < 0 ? -m.id : swarmMs(m.created_at) ?? 0);

/** The person's message to one of this helper's own helpers: their bubble with "To <that helper>" under it. */
function ChildSteer({ m, runId, goal }: { m: SwarmMessage; runId: string; goal: string }) {
  const t = useT("app.chat.swarm");
  const { tree } = useSwarm();
  const name = tree.nodes[keyOf(runId, m.to_id)]?.name || goalTitle(goal) || m.to_id;
  const text = t("team.to", { name });
  return (
    <div className="ct-user vx-rise" data-testid="child-steer" data-to={m.to_id}>
      <div className="ct-user-row"><div className="ct-bubble" dir="auto">{m.body}</div></div>
      <span className="mc-steer-mark" title={text}>
        <HelpersGlyph className="size-3 shrink-0" />
        <span className="truncate">{text}</span>
      </span>
    </div>
  );
}

/** This helper's ask_user questions (open: options + a free answer; answered: what you said). */
export function HelperQuestions({ memberKey }: { memberKey: MemberKey }) {
  const { state } = useSwarm();
  const k = parseMemberKey(memberKey);
  const run = k ? state.runs[k.runId] : undefined;
  const qs = useMemo(() => (run && k ? questions(run).filter(({ q }) => q.from_id === k.memberId) : []), [run, k?.memberId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!run || !qs.length) return null;
  return (
    <li className="mc-asks" data-testid="member-questions">
      {qs.map(({ q, answer }) => parseTeamChoiceMeta(q.meta) ? <TeamChoiceCard key={q.id} run={run} q={q} answer={answer} /> : <QuestionCard key={q.id} run={run} q={q} answer={answer} />)}
    </li>
  );
}
