// Automation templates (docs/TIME.md §7.3 templates row). Each one pre-fills the editor; nothing is created until Save.
import type { AutomationInput } from "@hermes/client";

export interface AutomationTemplate { key: string; name: string; icon: string; draft: Omit<AutomationInput, "trigger"> & { trigger: AutomationInput["trigger"] } }

const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch { return undefined; } })();
const inOneHour = () => new Date(Date.now() + 3600_000).toISOString();

export function templates(): AutomationTemplate[] {
  return [
    { key: "morning_brief", name: "Morning brief", icon: "sunny-outline", draft: { name: "Morning brief", kind: "agent", trigger: { type: "cron", cron: "0 8 * * *", tz }, action: { prompt: "Give me a short brief for today: my events, the top todos, anything urgent in my inbox, and the weather.", deliver: "app", silentOk: true } } },
    { key: "inbox_triage", name: "Inbox triage at 9", icon: "mail-outline", draft: { name: "Inbox triage", kind: "agent", trigger: { type: "cron", cron: "0 9 * * 1-5", tz }, action: { prompt: "Go through my new email since yesterday. Tell me what needs a reply today and draft the replies; skip newsletters.", deliver: "app", silentOk: true } } },
    { key: "bill_due", name: "Bill due reminder", icon: "card-outline", draft: { name: "Pay the bill", kind: "reminder", trigger: { type: "cron", cron: "0 10 1 * *", tz }, action: { text: "Your bill is due. Pay it today.", deliver: "app", silentOk: true } } },
    { key: "price_drop", name: "Price drop watch", icon: "pricetag-outline", draft: { name: "Price drop watch", kind: "agent", trigger: { type: "web_change", url: "https://example.com/product", priceBelow: 100, everyMin: 60, tz }, action: { prompt: "The price dropped. Tell me the new price and the link.", deliver: "app", silentOk: true } } },
    { key: "meeting_brief", name: "Before every meeting, brief me", icon: "people-outline", draft: { name: "Meeting brief", kind: "agent", trigger: { type: "calendar_relative", offsetMin: -15, anchor: "start", filter: { externalAttendees: true }, tz }, action: { prompt: "Brief me on this meeting: who is coming, what we last discussed, and what I should prepare.", deliver: "app", silentOk: true } } },
    { key: "weekly_review", name: "Weekly review Friday 5pm", icon: "calendar-outline", draft: { name: "Weekly review", kind: "agent", trigger: { type: "cron", cron: "0 17 * * 5", tz }, action: { prompt: "Review my week: what got done, what slipped, and propose the top 3 priorities for next week.", deliver: "app", silentOk: true } } },
    { key: "reminder", name: "Simple reminder", icon: "alarm-outline", draft: { name: "Reminder", kind: "reminder", trigger: { type: "at", at: inOneHour(), tz }, action: { text: "", deliver: "app", silentOk: true } } },
  ];
}
export const templateFor = (key: string | undefined) => templates().find((t) => t.key === key) ?? null;
