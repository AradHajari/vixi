import { CONNECTIONS } from "@hermes/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { createTranslator } from "./i18n/format";
import { connectionText } from "./proto-text";
import { setUiTranslator } from "./ui-text";

const slack = CONNECTIONS.find((c) => c.id === "slack")!;
const computers = CONNECTIONS.find((c) => c.id === "computers")!;
const de = {
  app: { lib: { proto: { connections: {
    slack: { unlocks: ["Kanäle und DMs lesen, suchen, in deinem Namen senden"] },
    computers: { name: "Computer", unlocks: ["Aufgaben auf deinem Mac oder PC ausführen"] },
  } } } },
};

describe("connectionText", () => {
  afterEach(() => setUiTranslator(null));

  it("translates the catalog lines (and generic names) when a translator is registered", () => {
    setUiTranslator(createTranslator("de", de, "app.lib", { onMissing: () => {} }));
    const s = connectionText({ id: "slack", name: slack.name, unlocks: [...slack.unlocks] });
    expect(s.unlocks).toEqual(["Kanäle und DMs lesen, suchen, in deinem Namen senden"]);
    expect(s.name).toBe("Slack");
    const c = connectionText({ id: "computers", name: computers.name, unlocks: [...computers.unlocks] });
    expect(c.name).toBe("Computer");
    expect(c.unlocks).toEqual(["Aufgaben auf deinem Mac oder PC ausführen"]);
  });

  it("keeps the server's line when it differs from the catalog", () => {
    setUiTranslator(createTranslator("de", de, "app.lib", { onMissing: () => {} }));
    const s = connectionText({ id: "slack", name: "Slack", unlocks: ["Something newer from the server"] });
    expect(s.unlocks).toEqual(["Something newer from the server"]);
  });

  it("returns an unknown id unchanged", () => {
    setUiTranslator(createTranslator("de", de, "app.lib", { onMissing: () => {} }));
    const x = { id: "brand_new", name: "Brand new", unlocks: ["Does things"], extra: 1 };
    const out = connectionText(x);
    expect(out).toMatchObject(x);
    expect(out.unlocksEn).toEqual(["Does things"]);
  });

  it("always exposes the English as unlocksEn and nameEn", () => {
    setUiTranslator(createTranslator("de", de, "app.lib", { onMissing: () => {} }));
    const c = connectionText({ id: "computers", name: computers.name, unlocks: [...computers.unlocks] });
    expect(c.unlocksEn).toEqual(computers.unlocks);
    expect(c.nameEn).toBe(computers.name);
    setUiTranslator(null);
    const en = connectionText({ id: "slack", name: slack.name, unlocks: [...slack.unlocks] });
    expect(en.unlocks).toEqual(slack.unlocks);
    expect(en.unlocksEn).toEqual(slack.unlocks);
  });
});
