"use client";
// Who owns a todo in a chat card row, and how its work is going: the same chip and status badge the Tasks rows show
// (components/tasks/task-parts.tsx). A brief may name the agent without its id; the name finds it then.
import type { TodoDto } from "@hermes/client";
import { useAgents } from "../../../agents/use-agents";
import { OwnerChip, RunBadge } from "../../../tasks/task-parts";
import { briefAgentName } from "./parse";

export function TodoOwner({ todo, today }: { todo: TodoDto; today: string }) {
  const { agents, byId } = useAgents();
  const name = briefAgentName(todo);
  const agent = byId(todo.agentId) ?? (name ? agents.find((a) => a.name === name || a.id === name) : undefined);
  const find = () => agent;
  return (
    <span className="tm-owner">
      <OwnerChip td={todo} byId={find} />
      {!todo.doneAt && <RunBadge td={todo} agent={agent} today={today} />}
    </span>
  );
}
