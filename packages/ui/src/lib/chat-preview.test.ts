import { describe, expect, it } from "vitest";
import { continueMessage, continuedFrom, stripRecoveryNote } from "@hermes/client";
import { chatPreviewText, sessionTitle } from "./format";

// Web chat list (phase1-r2 item 7): a continued chat's preview is the person's words, never the [VIXI CONTINUE] block.
describe("chat list preview of a continued chat", () => {
  const msg = continueMessage({ title: "Lisbon long weekend", summary: "## Goal\nPlan a 3-day trip.", ask: "Now book the hotel" });

  it("shows the person's words, the same as the client's continuedFrom", () => {
    expect(msg.startsWith("[VIXI CONTINUE]")).toBe(true);
    expect(chatPreviewText(msg)).toBe(continuedFrom(msg)!.text);
    expect(sessionTitle({ title: null, preview: msg })).toBe("Now book the hotel");
  });

  it("a preview cut inside the block says what the chat is", () => {
    expect(sessionTitle({ title: null, preview: msg.slice(0, 120) })).toBe("Continued from an earlier chat");
    expect(sessionTitle({ title: null, preview: "[VIXI CONTINUE]\n[/VIXI CONTINUE]\n\n" })).toBe("Continued from an earlier chat");
  });

  it("a title the server made from the raw first message is cleaned the same way", () => {
    expect(sessionTitle({ title: msg.slice(0, 60), preview: msg })).toBe("Continued from an earlier chat");
  });

  it("drops upstream's restart recovery note, keeps everything else untouched", () => {
    const noted = "[System note: Your previous turn was interrupted. resume from the first step that has no recorded result.]\n\nwhat's the weather";
    expect(chatPreviewText(noted)).toBe(stripRecoveryNote(noted));
    expect(sessionTitle({ preview: noted })).toBe("what's the weather");
    expect(chatPreviewText("hello [VIXI CONTINUE] inside")).toBe("hello [VIXI CONTINUE] inside");
    expect(sessionTitle({ title: " Trip " })).toBe("Trip");
    expect(sessionTitle({})).toBe("New chat");
  });
});
