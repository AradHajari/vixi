import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = fileURLToPath(new URL("..", import.meta.url));
const files = (readdirSync(src, { recursive: true }) as string[])
  .filter((f) => /\.(css|tsx?)$/.test(f) && !f.endsWith("tokens.test.ts"))
  .map((f) => join(src, f));

describe("design tokens", () => {
  it("never references the retired --ease-auxi", () => {
    const bad = files.filter((f) => readFileSync(f, "utf8").includes("ease-auxi"));
    expect(bad).toEqual([]);
  });
  it("defines motion, type and dark elevation tokens", () => {
    const css = readFileSync(join(src, "styles/tokens.css"), "utf8") + "\n" + readFileSync(join(src, "styles/globals.css"), "utf8");
    for (const t of ["--dur-fast: 120ms", "--dur-base: 200ms", "--dur-slow: 320ms", "--fs-11", "--fs-28", "--surface-3: #1c1c23", "--line-dark: #2a2a33", "--radius-pill", "--z-dropdown:", "--z-drawer:", "--z-popover:", "--z-toast:", "--z-modal:", "--z-viewer:"])
      expect(css).toContain(t);
  });

  // QA-021: no large dark-theme area may glare. Every filled surface / bubble token has a brightness ceiling and the
  // text on it keeps WCAG AA; the bubble text stays soft (no pure white).
  describe("dark theme brightness", () => {
    const css = readFileSync(join(src, "styles/tokens.css"), "utf8") + "\n" + readFileSync(join(src, "styles/globals.css"), "utf8");
    const dark = css.slice(css.indexOf('[data-theme="dark"] {'), css.indexOf("color-scheme: dark;"));
    const token = (name: string) => {
      const m = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`).exec(dark);
      if (!m) throw new Error(`dark token ${name} missing or not a hex`);
      return m[1]!;
    };
    const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const lum = (h: string) => { const [r, g, b] = rgb(h).map(lin) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };
    const lightness = (h: string) => (Math.max(...rgb(h)) + Math.min(...rgb(h))) / 2 / 255;

    it("keeps every large dark surface and fill under the ceiling", () => {
      for (const t of ["--fill", "--bubble", "--doc-paper", "--surface-0", "--surface-1", "--surface-2", "--surface-3", "--code-bg", "--cloud", "--mist"])
        expect(lightness(token(t)), t).toBeLessThanOrEqual(0.88);
      expect(lightness(token("--bubble"))).toBeLessThanOrEqual(0.25); // an elevated neutral, not a light card
    });
    it("keeps text on fills and the user bubble at AA, and the bubble text soft", () => {
      expect(contrast(token("--fill-fg"), token("--fill"))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(token("--bubble-fg"), token("--bubble"))).toBeGreaterThanOrEqual(4.5);
      expect(lightness(token("--bubble-fg"))).toBeLessThanOrEqual(0.92); // #e8e8ea at most, never pure white
    });
    it("uses tokens, not literal whites, for the user bubble", () => {
      const msg = readFileSync(join(src, "components/app/chat/message.tsx"), "utf8");
      expect(msg).toMatch(/data-testid="user-text"[^\n]*className="ct-bubble"/);
      const rule = /\.ct-bubble \{[^}]*\}/.exec(readFileSync(join(src, "components/app/chat/chat.css"), "utf8"))![0];
      expect(rule).toContain("background: var(--bubble)");
      expect(rule).toContain("color: var(--bubble-fg)");
    });
    it("keeps white fills out of app UI (use --fill, --bubble or --doc-paper)", () => {
      const bad = files.filter((f) => /\/components\/(app|learn|calendar|today|work-app)\//.test(f) && /\bbg-(ink|white)\b(?!\/)/.test(readFileSync(f, "utf8")) && !/(web\.tsx|capture-sheet\.tsx|print|ui\.tsx)/.test(f));
      expect(bad).toEqual([]);
    });
  });

  // QA-137..143: contrast and a11y rules that were violated across the app.
  describe("a11y sweep (QA-137..143)", () => {
    const read = (f: string) => readFileSync(join(src, f), "utf8");
    it("never uses text-faint (3.6:1) as a text colour; text-faint-text is the text token (QA-140)", () => {
      // Decorative aria-hidden marks (a status dot) carry no text: only their colour, so they may use the faint token.
      const text = (f: string) => readFileSync(f, "utf8").replace(/<[a-z][^<>]*\saria-hidden(?:=\{?["']?true["']?\}?)?[\s/>][^<>]*>/g, "");
      const bad = files.filter((f) => /\.tsx$/.test(f)).filter((f) => /(^|[\s"'`:\[])text-faint(?![-\w])/.test(text(f)));
      expect(bad.map((f) => f.slice(src.length))).toEqual([]);
    });
    it("composer focus uses the full-strength ring token (QA-137)", () => {
      const css = read("components/app/chat/composer.css");
      expect(css).not.toMatch(/focus-within[^}]*35%/);
      expect(css).toMatch(/\.cmp-card:focus-within[^}]*var\(--ring\)/);
      expect(read("components/app/app.css")).toMatch(/cmp-ctl:focus-visible[^}]*2px var\(--ring\)/);
    });
    it("the avatar uses accent tokens, not literal colours (QA-139)", () => {
      const css = read("components/app/app.css");
      const rule = /\.app-avatar \{[^}]*\}/.exec(css)![0];
      expect(rule).not.toMatch(/#b3a6ff|#fff\b/);
      expect(rule).toContain("var(--accent-fg)");
    });
    it("the rail For teams link has no opacity fade (QA-141)", () => {
      expect(read("components/app/app-root.tsx")).not.toMatch(/work-cta-rail[^\n]*opacity-80/);
    });
    it("the test-mode pill mixes warn 45% into text (QA-143)", () => {
      // The pill is the system's .badge-warn (styles/system.css) since the design-system rebuild.
      expect(read("components/app/test-mode-badge.tsx")).toMatch(/className="badge badge-warn"/);
      expect(read("styles/system.css")).toMatch(/\.badge-warn \{[^}]*color-mix\(in oklab, var\(--warn\) 45%, var\(--text\)\)/);
    });
    it("the verify-email dismiss has a 32px hit area (QA-138)", () => {
      expect(read("components/app/account-security.tsx")).toMatch(/className="[^"]*\bsize-8\b[^"]*"[^>]*aria-label=\{t\("dismiss"\)\}/);
    });
  });
  // QA-149..152 (design token refactor).
  describe("token refactor", () => {
    const read = (f: string) => readFileSync(join(src, f), "utf8");
    const all = files.map((f) => ({ f, s: readFileSync(f, "utf8") }));

    it("QA-149: type sizes on the --fs scale are tokens, not arbitrary px", () => {
      const bad = all.filter(({ f, s }) => !f.endsWith("globals.css") && !f.endsWith("shared-primitives.css") && !f.endsWith("tokens.css") && /text-\[(1[1-8]|2[024]|28|1[0-4]\.5)px\]|font-size: ?(1[1-8]|2[024]|28|1[0-4]\.5)px/.test(s.replace(/\/\*[\s\S]*?\*\//g, "")));
      expect(bad.map((b) => b.f)).toEqual([]);
      const css = read("styles/tokens.css") + "\n" + read("styles/globals.css");
      for (const n of [11, 12, 13, 14, 15, 16, 28]) expect(css).toContain(`--text-fs-${n}: var(--fs-${n})`);
    });

    it("QA-150: one go-green definition, no --ct-go / --app-go copies", () => {
      expect(all.filter(({ s }) => /--ct-go|--app-go/.test(s)).map((b) => b.f)).toEqual([]);
      const css = read("styles/tokens.css") + "\n" + read("styles/globals.css");
      expect(css.match(/--go:/g)?.length).toBe(2); // light + dark
      expect(read("components/app/markdown.css")).not.toMatch(/\.hljs-[\w.-]+\s*\{\s*color: #/);
    });

    it("QA-151: white text on the go green is AA in both themes (incl. hover)", () => {
      const css = read("styles/tokens.css") + "\n" + read("styles/globals.css");
      const dark = css.slice(css.indexOf('[data-theme="dark"] {'));
      const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      const lum = (h: string) => { const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(h.slice(i, i + 2), 16))) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const ratio = (h: string) => 1.05 / (lum(h) + 0.05);
      for (const block of [css, dark])
        for (const t of ["--go", "--go-hover"]) expect(ratio(new RegExp(`${t}: (#[0-9a-f]{6})`).exec(block)![1]!), t).toBeGreaterThanOrEqual(4.5);
    });

    it("QA-152: English copy has one retry wording and US spelling", () => {
      const en = readFileSync(join(src, "../../../apps/app-assets/messages/app/en.json"), "utf8");
      const values = [...en.matchAll(/": "((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!);
      expect(values.filter((v) => /\bRetry\b|[Cc]ancelled|[Cc]olour/.test(v))).toEqual([]);
    });
  });

  it("scrollable chat/region panes do not draw the global purple focus-visible outline", () => {
    const g = readFileSync(join(src, "styles/globals.css"), "utf8");
    expect(g).toMatch(/\.ct-scroller[^}]*:focus-visible\s*\{\s*outline:\s*none;\s*\}/);
  });
});
