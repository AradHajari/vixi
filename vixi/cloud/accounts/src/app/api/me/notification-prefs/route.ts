import { z } from "zod";
import { ApiError, handler, json, parseBody, requireUser } from "@/lib/api";
import { getQuietHours, setQuietHours } from "@/lib/notification-state";
import { formatClock, isTimeZone, parseClock, type QuietHours } from "@/lib/quiet-hours";

export const dynamic = "force-dynamic";

function wire(q: QuietHours) {
  return {
    quietHours: {
      enabled: q.enabled,
      start: formatClock(q.start),
      end: formatClock(q.end),
      includeApprovals: q.includesApprovals,
      timeZone: q.timeZone,
    },
  };
}

const Body = z.object({
  quietHours: z.object({
    enabled: z.boolean(),
    start: z.string(),
    end: z.string(),
    includeApprovals: z.boolean().default(false),
    timeZone: z.string().min(1).max(64),
  }),
});

/** Quiet hours: `{ quietHours: { enabled, start: "22:00", end: "07:00", includeApprovals, timeZone } }`. */
export const GET = handler(async (req: Request) => {
  const u = await requireUser(req);
  return json(wire(await getQuietHours(u.id)));
});

export const PUT = handler(async (req: Request) => {
  const u = await requireUser(req);
  const { quietHours: q } = await parseBody(req, Body);
  const start = parseClock(q.start);
  const end = parseClock(q.end);
  if (start === null || end === null) throw new ApiError(400, "invalid_request", "start and end are 24-hour HH:MM times.");
  if (!isTimeZone(q.timeZone)) throw new ApiError(400, "invalid_request", "timeZone is not a known IANA time zone.");
  const saved = await setQuietHours(u.id, { enabled: q.enabled, start, end, includesApprovals: q.includeApprovals, timeZone: q.timeZone });
  return json(wire(saved));
});
