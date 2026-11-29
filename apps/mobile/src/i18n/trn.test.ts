import { expect, test } from "vitest";
import { setLocale, trn, trf, tr } from "./index";
test("plurals", () => {
  setLocale("ru"); expect(trn(1, "one:{n} event|other:{n} events")).toBe("1 событие"); expect(trn(3, "one:{n} event|other:{n} events")).toBe("3 события"); expect(trn(5, "one:{n} event|other:{n} events")).toBe("5 событий");
  setLocale("ja"); expect(trn(5, "one:{n} event|other:{n} events")).toBe("5件の予定");
  setLocale("en"); expect(trn(1, "one:{n} event|other:{n} events")).toBe("1 event"); expect(trn(2, "one:{n} event|other:{n} events")).toBe("2 events");
  setLocale("nl"); expect(tr("Delete only this one")).toBe("Alleen deze verwijderen"); expect(trf("Open in {provider}", { provider: "Google" })).toBe("Openen in Google");
});
