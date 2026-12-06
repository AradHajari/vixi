import { describe, expect, it } from "vitest";
import { LOCALES, LOCALE_INFO, localizePath, matchAcceptLanguage, stripLocale } from "@vixi/ui/lib/i18n/config";
import { createTranslator, formatMessage, messageTokens, withFallback } from "@vixi/ui/lib/i18n/format";

describe("locales", () => {
  it("has the 23 agreed locales, RTL for ar/fa/he only", () => {
    expect(LOCALES).toHaveLength(23);
    expect(LOCALES.filter((l) => LOCALE_INFO[l].dir === "rtl")).toEqual(["ar", "fa", "he"]);
  });
});

describe("paths", () => {
  it("prefixes every locale but English", () => {
    expect(localizePath("/", "en")).toBe("/");
    expect(localizePath("/", "fr")).toBe("/fr");
    expect(localizePath("/about", "pt-BR")).toBe("/pt-BR/about");
    expect(localizePath("/#features", "ja")).toBe("/ja#features");
    expect(localizePath("/security?x=1#vault", "ar")).toBe("/ar/security?x=1#vault");
    expect(localizePath("/fr/about", "de")).toBe("/de/about");
    expect(localizePath("/fr/about", "en")).toBe("/about");
  });
  it("leaves the web app, assets, route handlers and external links alone", () => {
    for (const h of ["/app", "/app/settings", "/install/node.sh", "/config.json", "/brand/tavix-mark.svg", "/sitemap.xml", "https://x.test/a", "#top", "mailto:a@b.c"]) {
      expect(localizePath(h, "fr")).toBe(h);
    }
  });
  it("strips a locale prefix", () => {
    expect(stripLocale("/zh-TW/use-cases/email")).toEqual({ locale: "zh-TW", path: "/use-cases/email" });
    expect(stripLocale("/he")).toEqual({ locale: "he", path: "/" });
    expect(stripLocale("/about")).toEqual({ locale: null, path: "/about" });
  });
});

describe("Accept-Language", () => {
  it.each([
    ["fr-CA,fr;q=0.9,en;q=0.8", "fr"],
    ["en-US,en;q=0.9,fr;q=0.8", "en"],
    ["zh-HK,zh;q=0.9", "zh-TW"],
    ["zh-Hans-CN", "zh-CN"],
    ["zh", "zh-CN"],
    ["pt-PT", "pt-BR"],
    ["iw", "he"],
    ["da, nb;q=0.9, de;q=0.5", "de"],
    ["*", null],
    ["", null],
    ["ja;q=0.2, ko;q=0.8", "ko"],
  ])("%s → %s", (h, want) => expect(matchAcceptLanguage(h)).toBe(want));
});

describe("messages", () => {
  const msgs = {
    a: { hi: "Hi {name}", n: "{count, plural, =0 {No tasks} one {# task} other {# tasks}}", kind: "{k, select, send {Send} other {Do}}" },
    list: ["one", "two"],
    rich: "Read the <link>privacy policy</link>, <b>{name}</b>.<br/>",
  };
  const t = createTranslator("en", msgs);
  it("formats placeholders, plurals and selects", () => {
    expect(t("a.hi", { name: "Ada" })).toBe("Hi Ada");
    expect(t("a.n", { count: 0 })).toBe("No tasks");
    expect(t("a.n", { count: 1 })).toBe("1 task");
    expect(t("a.n", { count: 1200 })).toBe("1,200 tasks");
    expect(t("a.kind", { k: "send" })).toBe("Send");
    expect(t("a.kind", { k: "x" })).toBe("Do");
    expect(t.sub("a")("hi", { name: "Bo" })).toBe("Hi Bo");
    expect(t.raw<string[]>("list")).toEqual(["one", "two"]);
  });
  it("uses the locale's plural rules", () => {
    const m = "{n, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}";
    expect(formatMessage(m, { n: 3 }, "ru")).toBe("3 файла");
    expect(formatMessage(m, { n: 5 }, "ru")).toBe("5 файлов");
  });
  it("reports missing keys and returns the key", () => {
    const missing: string[] = [];
    const t2 = createTranslator("fr", msgs, "", { onMissing: (k) => missing.push(k) });
    expect(t2("a.nope")).toBe("a.nope");
    expect(missing).toEqual(["a.nope"]);
  });
  it("renders rich text", () => {
    const node = t.rich("rich", { name: "Ada", link: (c) => ({ type: "a", c }) as never, b: (c) => c, br: "BR" });
    expect(node).toBeTruthy();
  });
  it("falls back to English per key", () => {
    expect(withFallback({ a: { x: "1", y: "2" } }, { a: { x: "un" } })).toEqual({ a: { x: "un", y: "2" } });
  });
  it("lists tokens", () => {
    expect(messageTokens("Hi {name}, {n, plural, one {# x} other {# xs}} <b>ok</b>")).toEqual(["<b>", "{name}", "{n}"]);
  });
});

describe("search snippet lengths (lib/i18n/metadata.ts)", async () => {
  const { clampText, pageMetadata } = await import("./metadata");
  it("keeps short text and cuts long text at a sentence or a word", () => {
    expect(clampText("Short.", 155)).toBe("Short.");
    expect(clampText("One sentence here. Another one that is far too long to fit in the limit at all.", 28)).toBe("One sentence here.");
    const cut = clampText("word ".repeat(60), 155);
    expect([...cut].length).toBeLessThanOrEqual(155);
    expect(cut.endsWith("…")).toBe(true);
    expect([...clampText("あ".repeat(200), 60)].length).toBeLessThanOrEqual(60);
  });
  it("drops the brand suffix when the title would pass 60 characters", () => {
    expect(pageMetadata({ locale: "fr", path: "/x", title: "Une mémoire que vous pouvez consulter, modifier et supprimer" }).title)
      .toEqual({ absolute: "Une mémoire que vous pouvez consulter, modifier et supprimer" });
    expect(pageMetadata({ locale: "en", path: "/x", title: "Pricing" }).title).toBe("Pricing");
  });
});

describe("connection catalog copy", () => {
  // packages/ui lib/proto-text.ts connectionText() renders the protocol's catalog through app.lib.proto.connections.*;
  // editing the protocol copy must update the English message too (which then goes stale until retranslated).
  it("every CONNECTIONS entry has en app.lib.proto.connections.<id>.unlocks equal to the protocol's", async () => {
    const { CONNECTIONS } = await import("@hermes/protocol");
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const en = JSON.parse(readFileSync(join(__dirname, "../../messages/app/en.json"), "utf8")) as { app: { lib: { proto: { connections: Record<string, { unlocks: string[]; name?: string }> } } } };
    const msgs = en.app.lib.proto.connections;
    for (const c of CONNECTIONS) expect(msgs[c.id]?.unlocks, c.id).toEqual(c.unlocks);
    for (const [id, m] of Object.entries(msgs)) if (m.name !== undefined) expect(m.name, id).toBe(CONNECTIONS.find((c) => c.id === id)?.name);
  });
});

describe("downloads copy (QA item 27)", () => {
  it("names the .deb's minimum Ubuntu/Debian (glibc 2.39) in every locale", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    for (const l of LOCALES) {
      const m = JSON.parse(readFileSync(join(__dirname, "../../messages", `${l}.json`), "utf8"));
      expect(m.downloads.computer.linux, l).toContain("Ubuntu 24.04+ / Debian 13+");
      // In right-to-left text a trailing "+" before Arabic/Persian/Hebrew flips to the far side ("+Ubuntu … Debian 13"):
      // an LRM keeps it on the number.
      if (["ar", "fa", "he"].includes(l)) expect(m.downloads.computer.linux, l).toContain("Debian 13+\u200e");
    }
  });
});
