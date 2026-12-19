/** An error a route handler turns into a JSON response (src/lib/api.ts). Its own module, so code the
 *  provisioner worker bundles can throw it without pulling in Next.js and the auth stack. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}
