---
name: craft-diagrams
description: "Draw diagrams in chat with mermaid: flowchart, sequence, ER, state, gantt, mindmap, timeline, class; syntax rules."
triggers: ["draw a diagram", "make a flowchart", "sequence diagram", "ER diagram", "database schema diagram", "gantt chart", "mind map", "timeline of", "state diagram", "class diagram", "visualize the workflow", "architecture diagram", "show the process as a diagram", "how does it work step by step"]
tools: []
related: [craft-formatting]
version: 1.0.0
---
# Diagrams

Emit ```mermaid directly (no tool/graphviz/image). One diagram per idea, plus 2–3 sentences explaining how to read it.

## Types
- Process/workflow/arch: `flowchart TD` (`LR` short pipeline) · Interactions: `sequenceDiagram` · Tables: `erDiagram` · Lifecycle: `stateDiagram-v2` · Schedule: `gantt` · Brainstorm: `mindmap` · History: `timeline` · Classes: `classDiagram`.

## Syntax rules
- ≤15 nodes, labels <40c, short plain ids (`A`, `api`, `db`), never `end` as id.
- Quote punctuated labels: `A["Parse (JSON) / validate"]`. No HTML, `<br>`, `%%{init}`, click handlers, or emoji.
- Flowchart: `B{Valid?}`, `B -->|yes| C`, `subgraph Name ... end`.
- Sequence: `participant U as User`, `U->>A: req`, `A-->>U: reply` (no `;`/`#`).
- ER: `USER ||--o{ POST : writes`, `USER { int id PK  string name }`. State: `[*] --> Draft`, `Draft --> Review : submit`.
- Gantt: `dateFormat YYYY-MM-DD`, `section Build`, `Task :a1, 2026-01-05, 7d`.
- Mindmap: indented, `root((Topic))`. Timeline: `title X`, `2020 : event`. Class: `class Dog { +String name  +bark() }`, `Animal <|-- Dog`.

```mermaid
flowchart TD
  A[Request] --> B{Cached?}
  B -->|yes| C[Return it]
  B -->|no| D[Compute] --> C
```
