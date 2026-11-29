import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Guard: the old product names must not reach anything a person reads or hears. Internal identifiers that must
// stay (bundle ids, URL schemes, hosts, storage keys, IAP product ids) are stripped before checking. The connector's
// command is vixi-node, so hermes-node is not allowed.
// Prose only: a literal with a space that names the old brand in any case. Single-token literals are keys/ids/paths.
const OLD = /tavix|hermes|tuti|auxi/i;
const isProse = (t: string) => /\s/.test(t) && !/[;=]>|;\s*$|\{\w+\}/.test(t);
const ALLOWED = [
  /[\w.-]*tavix\.dev/gi, /tavix:\/\/\S*/gi, /hermes:\/\/\S*/gi, /dev\.tavix[\w.]*/gi, /tavix_[a-z_]+/gi,
  /hermes-file/gi, /hermes\.[A-Za-z0-9_.]+/g, /merchant\.com\.hermes\.cloud/g, /@hermes\/[\w-]+/g, /HERMES_\w+/g, /cloud\.hermes\.app/g,
  /["'`]hermes["'`]/g, /["'`]tuti["'`]/g, /["'`]tavix["'`]/g, /Tavix\.app/g, /hermes_[a-z_]+/g, /[Hh]ermes(Api|Client)\w*/g,
];
const strip = (s: string) => ALLOWED.reduce((acc, re) => acc.replace(re, ""), s);

const root = join(__dirname, "..", "..");
function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|json)$/.test(f) && !/\.test\.tsx?$/.test(f)) out.push(p);
  }
  return out;
}

/** Quoted strings and JSX text of a source file (identifiers, comments and imports are not user-visible). */
function visibleText(src: string): string[] {
  const noComments = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const lits = [...noComments.matchAll(/"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
  const jsx = [...noComments.matchAll(/>([^<>{}\n]*[A-Za-z][^<>{}\n]*)</g)].map((m) => m[1]);
  return [...lits, ...jsx];
}

describe("brand: no old product names in user-visible mobile text", () => {
  it("src strings", () => {
    const bad: string[] = [];
    for (const f of walk(join(root, "src"))) {
      for (const t of visibleText(readFileSync(f, "utf8"))) if (isProse(t) && OLD.test(strip(t))) bad.push(`${f.slice(root.length + 1)}: ${t.slice(0, 80)}`);
    }
    expect(bad).toEqual([]);
  });

  it("app.config.ts display name and permission strings", () => {
    const src = readFileSync(join(root, "app.config.ts"), "utf8");
    expect(src).toMatch(/name: "Vixi"/);
    const bad = visibleText(src).filter((t) => OLD.test(strip(t)) && /\s/.test(t) && !/^\s*[A-Z_]+\s*$/.test(t));
    // Env-var names and the scheme list are code, not copy; anything with prose must be clean.
    expect(bad.filter((t) => !/HERMES_/.test(t))).toEqual([]);
  });

  it("App Intents / Siri phrases and StoreKit names", () => {
    const swift = readFileSync(join(root, "plugins", "ios", "TavixIntents.swift"), "utf8");
    const quoted = [...swift.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].map((m) => m[1]);
    expect(quoted.filter((t) => OLD.test(strip(t)) && /\s/.test(t) && !/^\/\//.test(t))).toEqual([]);
    const kit = JSON.parse(readFileSync(join(root, "store", "Tavix.storekit"), "utf8")) as unknown;
    const names: string[] = [];
    JSON.stringify(kit, (k, v) => { if (["displayName", "description", "name"].includes(k) && typeof v === "string") names.push(v); return v; });
    expect(names.filter((n) => OLD.test(n))).toEqual([]);
  });

  it("macOS Info.plist strings", () => {
    const plist = readFileSync(join(root, "..", "macos", "Resources-Helper-Info.plist"), "utf8");
    const prose = [...plist.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]).filter((t) => /\s/.test(t));
    expect(prose.filter((t) => OLD.test(strip(t)))).toEqual([]);
    expect(plist).toMatch(/CFBundleDisplayName<\/key><string>Vixi AI</);
  });
});

describe("brand: wordmark artwork", () => {
  it("mobile logo paths are the website's generated VIXI paths (not the old TAVIX letters)", () => {
    const site = readFileSync(join(root, "..", "..", "packages", "ui", "src", "components", "brand", "logo-paths.ts"), "utf8");
    expect(readFileSync(join(root, "src", "components", "logoPaths.ts"), "utf8")).toBe(site);
    const brand = readFileSync(join(root, "src", "components", "brand.tsx"), "utf8");
    expect(brand).not.toMatch(/T, Λ, V, I|TAVIX wordmark/);
  });

  it("the logo is the colour logo: the star is drawn red, not one mono path in the ink colour", () => {
    const brand = readFileSync(join(root, "src", "components", "brand.tsx"), "utf8");
    expect(brand).toMatch(/d=\{TAVIX_STAR_PATH\}[^\n]*fill=\{TAVIX_RED\}/);
    expect(brand).toMatch(/export function TavixLogo\([^)]*tone = "color"/);
  });
});

describe("layout: large Dynamic Type", () => {
  it("big titles cap their text scale (a 28 pt title broke mid-word at the largest accessibility size)", () => {
    // Large page titles all come from PageTitle (components/ui.tsx); Settings uses it.
    const settings = readFileSync(join(root, "src", "app", "(tabs)", "settings.tsx"), "utf8");
    expect(settings).toMatch(/<PageTitle /);
    const ui = readFileSync(join(root, "src", "components", "ui.tsx"), "utf8");
    expect(ui).toMatch(/type\.title[^\n]*maxFontSizeMultiplier=\{TITLE_MAX_SCALE\}/);
    const home = readFileSync(join(root, "src", "app", "(tabs)", "index.tsx"), "utf8");
    expect(home).toMatch(/styles\.greeting[^\n]*maxFontSizeMultiplier=\{TITLE_MAX_SCALE\}/);
  });
});

describe("layout: connection cards at large Dynamic Type", () => {
  it("stack icon / text / button and never truncate the provider name", () => {
    const src = readFileSync(join(root, "src", "app", "(tabs)", "connections.tsx"), "utf8");
    expect(src).toMatch(/fontScale >= 1\.5/);
    expect(src).not.toMatch(/styles\.name\}[^\n]*numberOfLines/);
  });
});
