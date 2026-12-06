// Markdown fixtures for the cs-render harness (one reply each). Never shipped.
export const FX: Record<string, string> = {
  code: [
    "Here is the change:", "",
    "```ts title=\"src/lib/format.ts\" {2}", "export function money(v: number) {", "  return new Intl.NumberFormat(\"en\", { style: \"currency\", currency: \"USD\" }).format(v);", "}", "```", "",
    "```diff", "@@ -1,4 +1,5 @@", " function total(items) {", "-  return items.reduce((a, b) => a + b, 0);", "+  const sum = items.reduce((a, b) => a + b.price, 0);", "+  return Math.round(sum * 100) / 100;", " }", "```", "",
    "Inline `code` looks like this.", "",
    "```python", ...Array.from({ length: 40 }, (_, i) => `print("line ${i + 1}")`), "```",
  ].join("\n"),
  table: [
    "| City | Population | Growth | Notes |", "|:--|--:|--:|:--|",
    "| Toronto | 2,794,356 | 2.3% | Largest in Canada |", "| Montreal | 1,762,949 | 1.1% | French speaking |", "| Calgary | 1,306,784 | 4.5% | Oil and gas |", "| Ottawa | 1,017,449 | 3.0% | The capital |", "| Edmonton | 1,010,899 | 2.8% | Provincial capital |",
  ].join("\n"),
  callouts: [
    "> [!NOTE]", "> A plain note about the thing.", "",
    "> [!TIP] Faster way", "> Press **cmd+k** to jump anywhere.", "",
    "> [!WARNING]", "> This cannot be undone.", "",
    "> [!IMPORTANT]", "> Back up first.", "",
    "> [!CAUTION]", "> Prod data is touched.", "",
    "> [!NOTE]- Full logs (closed)", "> line one", "> line two", "",
    "> [!TIP]+ Open by default", "> body text here", "",
    "> [!DETAILS] Derivation", "> Step 1, then step 2.",
  ].join("\n"),
  misc: [
    "Apple\n: A fruit that grows on trees\n: Also a company", "",
    "- [x] Ship the renderer", "- [ ] Write the docs", "",
    "A claim with a source[^1] and another[^2].", "",
    "![Chart](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAPAAAAB4CAIAAABD1OhwAAABWUlEQVR4nO3SQQkAMAzAwIqYf6uricEg3CnII3MgZH4HwEuGJsXQpBiaFEOTMhdCDE2KoUkxNCmGJsXQpBiaFEOTYmhSDE2KoUkxNCmGJsXQpBiaFEOTYmhSDE2KoUkxNCmGJsXQpBiaFEOTYmhSDE2KoUkxNCmGJsXQpBiaFEOTYmhSDE2KoUkxNCmGJsXQpBiaFEOTYmhSDE2KoUkxNCmGJsXQpBiaFEOTYmhSDE2KoUkxNCmGJsXQpBiaFEOTYmhSDE2KoUkxNCmGJsXQpBiaFEOTYmhSDE2KoUkxNCmGJsXQpBiaFEOTYmhSDE2KoUkxNCmGJsXQpBiaFEOTYmhSDE2KoUkxNCmGJsXQpBiaFEOTYmhSDE2KoUkxNCmGJsXQpBiaFEOTYmhSDE2KoUkxNCmGJsXQpBiaFEOTYmhSDE2KoUkxNCmGJsXQpBiaFEOTYmhSDE3KAnuuw6HH/w59AAAAAElFTkSuQmCC \"Figure 1: A sample image with a caption\")", "", "![Remote](https://example.com/pic.png)", "",
    "[^1]: Source one, https://example.com/a", "[^2]: Source two, https://example.com/b",
  ].join("\n"),
  mermaid: ["```mermaid", "flowchart TD", "  A[User asks] --> B{Needs data?}", "  B -- yes --> C[Run a tool]", "  B -- no --> D[Answer]", "  C --> D", "```", "", "```mermaid", "sequenceDiagram", "  User->>Vixi: Question", "  Vixi-->>User: Answer", "```", "", "```mermaid", "this is not valid mermaid at all ???", "```"].join("\n"),
  chart: [
    "```chart", JSON.stringify({ type: "bar", title: "Revenue by quarter", labels: ["Q1", "Q2", "Q3", "Q4"], series: [{ name: "2025", values: [12, 15, 18, 21] }, { name: "2026", values: [14, 19, 22, 30] }], x_label: "Quarter", y_label: "Revenue", unit: "$M", caption: "Source: filings" }), "```", "",
    "```chart", JSON.stringify({ type: "bar", stacked: true, title: "Stacked", labels: ["A", "B", "C"], series: [{ name: "x", values: [3, 4, 5] }, { name: "y", values: [2, 3, 1] }] }), "```", "",
    "```chart", JSON.stringify({ type: "line", title: "Trend", labels: ["Jan", "Feb", "Mar", "Apr"], series: [{ name: "users", values: [10, 14, 13, 20] }] }), "```", "",
    "```chart", JSON.stringify({ type: "pie", title: "Share", labels: ["Web", "iOS", "Android"], series: [{ values: [50, 30, 20] }] }), "```", "",
    "```chart", JSON.stringify({ type: "histogram", title: "Latency", unit: "ms", series: [{ values: [12, 14, 15, 15, 17, 18, 18, 19, 22, 25, 25, 31, 33, 41, 55, 60] }] }), "```", "",
    "```chart", JSON.stringify({ type: "scatter", title: "Scatter", series: [{ name: "s", x: [1, 2, 3, 4, 5], y: [2, 4, 3, 6, 8] }] }), "```", "",
    "```chart", "{not json at all", "```",
  ].join("\n"),
  math: ["The area is $A = \\pi r^2$ and the energy is $E = mc^2$. It costs $5 or $10.", "", "$$", "\\int_0^1 x^2\\,dx = \\frac{1}{3}", "$$", "", "Then \\(a^2 + b^2 = c^2\\) holds and \\ce{H2O} is water."].join("\n"),
  graph: ["```graph", JSON.stringify({ title: "sin and cos", x: [0, 6.28], y: [-1.5, 1.5], grid: true, items: [{ kind: "fn", expr: "sin(x)", label: "sin x", color: "#5b4ff5" }, { kind: "fn", expr: "cos(x)", label: "cos x", color: "#e11d48", dashed: true }] }), "```"].join("\n"),
  partial: "Intro text\n\n| a | b |\n|---|--",
};
