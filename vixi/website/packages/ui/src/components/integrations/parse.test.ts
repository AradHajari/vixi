// The cards' parsers on real weather / maps tool outputs (fixtures.json is written from python hermes_plugin with
// recorded MET Norway and OSRM answers).
import { describe, expect, it } from "vitest";
import fx from "./fixtures.json";
import { cardKind, coarse, hourOf, INTEGRATION_TOOLS, listingsOf, locationPurposeOf, mapOf, money, pathD, projector, weatherOf, weekdayOf } from "./parse";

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

// Shapes written by python hermes_plugin/marketplace.py and maps.py (transit via Transitous, places with opening hours).
const listingsResult = {
  ok: true, query: "iphone 15",
  card: {
    kind: "listings", query: "iphone 15", near: "M5V 3L9, Toronto, Ontario, Canada",
    market: { count: 6, median: 430, low: 380, high: 489.99, currency: "CAD", new_price: 1029, new_source: "Apple", new_url: "https://www.apple.com/ca/shop/buy-iphone/iphone-15" },
    listings: [
      { rank: 1, source: "facebook", title: "Apple iPhone 15 128gb blue, battery 91%", price: 380, currency: "CAD", location: "Mississauga, ON", distance_km: 21.4, distance_approx: true, condition: "used", url: "https://www.facebook.com/marketplace/item/1000000000000002/", vs_new_pct: 63, flags: [] },
      { rank: 2, source: "kijiji", title: "iPhone 15 128GB unlocked", price: 430, currency: "CAD", location: "City of Toronto", distance_km: 6.5, condition: "used", url: "https://www.kijiji.ca/v-cell-phone/city-of-toronto/x/1746000002", flags: [] },
      { rank: 3, source: "ebay", title: "Apple iPhone 15 128GB Black Unlocked", price: 489.99, currency: "CAD", shipping: 15, condition: "used", url: "https://www.ebay.ca/itm/296000000001", flags: [] },
      { rank: 4, source: "facebook", title: "iPhone 15 brand new sealed, must pay deposit via e-transfer first", price: 150, condition: "new", url: "javascript:alert(1)", flags: ["asks for a deposit before you see the item", "price is under half the typical 430: check it is real"] },
      { rank: 5, source: "offerup", title: "not a source we show", price: 1 },
      { rank: 6, source: "kijiji", title: "no price" },
    ],
    sources: [{ id: "facebook", status: "ok", url: "https://www.facebook.com/marketplace/toronto/search/?query=iphone+15", read: 9 }, { id: "kijiji", status: "ok", read: 5 }, { id: "craigslist", status: "weird" }, { id: "ebay", status: "no_browser" }],
  },
};
const transitResult = {
  ok: true, mode: "transit",
  card: {
    kind: "map", view: "route", mode: "transit", source: "Transitous",
    markers: [{ lat: 43.6452, lon: -79.3806, role: "origin", label: "Union Station" }, { lat: 43.7253, lon: -79.4524, role: "destination", label: "Yorkdale" }],
    line: [[43.6452, -79.3806], [43.6455, -79.381], [43.7249, -79.4477], [43.7253, -79.4524]],
    summary: { duration_min: 46, duration: "46 min", depart: "13:09", arrive: "13:55", transfers: 0 },
    legs: [
      { mode: "walk", duration_min: 5, from: "", to: "Union Station", depart: "13:09", arrive: "13:14", distance_m: 340 },
      { mode: "subway", duration_min: 28, from: "Union Station", to: "Yorkdale Station", depart: "13:14", arrive: "13:42", route: "1", headsign: "Vaughan Metropolitan Centre", color: "#d5c82b", text_color: "#000000", stops: 13 },
      { mode: "bus", duration_min: 4, route: "52", color: "red;background:url(x)" },
      { mode: "teleport", duration_min: 1 },
    ],
    link: "https://www.google.com/maps/dir/?api=1&travelmode=transit", apple_link: "https://maps.apple.com/?saddr=43.6452%2C-79.3806&daddr=43.7253%2C-79.4524&dirflg=r",
  },
};
const placesResult = {
  ok: true, kind: "coffee shops",
  places: [
    { name: "Early Bird", lat: 43.646, lon: -79.38, distance_km: 0.1, open_now: true, hours_today: "07:00–15:00", link: "https://www.google.com/maps/search/?api=1&query=43.646,-79.38", apple_link: "https://maps.apple.com/?ll=43.646%2C-79.38&q=Early+Bird" },
    { name: "Night Owl", lat: 43.647, lon: -79.381, distance_km: 0.2, open_now: false, hours_today: "18:00–02:00" },
    { name: "No Hours", lat: 43.648, lon: -79.382, distance_km: 0.3 },
  ],
  card: { kind: "map", view: "places", title: "coffee shops", markers: [{ lat: 43.6452, lon: -79.3806, role: "origin", label: "43.6452,-79.3806" }, { lat: 43.646, lon: -79.38, role: "place", label: "Early Bird", n: 1 }],
    link: "https://www.google.com/maps/search/coffee%20shops/@43.6452,-79.3806,15z", apple_link: "https://maps.apple.com/?q=coffee+shops&sll=43.6452%2C-79.3806" },
};

describe("listings, transit and open-now", () => {
  it("listings: known sources with a price, safe links, statuses", () => {
    expect(cardKind(listingsResult)).toBe("listings");
    expect(INTEGRATION_TOOLS.has("marketplace_search")).toBe(true);
    const l = listingsOf(listingsResult)!;
    expect(l.listings.map((x) => x.rank)).toEqual([1, 2, 3, 4]);
    expect(l.listings[0]).toMatchObject({ source: "facebook", price: 380, distance_approx: true, vs_new_pct: 63, condition: "used" });
    expect(l.listings[3]!.url).toBeUndefined(); // a javascript: link never reaches an href
    expect(l.listings[3]!.flags).toHaveLength(2);
    expect(l.market).toMatchObject({ median: 430, currency: "CAD", new_price: 1029, new_source: "Apple" });
    expect(l.sources.map((s) => s.status)).toEqual(["ok", "ok", "error", "no_browser"]);
    expect(listingsOf({ ok: false, card: listingsResult.card })).toBeNull();
    expect(mapOf(listingsResult)).toBeNull();
  });
  it("transit: legs with validated colours, times, both links", () => {
    const m = mapOf(transitResult)!;
    expect(m.legs.map((x) => x.mode)).toEqual(["walk", "subway", "bus"]);
    expect(m.legs[1]).toMatchObject({ route: "1", color: "#d5c82b", text_color: "#000000", stops: 13, depart: "13:14" });
    expect(m.legs[2]!.color).toBeUndefined();
    expect(m.summary).toMatchObject({ depart: "13:09", arrive: "13:55", transfers: 0 });
    expect(m.appleLink).toMatch(/^https:\/\/maps\.apple\.com\/\?saddr=/);
    expect(m.source).toBe("Transitous");
  });
  it("places: open now, today's hours, apple link", () => {
    const m = mapOf(placesResult)!;
    expect(m.places.map((p) => p.open_now)).toEqual([true, false, undefined]);
    expect(m.places[0]).toMatchObject({ hours_today: "07:00–15:00", appleLink: expect.stringMatching(/^https:\/\/maps\.apple\.com/) });
    expect(m.legs).toHaveLength(0);
    expect(m.appleLink).toMatch(/sll=/);
  });
  it("money in the listing's currency", () => {
    expect(money(450, "CAD", "en-CA")).toBe("$450");
    expect(money(489.99, "CAD", "en-US")).toBe("CA$489.99");
    expect(money(12, undefined, "en-US")).toBe("12");
  });
});
