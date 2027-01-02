/** The made-up program behind the window on the page of Vixi Memory. */
export class World {
  constructor(scenario: "demo");
  /** Answers what the window asks. What it refuses it throws, with `help`, `needs` and `status`. */
  handle(method: string, path: string, query: URLSearchParams, body: object): unknown;
}
