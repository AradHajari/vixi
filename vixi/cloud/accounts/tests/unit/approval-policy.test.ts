import { describe, expect, it } from "vitest";
import {
  ACTION_CATEGORY,
  actionCategoryFor,
  approvableFromNotification,
  choiceFor,
  clampTtl,
  NOTIFICATION_BODY_MAX,
  notificationBody,
  refusalFor,
  type ApprovalShape,
} from "@/lib/approval-policy";
import { apnsHeaders, apnsPayload, fcmMessage } from "@/lib/push-transports";
import { inQuietHours, interruptionFor, localMinutes, parseClock, type QuietHours } from "@/lib/quiet-hours";

// 2026-12-06 is winter time in Berlin: UTC+1.
const at = (utc: string) => new Date(`2026-12-06T${utc}:00Z`);

const plain: ApprovalShape = { kind: "approval", risk: "normal", complete: true, body: "rm -rf build/" };

describe("phone approval rules", () => {
  it("lets a short, normal-risk, whole command be approved from the notification", () => {
    expect(approvableFromNotification(plain)).toBe(true);
    expect(actionCategoryFor(plain)).toBe(ACTION_CATEGORY.approve);
    expect(refusalFor(plain, "approve", "notification", false)).toBeNull();
  });

  it("sends high risk, cut and over-long commands to the app (upstream: a card that cannot show it all may only deny)", () => {
    for (const a of [
      { ...plain, risk: "high" as const },
      { ...plain, complete: false },
      { ...plain, body: "x".repeat(NOTIFICATION_BODY_MAX + 1) },
    ]) {
      expect(actionCategoryFor(a)).toBe(ACTION_CATEGORY.review);
      expect(refusalFor(a, "approve", "notification", true)?.code).toBe("open_app");
      expect(refusalFor(a, "deny", "notification", false)).toBeNull();
    }
  });

  it("asks the app for hold-and-biometrics before approving a high-risk step", () => {
    const risky = { ...plain, risk: "high" as const };
    expect(refusalFor(risky, "approve", "app", false)?.code).toBe("confirmation_required");
    expect(refusalFor(risky, "approve", "app", true)).toBeNull();
    expect(refusalFor(plain, "approve", "app", false)).toBeNull();
  });

  it("maps answers to upstream's choices: approve is `once` (never session or always), deny is `deny`", () => {
    expect(choiceFor("approval", "approve")).toBe("once");
    expect(choiceFor("approval", "deny")).toBe("deny");
    expect(choiceFor("approval", "reply")).toBeNull();
    expect(choiceFor("question", "reply")).toBe("reply");
    expect(choiceFor("question", "deny")).toBe("skip");
    expect(choiceFor("question", "approve")).toBeNull();
  });

  it("needs text for a reply and offers Reply for questions", () => {
    const q: ApprovalShape = { kind: "question", risk: "normal", complete: true, body: "Which branch?" };
    expect(actionCategoryFor(q)).toBe(ACTION_CATEGORY.question);
    expect(refusalFor(q, "reply", "notification", false, "  ")?.code).toBe("invalid_decision");
    expect(refusalFor(q, "reply", "notification", false, "main")).toBeNull();
    expect(refusalFor(q, "approve", "app", true)?.code).toBe("invalid_decision");
  });

  it("names the agent and cuts long text in the notification", () => {
    expect(notificationBody("Vixi Cloud", plain)).toBe("Vixi Cloud: rm -rf build/");
    const long = notificationBody("Mac", { body: "y".repeat(1000) });
    expect(long.length).toBe("Mac: ".length + NOTIFICATION_BODY_MAX);
    expect(long.endsWith("…")).toBe(true);
  });

  it("clamps the time to live", () => {
    expect(clampTtl(undefined)).toBe(600);
    expect(clampTtl(5)).toBe(30);
    expect(clampTtl(99_999)).toBe(3600);
  });
});

describe("quiet hours", () => {
  const q: QuietHours = { enabled: true, start: 22 * 60, end: 7 * 60, includesApprovals: false, timeZone: "Europe/Berlin" };

  it("reads the clock in the user's time zone and wraps midnight", () => {
    expect(localMinutes(at("21:30"), "Europe/Berlin")).toBe(22 * 60 + 30);
    expect(inQuietHours(at("21:30"), q)).toBe(true); // 22:30 local
    expect(inQuietHours(at("05:30"), q)).toBe(true); // 06:30 local
    expect(inQuietHours(at("06:00"), q)).toBe(false); // 07:00 local, end exclusive
    expect(inQuietHours(at("12:00"), q)).toBe(false);
    expect(inQuietHours(at("21:30"), { ...q, enabled: false })).toBe(false);
    expect(inQuietHours(at("21:30"), { ...q, end: q.start })).toBe(false);
  });

  it("quiets ordinary notifications but keeps approvals unless the user included them", () => {
    expect(interruptionFor(false, at("21:30"), q)).toBe("passive");
    expect(interruptionFor(true, at("21:30"), q)).toBe("time-sensitive");
    expect(interruptionFor(true, at("21:30"), { ...q, includesApprovals: true })).toBe("passive");
    expect(interruptionFor(false, at("12:00"), q)).toBe("active");
  });

  it("parses 24-hour clock times only", () => {
    expect(parseClock("07:05")).toBe(425);
    expect(parseClock("24:00")).toBeNull();
    expect(parseClock("7pm")).toBeNull();
  });
});

describe("actionable push payloads", () => {
  const approval = {
    title: "Vixi needs your approval",
    body: "Vixi Cloud: rm -rf build/",
    category: "approval",
    actionCategory: ACTION_CATEGORY.approve,
    interruption: "time-sensitive" as const,
    badge: 2,
    collapseId: "approval-1",
    threadId: "vixi-approvals",
    data: { vixi: "approval", approvalId: "1", actionToken: "vat_x" },
  };

  it("puts the action category in aps and the request keys beside it (APNs)", () => {
    expect(apnsPayload(approval)).toEqual({
      aps: {
        alert: { title: approval.title, body: approval.body },
        sound: "default",
        "interruption-level": "time-sensitive",
        badge: 2,
        "thread-id": "vixi-approvals",
        category: "VIXI_APPROVAL",
      },
      category: "approval",
      vixi: "approval",
      approvalId: "1",
      actionToken: "vat_x",
    });
    expect(apnsHeaders(approval)).toMatchObject({ "apns-push-type": "alert", "apns-priority": "10", "apns-collapse-id": "approval-1" });
  });

  it("sends a silent passive alert without sound, and a background push for a closed request", () => {
    expect((apnsPayload({ title: "t", body: "b", interruption: "passive" }).aps as Record<string, unknown>).sound).toBeUndefined();
    const closed = { title: "t", body: "closed", silent: true, badge: 0, data: { vixi: "approval_closed", approvalId: "1" } };
    expect(apnsPayload(closed)).toEqual({ aps: { "content-available": 1, badge: 0 }, vixi: "approval_closed", approvalId: "1" });
    expect(apnsHeaders(closed)).toMatchObject({ "apns-push-type": "background", "apns-priority": "5" });
  });

  it("sends approvals to Android as data-only messages so the app can add buttons", () => {
    const m = fcmMessage("tok", approval) as { message: { notification?: unknown; data: Record<string, string> } };
    expect(m.message.notification).toBeUndefined();
    expect(m.message.data).toMatchObject({
      title: approval.title,
      body: approval.body,
      actionCategory: "VIXI_APPROVAL",
      approvalId: "1",
      actionToken: "vat_x",
      badge: "2",
      collapseId: "approval-1",
    });
    for (const v of Object.values(m.message.data)) expect(typeof v).toBe("string");
  });

  it("with FCM_ACTIONABLE=0 sends approvals as plain notifications and drops silent pushes", () => {
    const m = fcmMessage("tok", approval, false) as { message: { notification?: unknown; data: Record<string, string> } };
    expect(m.message.notification).toEqual({ title: approval.title, body: approval.body });
    expect(m.message.data).toMatchObject({ approvalId: "1", actionCategory: "VIXI_APPROVAL" });
    expect(fcmMessage("tok", { title: "t", body: "b", silent: true, data: { vixi: "approval_closed" } }, false)).toBeNull();
  });
});
