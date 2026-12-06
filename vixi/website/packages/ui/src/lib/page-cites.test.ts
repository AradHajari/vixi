import { describe, expect, it } from "vitest";
import { linkPageCites, mentionedFigures, singlePdfId } from "./page-cites";
import { figuresMentioned } from "../components/app/viewer/paper-card";
import { turnParts, type UiMessage } from "./chat";

const ID = "f_abcdefghijklmnopqrst";
const card = `[attention.pdf](hermes-file:${ID})`;

describe("page citations", () => {
  it("finds the one PDF of a reply", () => {
    expect(singlePdfId(`Here:\n\n${card}`)).toBe(ID);
    expect(singlePdfId("none")).toBeNull();
    expect(singlePdfId(`${card}\n\n[b.pdf](hermes-file:f_bbbbbbbbbbbbbbbbbbbb)`)).toBeNull();
    expect(singlePdfId(`[fig.png](hermes-file:${ID})`)).toBeNull();
  });
  it("links bare page cites", () => {
    expect(linkPageCites(`Uses attention (p. 8) and more (pp. 3-4, page 12).`, ID))
      .toBe(`Uses attention ([p. 8](hermes-file:${ID}#page=8)) and more ([pp. 3-4](hermes-file:${ID}#page=3), [page 12](hermes-file:${ID}#page=12)).`);
  });
  it("leaves code, links and urls alone", () => {
    const t = `\`p. 8\` [p. 4](hermes-file:${ID}#page=4) https://x.org/p.8 and\n\`\`\`\n(p. 9)\n\`\`\``;
    expect(linkPageCites(t, ID)).toBe(t);
  });
  it("does nothing without exactly one pdf or on words like step or p.0", () => {
    expect(linkPageCites("see (p. 8)", null)).toBe("see (p. 8)");
    expect(linkPageCites(`${card} step 8, p. 0, type 3`)).toBe(`${card} step 8, p. 0, type 3`);
  });
  it("lists mentioned figures and tables once", () => {
    expect(mentionedFigures("Figure 1 shows, see Fig. 3, Table 2 and Figure 1 again")).toEqual(["Figure 1", "Figure 3", "Table 2"]);
  });
  it("picks the paper pages of the figures the answer names", () => {
    const figs = [{ label: "Figure 1", caption: "a", page: 3 }, { label: "Table 2", caption: "b", page: 8 }, { label: "Figure 2", caption: "c", page: 4 }];
    expect(figuresMentioned(figs, ["Table 2", "Figure 9", "Figure 1"]).map((f) => f.page)).toEqual([3, 8]);
    expect(figuresMentioned(figs, [])).toEqual([]);
  });
});

describe("turn part keys", () => {
  const msg = (offsets: number[]) => ({
    content: "aaaa bbbb cccc dddd",
    tools: offsets.map((o, i) => ({ id: `t${i}`, textOffset: o })),
  }) as unknown as Pick<UiMessage, "content" | "tools">;
  it("do not change when the stored step offsets shift", () => {
    const a = turnParts(msg([5, 10])).map((p) => p.key);
    const b = turnParts(msg([4, 9])).map((p) => p.key);
    expect(a).toEqual(b);
  });
});
