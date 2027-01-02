import * as Schema from "effect/Schema";

const NotInstalled = Schema.Struct({ installed: Schema.Literal(false) });

/**
 * What a page is known by: the version and the folder of the memory that it came from. A client only
 * gives it back. That memory alone is asked, as another one holds other notes or answers otherwise.
 */
const version = Schema.String;

/** One request to Vixi Memory's local API, which its window makes through the app and the server. */
export const VixiMemoryRequest = Schema.Struct({
  method: Schema.Literals(["GET", "POST", "PUT", "DELETE"]),
  path: Schema.String,
  body: Schema.optionalKey(Schema.Unknown),
});
export type VixiMemoryRequest = typeof VixiMemoryRequest.Type;

/** Vixi Memory starts only when the person does something, so that a `vixi-memory stop` lasts. */
const start = Schema.Boolean;

export const VixiMemoryRequestInput = Schema.Struct({
  ...VixiMemoryRequest.fields,
  start,
  version,
});
export type VixiMemoryRequestInput = typeof VixiMemoryRequestInput.Type;

export const VixiMemoryCardInput = Schema.Struct({
  attachmentId: Schema.String,
  start,
  /** The client passes on what a page asks of `ui://vixi-memory`, and not only of its old name. */
  knowsVixiMemory: Schema.optionalKey(Schema.Boolean),
});
export type VixiMemoryCardInput = typeof VixiMemoryCardInput.Type;

/** An older client does not say which page offers it. */
export const VixiMemoryBringOldNotesInput = Schema.Struct({ version: Schema.optionalKey(version) });
export type VixiMemoryBringOldNotesInput = typeof VixiMemoryBringOldNotesInput.Type;

/**
 * Whose page a card in a chat is. Any MCP server can call itself Vixi Memory, so only a page equal
 * to the one of the running program is its own. While it is stopped, nobody knows.
 */
export const VixiMemoryCardOwner = Schema.Union([
  Schema.Literals(["other", "stopped"]),
  Schema.Struct({
    /** The one that runs now. */
    version,
    /** Its page, to show instead of the stored one. Null when that one can be shown as it is. */
    html: Schema.NullOr(Schema.String),
  }),
]);
export type VixiMemoryCardOwner = typeof VixiMemoryCardOwner.Type;

export const VixiMemoryAnswer = Schema.Union([
  NotInstalled,
  /** The person stopped Vixi Memory, or it ended after long rest. Asking for the page starts it. */
  Schema.Struct({ installed: Schema.Literal(true), running: Schema.Literal(false) }),
  /** Vixi Memory was updated since the page that asks was loaded, so it was not asked. */
  Schema.Struct({ installed: Schema.Literal(true), running: Schema.Literal("another version") }),
  Schema.Struct({
    installed: Schema.Literal(true),
    running: Schema.Literal(true),
    answer: Schema.Unknown,
  }),
]);
export type VixiMemoryAnswer = typeof VixiMemoryAnswer.Type;

/** Vixi Memory's window as one HTML file, for an app that shows it in a frame. */
export const VixiMemoryPage = Schema.Union([
  NotInstalled,
  Schema.Struct({
    installed: Schema.Literal(true),
    version,
    html: Schema.String,
    /**
     * It is Nightbook, as the program was called up to version 0.2. An update makes it Vixi Memory.
     * A server that does not know Vixi Memory does not say.
     */
    isNightbook: Schema.optionalKey(Schema.Boolean),
    /** An older Vixi Memory, another program, left notes here. */
    hasOldNotes: Schema.Boolean,
  }),
]);
export type VixiMemoryPage = typeof VixiMemoryPage.Type;

/**
 * It has no `cause`: a failed request holds Vixi Memory's token, which stays on its computer. Older
 * clients and servers know it only by its first name.
 */
export class VixiMemoryError extends Schema.TaggedError<VixiMemoryError>()("NightbookError", {
  message: Schema.String,
  /** What to do about it. */
  help: Schema.NullOr(Schema.String),
  /** What the person has to add before trying again, in Vixi Memory's own word for it. */
  needs: Schema.NullOr(Schema.String),
  /** What was asked for does not exist, or no longer. */
  isNotFound: Schema.optionalKey(Schema.Boolean),
}) {}

export const isVixiMemoryError = Schema.is(VixiMemoryError);
