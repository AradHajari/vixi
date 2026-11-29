import { describe, expect, it } from "vitest";
import type { EventDto } from "@hermes/client";
import { pickNext, trayTitle } from "./tray-next";

const ev = (id: string, start: string, end: string, extra: Partial<EventDto> = {}) => ({ id, title: id, start, end, allDay: false, status: "confirmed", myResponse: null, ...extra }) as EventDto;

describe("tray next event", () => {
  const now = new Date("2026-11-04T10:00:00Z");
  it("picks the earliest event not yet ended, skipping all-day, cancelled and declined", () => {
    const list = [
      ev("later", "2026-11-04T12:00:00Z", "2026-11-04T13:00:00Z"),
      ev("past", "2026-11-04T08:00:00Z", "2026-11-04T09:00:00Z"),
      ev("allday", "2026-11-04T00:00:00Z", "2026-11-05T00:00:00Z", { allDay: true }),
      ev("cancelled", "2026-11-04T10:30:00Z", "2026-11-04T11:00:00Z", { status: "cancelled" }),
      ev("declined", "2026-11-04T10:15:00Z", "2026-11-04T11:00:00Z", { myResponse: "declined" }),
      ev("now", "2026-11-04T09:45:00Z", "2026-11-04T10:30:00Z"),
    ];
    expect(pickNext(list, now)?.id).toBe("now");
    expect(pickNext(list.slice(1, 5), now)).toBeNull();
  });
  it("formats time + title", () => {
    expect(trayTitle({ start: "2026-11-04T10:30:00Z", title: "Standup" }, "en-GB")).toMatch(/\d{1,2}:30 Standup$/);
  });
});
