import { beforeEach, describe, expect, it, vi } from "vitest";

const openStored = vi.fn(async () => undefined);
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, Alert: { alert: vi.fn() } }));
vi.mock("./fileCache", () => ({ openFile: openStored }));
vi.mock("./hermes", () => ({ hermes: {} }));

describe("openFile on a phone", () => {
  beforeEach(() => openStored.mockClear());
  it("opens the stored file (preview / share sheet) instead of the old 'coming soon' alert", async () => {
    const { openFile } = await import("./fileSource");
    await openFile("f1", "quadratics.pdf", "application/pdf");
    expect(openStored).toHaveBeenCalledWith("f1", { name: "quadratics.pdf", mime: "application/pdf" });
  });
});
