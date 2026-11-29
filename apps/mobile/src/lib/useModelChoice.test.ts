import { describe, expect, it, vi } from "vitest";
vi.mock("./hermes", () => ({ hermes: {} }));
import { shownModel } from "./useModelChoice";

const paid = { tiers: [{ id: "smart" as const, available: true }, { id: "fast" as const, available: true }], default: "smart" as const, choice: null, effective: "smart" as const };

describe("shownModel", () => {
  it("shows the chat's state, or a new chat's local pick", () => {
    expect(shownModel({ ...paid, choice: "fast", effective: "fast" }, undefined, true)?.effective).toBe("fast");
    expect(shownModel(paid, "fast", false)).toMatchObject({ choice: "fast", effective: "fast" });
    expect(shownModel(paid, null, false)).toMatchObject({ choice: null, effective: "smart" });
  });
  it("hides the pill when no option is offered", () => {
    expect(shownModel({ ...paid, tiers: paid.tiers.map((t) => ({ ...t, available: false })) }, undefined, true)).toBeNull();
  });
});
