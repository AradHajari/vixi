/** The approval sheet keeps the node's technical summary behind a Details disclosure when plain lines exist. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { I18nProvider } from "@vixi/ui/components/i18n/provider";
import type { Messages } from "@vixi/ui/lib/i18n/format";
import en from "../../app-assets/messages/app/en.json";
import { ApprovalSheet, type PendingApproval } from "./approval";
import { fakeIpc } from "./fake-ipc";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; });

async function mount(a: PendingApproval) {
  const host = document.createElement("div"); document.body.appendChild(host);
  const f = fakeIpc({ approval_current: () => a });
  root = createRoot(host);
  await act(async () => { root!.render(<I18nProvider locale="en" messages={en as unknown as Messages}><ApprovalSheet ipc={f.ipc} /></I18nProvider>); });
  return host;
}

describe("ApprovalSheet details", () => {
  it("hides the technical line in a closed Details disclosure when plain lines exist", async () => {
    const h = await mount({ id: 1, summary: "type text=hello pid=1 | app: Notes", kind: "type", ts: 1, timeout_s: 60, app: "Notes", role: "AXTextArea", text_length: 5, text_preview: "hello" });
    const d = h.querySelector<HTMLDetailsElement>('[data-testid="approval-details"]')!;
    expect(d).not.toBeNull();
    expect(d.open).toBe(false);
    expect(d.querySelector("summary")?.textContent).toBe("Technical details");
    expect(d.querySelector('[data-testid="approval-raw"]')?.textContent).toContain("pid=1");
  });
  it("shows the summary directly when there are no plain lines", async () => {
    const h = await mount({ id: 2, summary: "do a thing", kind: "x", ts: 1, timeout_s: 60 });
    expect(h.querySelector('[data-testid="approval-details"]')).toBeNull();
    expect(h.querySelector('[data-testid="approval-raw"]')?.textContent).toBe("do a thing");
  });
});
