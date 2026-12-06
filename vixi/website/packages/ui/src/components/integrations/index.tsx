"use client";
// Cards for the finished weather / maps calls of one tool group, under the group like the time cards (chat/tools.tsx).
// The last card per kind and place wins; a location ask is dropped once a later call in the group got an answer.
import { memo, useMemo, type ReactNode } from "react";
import type { ToolCall } from "@hermes/client";
import { ListingsCard, LocationAskCard, MapCard, WeatherCard } from "./cards";
import { cardKind, INTEGRATION_TOOLS, listingsOf, locationPurposeOf, mapOf, weatherOf } from "./parse";

export { INTEGRATION_TOOLS } from "./parse";

function resultOf(c: ToolCall): unknown {
  if (c.result?.json !== undefined) return c.result.json;
  const t = c.result?.text?.trim();
  if (!t) return undefined;
  const s = t.indexOf("{"), e = t.lastIndexOf("}");
  try { return JSON.parse(s >= 0 && e > s ? t.slice(s, e + 1) : t); } catch { return undefined; }
}

export const IntegrationCards = memo(function IntegrationCards({ calls }: { calls: ToolCall[] }) {
  const done = useMemo(() => calls.filter((c) => c.status === "done" && INTEGRATION_TOOLS.has(c.name)), [calls]);
  const nodes = useMemo(() => {
    const byKey = new Map<string, ReactNode>();
    let answered = false;
    for (const c of [...done].reverse()) { // newest first: an answer after an ask hides the ask
      const r = resultOf(c);
      const kind = cardKind(r);
      if (kind === "weather") {
        const w = weatherOf(r);
        if (w && !byKey.has(`wx:${w.location.name}`)) { byKey.set(`wx:${w.location.name}`, <WeatherCard w={w} />); answered = true; }
      } else if (kind === "map") {
        const m = mapOf(r);
        if (m) { byKey.set(`map:${c.id}`, <MapCard m={m} />); answered = true; }
      } else if (kind === "listings") {
        const l = listingsOf(r);
        if (l) { byKey.set(`ls:${c.id}`, <ListingsCard l={l} />); answered = true; }
      } else if (kind === "location_ask" && !answered && !byKey.has("ask")) {
        byKey.set("ask", <LocationAskCard purpose={locationPurposeOf(r) ?? "weather"} />);
      }
    }
    return [...byKey.entries()].reverse().slice(-4);
  }, [done]);
  if (!nodes.length) return null;
  return <div className="tm-stack ig-stack" data-testid="integration-cards">{nodes.map(([k, n]) => <div key={k} className="contents">{n}</div>)}</div>;
});
