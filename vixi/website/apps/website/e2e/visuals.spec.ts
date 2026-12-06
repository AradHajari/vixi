import { expect, test } from "./fixtures";

// Interactive page visuals (illustrations with working controls): approval modes, folder switches, approvals, limits, memory.

test.describe("interactive page visuals", () => {
  test("/security: the permission level control switches the explanation and the permission badges", async ({ page }) => {
    await page.goto("/security");
    const ms = page.getByTestId("mode-selector").first();
    const group = ms.getByRole("radiogroup", { name: "Permission level" });
    await group.scrollIntoViewIfNeeded();
    await expect(group.getByRole("radio", { name: "Smart" })).toHaveAttribute("aria-checked", "true");
    const shown = ms.locator(".ix-stack > [data-on='true']");
    await expect(shown).toHaveText(/routine changes and asks before anything risky/);
    await expect(ms.getByText("Sending as you and paying ask first, unless you allow them.")).toBeVisible();

    await group.getByRole("radio", { name: "Manual" }).click();
    await expect(ms).toHaveAttribute("data-mode", "manual");
    await expect(shown).toHaveText("Vixi asks before it changes anything.");
    await expect(ms.getByRole("listitem").filter({ hasText: "Change my calendar" }).locator(".sr-only")).toHaveText("Asks first");

    // Arrow keys move the choice (and focus) like a native radio group.
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(group.getByRole("radio", { name: "Auto" })).toHaveAttribute("aria-checked", "true");
    await expect(group.getByRole("radio", { name: "Auto" })).toBeFocused();
    await expect(shown).toHaveText("Vixi works without asking you, risky actions included. Turn off what it should still ask about in Settings → AUTO mode.");
    await expect(ms.getByRole("listitem").filter({ hasText: "Change my calendar" }).locator(".sr-only")).toHaveText("Allowed");
    await expect(ms.getByRole("listitem").filter({ hasText: "as me" }).locator(".sr-only")).toHaveText("Asks first");
  });

  test("/security: folders toggle and the count follows", async ({ page }) => {
    await page.goto("/security");
    const ft = page.getByTestId("folder-toggles");
    await ft.scrollIntoViewIfNeeded();
    await expect(ft.getByTestId("folder-count")).toHaveText("Vixi can see 3 folders");
    const taxes = ft.getByRole("switch", { name: "~/Documents/Taxes" });
    await expect(taxes).toHaveAttribute("aria-checked", "false");
    await taxes.click();
    await expect(taxes).toHaveAttribute("aria-checked", "true");
    await expect(ft.getByTestId("folder-count")).toHaveText("Vixi can see 4 folders");
    await ft.getByRole("switch", { name: "~/Projects" }).press("Space");
    await expect(ft.getByTestId("folder-count")).toHaveText("Vixi can see 3 folders");
  });

  test("/security: Approve shows the approved state, then resets; the limit blocks a payment over it", async ({ page }) => {
    await page.goto("/security");
    const card = page.locator("[data-approval]").first();
    await card.scrollIntoViewIfNeeded();
    await card.getByRole("button", { name: "Send" }).click();
    await expect(card).toHaveAttribute("data-state", "done");
    await expect(card.getByText("Sent to 12 owners")).toBeVisible();
    await expect(card).toHaveAttribute("data-state", "idle", { timeout: 6000 });
    // Keyboard: the row goes inert while the result shows; focus waits on the card's actions, then returns to the button.
    const send = card.getByRole("button", { name: "Send" });
    await send.focus();
    await page.keyboard.press("Enter");
    await expect(card).toHaveAttribute("data-state", "done");
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
    await expect(card).toHaveAttribute("data-state", "idle", { timeout: 6000 });
    await expect(send).toBeFocused();

    const pay = page.locator("[data-approval]").nth(1);
    await pay.scrollIntoViewIfNeeded();
    // The sheet reveals (slides up) as it scrolls in, so retry the click until the choice registers.
    const low = pay.getByRole("radio", { name: "$250" });
    await expect(async () => { await low.click(); await expect(low).toHaveAttribute("aria-checked", "true", { timeout: 1000 }); }).toPass();
    await expect(pay.getByRole("button", { name: "Approve $289.40" })).toBeDisabled();
    const high = pay.getByRole("radio", { name: "$500" });
    await expect(async () => { await high.click(); await expect(high).toHaveAttribute("aria-checked", "true", { timeout: 1000 }); }).toPass();
    await pay.getByRole("button", { name: "Approve $289.40" }).click();
    await expect(pay).toHaveAttribute("data-state", "done");
    await expect(pay.getByText("Approved with Face ID")).toBeVisible();
  });

  test("/security: a memory can be forgotten, restored and edited", async ({ page }) => {
    await page.goto("/security");
    const mem = page.getByTestId("memory-list");
    await mem.scrollIntoViewIfNeeded();
    await mem.getByRole("button", { name: "Forget “Sam is vegetarian”" }).click();
    await expect(mem.getByText("Forgotten")).toBeVisible();
    await mem.getByRole("button", { name: "Undo" }).click();
    await expect(mem.getByText("Forgotten")).toHaveCount(0);
    await mem.getByRole("button", { name: "Edit “No meetings before 10”" }).click();
    await mem.getByRole("textbox", { name: "Edit memory" }).fill("No meetings before 11");
    await page.keyboard.press("Enter");
    await expect(mem.getByText("No meetings before 11")).toBeVisible();
  });

  test("home: the security band's mode control and approve buttons work", async ({ page }) => {
    await page.goto("/");
    const band = page.locator("#security");
    const ms = band.getByTestId("mode-selector");
    await ms.scrollIntoViewIfNeeded();
    await ms.getByRole("radio", { name: "Auto" }).click();
    await expect(ms.locator(".ix-stack > [data-on='true']")).toHaveText("Vixi works without asking you, risky actions included. Turn off what it should still ask about in Settings → AUTO mode.");
    const pay = band.locator("[data-approval]").filter({ hasText: "Flight to Boston" });
    await pay.scrollIntoViewIfNeeded();
    await pay.getByRole("button", { name: "Pay $320" }).click();
    await expect(pay).toHaveAttribute("data-state", "done");
    await expect(pay.getByText("Approved with Face ID")).toBeVisible();
  });
});
