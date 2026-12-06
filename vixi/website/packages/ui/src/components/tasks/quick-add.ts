// Natural-language add for tasks, shared by the Tasks page, the Today panel and an agent's task list:
// "Call the bank tomorrow 3pm !high #Work @Scout". The server parser reads the date; `!priority`, `#list` and `@owner`
// are read here, so the row is instant and still right when the parser is slow or offline.
import type { HermesClient, TodoInput, TodoListDto, UserAgentDto } from "@hermes/client";
import { dayKey } from "../calendar/dates";

export interface QuickAddDefaults {
  /** The day a task with no date in its text is planned for; null = no day (Anytime). */
  plannedFor: string | null;
  /** The list picked in the filter, when the text names none. */
  listId?: string | null;
  /** The owner when the text names none (an agent's own list). */
  agentId?: string | null;
}

export async function parseTask(client: HermesClient, text: string, lists: TodoListDto[], agents: UserAgentDto[], d: QuickAddDefaults): Promise<TodoInput> {
  let title = ` ${text.trim()}`;
  let priority: TodoInput["priority"] | undefined;
  let listId: string | undefined;
  let owner: { assignee: "vixi"; agentId?: string } | undefined;
  title = title.replace(/\s!(high|urgent|1)\b/i, () => { priority = 3; return ""; }).replace(/\s!(med|medium|2)\b/i, () => { priority = 2; return ""; }).replace(/\s!(low|3)\b/i, () => { priority = 1; return ""; });
  title = title.replace(/\s#([\p{L}\p{N}_-]+)/u, (m, name: string) => { listId = lists.find((l) => l.name.toLowerCase() === name.toLowerCase())?.id; return listId ? "" : m; });
  title = title.replace(/\s@([\p{L}\p{N}_-]+)/u, (m, name: string) => {
    const n = name.toLowerCase();
    const agent = agents.find((a) => a.name.toLowerCase() === n || a.name.toLowerCase().replace(/\s+/g, "") === n);
    if (agent) owner = { assignee: "vixi", agentId: agent.id };
    else if (n === "vixi") owner = { assignee: "vixi" };
    return owner ? "" : m;
  });
  title = title.trim();
  if (!owner && d.agentId) owner = { assignee: "vixi", agentId: d.agentId };
  const base: TodoInput = {
    title: title || text.trim(), ...(priority ? { priority } : {}), ...(listId ?? d.listId ? { listId: (listId ?? d.listId)! } : {}), ...(owner ?? {}),
  };
  const planned = d.plannedFor ? { plannedFor: d.plannedFor } : {};
  try {
    const r = await Promise.race([
      client.time.parse(base.title, Intl.DateTimeFormat().resolvedOptions().timeZone, new Date().toISOString()),
      new Promise<null>((res) => setTimeout(() => res(null), 1500)),
    ]);
    if (r?.kind === "event" && r.event?.start) return { ...base, title: r.event.title || base.title, dueDate: dayKey(new Date(r.event.start)), dueAt: r.event.start };
    if (r?.kind === "todo" && r.todo) return { ...base, title: r.todo.title || base.title, ...(r.todo.dueDate ? { dueDate: r.todo.dueDate } : planned), ...(r.todo.dueAt ? { dueAt: r.todo.dueAt } : {}) };
  } catch { /* offline: keep the plain title */ }
  return { ...base, ...planned };
}
