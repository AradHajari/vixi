import { forwardRef, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "./index";
import { patchExport } from "./patchExport";

afterEach(() => setLocale("en"));
const map = (p: Record<string, unknown>) => ({ ...p, children: `T:${String(p.children)}` });

describe("patchExport (device-language text on every platform)", () => {
  it("replaces a configurable export (React Native)", () => {
    const Orig = (p: Record<string, unknown>) => p.children as unknown as ReactElement;
    const rn: Record<string, unknown> = {};
    Object.defineProperty(rn, "Text", { configurable: true, enumerable: true, get: () => Orig });
    expect(patchExport(rn, "Text", map)).toBe("export");
    const el = (rn.Text as (p: object) => ReactElement<{ children: string }>)({ children: "Usage" });
    expect(el.props.children).toBe("T:Usage");
  });

  it("wraps the forwardRef render when the export can't be redefined (react-native-web)", () => {
    const Orig = forwardRef<unknown, { children?: string }>((p) => p.children as unknown as ReactElement) as unknown as { render: (p: object, r: unknown) => unknown };
    const rn: Record<string, unknown> = {};
    Object.defineProperty(rn, "Text", { configurable: false, enumerable: true, get: () => Orig });
    expect(patchExport(rn, "Text", map)).toBe("render");
    expect(rn.Text).toBe(Orig);
    expect(Orig.render({ children: "Usage" }, null)).toBe("T:Usage");
  });
});
