import { describe, expect, it } from "vitest";
import { FILE_IMAGE_WIDTHS } from "@hermes/protocol";
import { fitBox, pickWidth, srcSet, wantsHiRes } from "./image-pick";

describe("image rendition choice (srcset/sizes semantics)", () => {
  it("a tile downloads the smallest width that covers it at the screen density", () => {
    expect(pickWidth(160, 1)).toBe(256);
    expect(pickWidth(160, 2)).toBe(512); // 320 device px
    expect(pickWidth(300, 2)).toBe(1024); // 600 device px
    expect(pickWidth(700, 2)).toBe(2048);
    expect(pickWidth(5000, 3)).toBe(2048); // capped at the widest rendition
  });
  it("never the 32 px placeholder, and never more pixels than the original has", () => {
    expect(pickWidth(10, 1)).toBe(256);
    expect(pickWidth(1200, 2, 400)).toBe(512);
    expect(pickWidth(1200, 2, 3000)).toBe(2048);
  });
  it("dpr is clamped (a 5x phone does not ask for 5x)", () => {
    expect(pickWidth(300, 5)).toBe(pickWidth(300, 3));
    expect(pickWidth(300, 0)).toBe(pickWidth(300, 1));
  });
  it("srcset lists every responsive width ascending, without the placeholder", () => {
    const s = srcSet((w) => `/f/img?w=${w}`);
    expect(s).toBe("/f/img?w=256 256w, /f/img?w=512 512w, /f/img?w=1024 1024w, /f/img?w=2048 2048w");
    expect(FILE_IMAGE_WIDTHS[0]).toBe(32);
  });
  it("the skeleton box has the picture's aspect and never upscales", () => {
    expect(fitBox(4000, 3000, 800, 600)).toEqual({ w: 800, h: 600 });
    expect(fitBox(400, 300, 800, 600)).toEqual({ w: 400, h: 300 });
    expect(fitBox(1000, 4000, 800, 600)).toEqual({ w: 150, h: 600 });
    expect(fitBox(undefined, undefined, 800, 600)).toEqual({ w: 800, h: 600 });
  });
});

describe("2048 px follow-up", () => {
  it("is fetched only when the original is bigger than the first pick", () => {
    expect(wantsHiRes(1024, { w: 4000, h: 3000 })).toBe(true);
    expect(wantsHiRes(1024)).toBe(true);
    expect(wantsHiRes(1024, { w: 900, h: 600 })).toBe(false);
    expect(wantsHiRes(2048, { w: 9000, h: 6000 })).toBe(false);
    expect(wantsHiRes(1024, { w: 4000, h: 3000 }, true)).toBe(false);
  });
});
