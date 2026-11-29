import { HermesApiError } from "@hermes/client";

/** Plain-language text for a failed chat call. Capacity (429) and a still-starting instance (503) are different stories. */
export function friendly(e: unknown): string {
  if (e instanceof HermesApiError) {
    if (e.code === "instance_unavailable") {
      return e.status === 429
        ? "Your Vixi is in line. Your message will be sent when it starts."
        : "Vixi is still waking up. Try again in a moment.";
    }
    if (e.code === "instance_asleep") return "Vixi is asleep. Waking it now.";
    return e.message;
  }
  return e instanceof Error ? e.message : "Something went wrong.";
}
