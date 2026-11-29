// A chat opened on a slow phone or network (its reads land one by one, rows above change under the view) ends at the
// latest: only the person's own input lets go of the bottom (e2e team.spec (j)).
import { describe, expect, it } from "vitest";
import { scrollStep } from "./scroll";

const at = (o: Partial<Parameters<typeof scrollStep>[0]>) => scrollStep({ stuck: true, user: false, follows: true, top: 800, lastTop: 800, gap: 0, ...o });

describe("sticking to the bottom (scrollStep)", () => {
  it("the person scrolling up lets go", () => {
    expect(at({ user: true, top: 600, gap: 200 })).toEqual({ stuck: false, back: false });
  });
  it("a move off the bottom that is not theirs (scroll anchoring as rows above change, a clamp) goes straight back", () => {
    expect(at({ top: 428, gap: 372 })).toEqual({ stuck: true, back: true });
    expect(at({ top: 900, lastTop: 800, gap: 250 })).toEqual({ stuck: true, back: true });
  });
  it("not right after they opened a card (it keeps its place), nor at the bottom, nor once let go", () => {
    expect(at({ top: 428, gap: 372, follows: false })).toEqual({ stuck: true, back: false });
    expect(at({ top: 790, gap: 10 })).toEqual({ stuck: true, back: false });
    expect(at({ stuck: false, top: 400, lastTop: 500, gap: 400 })).toEqual({ stuck: false, back: false });
  });
  it("back at the bottom sticks again", () => {
    expect(at({ stuck: false, top: 900, lastTop: 880, gap: 0 })).toEqual({ stuck: true, back: false });
    expect(at({ stuck: false, user: true, top: 900, lastTop: 880, gap: 10 })).toEqual({ stuck: true, back: false });
  });
});
