import { describe, expect, it } from "vitest";
import { chatMetadata, createCache, excerpt, linkSummary, modeLabel, parseDeepLink, policyLock, wantsSend, readContext, storageKey } from "./logic";

const params = (q: string) => new URLSearchParams(q);

describe("chat edu logic", () => {
  it("parses Turn into… deep links", () => {
    expect(parseDeepLink(params("q=Make%20flashcards&set=abc-1&mode=cram"))).toEqual({ prefill: "Make flashcards", ctx: { mode: "cram", setId: "abc-1" } });
    expect(parseDeepLink(params("s=ses_1"))).toEqual({ prefill: null, ctx: null });
    expect(parseDeepLink(params("mode=evil&set=a%20b&class=c1&assignment=a1"))).toEqual({ prefill: null, ctx: { classId: "c1", assignmentId: "a1" } });
    expect(parseDeepLink(params("q=%20%20")).prefill).toBeNull();
  });
  it("send=1 only sends with the native nonce; a plain link never does", () => {
    const N = "n".repeat(24);
    expect(wantsSend(params(`q=hello&send=1&qn=${N}`), N)).toBe(true);
    // the exact link from the security review: no nonce in the page, so it must NOT send
    expect(wantsSend(params("q=hello&send=1"), undefined)).toBe(false);
    expect(wantsSend(params("q=hello&send=1"), N)).toBe(false);
    // a link that guesses or copies a nonce-shaped param, but the page has none (opened in a browser)
    expect(wantsSend(params(`q=hello&send=1&qn=${N}`), undefined)).toBe(false);
    expect(wantsSend(params(`q=hello&send=1&qn=${N}`), null)).toBe(false);
    // wrong nonce, short nonce, wrong type
    expect(wantsSend(params(`q=hello&send=1&qn=${"x".repeat(24)}`), N)).toBe(false);
    expect(wantsSend(params("q=hello&send=1&qn=abc"), "abc")).toBe(false);
    expect(wantsSend(params(`q=hello&send=1&qn=${N}`), 123)).toBe(false);
    // one time
    expect(wantsSend(params(`q=hello&send=1&qn=${N}`), N, (n) => n === N)).toBe(false);
    // never without text or with another send value
    expect(wantsSend(params(`send=1&qn=${N}`), N)).toBe(false);
    expect(wantsSend(params(`q=%20&send=1&qn=${N}`), N)).toBe(false);
    expect(wantsSend(params(`q=hi&send=true&qn=${N}`), N)).toBe(false);
    expect(wantsSend(params(`q=hi&qn=${N}`), N)).toBe(false);
  });
  it("reads the teacher hand-off edu param (JSON or params)", () => {
    const json = new URLSearchParams({ q: "Draft a quiz", edu: JSON.stringify({ classId: "c1", assignmentId: "a1", mode: "socratic" }) });
    expect(parseDeepLink(json)).toEqual({ prefill: "Draft a quiz", ctx: { mode: "socratic", classId: "c1", assignmentId: "a1" } });
    expect(parseDeepLink(params(`edu=${encodeURIComponent("classId=c2&mode=cram")}`))).toEqual({ prefill: null, ctx: { mode: "cram", classId: "c2" } });
    expect(parseDeepLink(params("edu=%7Bbad")).ctx).toBeNull();
    expect(parseDeepLink(params(`edu=${encodeURIComponent(JSON.stringify({ classId: "../x y" }))}`)).ctx).toBeNull();
    // Explicit params win over the edu blob.
    expect(parseDeepLink(params(`class=c9&edu=${encodeURIComponent(JSON.stringify({ classId: "c1" }))}`)).ctx).toEqual({ classId: "c9" });
  });
  it("stores and validates the context", () => {
    expect(storageKey(null)).toBe("tavix:edu-chat:new");
    expect(storageKey("ses_1")).toBe("tavix:edu-chat:ses_1");
    expect(readContext(JSON.stringify({ mode: "socratic", setId: "s1", junk: 1 }))).toEqual({ mode: "socratic", setId: "s1" });
    expect(readContext("{bad")).toBeNull();
    expect(readContext(JSON.stringify({ mode: "x" }))).toBeNull();
    expect(readContext(null)).toBeNull();
  });
  it("teacher policy locks the mode (assignment over class)", () => {
    expect(policyLock({ tutorMode: "student_choice" })).toBeNull();
    expect(policyLock({ tutorMode: "socratic" })).toBe("socratic");
    expect(policyLock({ tutorMode: "socratic" }, { tutorMode: "cram" })).toBe("cram");
    expect(policyLock({ tutorMode: "cram" }, { tutorMode: "student_choice" })).toBeNull();
    expect(policyLock(null, null)).toBeNull();
  });
  it("builds request metadata", () => {
    expect(chatMetadata({ mode: "explain" }, null)).toEqual({ edu: { mode: "explain" } });
    expect(chatMetadata({}, null)).toEqual({ edu: {} }); // no chip: no mode unless a link or a teacher policy sets one
    expect(chatMetadata({ mode: "explain", setId: "s", classId: "c", assignmentId: "a" }, "socratic")).toEqual({ edu: { mode: "socratic", setId: "s", classId: "c", assignmentId: "a" } });
    expect(modeLabel("cram")).toBe("Cram");
  });
  it("caches one promise per key and forgets failures", async () => {
    const c = createCache<number>(2);
    let n = 0;
    const load = () => Promise.resolve(++n);
    expect(await c.get("a", load)).toBe(1);
    expect(await c.get("a", load)).toBe(1);
    await c.get("b", load); await c.get("c", load);
    expect(c.size()).toBe(2);
    const bad = c.get("x", () => Promise.reject(new Error("no")));
    await expect(bad).rejects.toThrow();
    await Promise.resolve();
    expect(await c.get("x", load)).toBe(4);
  });
  it("excerpts notes and summarises links", () => {
    expect(excerpt("# Title\n\nPlants turn **light** into $E=mc^2$ sugar [1].\n\n$$x$$\n- a list")).toBe("Plants turn light into sugar. a list");
    expect(excerpt("word ".repeat(100), 20).endsWith("…")).toBe(true);
    expect(excerpt("Intro text\n\n---\n\nMore text")).toBe("Intro text More text");
    expect(excerpt("Intro\n\n***\n\nMore\n\n* * *\n\n___\n\nEnd")).toBe("Intro More End");
    expect(excerpt("a\n\n| x | y |\n|---|:-:|\n| 1 | 2 |")).toBe("a | x | y | | 1 | 2 |");
    expect(excerpt("Compare e-bikes for snake_case fans")).toBe("Compare e-bikes for snake_case fans");
    expect(excerpt("> Use `request_payment` with *care*")).toBe("Use request_payment with care");
    expect(linkSummary("deck", "Bio")).toBe("Flashcards: Bio");
    expect(linkSummary("weird", "X")).toBe("Study item: X");
  });
});
