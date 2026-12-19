import { z } from "zod";
import { RETURN_TARGETS } from "./oauth";

/** Request bodies of the connector routes (hermes `tools/connectors/gateway/wire.py`). Extra fields are ignored. */

const slug = z.string().min(1).max(100);
const op = z.string().min(1).max(128).nullish();
const returnTo = z.enum(RETURN_TARGETS).nullish();

export const connectionsBody = z.object({
  connectors: z.array(slug).min(1).max(20),
  reinitiate: z.boolean().default(false),
  alias: z.string().max(64).nullish(),
  connectionId: z.string().max(64).nullish(),
  returnTo,
  op,
  initiator: z.string().max(32).nullish(),
});

export const searchBody = z.object({
  queries: z
    .array(z.object({ useCase: z.string().max(2000), knownFields: z.string().max(2000).nullish() }))
    .min(1)
    .max(10),
});

export const schemasBody = z.object({ tools: z.array(z.string().max(200)).max(100) });

export const executeBody = z.object({
  call: z.object({
    connector: slug,
    tool: z.string().min(1).max(200),
    arguments: z.record(z.string(), z.unknown()).default({}),
  }),
  returnTo,
  op,
});

export const renameBody = z.object({ alias: z.string().min(1).max(64) });
