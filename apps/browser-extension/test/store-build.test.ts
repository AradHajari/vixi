// @vitest-environment happy-dom
// The Chrome Web Store build (`scripts/build.mjs --store`, run by `pnpm zip`) offers production and a self-hosted server;
// every other build (dev, tests, the site downloads) keeps Staging and Custom in Options.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { STORE_BUILD, serverChoices } from "../src/background/config";
import type { ServerChoice } from "../src/background/config";
import { SETTINGS_KEY } from "../src/shared/types";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("store build flag", () => {
  it("offers production and self-hosted in the store build, all three servers otherwise", () => {
    expect(serverChoices(true)).toEqual(["production", "custom"]);
    expect(serverChoices(false)).toEqual(["production", "staging", "custom"]);
    // Source run (tests, no esbuild define): not the store build.
    expect(STORE_BUILD).toBe(false);
    expect(serverChoices()).toEqual(["production", "staging", "custom"]);
  });

  const out = mkdtempSync(join(tmpdir(), "vixi-ext-build-"));
  afterAll(() => rmSync(out, { recursive: true, force: true }));
  const build = (dir: string, ...flags: string[]) => {
    execFileSync(process.execPath, [join(root, "scripts/build.mjs"), ...flags, `--outdir=${join(out, dir)}`], { cwd: root, stdio: "pipe" });
    return (f: string) => readFileSync(join(out, dir, f), "utf8");
  };

  it("build.mjs --store turns it on in the bundles, a plain build leaves it off", () => {
    const store = build("store", "--store");
    const plain = build("plain");
    // The value esbuild inlined for STORE_BUILD in the options page bundle (e.g. `true ? true : false`).
    const flag = (js: string) => {
      const m = /var STORE_BUILD = ([^;\n]+);/.exec(js);
      expect(m, "STORE_BUILD in options.js").not.toBeNull();
      return new Function(`return (${m![1]});`)() as unknown;
    };
    expect(flag(store("options.js"))).toBe(true);
    expect(flag(plain("options.js"))).toBe(false);
    for (const f of ["options.js", "background.js"]) expect(store(f)).not.toContain("__VIXI_STORE_BUILD__");
    // Same permissions either way: the flag only changes what Options offers.
    expect(store("manifest.json")).toBe(plain("manifest.json"));
  }, 30_000);

  it("`pnpm zip` packs a store build", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.zip).toMatch(/^node scripts\/build\.mjs --store && node scripts\/zip\.mjs$/);
  });
});

describe("options page server choices", () => {
  const html = readFileSync(join(root, "src/options/options.html"), "utf8");
  const body = /<body>([\s\S]*?)<script/.exec(html)![1];

  afterEach(() => {
    vi.doUnmock("../src/background/config");
    vi.resetModules();
  });

  async function openOptions(choices: ServerChoice[], stored: Record<string, unknown> = {}) {
    document.body.innerHTML = body;
    const store: Record<string, unknown> = { [SETTINGS_KEY]: { server: "production", ...stored } };
    const set = vi.fn(async (o: Record<string, unknown>) => void Object.assign(store, o));
    vi.stubGlobal("chrome", {
      storage: { local: { get: async (k: string) => ({ [k]: store[k] }), set }, onChanged: { addListener: () => undefined } },
      runtime: { sendMessage: () => new Promise(() => undefined), onMessage: { addListener: () => undefined } },
    });
    vi.resetModules();
    vi.doMock("../src/background/config", async (orig) => ({ ...(await orig<typeof import("../src/background/config")>()), serverChoices: () => choices }));
    await import("../src/options/options");
    await vi.waitFor(() => expect((document.getElementById("device-name") as HTMLInputElement).value).not.toBe(""));
    return { set, store };
  }

  it("store build: no Staging, and picking a self-hosted server saves nothing until it is confirmed", async () => {
    const { set, store } = await openOptions(["production", "custom"]);
    expect([...document.querySelectorAll<HTMLInputElement>('input[name="server"]')].map((r) => r.value)).toEqual(["production", "custom"]);
    expect(document.body.textContent).not.toMatch(/Staging|staging\.tavix\.dev/);
    const own = document.querySelector<HTMLInputElement>('input[value="custom"]')!;
    own.checked = true;
    own.dispatchEvent(new Event("change"));
    expect(document.getElementById("server-confirm")!.hidden).toBe(true);
    const name = document.getElementById("device-name") as HTMLInputElement;
    name.value = "Work Chrome";
    name.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(set).toHaveBeenCalled());
    expect(store[SETTINGS_KEY]).toMatchObject({ server: "production", deviceName: "Work Chrome" });
  });

  it("other builds: Production, Staging and Custom", async () => {
    await openOptions(["production", "staging", "custom"], { server: "staging" });
    expect(document.getElementById("server-section")).not.toBeNull();
    const radios = [...document.querySelectorAll<HTMLInputElement>('input[name="server"]')];
    expect(radios.map((r) => r.value)).toEqual(["production", "staging", "custom"]);
    expect(radios.find((r) => r.checked)?.value).toBe("staging");
    expect(document.getElementById("staging-host")?.textContent).toBe("www-staging.vixi.example");
    expect(document.getElementById("custom-origin")).not.toBeNull();
  });
});
