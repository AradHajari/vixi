/** QA-023: the Smart team / Full team card (packages/ui swarm/team-choice-card.tsx): copy, the two choices, the countdown
 *  (paused while you read), the answered states, near-the-limit note. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@vixi/ui/components/i18n/provider";
import type { Messages } from "@vixi/ui/lib/i18n/format";
import { TeamChoiceView, type TeamChoiceViewProps } from "@vixi/ui/components/app/chat/swarm/team-choice-card";
import type { TeamChoiceMeta } from "@hermes/protocol";
import en from "../../app-assets/messages/app/en.json";
import de from "../../app-assets/messages/app/de.json";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

const META: TeamChoiceMeta = { kind: "swarm_mode", plan: "free", cap: 3, requested: 5, fullX: 6, smartX: 4, nearLimit: null };
const TIMER = { seconds: 14, total: 20, paused: false, floor: null, kind: "question" as const, choice: "smart" };

async function mount(props: Partial<TeamChoiceViewProps> = {}, messages: unknown = en, locale: "en" | "de" = "en") {
  const host = document.createElement("div"); document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<I18nProvider locale={locale} messages={messages as Messages}><TeamChoiceView meta={META} open timer={TIMER} {...props} /></I18nProvider>);
  });
  return host;
}

describe("TeamChoiceView", () => {
  it("explains the cost in plain words, recommends Smart team and shows the 20 s countdown", async () => {
    const h = await mount();
    const text = h.textContent ?? "";
    expect(text).toContain("This will use a lot of your allowance");
    expect(text).toContain("about 6× the AI of a normal answer");
    expect(text).toContain("up to 3");
    expect(h.querySelector('[data-testid="team-choice-smart"]')?.getAttribute("data-recommended")).toBe("true");
    expect(h.querySelector('[data-testid="team-choice-smart"]')?.textContent).toContain("Smart team (cheaper)");
    expect(h.querySelector('[data-testid="team-choice-full"]')?.getAttribute("data-recommended")).toBeNull();
    expect(h.querySelector('[data-testid="timer-pill"]')?.textContent).toBe("Picking “Smart team” in 14 s");
    expect(text).not.toMatch(/claude|haiku|sonnet|opus|usd|\$/i);   // no model names, no raw dollars
    expect(h.querySelector('[data-testid="team-choice-near"]')).toBeNull();
  });
  it("the countdown says it is paused while you read", async () => {
    const h = await mount({ timer: { ...TIMER, paused: true } });
    expect(h.querySelector('[data-testid="timer-pill"]')?.getAttribute("data-paused")).toBe("true");
    expect(h.querySelector('[data-testid="timer-pill"]')?.textContent).toBe("Paused while you read · 14 s");
  });
  it("tapping a choice reports it; both buttons lock while one is being sent", async () => {
    const onPick = vi.fn();
    const h = await mount({ onPick });
    await act(async () => { h.querySelector<HTMLButtonElement>('[data-testid="team-choice-full"]')!.click(); });
    expect(onPick).toHaveBeenCalledWith("full");
    await act(async () => { root!.render(<I18nProvider locale="en" messages={en as unknown as Messages}><TeamChoiceView meta={META} open busy="full" timer={TIMER} onPick={onPick} /></I18nProvider>); });
    expect(h.querySelector<HTMLButtonElement>('[data-testid="team-choice-smart"]')!.disabled).toBe(true);
  });
  it("near the limit the card says so", async () => {
    const h = await mount({ meta: { ...META, nearLimit: 82 } });
    expect(h.querySelector('[data-testid="team-choice-near"]')?.textContent).toBe("You have used 82% of today’s allowance, so Smart team is the safer choice.");
  });
  it("answered by the clock or by you, on any device: no buttons, what was chosen", async () => {
    let h = await mount({ open: false, chosen: "smart", byTimer: true, seconds: 20, timer: null });
    expect(h.querySelector('[data-testid="team-choice-smart"]')).toBeNull();
    expect(h.querySelector('[data-testid="team-choice-answer"]')?.textContent).toBe("Answered automatically after 20 s: Smart team");
    act(() => root?.unmount());
    h = await mount({ open: false, chosen: "full", timer: null });
    expect(h.querySelector('[data-testid="team-choice-answer"]')?.textContent).toBe("You chose Full team.");
  });
  it("is translated", async () => {
    const h = await mount({}, de, "de");
    expect(h.textContent).toContain("Das verbraucht viel von deinem Kontingent");
    expect(h.querySelector('[data-testid="team-choice-smart"]')?.textContent).toContain("Smartes Team (günstiger)");
  });
});
