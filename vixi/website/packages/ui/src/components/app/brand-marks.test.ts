import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import connections from "../../../../protocol/connections.json";
import { BRAND_LOGOS, LOGO_OF, type LogoNode } from "./brand-logos";
import { BrandMark } from "./brand-mark";
import { BRAND_MARKS, BRAND_OF } from "./brand-marks";

const markOf = (id: string) => BRAND_MARKS[BRAND_OF[id] ?? id];
const logoOf = (id: string) => BRAND_LOGOS[LOGO_OF[id] ?? id];
const GENERIC = ["home", "cart", "basket", "food", "car", "store", "travel", "school", "mail", "book", "plane", "key", "api", "card", "laptop"];

describe("brand marks", () => {
  it("every alias points at a mark that exists", () => {
    for (const [from, to] of Object.entries(BRAND_OF)) expect(BRAND_MARKS[to], `${from} -> ${to}`).toBeTruthy();
  });
  it("every mark is one 24 x 24 path and a six digit colour", () => {
    for (const [k, m] of Object.entries(BRAND_MARKS)) {
      expect(m.hex, k).toMatch(/^[0-9A-F]{6}$/);
      expect(m.d, k).toMatch(/^[Mm][0-9a-zA-Z .,-]+$/);
    }
  });
  it("the well known services have their own mark", () => {
    for (const id of ["slack", "github", "youtube", "discord", "dropbox", "figma", "stripe", "linkedin", "instagram", "amazon", "uber", "airbnb", "claude_code", "codex", "telegram_account", "chrome"]) expect(markOf(id), id).toBeTruthy();
  });
  it("a generic icon key never names a mark, so a shop without a mark cannot borrow another brand's", () => {
    for (const key of GENERIC) expect(markOf(key), key).toBeUndefined();
  });
  it("most of the catalog has a real mark or logo", () => {
    const list = connections as { id: string; icon: string }[];
    const real = list.filter((c) => logoOf(c.id) ?? logoOf(c.icon) ?? markOf(c.id) ?? markOf(c.icon) ?? (c.icon === "google" || c.icon === "microsoft"));
    expect(real.length).toBeGreaterThanOrEqual(84);
  });
});

// What a logo tree may be built from. The generator drops everything else; this is the independent check.
const TAGS = new Set(["path", "rect", "circle", "ellipse", "polygon", "g", "defs", "linearGradient", "radialGradient", "stop", "mask", "filter", "feGaussianBlur"]);
const ATTRS = new Set([
  "d", "points", "x", "y", "width", "height", "rx", "ry", "cx", "cy", "r", "fill", "fillRule", "clipRule", "fillOpacity", "opacity",
  "stroke", "strokeWidth", "strokeLinejoin", "strokeLinecap", "strokeMiterlimit", "transform", "id", "mask", "filter",
  "x1", "y1", "x2", "y2", "fx", "fy", "gradientUnits", "gradientTransform", "offset", "stopColor", "stopOpacity",
  "maskUnits", "filterUnits", "colorInterpolationFilters", "stdDeviation",
]);
const walk = (nodes: LogoNode[], see: (n: LogoNode) => void) => { for (const n of nodes) { see(n); if (n[2]) walk(n[2], see); } };
/** The apps and the agent that drew a generic icon before round 3. */
const NINETEEN = ["oura", "readwise", "pipedrive", "monday", "sendgrid", "duffel", "costco", "bestbuy", "temu", "homedepot", "canadian_tire", "wayfair", "skipthedishes", "kijiji", "craigslist", "offerup", "autotrader", "realtor_ca", "antigravity"];
/** No properly licensed logo exists for these (not in Simple Icons, gilbarbara/logos or as a public domain file on Wikimedia Commons): they keep their icon. */
const NO_SOURCE = ["oura", "readwise", "duffel", "realtor_ca"];

describe("brand logos", () => {
  it("every alias points at a logo that exists", () => {
    for (const [from, to] of Object.entries(LOGO_OF)) expect(BRAND_LOGOS[to], `${from} -> ${to}`).toBeTruthy();
  });
  it("a tree uses only the allowed elements and attributes, with plain values", () => {
    for (const [k, logo] of Object.entries(BRAND_LOGOS)) {
      expect(logo.vb, k).toMatch(/^0 0 \d+(\.\d+)? \d+(\.\d+)?$/);
      expect(logo.nodes.length, k).toBeGreaterThan(0);
      walk(logo.nodes, ([tag, attrs]) => {
        expect(TAGS.has(tag), `${k}: <${tag}>`).toBe(true);
        for (const [name, value] of Object.entries(attrs)) {
          expect(ATTRS.has(name), `${k}: ${tag} ${name}`).toBe(true);
          expect(typeof value, `${k}: ${tag} ${name}`).toBe("string");
          // Numbers, colours, path data and transforms, or a pointer to an element of this same logo. Never markup, a link or a script.
          expect(value, `${k}: ${tag} ${name}`).toMatch(/^(?:[#a-zA-Z0-9 .,()%+-]*|url\(#[a-z0-9_-]+\))$/);
        }
      });
    }
  });
  it("ids are unique in the whole set and every pointer stays inside its own logo", () => {
    const all = new Set<string>();
    for (const [k, logo] of Object.entries(BRAND_LOGOS)) {
      const own = new Set<string>();
      walk(logo.nodes, ([, attrs]) => {
        if (attrs.id === undefined) return;
        expect(attrs.id, k).toMatch(new RegExp(`^bl-${k}-\\d+$`));
        expect(all.has(attrs.id), `${k}: ${attrs.id} twice`).toBe(false);
        all.add(attrs.id); own.add(attrs.id);
      });
      walk(logo.nodes, ([tag, attrs]) => {
        for (const [name, value] of Object.entries(attrs)) {
          if (!value.includes("url(")) continue;
          expect(own.has(/^url\(#(.+)\)$/.exec(value)?.[1] ?? ""), `${k}: ${tag} ${name}=${value}`).toBe(true);
        }
      });
    }
  });
  it("each logo is small and the whole set stays under 60 KB", () => {
    let total = 0;
    for (const [k, logo] of Object.entries(BRAND_LOGOS)) {
      const size = JSON.stringify(logo).length;
      expect(size, k).toBeLessThan(9000);
      total += size;
    }
    expect(total).toBeLessThan(60_000);
  });
  it("a brand is a logo or a mark, never both, and a generic icon key names neither", () => {
    for (const k of Object.keys(BRAND_LOGOS)) expect(BRAND_MARKS[k], k).toBeUndefined();
    for (const key of GENERIC) expect(logoOf(key), key).toBeUndefined();
  });
  it("each of the 19 that drew a generic icon now has a logo or a mark, or is on the no source list", () => {
    for (const id of NO_SOURCE) expect(NINETEEN, id).toContain(id);
    for (const id of NINETEEN) {
      const real = !!(logoOf(id) ?? markOf(id));
      expect(real, `${id}: ${real ? "has a logo, take it off the no source list" : "no logo and not on the no source list"}`).toBe(!NO_SOURCE.includes(id));
    }
    expect(NINETEEN.filter((id) => logoOf(id) ?? markOf(id)).length).toBe(15);
  });
  it("React draws every logo as plain svg elements", () => {
    for (const [k, logo] of Object.entries(BRAND_LOGOS)) {
      const html = renderToStaticMarkup(createElement(BrandMark, { mark: logo }));
      expect(html, k).toMatch(new RegExp(`^<svg viewBox="${logo.vb}" focusable="false" class="cn-logo vx-fade"`));
      expect(html, k).not.toMatch(/<(?:script|image|img|foreignObject|use|a|style)[\s>]|\son[a-z]+=|href=|data:|javascript:/i);
      let shapes = 0;
      walk(logo.nodes, ([tag]) => { if (["path", "rect", "circle", "ellipse", "polygon"].includes(tag)) shapes++; });
      expect((html.match(/<(?:path|rect|circle|ellipse|polygon)\s/g) ?? []).length, k).toBe(shapes);
    }
    const blur = renderToStaticMarkup(createElement(BrandMark, { mark: BRAND_LOGOS.antigravity! }));
    expect(blur).toContain('color-interpolation-filters="sRGB"');
    expect(blur).toMatch(/<feGaussianBlur stdDeviation="[\d.]+"/);
    expect(blur).toContain('mask="url(#bl-antigravity-');
    const flags = renderToStaticMarkup(createElement(BrandMark, { mark: BRAND_LOGOS.homedepot! }));
    expect(flags).toContain('data-full=""');
    expect(renderToStaticMarkup(createElement(BrandMark, { mark: BRAND_MARKS.temu! }))).toMatch(/^<svg viewBox="0 0 24 24" focusable="false" class="cn-mark vx-fade" data-wide="" style="--brand:#FB7701"><path d="M[^"]+" fill="currentColor"><\/path><\/svg>$/);
  });
});
