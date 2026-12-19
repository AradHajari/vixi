import { createHash } from "node:crypto";
import { credentials } from "./providers";
import { GOOGLE_CONNECTORS } from "./tools/google";
import { GOOGLE_MORE_CONNECTORS } from "./tools/google-more";
import { MICROSOFT_CONNECTORS } from "./tools/microsoft";
import { MORE_CONNECTORS } from "./tools/more";
import { WORK_CONNECTORS } from "./tools/work";
import type { ConnectorDef, InputSchema, JsonSchema, ToolDef } from "./types";

/** Every connector Vixi knows, in the order the apps are presented. */
export const CONNECTORS: readonly ConnectorDef[] = [...GOOGLE_CONNECTORS, ...GOOGLE_MORE_CONNECTORS, ...MICROSOFT_CONNECTORS, ...WORK_CONNECTORS, ...MORE_CONNECTORS];

const BY_SLUG = new Map(CONNECTORS.map((c) => [c.slug, c]));
const BY_TOOL = new Map(CONNECTORS.flatMap((c) => c.tools.map((t) => [t.slug, { connector: c, tool: t }] as const)));

/** The argument every tool also takes: which of the user's accounts to run as (stripped before the tool runs). */
export const ALIAS_ARGUMENT = "connector_alias";

export function connectorDef(slug: string): ConnectorDef | undefined {
  return BY_SLUG.get(slug.toLowerCase());
}

/** A tool by wire slug (`GMAIL_SEND_EMAIL`), with the connector it belongs to. */
export function toolDef(slug: string): { connector: ConnectorDef; tool: ToolDef } | undefined {
  return BY_TOOL.get(slug);
}

/** Connectors whose OAuth app is configured on this deployment: the only ones offered. */
export function offeredConnectors(): ConnectorDef[] {
  return CONNECTORS.filter((c) => credentials(c.provider) !== undefined);
}

export function isOffered(slug: string): boolean {
  const c = connectorDef(slug);
  return c !== undefined && credentials(c.provider) !== undefined;
}

/** The schema the agent shows the model: the tool's own, plus the account choice. */
export function modelSchema(tool: ToolDef): InputSchema {
  return {
    ...tool.input,
    properties: {
      ...tool.input.properties,
      [ALIAS_ARGUMENT]: {
        type: "string",
        description: "Which connected account to use, by its name, when the user has more than one. Omit to use the default account.",
      } satisfies JsonSchema,
    },
  };
}

export function toolSchemaWire(connector: ConnectorDef, tool: ToolDef) {
  return { connector: connector.slug, tool: tool.slug, description: tool.description, inputSchema: modelSchema(tool) };
}

/** A version string for a connector's tool list: changes whenever a tool's shape does. */
export function toolkitVersion(connector: ConnectorDef): string {
  const shape = connector.tools.map((t) => [t.slug, t.name, t.description, t.facet, t.input]);
  return createHash("sha256").update(JSON.stringify(shape)).digest("hex").slice(0, 16);
}

// ── search ────────────────────────────────────────────────────────────────────────────────────────

const STOP = new Set(["a", "an", "the", "my", "me", "to", "for", "of", "in", "on", "and", "or", "with", "from", "i", "is", "are", "it", "this", "that", "please", "can", "you", "what", "all", "some"]);

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOP.has(t))
    .map((t) => (t.length > 4 && t.endsWith("s") ? t.slice(0, -1) : t));
}

/** Score every tool of the given connectors against a use case; best first. */
export function rankTools(useCase: string, connectors: readonly ConnectorDef[], limit = 8): { connector: ConnectorDef; tool: ToolDef; score: number }[] {
  const query = tokens(useCase);
  if (!query.length) return [];
  const scored = connectors.flatMap((connector) => {
    const appWords = new Set(tokens(`${connector.slug} ${connector.name} ${connector.keywords.join(" ")}`));
    const appHit = query.filter((q) => appWords.has(q)).length;
    return connector.tools.map((tool) => {
      const toolWords = new Set(tokens(`${tool.slug.replace(/_/g, " ")} ${tool.name} ${tool.description} ${(tool.keywords ?? []).join(" ")}`));
      const toolHit = query.filter((q) => toolWords.has(q)).length;
      // An app named in the request dominates; within it, the action words decide.
      const score = appHit * 3 + toolHit * 2 + (tool.facet === "read" ? 0.1 : 0);
      return { connector, tool, score: toolHit || appHit ? score : 0 };
    });
  });
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
