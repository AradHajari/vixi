/**
 * Phone approvals: the pure rules (no I/O; tested in tests/unit/approval-policy.test.ts).
 *
 * The agent decides *whether* to ask, by its own approval mode (upstream's manual / smart / off);
 * these rules only decide *how* the phone may answer:
 *
 * - An approval may be approved straight from the notification (an iOS action that needs the phone
 *   unlocked; Android's equivalent) only when it is `normal` risk and the notification shows the
 *   whole command. Upstream's own rule for approval cards is the same: a card that cannot show the
 *   whole command may only deny.
 * - Anything else is approved in the app: hold for a second, then Face ID / fingerprint.
 * - Deny is always allowed, from anywhere. Questions are answered with Reply (text) or skipped.
 */

export type ApprovalKind = "approval" | "question";
export type Risk = "normal" | "high";
export type Decision = "approve" | "deny" | "reply";
export type Via = "notification" | "app";

/** iOS notification categories (registered by the app) and the matching Android action sets. */
export const ACTION_CATEGORY = {
  /** Approve (unlock required) · Deny. */
  approve: "VIXI_APPROVAL",
  /** Review (opens the app) · Deny. */
  review: "VIXI_APPROVAL_REVIEW",
  /** Reply (text, unlock required) · Open. */
  question: "VIXI_QUESTION",
} as const;

/** What a notification shows of the request; longer text is cut and then only the app may approve. */
export const NOTIFICATION_BODY_MAX = 240;
/** What the server keeps (and the app shows in full). */
export const BODY_MAX = 4000;
export const REPLY_MAX = 2000;
export const TTL_MIN_S = 30;
export const TTL_MAX_S = 3600;
export const TTL_DEFAULT_S = 600;

export interface ApprovalShape {
  kind: ApprovalKind;
  risk: Risk;
  /** False when the agent could not send the whole command. */
  complete: boolean;
  body: string;
}

/** The whole request fits in a notification. */
export function fitsNotification(a: Pick<ApprovalShape, "body" | "complete">): boolean {
  return a.complete && a.body.length <= NOTIFICATION_BODY_MAX;
}

/** Whether Approve may be done without opening the app. */
export function approvableFromNotification(a: ApprovalShape): boolean {
  return a.kind === "approval" && a.risk === "normal" && fitsNotification(a);
}

export function actionCategoryFor(a: ApprovalShape): string {
  if (a.kind === "question") return ACTION_CATEGORY.question;
  return approvableFromNotification(a) ? ACTION_CATEGORY.approve : ACTION_CATEGORY.review;
}

export function notificationBody(agentLabel: string, a: Pick<ApprovalShape, "body">): string {
  const text = a.body.replace(/\s+/g, " ").trim();
  const cut = text.length > NOTIFICATION_BODY_MAX ? `${text.slice(0, NOTIFICATION_BODY_MAX - 1).trimEnd()}…` : text;
  return `${agentLabel}: ${cut}`;
}

/** The stored choice for a decision: upstream's `once` / `deny` for approvals, `reply` / `skip` for questions. */
export function choiceFor(kind: ApprovalKind, decision: Decision): "once" | "deny" | "reply" | "skip" | null {
  if (kind === "approval") return decision === "approve" ? "once" : decision === "deny" ? "deny" : null;
  return decision === "reply" ? "reply" : decision === "deny" ? "skip" : null;
}

export function statusFor(choice: "once" | "deny" | "reply" | "skip"): "approved" | "denied" | "answered" {
  return choice === "once" ? "approved" : choice === "reply" ? "answered" : "denied";
}

export type Refusal =
  | { code: "invalid_decision"; message: string }
  | { code: "open_app"; message: string }
  | { code: "confirmation_required"; message: string };

/**
 * Why this answer may not be given this way, or null when it may. `confirmed` is the app's word that
 * the person held the button and passed the biometric check.
 */
export function refusalFor(a: ApprovalShape, decision: Decision, via: Via, confirmed: boolean, text?: string): Refusal | null {
  const choice = choiceFor(a.kind, decision);
  if (!choice) return { code: "invalid_decision", message: `A ${a.kind} cannot be answered with "${decision}".` };
  if (choice === "reply" && !text?.trim()) return { code: "invalid_decision", message: "A reply needs text." };
  if (choice !== "once") return null;
  if (via === "notification") {
    return approvableFromNotification(a) ? null : { code: "open_app", message: "Open Vixi to review and approve this." };
  }
  if (a.risk === "high" && !confirmed) {
    return { code: "confirmation_required", message: "Hold to approve, then confirm it's you." };
  }
  return null;
}

export function clampTtl(seconds: number | undefined): number {
  if (seconds === undefined || !Number.isFinite(seconds)) return TTL_DEFAULT_S;
  return Math.min(TTL_MAX_S, Math.max(TTL_MIN_S, Math.round(seconds)));
}
