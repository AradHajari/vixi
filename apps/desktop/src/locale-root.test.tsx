/** LocaleRoot follows a language switch made in this same window (the `storage` event never fires where it was written). */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useT } from "@vixi/ui/components/i18n/provider";
import { saveLocale } from "@vixi/ui/lib/i18n/app-locale";
import { LocaleRoot } from "./locale-root";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Probe() {
  const t = useT("app.desktop.offline");
  return <p data-testid="probe">{t("retry")}</p>;
}

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; localStorage.clear(); });

describe("LocaleRoot", () => {
  it("re-picks the language when saveLocale runs in the same window", async () => {
    saveLocale("en");
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const text = () => host.querySelector("[data-testid=probe]")?.textContent;
    await act(async () => { root!.render(<LocaleRoot><Probe /></LocaleRoot>); });
    await vi.waitFor(() => expect(text()).toBe("Try again"), { timeout: 8000 });
    await act(async () => { saveLocale("fr"); });
    await vi.waitFor(() => expect(text()).toBe("Réessayer"), { timeout: 8000 });
    expect(document.documentElement.lang).toBe("fr");
  });
});
