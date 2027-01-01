import * as Schema from "effect/Schema";

const NotInstalled = Schema.Struct({ installed: Schema.Literal(false) });

/** One request to Nightbook's local API, which its window makes through the app and the server. */
export const NightbookRequest = Schema.Struct({
  method: Schema.Literals(["GET", "POST", "PUT", "DELETE"]),
  path: Schema.String,
  body: Schema.optionalKey(Schema.Unknown),
});
export type NightbookRequest = typeof NightbookRequest.Type;

/** Nightbook starts only when the person does something, so that a `nightbook stop` lasts. */
const start = Schema.Boolean;

export const NightbookRequestInput = Schema.Struct({
  ...NightbookRequest.fields,
  start,
  /** The version whose page asks. Only that one is asked, as another one may answer otherwise. */
  version: Schema.String,
});
export type NightbookRequestInput = typeof NightbookRequestInput.Type;

export const NightbookCardInput = Schema.Struct({ attachmentId: Schema.String, start });
export type NightbookCardInput = typeof NightbookCardInput.Type;

/**
 * Whose page a card in a chat is. Any MCP server can call itself Nightbook, so only a page equal
 * to the one of the running program is its own. While it is stopped, nobody knows.
 */
export const NightbookCardOwner = Schema.Union([
  Schema.Literals(["other", "stopped"]),
  Schema.Struct({
    /** The version that runs now. */
    version: Schema.String,
    /** Its page, to show instead of one from another version. Null when the card has it already. */
    html: Schema.NullOr(Schema.String),
  }),
]);
export type NightbookCardOwner = typeof NightbookCardOwner.Type;

export const NightbookAnswer = Schema.Union([
  NotInstalled,
  /** The person stopped Nightbook, or it ended after long rest. Asking for the page starts it. */
  Schema.Struct({ installed: Schema.Literal(true), running: Schema.Literal(false) }),
  /** Nightbook was updated since the page that asks was loaded, so it was not asked. */
  Schema.Struct({ installed: Schema.Literal(true), running: Schema.Literal("another version") }),
  Schema.Struct({
    installed: Schema.Literal(true),
    running: Schema.Literal(true),
    answer: Schema.Unknown,
  }),
]);
export type NightbookAnswer = typeof NightbookAnswer.Type;

/** Nightbook's window as one HTML file, for an app that shows it in a frame. */
export const NightbookPage = Schema.Union([
  NotInstalled,
  Schema.Struct({
    installed: Schema.Literal(true),
    version: Schema.String,
    html: Schema.String,
    /** The memory that Vixi had before Nightbook holds notes. */
    hasOldNotes: Schema.Boolean,
  }),
]);
export type NightbookPage = typeof NightbookPage.Type;

/** It has no `cause`: a failed request holds Nightbook's token, which stays on its computer. */
export class NightbookError extends Schema.TaggedError<NightbookError>()("NightbookError", {
  message: Schema.String,
  /** What to do about it. */
  help: Schema.NullOr(Schema.String),
  /** What the person has to add before trying again, in Nightbook's own word for it. */
  needs: Schema.NullOr(Schema.String),
  /** What was asked for does not exist, or no longer. */
  isNotFound: Schema.optionalKey(Schema.Boolean),
}) {}

export const isNightbookError = Schema.is(NightbookError);
