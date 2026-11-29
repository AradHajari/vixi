import type { InstanceState } from "@hermes/client";

/** "2 ahead of you · About 4 minutes": the same words as the web's "You're in line" screen. */
export function queueLine(q: NonNullable<InstanceState["queue"]>): { position: string; eta: string } {
  const ahead = Math.max(0, q.position - 1);
  const position = ahead === 0 ? "You're next" : `${ahead} ahead of you`;
  const eta = q.etaSec == null ? "As soon as a spot frees up" : q.etaSec < 60 ? "Any moment now" : `About ${Math.ceil(q.etaSec / 60)} minute${Math.ceil(q.etaSec / 60) === 1 ? "" : "s"}`;
  return { position, eta };
}

export function instanceView(status: InstanceState["status"] | undefined, live: "off" | "connecting" | "open" | "closed", queue?: InstanceState["queue"]) {
  if (queue && status !== "running") {
    const l = queueLine(queue);
    return { label: "In line", tone: "busy" as const, title: "You're in line", subtitle: `${l.position} · ${l.eta}` };
  }
  switch (status) {
    case "running":
      return { label: live === "open" ? "Online" : "Running", tone: "ok" as const, title: "Vixi is running", subtitle: live === "open" ? "Live connection" : "Reconnecting…" };
    case "waking":
      return { label: "Waking…", tone: "busy" as const, title: "Waking Vixi…", subtitle: "Usually a few seconds" };
    case "provisioning":
      return { label: "Creating…", tone: "busy" as const, title: "Setting up Vixi…", subtitle: "About 30 seconds the first time" };
    case "asleep":
      return { label: "Asleep", tone: "dim" as const, title: "Vixi is asleep", subtitle: "It wakes when you open Vixi" };
    case "draining":
      return { label: "Going to sleep", tone: "dim" as const, title: "Vixi is going to sleep", subtitle: "It wakes when you open Vixi" };
    case "error":
      return { label: "Problem", tone: "bad" as const, title: "Vixi hit a problem", subtitle: "Pull to retry; we're on it" };
    default:
      return { label: "…", tone: "dim" as const, title: "Checking on Vixi…", subtitle: null };
  }
}
