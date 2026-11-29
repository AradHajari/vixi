"use client";
// Runs no delegate_task call of the thread stands for (started by `run_start`, a workflow, or older than the loaded
// history): their cards sit after the last turn so they are never lost.
import { useMemo } from "react";
import { orphanRuns } from "../../../../lib/swarm-ui";
import { useSwarm } from "./context";
import { RunQuestions } from "./run-card";

export function OrphanRuns() {
  const { state, index } = useSwarm();
  const runs = useMemo(() => orphanRuns(index, Object.values(state.runs)), [index, state.runs]);
  if (!runs.length) return null;
  return (
    <li data-role="runs" className="flex list-none flex-col gap-3">
      {runs.map((r) => <div key={r.id} className="flex flex-col gap-3"><RunQuestions runId={r.id} /></div>)}
    </li>
  );
}
