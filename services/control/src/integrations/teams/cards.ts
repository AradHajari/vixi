// Adaptive Cards (1.4, Universal Actions) for the Teams app. Every user-facing string says Vixi AI / Vixi.
import type { AnswerResult, ApprovalDto, RestrictedHint } from "@hermes/protocol";
import type { AccessNotice } from "../chat/actions";

export type Json = Record<string, unknown>;
export const CARD_TYPE = "application/vnd.microsoft.card.adaptive";

export const card = (body: Json[], actions: Json[] = []): Json => ({
  type: "AdaptiveCard", $schema: "http://adaptivecards.io/schemas/adaptive-card.json", version: "1.4", body, ...(actions.length ? { actions } : {}),
});
export const attach = (c: Json) => ({ attachments: [{ contentType: CARD_TYPE, content: c }] });
const text = (t: string, o: Json = {}): Json => ({ type: "TextBlock", text: t.slice(0, 4000), wrap: true, ...o });
const exec = (title: string, verb: string, value: string, style?: "positive" | "destructive"): Json => ({ type: "Action.Execute", title, verb, data: { value }, ...(style ? { style } : {}) });
const open = (title: string, url: string): Json => ({ type: "Action.OpenUrl", title, url });
/** Escapes Teams markdown control characters in names and titles. */
export const md = (s: string) => s.replace(/([\\*_[\]#>`])/g, "\\$1");
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "unknown date");

export function answerCard(r: AnswerResult, o: { answerKey: string; hints: RestrictedHint[]; canSave: boolean }): Json {
  const body: Json[] = [text(r.answer_md)];
  if (r.verifiedAnswerId) body.push(text("✔ Verified answer", { isSubtle: true, size: "Small" }));
  if (r.citations.length) {
    const lines = r.citations.map((c) => {
      const title = md(c.title);
      const link = c.url && /^https?:\/\//.test(c.url) ? `[${title}](${c.url})` : title;
      return `${c.n}. ${link} · ${md(c.owner ?? "Unknown owner")} · updated ${day(c.updatedAt)}`;
    });
    body.push(text(`**Sources**\n\n${lines.join("\n\n")}`, { size: "Small" }));
  }
  body.push(...hintBlocks(o.hints));
  const actions = [exec("👍 Helpful", "feedback_up", o.answerKey), exec("👎 Not helpful", "feedback_down", o.answerKey)];
  if (o.canSave) actions.push(exec("Save as verified answer", "answer_verify", o.answerKey));
  return card(body, actions);
}

/** Restricted hints: the owner's name and a Request access button, never the title or content. */
export function hintBlocks(hints: RestrictedHint[]): Json[] {
  return hints.flatMap((h) => [
    text(`A document owned by **${md(h.ownerName ?? "someone at your company")}** may answer this, but you can't open it yet.`),
    { type: "ActionSet", actions: [exec("Request access", "access_request", h.documentId)] },
  ]);
}
export const hintCard = (hints: RestrictedHint[]) => card([text("Someone owns a document that may help. Only you can see this."), ...hintBlocks(hints)]);

export function approvalCard(a: ApprovalDto, who: string, url: string, note?: string): Json {
  const risk = `risk ${a.risk.score} of 3${a.tainted ? " · read outside content" : ""}`;
  const body: Json[] = [
    text(`**${md(who)}** needs your approval to run \`${a.tool}\` (${risk}).${a.reason ? `\n\n${md(a.reason)}` : ""}`),
    text(`${JSON.stringify(a.argsPreview ?? {}).slice(0, 500)} · expires ${a.expiresAt.slice(0, 16).replace("T", " ")} UTC`, { isSubtle: true, size: "Small", fontType: "Monospace" }),
  ];
  if (note) body.push(text(note, { weight: "Bolder" }));
  if (a.status !== "pending") return card([...body, text(`**${a.status}**`)], [open("Open", url)]);
  if (a.requiresPasskey) return card([...body, text("Money approvals need your passkey, so they're approved in the app.", { isSubtle: true })], [open("Approve in the app", url), exec("Deny", "approval_deny", a.id, "destructive")]);
  return card(body, [exec("Approve", "approval_approve", a.id, "positive"), exec("Deny", "approval_deny", a.id, "destructive"), open("Open", url)]);
}

export function accessRequestCard(n: AccessNotice): Json {
  return card([text(`**${md(n.requester)}** asked for access to **${md(n.title)}**.`), text(`“${n.reason}”`, { isSubtle: true })],
    [exec("Share", "access_approve", n.id, "positive"), exec("Decline", "access_deny", n.id, "destructive")]);
}

export const HELP_TEXT = [
  "**Vixi AI for Work in Microsoft Teams**",
  "- Mention @Vixi with a question, or message me 1:1. I answer from what your company has shared with everyone who can see the reply.",
  "- **@Vixi assign <teammate> <task>** (or \"ask Penny to …\"): hand work to an AI teammate. It replies in the thread when done.",
  "- **@Vixi approvals**: what's waiting on you.",
].join("\n\n");
