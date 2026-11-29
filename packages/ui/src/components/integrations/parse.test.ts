// The cards' parsers on real weather / maps tool outputs (fixtures.json is written from python hermes_plugin with
// recorded MET Norway and OSRM answers).
import { describe, expect, it } from "vitest";
import fx from "./fixtures.json";
import { cardKind, coarse, hourOf, locationPurposeOf, mapOf, pathD, projector, weatherOf, weekdayOf } from "./parse";

describe("integration cards parse", () => {
  it("weather: place, units, now, 24 hours, days, focus day", () => {
    expect(cardKind(fx.weather)).toBe("weather");
    const w = weatherOf(fx.weather)!;
    expect(w.location.name).toContain("Toronto");
    expect(w.units.temp).toBe("°C");
    expect(w.current.temp).toBe(13);
    expect(w.hourly).toHaveLength(24);
    expect(w.daily.length).toBeGreaterThan(4);
    expect(w.focusDate).toBe("2026-11-21");
    expect(w.askLocation).toBe(false);
  });
  it("weather from the time zone is approximate and asks for the location", () => {
    const w = weatherOf(fx.weatherApprox)!;
    expect(w.location.approximate).toBe(true);
    expect(w.askLocation).toBe(true);
  });
  it("directions: route view, line, two markers, steps, link", () => {
    expect(cardKind(fx.directions)).toBe("map");
    const m = mapOf(fx.directions)!;
    expect(m.view).toBe("route");
    expect(m.line.length).toBeGreaterThan(2);
    expect(m.markers.map((x) => x.role)).toEqual(["origin", "destination"]);
    expect([m.markers[0]!.lat, m.markers[0]!.lon]).toEqual(m.line[0]);
    expect([m.markers[1]!.lat, m.markers[1]!.lon]).toEqual(m.line[m.line.length - 1]);
    expect(m.steps[0]!.text).toMatch(/^Head/);
    expect(m.link).toMatch(/^https:\/\/www\.google\.com\/maps\/dir\//);
    expect(m.places).toHaveLength(0);
  });
  it("nearby: places view with numbered rows", () => {
    const m = mapOf(fx.nearby)!;
    expect(m.view).toBe("places");
    expect(m.places.map((p) => p.n)).toEqual([1, 2, 3]);
    expect(m.markers.filter((x) => x.role === "place")).toHaveLength(3);
  });
  it("needs a location: the ask card for maps", () => {
    expect(cardKind(fx.ask)).toBe("location_ask");
    expect(locationPurposeOf(fx.ask)).toBe("maps");
    expect(mapOf(fx.ask)).toBeNull();
    expect(weatherOf({ ok: false, error: { code: "x" } })).toBeNull();
  });
  it("projection keeps every point inside the box; a single point still draws", () => {
    const m = mapOf(fx.directions)!;
    const proj = projector(m.line, 640, 260);
    for (const [a, b] of m.line) { const [x, y] = proj(a, b); expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(640); expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(260); }
    expect(pathD(m.line, proj)).toMatch(/^M[\d.]+ [\d.]+L/);
    const one = projector([[48.8584, 2.2945]], 640, 260)(48.8584, 2.2945);
    expect(one.map(Math.round)).toEqual([320, 130]);
  });
  it("place-local times are not shifted by the viewer's zone; coarse location", () => {
    expect(hourOf("2026-11-19T15:00", "en-US")).toBe("3 PM");
    expect(weekdayOf("2026-11-21", "en-US")).toBe("Sat");
    expect(coarse(43.653226)).toBe("43.653");
    expect(coarse(-79.38318)).toBe("-79.383");
  });
});

describe("route steps carry message keys", () => {
  it("keeps valid parts and drops malformed ones", () => {
    const card = (m: unknown) => ({ ok: true, card: { kind: "map", view: "route", markers: [{ lat: 1, lon: 2, role: "from", label: "a" }, { lat: 1.1, lon: 2.1, role: "to", label: "b" }], steps: [{ text: "Turn right onto York Street", distance_m: 10, m }] } });
    const ok = mapOf(card({ k: "turnOnto", road: "York Street", turn: "right" }));
    expect(ok?.steps[0]?.m).toEqual({ k: "turnOnto", road: "York Street", turn: "right", dir: undefined, exit: undefined });
    expect(mapOf(card({ k: "turnOnto", turn: "right" }))?.steps[0]?.m).toBeUndefined(); // no road: English text instead
    expect(mapOf(card({ k: "evil", road: "x" }))?.steps[0]?.m).toBeUndefined();
    expect(mapOf(card({ k: "departOn", road: "Bay Street", dir: "up" }))?.steps[0]?.m).toBeUndefined();
  });
});
