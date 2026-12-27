import * as Schema from "effect/Schema";

const NotInstalled = Schema.Struct({ installed: Schema.Literal(false) });

/** One request to Nightbook's local API, which its window makes through the app and the server. */
export const NightbookRequest = Schema.Struct({
  method: Schema.Literals(["GET", "POST", "DELETE"]),
  path: Schema.String,
  body: Schema.optionalKey(Schema.Unknown),
});
export type NightbookRequest = typeof NightbookRequest.Type;

export const NightbookAnswer = Schema.Union([
  NotInstalled,
  /** The person stopped Nightbook, or it ended after long rest. Asking for the page starts it. */
  Schema.Struct({ installed: Schema.Literal(true), running: Schema.Literal(false) }),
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
  Schema.Struct({ installed: Schema.Literal(true), html: Schema.String }),
]);
export type NightbookPage = typeof NightbookPage.Type;

/** It has no `cause`: a failed request holds Nightbook's token, which stays on its computer. */
export class NightbookError extends Schema.TaggedError<NightbookError>()("NightbookError", {
  message: Schema.String,
  /** What to do about it. */
  help: Schema.NullOr(Schema.String),
  /** What the person has to add before trying again, in Nightbook's own word for it. */
  needs: Schema.NullOr(Schema.String),
}) {}

export const isNightbookError = Schema.is(NightbookError);
