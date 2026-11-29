// @vitest-environment node
// Guards the rules-of-hooks gate itself (root eslint.config.mjs), which every desktop `build` runs before `vite build`.
import { describe, expect, it } from "vitest";
import { ESLint } from "eslint";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../../..");
const eslint = new ESLint({ cwd: root, overrideConfigFile: path.join(root, "eslint.config.mjs") });
const filePath = path.join(root, "apps/desktop/src/__fixture.tsx");

async function hookErrors(code: string, at = filePath) {
  const [res] = await eslint.lintText(code, { filePath: at });
  expect(res.fatalErrorCount).toBe(0);
  return res.messages.filter((m) => m.severity === 2);
}
const rules = (errs: Array<{ ruleId: string | null }>) => [...new Set(errs.map((e) => e.ruleId))].sort();

const early = (hookFirst: boolean) => `import { useRef } from "react";
export function Banner({ show }: { show: boolean }) {
  ${hookFirst ? "const r = useRef(0);" : ""}
  if (!show) return null;
  ${hookFirst ? "" : "const r = useRef(0);"}
  return <div>{r.current}</div>;
}
`;

describe("hooks lint gate", () => {
  it("flags a hook called after an early return (React #310)", async () => {
    const errs = await hookErrors(early(false));
    expect(errs.filter((e) => e.ruleId === "react-hooks/rules-of-hooks")).toHaveLength(1); // the React Compiler's `hooks` rule reports it too
  });

  it("passes when the hook runs before the return", async () => {
    expect(await hookErrors(early(true))).toHaveLength(0);
  });

  it("cannot be silenced with an inline disable comment", async () => {
    const code = `import { useState } from "react";
export function Maybe({ on }: { on: boolean }) {
  // eslint-disable-next-line react-hooks/rules-of-hooks
  if (on) { const [v] = useState(0); return <b>{v}</b>; }
  return null;
}
`;
    const errs = await hookErrors(code);
    expect(errs.filter((e) => e.ruleId === "react-hooks/rules-of-hooks")).toHaveLength(1);
  });

  it("ignores old disable comments for rules it does not load", async () => {
    const code = `export function Pic() {
  /* eslint-disable-next-line @next/next/no-img-element */
  return <img src="/a.png" alt="" />;
}
`;
    expect(await hookErrors(code)).toHaveLength(0);
  });

  // QA-001: the installed Oct 29 build was made from this file (cd2128668), before the lint existed. It must never pass again.
  it("flags the NodeBanner that shipped React #310 (cd2128668, hooks after `if (!need) return`)", async () => {
    const old = readFileSync(path.join(__dirname, "__fixtures__/node-banner-cd2128668.tsx.txt"), "utf8");
    const errs = await hookErrors(old, path.join(root, "apps/desktop/src/node-banner.tsx"));
    expect(errs.filter((e) => e.ruleId === "react-hooks/rules-of-hooks").map((e) => e.line)).toEqual([104, 106]);
  });

  it("flags a component called as a function (its hooks become the caller's)", async () => {
    const code = `import { useState } from "react";
function Row() { const [n] = useState(0); return <li>{n}</li>; }
export function List({ on }: { on: boolean }) { return <ul>{on ? Row() : null}</ul>; }
`;
    expect(rules(await hookErrors(code))).toContain("react-hooks/capitalized-calls");
  });

  it("flags a member hook (api.useQuery()) after an early return", async () => {
    const code = `import { api } from "./api";
export function Q({ on }: { on: boolean }) {
  if (!on) return null;
  const q = api.useQuery();
  return <p>{q}</p>;
}
`;
    expect(rules(await hookErrors(code))).toContain("react-hooks/hooks");
  });

  it("flags a component defined during render", async () => {
    const code = `import { useState } from "react";
export function Outer() {
  const Inner = () => { const [n] = useState(0); return <b>{n}</b>; };
  return <Inner />;
}
`;
    const r = rules(await hookErrors(code));
    expect(r.some((id) => id === "react-hooks/static-components" || id === "react-hooks/hooks")).toBe(true);
  });

  it("lints .jsx and .mjs sources too", async () => {
    const code = early(false).replace(": { show: boolean }", "");
    for (const ext of ["jsx", "mjs"]) {
      const errs = await hookErrors(code, path.join(root, `packages/ui/src/__fixture.${ext}`));
      expect(rules(errs)).toContain("react-hooks/rules-of-hooks");
    }
  });

  it("flags a hook stored under a name without `use`", async () => {
    const code = `import { useRef } from "react";
export function A({ on }: { on: boolean }) {
  const grab = useRef;
  if (!on) return null;
  const r = grab(0);
  return <i>{r.current}</i>;
}
`;
    expect(rules(await hookErrors(code))).toContain("no-restricted-syntax");
  });

  // The React Compiler rules go silent for a component the compiler gives up on: a try/finally anywhere in it (here in an
  // async click handler) is enough. 76 client files have one, devices.tsx (QA-001's screen) among them.
  const finallyHandler = "const go = async () => { try { await x(); } finally { y(); } };";
  it("still flags a component call, a member hook and a nested component when the compiler bails (try/finally)", async () => {
    const call = `import { useState } from "react";
function Row() { const [n] = useState(0); return <li>{n}</li>; }
export function List({ on, x, y }: { on: boolean; x: () => Promise<void>; y: () => void }) {
  ${finallyHandler}
  return <div onClick={go}>{on ? Row() : null}</div>;
}
`;
    expect(rules(await hookErrors(call))).toContain("no-restricted-syntax");
    const member = `import { api } from "./api";
export function Q({ on, x, y }: { on: boolean; x: () => Promise<void>; y: () => void }) {
  ${finallyHandler}
  if (!on) return null;
  const q = api.useQuery();
  return <p onClick={go}>{q}</p>;
}
`;
    expect(rules(await hookErrors(member))).toContain("no-restricted-syntax");
    const nested = `import { useState } from "react";
export function Outer({ x, y }: { x: () => Promise<void>; y: () => void }) {
  ${finallyHandler}
  const Inner = () => { const [n] = useState(0); return <b>{n}</b>; };
  return <div onClick={go}><Inner /></div>;
}
`;
    expect(rules(await hookErrors(nested))).toContain("no-restricted-syntax");
  });

  it("the fallback selectors leave helpers alone: SCREAMING_CASE and multi-argument calls, vi.useFakeTimers() in a test", async () => {
    const ok = `import { vi } from "vitest";
const ORG_ID = () => "o";
function NameOf(a: string, b: string) { return a + b; }
export function Card({ a }: { a: string }) { return <p data-id={ORG_ID()}>{NameOf(a, "x")}{String(a)}</p>; }
export function setup() { vi.useFakeTimers(); }
`;
    // (The compiler's own capitalized-calls is stricter about NameOf(a, "x"); only the fallback selectors are checked here.)
    expect((await hookErrors(ok)).filter((e) => e.ruleId === "no-restricted-syntax")).toHaveLength(0);
  });

  it("apps/mobile: flags Row() in what a component renders, not Gesture.Pan() or plain helpers", async () => {
    const at = path.join(root, "apps/mobile/src/__fixture.tsx");
    const bad = `import { useState } from "react";
function Row() { const [n] = useState(0); return <Text>{n}</Text>; }
export function L({ on }: { on: boolean }) { return <View>{on ? Row() : null}</View>; }
`;
    expect(rules(await hookErrors(bad, at))).toContain("no-restricted-syntax");
    const ok = `import { Gesture } from "react-native-gesture-handler";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html";
export function setup(a: unknown) { RegisterHTMLHandler(a); }
export function G() { const pan = Gesture.Pan(); return <View gesture={pan} />; }
`;
    expect(await hookErrors(ok, at)).toHaveLength(0);
  });
});
