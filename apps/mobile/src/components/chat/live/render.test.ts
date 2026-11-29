// Render smoke test for the native live card renderer: the real LiveCard / nodes / ActionBar code, drawn through
// react-native-web to static markup (no device, no jest-native). Native-only leaves (Reanimated, SVG, haptics, icons,
// the graph and markdown renderers) are stubbed; everything the card decides (layout, labels, a11y, fallback) is real.
import { createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

// react-native-web ships no types; load it by name so tsc treats it as react-native.
const rnw = async () => (await import(/* @vite-ignore */ "react-native-web" as string)) as typeof import("react-native");
vi.mock("react-native", async () => await rnw());
vi.mock("react-native-reanimated", async () => {
  const RN = await rnw();
  const chain: unknown = new Proxy(function () { /* animation builder */ }, { get: () => chain, apply: () => chain });
  const Animated = { View: RN.View, Text: RN.Text, ScrollView: RN.ScrollView, createAnimatedComponent: (c: unknown) => c };
  return {
    __esModule: true, default: Animated, ...Animated,
    useSharedValue: (v: unknown) => ({ value: v }), useAnimatedStyle: (f: () => unknown) => f(), useAnimatedProps: (f: () => unknown) => f(),
    withDelay: (_d: number, v: unknown) => v, withSequence: (...v: unknown[]) => v[v.length - 1], interpolateColor: () => "#000000",
    withSpring: (v: unknown) => v, withTiming: (v: unknown) => v, withRepeat: (v: unknown) => v, cancelAnimation: () => undefined,
    runOnJS: (f: unknown) => f, useReducedMotion: () => true, ReduceMotion: { Never: 0 },
    Easing: { linear: 0, bezier: () => 0, inOut: () => 0, quad: 0 },
    FadeIn: chain, FadeOut: chain, FadeInDown: chain, LinearTransition: chain, Keyframe: class { duration() { return this; } },
  };
});
vi.mock("react-native-svg", () => {
  const Null = () => null;
  return { __esModule: true, default: Null, Svg: Null, Path: Null, Circle: Null, G: Null, Line: Null, Rect: Null, Text: Null };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("@/lib/haptics", () => {
  const no = () => undefined;
  return { haptics: { tap: no, send: no, commit: no, success: no, warn: no, error: no } };
});
vi.mock("@/lib/screenFocus", () => ({ useScreenFocused: () => true }));   // expo-router does not load under vitest
vi.mock("@/lib/biometric", () => ({ confirmWithBiometrics: async () => ({ ok: true }) }));
vi.mock("../../learn/Graph", () => ({ GraphBlock: () => null }));
vi.mock("../../Markdown", async () => {
  const RN = await rnw();
  return { Markdown: ({ text }: { text: string }) => h(RN.Text, null, text) };
});
vi.mock("../FileCard", () => ({ FileImage: () => null }));
vi.mock("../ToolGroup", () => ({ Spinner: () => null }));

let mod: typeof import("./index");
let fx: typeof import("./fixtures");
beforeAll(async () => {
  (await import("./strings")).setLiveLocale("en");
  mod = await import("./index");
  fx = await import("./fixtures");
});

function render(names: Parameters<typeof fx.fixtureTurns>[0], send?: (t: string) => void, extra?: ReactNode) {
  const turns = fx.fixtureTurns(names);
  const thread = mod.liveThread(turns);
  const cards = [...thread.byCall.values()].map((c) => h(mod.LiveCard, { key: c.cardId, card: c }));
  return renderToStaticMarkup(h(mod.LiveCardsProvider, { turns, streaming: false, send, children: [...cards, extra] }));
}

describe("LiveCard (react-native-web render)", () => {
  it("draws the progress card like the plan card, with a quiet secondary action", () => {
    const html = render(["progress"], () => undefined);
    expect(html).toContain("Organizing Downloads");
    expect(html).toContain("3 of 5 done");
    expect(html).toContain("Move documents");
    expect(html).toContain('aria-label="Move documents. In progress"');
    expect(html).toContain('data-testid="live-action-stop"');
  });
  it("marks the recommended option and keeps the tap-to-send action out of the footer", () => {
    const html = render(["compare"], () => undefined);
    expect(html).toContain("Recommended");
    expect(html).toContain("$1,399");
    expect(html).not.toContain('data-testid="live-action-choose"');
    expect(html.match(/role="radio"/g)?.length).toBe(3);
  });
  it("shows the merge card's conflicts as file rows and is read-only without a send path", () => {
    const html = render(["merge"]);
    expect(html).toContain("0 of 2 resolved");
    expect(html).toContain("src/auth.ts");
    expect(html).toContain("Merge main into feature/auth");
    expect(html).toMatch(/data-testid="live-action-resolve"[^>]*aria-disabled="true"|aria-disabled="true"[^>]*data-testid="live-action-resolve"/);
  });
  it("falls back to the summary for a spec it cannot draw", () => {
    const bad = { ...fx.FIXTURES.progress, schema: "vixi-ui/9" };
    const card = { cardId: "c_bad", version: 1, spec: bad as never, callId: "x", updates: [] };
    const html = renderToStaticMarkup(h(mod.LiveCard, { card }));
    expect(html).toContain("live-fallback");
    expect(html).toContain("Sorting 142 files");
  });
  it("renders a sent action as a chip, not the raw line", async () => {
    const { parseUiAction, uiActionText } = await import("@hermes/protocol");
    const a = parseUiAction(uiActionText({ card_id: "c_compare", version: 1, action_id: "choose", label: "Choose", values: { pick: "mba" } }))!;
    const html = render(["compare"], undefined, h(mod.ActionChip, { a }));
    expect(html).toContain("MacBook Air 15&quot; M4");
    expect(html).not.toContain("[card ");
  });
});
