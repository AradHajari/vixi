// Block Kit builders. Every user-facing string says Vixi AI / Vixi (never the internal codename).
import type { AnswerResult, ApprovalDto, RestrictedHint } from "@hermes/protocol";

export type Block = Record<string, unknown>;

/** Escapes text for Slack mrkdwn (only &, <, > are special). */
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Answer Markdown → Slack mrkdwn: headings and bold → *bold*, [text](url) → <url|text>. */
export function toMrkdwn(md: string): string {
  return esc(md)
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, t: string, u: string) => `<${u}|${t}>`);
}

const section = (text: string): Block => ({ type: "section", text: { type: "mrkdwn", text: text.slice(0, 2900) } });
const context = (text: string): Block => ({ type: "context", elements: [{ type: "mrkdwn", text: text.slice(0, 2900) }] });
const button = (text: string, action_id: string, value: string, style?: "primary" | "danger"): Block =>
  ({ type: "button", text: { type: "plain_text", text, emoji: true }, action_id, value, ...(style ? { style } : {}) });
const linkButton = (text: string, url: string, action_id = "open_app"): Block => ({ type: "button", text: { type: "plain_text", text }, url, action_id });

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "unknown date");

export function answerBlocks(r: AnswerResult, o: { answerKey: string; hints: RestrictedHint[]; canSave: boolean }): Block[] {
  const blocks: Block[] = [section(toMrkdwn(r.answer_md))];
  if (r.verifiedAnswerId) blocks.push(context(":white_check_mark: Verified answer"));
  if (r.citations.length) {
    const lines = r.citations.map((c) => {
      const title = esc(c.title);
      const link = c.url && /^https?:\/\//.test(c.url) ? `<${c.url}|${title}>` : title;
      return `${c.n}. ${link} · ${esc(c.owner ?? "Unknown owner")} · updated ${day(c.updatedAt)}`;
    });
    blocks.push(context(`*Sources*\n${lines.join("\n")}`));
  }
  blocks.push(...hintBlocks(o.hints));
  const actions: Block[] = [button(":thumbsup: Helpful", "feedback_up", o.answerKey), button(":thumbsdown: Not helpful", "feedback_down", o.answerKey)];
  if (o.canSave) actions.push(button("Save as verified answer", "answer_verify", o.answerKey));
  blocks.push({ type: "actions", block_id: `answer:${o.answerKey}`, elements: actions });
  return blocks;
}

/** Restricted hints: owner name + a Request access button. Never the title or content. */
export function hintBlocks(hints: RestrictedHint[]): Block[] {
  return hints.map((h) => ({
    type: "section",
    text: { type: "mrkdwn", text: `A document owned by *${esc(h.ownerName ?? "someone at your company")}* may answer this, but you can't open it yet.` },
    accessory: button("Request access", "access_request", h.documentId),
  }));
}

export function approvalBlocks(a: ApprovalDto, who: string, url: string): Block[] {
  const risk = `risk ${a.risk.score} of 3${a.tainted ? " · read outside content" : ""}`;
  const args = JSON.stringify(a.argsPreview ?? {}).slice(0, 500);
  const blocks: Block[] = [
    section(`*${esc(who)}* needs your approval to run \`${esc(a.tool)}\` (${risk}).${a.reason ? `\n${esc(a.reason)}` : ""}`),
    context(`\`${esc(args)}\` · expires ${a.expiresAt.slice(0, 16).replace("T", " ")} UTC`),
  ];
  if (a.status !== "pending") blocks.push(context(`*${a.status}*`));
  else if (a.requiresPasskey) blocks.push({ type: "actions", block_id: `approval:${a.id}`, elements: [linkButton("Approve in the app", url), button("Deny", "approval_deny", a.id, "danger")] });
  else blocks.push({ type: "actions", block_id: `approval:${a.id}`, elements: [button("Approve", "approval_approve", a.id, "primary"), button("Deny", "approval_deny", a.id, "danger"), linkButton("Open", url)] });
  return blocks;
}

export function accessRequestBlocks(o: { id: string; requester: string; title: string; reason: string }): Block[] {
  return [
    section(`*${esc(o.requester)}* asked for access to *${esc(o.title)}*.\n> ${esc(o.reason)}`),
    { type: "actions", block_id: `access:${o.id}`, elements: [button("Share", "access_approve", o.id, "primary"), button("Decline", "access_deny", o.id, "danger")] },
  ];
}

export const HELP_TEXT = [
  "*Vixi AI for Work in Slack*",
  "• Mention @Vixi with a question, or DM me. I answer from what your company has shared with everyone who can see the reply.",
  "• `/vixi ask <question>`: a private answer, just for you.",
  "• `/vixi assign <teammate> <task>`, or \"@Vixi ask Penny to …\": hand work to an AI teammate. It replies in the thread when done.",
  "• `/vixi approvals`: what's waiting on you.",
  "• `/vixi digest <teammate>`: post that teammate's digest in this channel.",
].join("\n");

export const UNMAPPED_TEXT = (org: string) =>
  `I couldn't match your Slack account to a Vixi AI account in ${esc(org)}. Ask an admin to invite the email on your Slack profile.`;

export { button, context, linkButton, section };
