// Cards v2 for the Google Chat app. Every user-facing string says Vixi AI / Vixi.
import type { AnswerResult, ApprovalDto, RestrictedHint } from "@hermes/protocol";
import type { AccessNotice } from "../chat/actions";

export type Json = Record<string, unknown>;
/** Escapes text for the HTML subset textParagraph widgets accept. */
export const h = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const para = (html: string): Json => ({ textParagraph: { text: html.slice(0, 4000) } });
const act = (text: string, verb: string, value: string): Json => ({ text, onClick: { action: { function: verb, parameters: [{ key: "value", value }] } } });
const link = (text: string, url: string): Json => ({ text, onClick: { openLink: { url } } });
const buttons = (bs: Json[]): Json => ({ buttonList: { buttons: bs } });
export const cardMessage = (id: string, sections: Json[], text?: string): Json => ({ ...(text ? { text } : {}), cardsV2: [{ cardId: id, card: { sections } }] });
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "unknown date");

/** Answer Markdown → Chat's textParagraph HTML: bold, links, line breaks. */
export function toChatHtml(md: string) {
  return h(md).replace(/^#{1,6}\s+(.+)$/gm, "<b>$1</b>").replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, t: string, u: string) => `<a href="${u}">${t}</a>`).replace(/\n/g, "<br>");
}

export function answerCard(r: AnswerResult, o: { answerKey: string; hints: RestrictedHint[]; canSave: boolean }): Json {
  const widgets: Json[] = [para(toChatHtml(r.answer_md))];
  if (r.verifiedAnswerId) widgets.push(para("<i>✔ Verified answer</i>"));
  if (r.citations.length) {
    widgets.push(para(`<b>Sources</b><br>${r.citations.map((c) => {
      const title = h(c.title);
      const l = c.url && /^https?:\/\//.test(c.url) ? `<a href="${h(c.url)}">${title}</a>` : title;
      return `${c.n}. ${l} · ${h(c.owner ?? "Unknown owner")} · updated ${day(c.updatedAt)}`;
    }).join("<br>")}`));
  }
  const sections: Json[] = [{ widgets }, ...hintSections(o.hints)];
  const bs = [act("👍 Helpful", "feedback_up", o.answerKey), act("👎 Not helpful", "feedback_down", o.answerKey)];
  if (o.canSave) bs.push(act("Save as verified answer", "answer_verify", o.answerKey));
  sections.push({ widgets: [buttons(bs)] });
  return cardMessage(`answer-${o.answerKey}`, sections);
}

/** Restricted hints: the owner's name and Request access, never the title or content. */
export const hintSections = (hints: RestrictedHint[]): Json[] => hints.map((x) => ({ widgets: [
  para(`A document owned by <b>${h(x.ownerName ?? "someone at your company")}</b> may answer this, but you can't open it yet.`),
  buttons([act("Request access", "access_request", x.documentId)]),
] }));
export const hintCard = (hints: RestrictedHint[]) => cardMessage("hints", [{ widgets: [para("Someone owns a document that may help. Only you can see this.")] }, ...hintSections(hints)]);

export function approvalCard(a: ApprovalDto, who: string, url: string, note?: string): Json {
  const risk = `risk ${a.risk.score} of 3${a.tainted ? " · read outside content" : ""}`;
  const widgets: Json[] = [
    para(`<b>${h(who)}</b> needs your approval to run <font color="#555555">${h(a.tool)}</font> (${risk}).${a.reason ? `<br>${h(a.reason)}` : ""}`),
    para(`<font color="#777777">${h(JSON.stringify(a.argsPreview ?? {}).slice(0, 500))} · expires ${a.expiresAt.slice(0, 16).replace("T", " ")} UTC</font>`),
  ];
  if (note) widgets.push(para(`<b>${h(note)}</b>`));
  if (a.status !== "pending") widgets.push(para(`<b>${a.status}</b>`), buttons([link("Open", url)]));
  else if (a.requiresPasskey) widgets.push(para("Money approvals need your passkey, so they're approved in the app."), buttons([link("Approve in the app", url), act("Deny", "approval_deny", a.id)]));
  else widgets.push(buttons([act("Approve", "approval_approve", a.id), act("Deny", "approval_deny", a.id), link("Open", url)]));
  return cardMessage(`approval-${a.id}`, [{ widgets }]);
}

export const accessRequestCard = (n: AccessNotice) => cardMessage(`access-${n.id}`, [{ widgets: [
  para(`<b>${h(n.requester)}</b> asked for access to <b>${h(n.title)}</b>.<br><i>“${h(n.reason)}”</i>`),
  buttons([act("Share", "access_approve", n.id), act("Decline", "access_deny", n.id)]),
] }]);

export const HELP_TEXT = [
  "*Vixi AI for Work in Google Chat*",
  "• Mention @Vixi with a question, or message me directly. I answer from what your company has shared with everyone who can see the reply.",
  "• *@Vixi assign <teammate> <task>* (or \"ask Penny to …\"): hand work to an AI teammate. It replies in the thread when done.",
  "• *@Vixi approvals*: what's waiting on you.",
].join("\n");
