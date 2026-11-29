// Server-render smoke test: chart data in a ```graph or ```chart fence draws a chart card (no error, no crash).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../../../../../../apps/app-assets/messages/app/en.json" with { type: "json" };
import fr from "../../../../../../apps/app-assets/messages/app/fr.json" with { type: "json" };
import { I18nProvider } from "../../i18n/provider";
import { GraphBlock } from "./graph-block";

const B6 = '{"type":"bar","title":"City Populations","items":[{"label":"Toronto","value":2794356},{"label":"Montreal","value":1762949}]}';
const render = (props: { body: string; lang?: string; complete?: boolean }, locale: "en" | "fr" = "en") =>
  renderToStaticMarkup(createElement(I18nProvider, { locale, messages: locale === "fr" ? fr : en, children: createElement(GraphBlock, { complete: true, ...props }) }));

describe("GraphBlock with charts", () => {
  it("shows the normaliser's notes in the user's language", () => {
    const body = '{"type":"bar","labels":["a","b"],"series":[{"values":["1,200","3"]}]}';
    expect(render({ lang: "chart", body })).toContain("Values were written as text.");
    expect(render({ lang: "chart", body }, "fr")).toContain("Les valeurs étaient écrites sous forme de texte.");
  });
  it("draws the B6 ```graph body as a bar chart", () => {
    const html = render({ body: B6 });
    expect(html).toContain('data-testid="chart"');
    expect(html).not.toContain("graph-error");
    expect(html.match(/data-testid="chart-bar"/g)).toHaveLength(2);
    expect(html).toContain("City Populations: bar chart with 2 values");
    expect(html).toContain(">2M<");
  });
  it("draws a ```chart pie with a legend and percentages", () => {
    const html = render({ lang: "chart", body: '{"type":"pie","labels":["Work","Sleep","Other"],"series":[{"values":[40,56,72]}]}' });
    expect(html.match(/data-testid="chart-slice"/g)).toHaveLength(3);
    expect(html).toContain("43%");
  });
  it("shows the chart skeleton while a ```chart fence streams and keeps graph errors for math", () => {
    expect(render({ lang: "chart", body: "{", complete: false })).toContain("chart-skeleton");
    expect(render({ body: '{"items":[{"kind":"circle"}]}' })).toContain("unknown kind");
    expect(render({ lang: "chart", body: '{"type":"pie","values":[1,-1]}' })).toContain("Couldn’t draw this chart.");
  });
  it("draws a histogram as adjacent bars with bin ranges, a unit and a caption", () => {
    const html = render({ lang: "chart", body: '{"type":"histogram","values":[1,2,2,3,8,9],"bins":2,"unit":"$","caption":"Source: test"}' });
    expect(html.match(/data-testid="chart-bar"/g)).toHaveLength(2);
    expect(html).toContain("$1–$5");
    expect(html).toContain("Source: test");
    expect(html).toContain("histogram with 6 values");
  });
  it("offers the downloads and keeps the raw spec collapsed behind a friendly error", () => {
    expect(render({ lang: "chart", body: B6 })).toContain('data-testid="chart-export"');
    const err = render({ lang: "chart", body: '{"type":"pie","values":[1,-1]}' });
    expect(err).toContain('data-testid="graph-error"');
    expect(err).toMatch(/<details[^>]*>\s*<summary[^>]*>Show the spec<\/summary>/);
    expect(render({ lang: "chart", body: '{"type":"pie","values":[1,-1]}' }, "fr")).toContain("Afficher la spécification");
  });
});
