// The card under a turn the process going away ended: Continue (resume, nothing re-sent), never "Try again", and the
// person's own sign-out / quit / update says so.
import { describe, expect, it } from "vitest";
import type { UiMessage } from "../../../lib/chat";
import { applyChatEvent } from "../../../lib/chat";
import { errorCard } from "./message";

const base: UiMessage = { id: "a1", role: "assistant", content: "", tools: [], status: "streaming" };
const failed = (raw: Record<string, unknown>) => applyChatEvent(base, { type: "run.failed", raw } as never);

describe("errorCard for a stopped turn", () => {
  it("a sign-out shows its own words and Continue", () => {
    const m = failed({ code: "signed_out" });
    expect(errorCard(m)).toEqual({ text: null, action: "continue" });
    expect(m.error).toMatch(/signed out.*Nothing was lost/);
  });
  it("an update restart and a quit too", () => {
    for (const code of ["app_restarted", "app_quit"]) expect(errorCard(failed({ code })).action).toBe("continue");
  });
  it("a crash offers Continue as well, with the generic restart notice", () => {
    expect(errorCard(failed({ code: "instance_restarted" }))).toEqual({ text: "restarted", action: "continue" });
  });
  it("a failure that is not a stop keeps Try again", () => {
    expect(errorCard(failed({ code: "agent_error", error: "boom" })).action).toBe("retry");
  });
});
