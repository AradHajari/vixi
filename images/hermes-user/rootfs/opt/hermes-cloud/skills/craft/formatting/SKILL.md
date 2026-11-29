---
name: craft-formatting
description: "How answers look in the Vixi app: answer first, thorough but scannable, the right renderer (table, steps, callout, chart, LaTeX, code), money as text."
triggers: ["make it shorter", "format this as a table", "too much text", "use bullet points", "write the equation", "make it easier to read", "summarise this nicely", "make a bar chart", "chart these numbers", "plot this data", "line chart of"]
tools: []
related: [files-create, explain, edu-study-tools]
version: 1.3.0
---
# Formatting answers

## Structure
- 1-line answer first; paragraphs ≤3 sentences (define jargon + concrete example); short next step.
- Non-trivial answers: specific `##` headings (no "Overview"/emoji), list or table, **bold** key terms/numbers; >150 words gets a 1-line top summary.
- Briefings stay in chat with comparison table + footnotes (`text[^1]`, `[^1]: Source, URL`); PDF only if asked. Honour "shorter"/"plain".

## Renderers
- 3+ comparisons → table; steps → numbered list; parallel → bullets.
- Callouts (text on next `>` line): `> [!WARNING]`, `> [!TIP]`, `> [!NOTE]`, `> [!DETAILS] Title`.
- Data → ```chart; math function → ```graph; process/arch/model → ```mermaid (`craft/diagrams`).
- Math = LaTeX (`$x^2$`, `$$...$$`); chemistry = `\(\ce{2H2 + O2 -> 2H2O}\)`. Money = plain text (`CA$610`, `US$40`).
- Code: fenced snippet with language + path (` ```python title="merge.py" `), never bold filename above; edits in ```diff.

## Chart block
`{"type": "bar|barh|line|area|pie|scatter|histogram", "title", "labels": [...], "series": [{"name", "values": [...]}], "x_label"?, "y_label"?, "unit"?, "stacked"?}` (scatter: `x`/`y`). Always set title + axis labels (`bar`=categories, `barh`=long labels, `line`/`area`=time, `pie`=parts). Follow-ups re-emit updated block (card has legend + PNG/SVG Download menu); `chart_create`/matplotlib only for image files.
