import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Guard: former product names must never reach anything a person reads. Scans every string VALUE in messages/<locale>.json
 * (keys such as getTuti are identifiers and are ignored), plus the few non-message files that carry user-visible brand text
 * (admin title, extension manifest, JSON-LD, web manifest).
 *
 * Allow-list (kept on purpose until a new domain exists / because the thing really is called that):
 *   - tavix.dev hostnames and addresses (support@tavix.dev, status.tavix.dev, tavix.dev/app ...)
 *   - /tavix, the Slack slash command that is registered under that name
 * The computer connector's command is vixi-node; its old name hermes-node is banned like any other former name.
 * The in-app dictionary (messages/app) never names a terminal command at all: the Vixi AI apps connect a computer by
 * themselves (vixi-node is only typed on a server, from the public site's Download page).
 */
const root = join(__dirname, "../..");
const repo = join(root, "../..");
const BANNED = /\b(tavix|hermes|nous research|tuti|tutis|auxi)\b|\bTAVI\b/i;
const ALLOWED = [/[\w.@-]*tavix\.dev/gi, /\/tavix\b/gi];
const COMMAND = /\bvixi-node\b/i;   // fine on the public site, never in the app dictionary

const scrub = (s: string) => ALLOWED.reduce((acc, re) => acc.replace(re, ""), s);
const appOffends = (s: string) => BANNED.test(scrub(s)) || COMMAND.test(s);

function* strings(v: unknown, path = ""): Generator<[string, string]> {
  if (typeof v === "string") yield [path, v];
  else if (Array.isArray(v)) for (let i = 0; i < v.length; i++) yield* strings(v[i], `${path}.${i}`);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) yield* strings(x, path ? `${path}.${k}` : k);
}

const offenders = (text: string) => (BANNED.exec(scrub(text)) ? [text.slice(0, 90)] : []);

describe("brand guard", () => {
  const files = readdirSync(join(root, "messages")).filter((f) => f.endsWith(".json") && !f.startsWith("_"));
  const appFiles = readdirSync(join(root, "messages/app")).filter((f) => f.endsWith(".json"));

  const read = (p: string) => readFileSync(join(repo, p), "utf8");

  it("scans all 23 locale files", () => expect(files.length).toBe(23));

  for (const f of appFiles) {
    it(`app/${f} has no former product names in any string`, () => {
      const data = JSON.parse(readFileSync(join(root, "messages/app", f), "utf8"));
      const bad: string[] = [];
      for (const [path, value] of strings(data)) if (appOffends(value)) bad.push(`${path}: ${value.slice(0, 80)}`);
      expect(bad).toEqual([]);
    });
  }

  for (const f of files) {
    it(`${f} has no former product names in any string`, () => {
      const data = JSON.parse(readFileSync(join(root, "messages", f), "utf8"));
      const bad: string[] = [];
      for (const [path, value] of strings(data)) if (BANNED.test(scrub(value))) bad.push(`${path}: ${value.slice(0, 80)}`);
      expect(bad).toEqual([]);
    });
  }

  // No paid student plan exists in billing (/v1/config lists free, plus and pro), so no locale may sell one. A real plan
  // would come from billing first, and whoever adds it removes this guard on purpose.
  it("no locale sells a Student Plus plan or its $7.99 price", () => {
    const NO_PLAN = /student plus|plus élève|7[.,]99/i;
    const bad: string[] = [];
    for (const [dirName, list] of [["messages", files], ["messages/app", appFiles]] as const) {
      for (const f of list) {
        const data = JSON.parse(readFileSync(join(root, dirName, f), "utf8"));
        for (const [path, value] of strings(data)) if (NO_PLAN.test(value)) bad.push(`${dirName}/${f} ${path}: ${value.slice(0, 80)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("the allow-list does not hide a bare name", () => {
    expect(BANNED.test(scrub("Ask Tavix, not support@tavix.dev"))).toBe(true);
    expect(BANNED.test(scrub("Write to support@tavix.dev or run vixi-node login or /tavix help"))).toBe(false);
    expect(BANNED.test(scrub("run hermes-node login"))).toBe(true);
    expect(BANNED.test(scrub("<cmd>hermes-node login</cmd>"))).toBe(true);                  // the old command name, even as a command
    expect(appOffends("Run <cmd>vixi-node login</cmd>")).toBe(true);                          // the app dictionary names no command
  });

  // The pairing and Safari surfaces once told people to type terminal commands; the apps connect by themselves now.
  it("app screens never tell people to type a helper command", () => {
    const dirs: [string, RegExp][] = [["packages/ui/src/components", /\.tsx$/], ["apps/mobile/src/app", /\.tsx$/], ["apps/macos/Sources/VixiHelper", /\.swift$/]];
    const RETIRED = /(?:hermes|vixi)-node login|browser enable safari|Application Support\/Tavix|workspaces add/;
    const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
    const bad: string[] = [];
    for (const [dir, ext] of dirs) {
      for (const rel of readdirSync(join(repo, dir), { recursive: true }) as string[]) {
        if (!ext.test(rel)) continue;
        const code = stripComments(read(`${dir}/${rel}`));
        const m = RETIRED.exec(code);
        if (m) bad.push(`${dir}/${rel}: ${m[0]}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("admin console title and header", () => {
    expect(offenders(read("apps/admin/index.html").match(/<title>(.*?)<\/title>/)?.[1] ?? "")).toEqual([]);
    expect(read("apps/admin/src/App.tsx")).not.toMatch(/Hermes <span|· Hermes Admin/);
  });
  it("extension manifest name, description and title", () => {
    const m = JSON.parse(read("apps/browser-extension/src/manifest.json"));
    expect([...strings({ name: m.name, description: m.description, title: m.action?.default_title })].flatMap(([, s]) => offenders(s))).toEqual([]);
  });
  it("JSON-LD and web manifest names", () => {
    const ld = read("apps/website/components/seo/json-ld.tsx");
    expect([...ld.matchAll(/\bname: "([^"]*)"/g)].flatMap((m) => offenders(m[1]!))).toEqual([]);
    const man = read("apps/website/app/manifest.ts");
    expect([...man.matchAll(/\b(?:name|short_name|description): "([^"]*)"/g)].flatMap((m) => offenders(m[1]!))).toEqual([]);
  });
  it("wordmark SVGs are labelled Vixi AI", () => {
    for (const n of ["wordmark", "wordmark-color", "wordmark-ink"]) expect(read(`apps/website/public/brand/tavix-${n}.svg`)).toContain('aria-label="Vixi AI"');
  });
});
