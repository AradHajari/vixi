// The live card gallery for the mock agent: every node of the vixi-ui/1 catalogue in realistic cards, and the flows
// behind their buttons (a click line moves the card on with ui_update, like the real agent would).
//   "show me the live cards"  choose, fill in, confirm, progress, merge (the first catalogue)
//   "card gallery 2"          trip plan, order, meeting times, feedback form, how-to, media
//   "dashboard card" · "booking card" · "trip card" · "order card" · "feedback card" · "guide card" · "media card"
// scenarios.ts asks this file first (liveGalleryScenario) and keeps its own merge / downloads flows.
import { parseUiAction, type UiCard, type UiNode } from "@hermes/protocol";
import {
  compareCard, dashboardCard, draftEmailCard, feedbackCard, formCard, guideCard, mediaCard, meetingCard, mergeCard, orderCard, progressCard, tripCard,
} from "../../ui/src/components/app/chat/live/fixtures.ts";
import type { Scenario, Seg } from "./scenarios.ts";

let seq = 0;
const show = (spec: UiCard, ms = 350): Seg => ({ tool: "ui_show", args: { spec }, ms, result: { ok: true, card_id: `c_gal${++seq}`, version: 1, spec } });
const update = (card_id: string, version: number, spec: UiCard, ms = 600): Seg => ({ tool: "ui_update", args: { card_id, spec }, ms, result: { ok: true, card_id, version, spec } });

/** The same card, final: a state badge, a result line, no actions. */
const settle = (spec: UiCard, state: string, summary: string, tone: UiCard["tone"] = "neutral"): UiCard => ({ ...spec, state, tone, summary, actions: undefined, done: true });
/** A form card with the values the user sent written back into its fields (the final card shows what was sent). */
const withValues = (spec: UiCard, values: Record<string, unknown>): UiCard => ({
  ...spec,
  body: spec.body.map((n): UiNode => (n.type === "form" ? { ...n, fields: n.fields.map((f) => (f.id in values ? { ...f, value: values[f.id] as typeof f.value } : f)) } : n)),
});

const SINGLE: [RegExp, () => UiCard, string][] = [
  [/dashboard card/, () => dashboardCard(), "Here’s how the shop did this week."],
  [/booking card|meeting card|pick a time/, () => meetingCard(), "Everyone is free at these times."],
  [/trip card/, () => tripCard(), "Here’s the Lisbon plan."],
  [/order card/, () => orderCard(), "Your order is confirmed."],
  [/feedback card/, () => feedbackCard(), "A few quick questions about your stay."],
  [/guide card|how-to card/, () => guideCard(), "Here’s how to set up the printer."],
  [/media card/, () => mediaCard, "Here are the photos from the offsite."],
];

export function liveGalleryScenario(message: string, m: string): Scenario | null {
  const a = parseUiAction(message);
  if (a) {
    const v = a.version + 1;
    const up = (spec: UiCard, text: string): Scenario => ({ segs: [update(a.card_id, v, spec), { text }] });
    switch (a.action_id) {
      case "trip_book": return { segs: [
        { tool: "browser_exec", args: { code: "# Booking Hotel Alfama" }, preview: "Booking Hotel Alfama", ms: 900, result: { success: true } },
        update(a.card_id, v, tripCard("booked")), { text: "Booked. The confirmation is in your inbox." },
      ] };
      case "trip_dates": return { segs: [{ text: "Sure: which dates work better?" }] };
      case "order_cancel": return up(orderCard("cancelled"), "Cancelled. The refund is on its way.");
      case "order_track": {
        const o = orderCard();
        return up({ ...o, body: o.body.map((n): UiNode => (n.type === "progress" ? { ...n, steps: n.steps.map((s, i) => ({ ...s, status: i < 2 ? "done" : i === 2 ? "running" : "pending", detail: i === 2 ? "With the courier since 9:40" : undefined })) } : n)) },
          "It left the warehouse this morning.");
      }
      case "dash_refresh": return up(dashboardCard(true), "Updated: Sunday’s numbers are in.");
      case "meet_book": return up(withValues(meetingCard(String(a.values.slot ?? "")), a.values), "Invite sent to Dana, Sam and Priya.");
      case "meet_later": return up(settle(meetingCard(), "Not booked", "No time picked for the design review."), "No problem.");
      case "fb_send": return up(withValues(feedbackCard(true), a.values), "Thanks, sent.");
      case "fb_skip": return up(settle(feedbackCard(), "Skipped", "Feedback skipped."), "Skipped.");
      case "guide_done": return up({ ...guideCard(true), body: guideCard(true).body.map((n): UiNode => (n.type === "checklist" ? { ...n, value: n.items.map((it) => it.id) } : n)) }, "Nice: the printer is set up.");
      case "guide_help": return { segs: [{ text: "Open **The printer is not in the list** in the card and try the Wi-Fi button first." }] };
      case "media_share": return { segs: [{ text: "Who should I share the album with?" }] };
      case "discard": return up(settle(draftEmailCard, "Discarded", "Draft to Dana discarded."), "Discarded the draft.");
      case "cancel": return up(settle(formCard, "Not set", "No rent reminder was set."), "OK, no reminder.");
      case "stop": return up({ ...settle(progressCard(2), "Stopped", "Stopped after 2 of 5 steps; nothing else was moved."), body: progressCard(2).body.map((n): UiNode => (n.type === "progress" ? { ...n, steps: n.steps.map((s) => (s.status === "done" ? s : { ...s, status: "skipped" })) } : n)) }, "Stopped.");
      default: return null; // merge, choose, create, send…: scenarios.ts
    }
  }
  if (/card gallery 2|more cards/.test(m)) {
    return { segs: [
      { text: "Here is the second gallery.\n\n" }, show(tripCard()), show(orderCard()), show(meetingCard()), show(feedbackCard()), show(guideCard()), show(mediaCard),
      { text: "Every card is plain JSON that Vixi writes; nothing here is custom code." },
    ] };
  }
  for (const [re, make, text] of SINGLE) if (re.test(m)) return { segs: [show(make()), { text }] };
  if (/\blive cards?\b|card gallery/.test(m)) {
    return { segs: [
      { text: "Here are the live cards.\n\n" }, show(compareCard), show(formCard), show(draftEmailCard), show(progressCard(2)), show(mergeCard("conflict")),
      { text: "Each one stands in for a reply you’d otherwise type." },
    ] };
  }
  return null;
}
